# RSS Wallboard

A simple Flask web app that fetches RSS feeds, filters them, and presents the latest articles as a fullscreen, auto-advancing wallboard/slideshow. It supports optional on-device face detection (to improve image framing) using the browser FaceDetector API and a local copy of face-api.js as a fallback.

## What it does

- Fetches items from multiple RSS feeds and sorts by newest first
- Lets you add/remove feeds and manage blacklist terms/categories via a built-in UI
- Detects faces in article images to choose nicer pan/zoom focal points (optional)
- Uses a tiny same-origin image proxy to enable face detection on remote images
- Stores configuration in a local SQLite database (`rss.db`)

## Prerequisites

- Linux/macOS/Windows with Python 3.10+ installed
- pip available for your Python

## Quick start (fish shell)

1) Create and activate a virtual environment

```fish
python3 -m venv .venv
source .venv/bin/activate.fish
```

2) Upgrade pip and install dependencies

```fish
python -m pip install --upgrade pip
pip install -r requirements.txt
```

3) Run the app

```fish
python main.py
```

4) Open in your browser

- Wallboard: http://localhost:5000/
- Manage feeds/blacklists and face detection: http://localhost:5000/manage

The SQLite database (`rss.db`) is created automatically on first run.

## Adding feeds

Go to the Manage page and use the form to add feeds. You can optionally provide dot-paths to pull specific fields when a feed uses non-standard structures:

- Title path: e.g., `title`
- Date path: e.g., `published` or `updated`
- Image path: e.g., `media_content[0].url` or `media_thumbnail[0].url`
- Description path: e.g., `summary`

If paths are omitted, the app will try common fields and perform best-effort fallbacks.

You can also:

- Toggle a feed on/off
- Add/remove word blacklists (title/description match)
- Add/remove category blacklists
- Enable/disable face detection globally

## Face detection assets

Face detection is enabled by default. The browser will try the built-in FaceDetector API first. If unavailable, the app will load a local copy of face-api.js and the tiny face detector weights from:

```
static/vendor/face-api/
├─ face-api.min.js
└─ weights/
	├─ tiny_face_detector_model-weights_manifest.json
	└─ tiny_face_detector_model-shard1
```

These files are already included in this repository. For details, updates, or replacement, see the bundled face-api README:

- Face API README: [static/vendor/face-api/README.md](static/vendor/face-api/README.md)
 - Upstream project: face-api.js by justadudewhohacks — https://github.com/justadudewhohacks/face-api.js

If those files are missing, the UI will show an overlay indicating that face detection files aren’t present.

## Notes on the image proxy

The app exposes `/image-proxy?url=...` to fetch remote images server-side and serve them as same-origin, which is required by some face detection APIs. The proxy:

- Only allows http/https URLs
- Times out quickly and limits response size
- Serves only `image/*` content types

If you deploy this on a public network, consider restricting access to the proxy via a reverse proxy or firewall rules.

## Running on another host/port

By default the app runs with `debug=True` on `0.0.0.0:5000`. To change the port, edit the bottom of `main.py` or run behind a production WSGI server or reverse proxy as you prefer.

## Troubleshooting

- pip install errors: ensure you’re inside the virtual environment and using the fixed `requirements.txt` included here.
- Images don’t detect faces: ensure the image loads from the same origin. The app attempts to use the image proxy automatically for remote images.
- Face detection overlay says files missing: verify the files are present under `static/vendor/face-api/` (see link above).
- Empty database: A brand-new or empty `rss.db` is supported. The app now initializes tables automatically and shows a friendly empty state until you add feeds on the Manage page.

## Development tips

- Deactivate the venv when done: `deactivate`
- Remove the local DB to start fresh: delete `rss.db` while the app is stopped

## License

This project is for personal/educational use. Upstream libraries retain their respective licenses.