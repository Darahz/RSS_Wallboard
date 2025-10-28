#!/usr/bin/env python3
"""
VG.no RSS Feed Displayer

A web application that fetches and displays RSS articles from multiple sources
"""

from flask import Flask, render_template, request, Response, abort
import feedparser
import sqlite3
from datetime import datetime
import re
from dateutil import parser as date_parser
from urllib.parse import quote_plus, urlparse
import urllib.request
import urllib.error

app = Flask(__name__)


@app.get('/image-proxy')
def image_proxy():
    """Simple same-origin image proxy to enable face detection on remote images.

    Security notes:
    - Only allows http/https URLs.
    - Times out quickly and limits response size.
    - Serves only image/* content types.
    """
    url = request.args.get('url', '').strip()
    if not url:
        abort(400)
    try:
        parsed = urlparse(url)
        if parsed.scheme not in ('http', 'https'):
            abort(400)
    except Exception:
        abort(400)

    req = urllib.request.Request(url, headers={
        'User-Agent': 'vgRSS/1.0 (+image-proxy)'
    })
    try:
        with urllib.request.urlopen(req, timeout=6) as resp:
            content_type = resp.headers.get('Content-Type', '')
            if not content_type.startswith('image/'):
                abort(415)
            # Optional size limit: 15 MB
            max_bytes = 15 * 1024 * 1024
            data = resp.read(max_bytes + 1)
            if len(data) > max_bytes:
                abort(413)
            r = Response(data, content_type=content_type)
            r.headers['Cache-Control'] = 'public, max-age=86400'
            r.headers['X-Content-Type-Options'] = 'nosniff'
            return r
    except urllib.error.HTTPError as e:
        abort(e.code if 300 <= e.code < 600 else 502)
    except urllib.error.URLError:
        abort(502)
    except Exception:
        abort(502)


def init_db():
    """Initialize the database with feeds table"""
    conn = sqlite3.connect('rss.db')
    c = conn.cursor()
    c.execute('''CREATE TABLE IF NOT EXISTS feeds
                 (id INTEGER PRIMARY KEY AUTOINCREMENT,
                  name TEXT NOT NULL,
                  url TEXT NOT NULL,
                  title_path TEXT,
                  date_path TEXT,
                  image_path TEXT,
                  description_path TEXT,
                  active INTEGER DEFAULT 1)''')
    c.execute('''CREATE TABLE IF NOT EXISTS blacklist
                 (id INTEGER PRIMARY KEY AUTOINCREMENT,
                  word TEXT NOT NULL UNIQUE)''')
    c.execute('''CREATE TABLE IF NOT EXISTS category_blacklist
                 (id INTEGER PRIMARY KEY AUTOINCREMENT,
                  category TEXT NOT NULL UNIQUE)''')
    # App settings table
    c.execute('''CREATE TABLE IF NOT EXISTS settings
                 (key TEXT PRIMARY KEY,
                  value TEXT NOT NULL)''')
    # Ensure default settings
    c.execute('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', ('face_detection_enabled', '1'))
    conn.commit()
    conn.close()

# Ensure database schema exists at import time (idempotent with IF NOT EXISTS)
try:
    init_db()
except Exception:
    # Avoid blocking app startup if filesystem is read-only, etc.
    pass


def _schema_missing() -> bool:
    """Quickly check if core tables exist; returns True if any are missing."""
    required = {"feeds", "blacklist", "category_blacklist", "settings"}
    try:
        conn = sqlite3.connect('rss.db')
        c = conn.cursor()
        c.execute("SELECT name FROM sqlite_master WHERE type='table'")
        existing = {row[0] for row in c.fetchall()}
        conn.close()
        return not required.issubset(existing)
    except Exception:
        return True


@app.before_request
def ensure_db_schema_on_request():
    """Recreate schema if DB file was removed or tables dropped while running."""
    try:
        if _schema_missing():
            init_db()
    except Exception:
        # If this fails, routes below may still handle errors gracefully.
        # We intentionally do not abort the request to avoid 500s during transient FS issues.
        pass


def get_nested_value(entry, path):
    """Get a value from a nested dictionary/object using dot notation"""
    if not path:
        return None
    
    try:
        parts = path.split('.')
        value = entry
        
        for part in parts:
            # Handle array indexing like media_content[0]
            if '[' in part and ']' in part:
                attr_name = part.split('[')[0]
                index = int(part.split('[')[1].split(']')[0])
                value = getattr(value, attr_name, value.get(attr_name, []))
                if isinstance(value, list) and len(value) > index:
                    value = value[index]
                else:
                    return None
            else:
                # Try attribute access first, then dict access
                value = getattr(value, part, value.get(part) if isinstance(value, dict) else None)
            
            if value is None:
                return None
        
        return value
    except Exception as e:
        return None


def get_blacklist():
    """Get all blacklisted words"""
    conn = sqlite3.connect('rss.db')
    c = conn.cursor()
    c.execute('SELECT word FROM blacklist')
    words = [row[0].lower() for row in c.fetchall()]
    conn.close()
    return words


def get_category_blacklist():
    """Get all blacklisted categories"""
    conn = sqlite3.connect('rss.db')
    c = conn.cursor()
    c.execute('SELECT category FROM category_blacklist')
    categories = [row[0].lower() for row in c.fetchall()]
    conn.close()
    return categories


def get_setting_bool(key: str, default: bool = True) -> bool:
    conn = sqlite3.connect('rss.db')
    c = conn.cursor()
    c.execute('SELECT value FROM settings WHERE key = ?', (key,))
    row = c.fetchone()
    conn.close()
    if row is None:
        return default
    return row[0] == '1'


def set_setting_bool(key: str, value: bool):
    conn = sqlite3.connect('rss.db')
    c = conn.cursor()
    c.execute('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', (key, '1' if value else '0'))
    conn.commit()
    conn.close()


def is_blacklisted(title, description, blacklist):
    """Check if article contains any blacklisted words"""
    text = f"{title} {description}".lower()
    for word in blacklist:
        if word in text:
            return True
    return False


def is_category_blacklisted(categories, category_blacklist):
    """Check if article has any blacklisted categories"""
    if not categories:
        return False
    for cat in categories:
        if cat.lower() in category_blacklist:
            return True
    return False


def get_feed_items():
    """Fetch all feed items from active feeds"""
    items = []
    conn = sqlite3.connect('rss.db')
    c = conn.cursor()
    c.execute('SELECT * FROM feeds WHERE active = 1')
    feeds = c.fetchall()
    conn.close()
    
    # Get blacklists
    blacklist = get_blacklist()
    category_blacklist = get_category_blacklist()

    for feed in feeds:
        feed_id, name, url, title_path, date_path, image_path, description_path, active = feed
        
        try:
            d = feedparser.parse(url)
            
            # Get latest 20 items from each feed
            for entry in d.entries[:20]:
                # Get categories
                categories = []
                if hasattr(entry, 'tags'):
                    categories = [tag.get('term', '') for tag in entry.tags if tag.get('term')]
                elif hasattr(entry, 'category'):
                    categories = [entry.category]
                
                # Check category blacklist first
                if is_category_blacklisted(categories, category_blacklist):
                    continue
                
                # Get title
                if title_path:
                    title = get_nested_value(entry, title_path)
                else:
                    title = entry.get('title', 'No title')
                
                if not title:
                    title = entry.get('title', 'No title')
                
                # Get date
                date = None
                date_str = None
                if date_path:
                    date_str = get_nested_value(entry, date_path)
                else:
                    date_str = entry.get('published', entry.get('updated'))
                
                if date_str:
                    try:
                        date = date_parser.parse(date_str)
                    except Exception as e:
                        date = None
                
                # Get image
                image = None
                if image_path:
                    image = get_nested_value(entry, image_path)
                    # If it's a dict, try to get url key
                    if isinstance(image, dict):
                        image = image.get('url', image.get('href'))
                
                # Fallback image detection if no path or path failed
                if not image:
                    # Try media_content (common in many RSS feeds)
                    if hasattr(entry, 'media_content') and entry.media_content:
                        for media in entry.media_content:
                            if media.get('type', '').startswith('image/') or media.get('medium') == 'image':
                                image = media.get('url')
                                break
                    
                    # Try media_thumbnail (often used for thumbnails)
                    if not image and hasattr(entry, 'media_thumbnail') and entry.media_thumbnail:
                        if isinstance(entry.media_thumbnail, list) and len(entry.media_thumbnail) > 0:
                            image = entry.media_thumbnail[0].get('url')
                        elif isinstance(entry.media_thumbnail, dict):
                            image = entry.media_thumbnail.get('url')
                    
                    # Try enclosures
                    if not image and hasattr(entry, 'enclosures') and entry.enclosures:
                        for enclosure in entry.enclosures:
                            if enclosure.get('type', '').startswith('image/'):
                                image = enclosure.get('href') or enclosure.get('url')
                                break
                    
                    # Try links with rel="enclosure" or type="image/*"
                    if not image and hasattr(entry, 'links'):
                        for link in entry.links:
                            link_type = link.get('type', '')
                            link_rel = link.get('rel', '')
                            if 'image' in link_type or link_rel == 'enclosure':
                                image = link.get('href')
                                break
                    
                    # Try common RSS image tags
                    if not image:
                        # Check for image in description/content (extract first img src)
                        content = entry.get('description', '') or entry.get('summary', '') or entry.get('content', [{}])[0].get('value', '') if hasattr(entry, 'content') else ''
                        if content and '<img' in str(content):
                            img_match = re.search(r'<img[^>]+src=["\']([^"\']+)["\']', str(content))
                            if img_match:
                                image = img_match.group(1)
                
                # Get description
                if description_path:
                    description = get_nested_value(entry, description_path)
                else:
                    description = entry.get('summary', entry.get('description', 'No description'))
                
                if not description:
                    description = entry.get('summary', entry.get('description', 'No description'))
                
                # Clean HTML from description
                if description:
                    clean = re.compile('<.*?>')
                    description = re.sub(clean, '', str(description))
                    description = ' '.join(description.split())
                    if len(description) > 300:
                        description = description[:297] + "..."
                
                # Check if article is blacklisted
                if is_blacklisted(title, description, blacklist):
                    continue
                
                # Detect if this is a video link
                link = entry.get('link', '#')
                is_video = '/video/' in link.lower()
                
                proxied_image = None
                if image:
                    try:
                        proxied_image = f"/image-proxy?url={quote_plus(image)}"
                    except Exception:
                        proxied_image = None

                items.append({
                    'title': title,
                    'date': date,
                    'image': image,
                    'image_proxied': proxied_image,
                    'description': description,
                    'link': link,
                    'feed_name': name,
                    'is_video': is_video
                })
                
        except Exception as e:
            continue
    
    # Sort by date (newest first) - normalize timezone-aware dates for comparison
    def sort_key(item):
        date = item['date']
        if date is None:
            return datetime.min.replace(tzinfo=None)
        # Remove timezone info for consistent comparison
        if date.tzinfo is not None:
            return date.replace(tzinfo=None)
        return date
    
    items.sort(key=sort_key, reverse=True)
    return items


def format_date(date_obj):
    """Format date for display"""
    if not date_obj:
        return "Unknown date"
    
    # Make timezone-naive for comparison
    now = datetime.now()
    if date_obj.tzinfo is not None:
        date_obj = date_obj.replace(tzinfo=None)
    
    diff = now - date_obj
    
    if diff.days == 0:
        if diff.seconds < 3600:
            minutes = diff.seconds // 60
            return f"{minutes} minute{'s' if minutes != 1 else ''} ago"
        else:
            hours = diff.seconds // 3600
            return f"{hours} hour{'s' if hours != 1 else ''} ago"
    elif diff.days == 1:
        return "Yesterday"
    elif diff.days < 7:
        return f"{diff.days} days ago"
    else:
        return date_obj.strftime("%d. %B %Y")


@app.route('/')
def index():
    """Main page displaying RSS articles"""
    items = get_feed_items()
    
    # Format dates for display
    for item in items:
        if item['date']:
            item['pub_date_formatted'] = format_date(item['date'])
        else:
            item['pub_date_formatted'] = 'Unknown date'
    
    # Create feed_data structure for template compatibility
    feed_data = {
        'articles': items,
        'total_articles': len(items)
    }
    
    face_detection_enabled = get_setting_bool('face_detection_enabled', True)
    return render_template('index.html', feed_data=feed_data, face_detection_enabled=face_detection_enabled)


@app.route('/manage', methods=['GET', 'POST'])
def manage():
    """Manage RSS feeds page"""
    if request.method == 'POST':
        name = request.form.get('name')
        url = request.form.get('url')
        title_path = request.form.get('title_path') or None
        date_path = request.form.get('date_path') or None
        image_path = request.form.get('image_path') or None
        description_path = request.form.get('description_path') or None
        
        conn = sqlite3.connect('rss.db')
        c = conn.cursor()
        c.execute('''INSERT INTO feeds 
                    (name, url, title_path, date_path, image_path, description_path)
                    VALUES (?, ?, ?, ?, ?, ?)''',
                 (name, url, title_path, date_path, image_path, description_path))
        conn.commit()
        conn.close()
    
    conn = sqlite3.connect('rss.db')
    c = conn.cursor()
    c.execute('SELECT * FROM feeds')
    feeds = c.fetchall()
    c.execute('SELECT * FROM blacklist ORDER BY word')
    blacklist_words = c.fetchall()
    c.execute('SELECT * FROM category_blacklist ORDER BY category')
    category_blacklist = c.fetchall()
    conn.close()
    
    face_detection_enabled = get_setting_bool('face_detection_enabled', True)
    return render_template('manage.html', feeds=feeds, blacklist_words=blacklist_words, category_blacklist=category_blacklist, face_detection_enabled=face_detection_enabled)


@app.route('/settings/face-detection', methods=['POST'])
def update_face_detection_setting():
    """Enable or disable face detection globally"""
    enabled = request.form.get('enabled') == 'on'
    set_setting_bool('face_detection_enabled', enabled)
    return ('', 204)


@app.route('/blacklist/add', methods=['POST'])
def add_blacklist():
    """Add word to blacklist"""
    word = request.form.get('word', '').strip().lower()
    if word:
        conn = sqlite3.connect('rss.db')
        c = conn.cursor()
        try:
            c.execute('INSERT INTO blacklist (word) VALUES (?)', (word,))
            conn.commit()
        except sqlite3.IntegrityError:
            pass  # Word already exists
        conn.close()
    return '', 204


@app.route('/blacklist/delete/<int:word_id>')
def delete_blacklist(word_id):
    """Delete word from blacklist"""
    conn = sqlite3.connect('rss.db')
    c = conn.cursor()
    c.execute('DELETE FROM blacklist WHERE id = ?', (word_id,))
    conn.commit()
    conn.close()
    return '', 204


@app.route('/category-blacklist/add', methods=['POST'])
def add_category_blacklist():
    """Add category to blacklist"""
    category = request.form.get('category', '').strip().lower()
    if category:
        conn = sqlite3.connect('rss.db')
        c = conn.cursor()
        try:
            c.execute('INSERT INTO category_blacklist (category) VALUES (?)', (category,))
            conn.commit()
        except sqlite3.IntegrityError:
            pass  # Category already exists
        conn.close()
    return '', 204


@app.route('/category-blacklist/delete/<int:category_id>')
def delete_category_blacklist(category_id):
    """Delete category from blacklist"""
    conn = sqlite3.connect('rss.db')
    c = conn.cursor()
    c.execute('DELETE FROM category_blacklist WHERE id = ?', (category_id,))
    conn.commit()
    conn.close()
    return '', 204


@app.route('/toggle/<int:feed_id>')
def toggle_feed(feed_id):
    """Toggle feed active status"""
    conn = sqlite3.connect('rss.db')
    c = conn.cursor()
    c.execute('UPDATE feeds SET active = 1 - active WHERE id = ?', (feed_id,))
    conn.commit()
    conn.close()
    return '', 204


@app.route('/delete/<int:feed_id>')
def delete_feed(feed_id):
    """Delete a feed"""
    conn = sqlite3.connect('rss.db')
    c = conn.cursor()
    c.execute('DELETE FROM feeds WHERE id = ?', (feed_id,))
    conn.commit()
    conn.close()
    return '', 204


if __name__ == '__main__':
    init_db()
    app.run(debug=True, host='0.0.0.0', port=5000)
