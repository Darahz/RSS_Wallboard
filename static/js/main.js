const FACE_DETECTION_ENABLED = document.getElementById('app-settings')?.dataset.faceEnabled === '1';
let currentIndex = 0;
const articles = document.querySelectorAll('.article-slide');
const totalArticles = articles.length;
let isPlaying = true;
let isShuffleMode = false;
let autoScrollTimer = null;
let progressTimer = null;
const scrollDuration = 30000;
let faceDebugEnabled = false;
let stopOverlaySync = null;
const fpsWindow = { start: performance.now(), frames: 0, lastSecondStart: performance.now(), secFrames: 0, currentFps: null };

const CUSTOM_CURSOR_SIZE = 24;
const customCursor = document.createElement('div');
customCursor.id = 'customCursor';
customCursor.style.position = 'fixed';
customCursor.style.left = '0';
customCursor.style.top = '0';
customCursor.style.width = CUSTOM_CURSOR_SIZE + 'px';
customCursor.style.height = CUSTOM_CURSOR_SIZE + 'px';
customCursor.style.marginLeft = -(CUSTOM_CURSOR_SIZE/2) + 'px';
customCursor.style.marginTop = -(CUSTOM_CURSOR_SIZE/2) + 'px';
customCursor.style.border = '2px solid rgba(255,255,255,0.7)';
customCursor.style.borderRadius = '50%';
customCursor.style.pointerEvents = 'none';
customCursor.style.zIndex = '2000';
customCursor.style.opacity = '0';
customCursor.style.transition = 'transform 80ms ease, opacity 200ms ease, border-color 200ms ease';
customCursor.style.boxShadow = '0 0 12px rgba(255,255,255,0.15)';
document.body.appendChild(customCursor);

function moveCustomCursor(x, y) {
    customCursor.style.transform = `translate(${x}px, ${y}px) scale(1)`;
}
function showCustomCursor(show) {
    customCursor.style.opacity = show ? '1' : '0';
}

function rand(min, max) { return Math.random() * (max - min) + min; }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
const supportsFaceDetection = FACE_DETECTION_ENABLED && ('FaceDetector' in window);
let faceDetector = null;
if (supportsFaceDetection) {
    try {
        faceDetector = new FaceDetector({ fastMode: false, maxDetectedFaces: 3 });
    } catch (e) {
        faceDetector = null;
    }
}

let faceApiReady = null;
let isFaceApiReady = false;
function canUseFaceApiOnImage(img) {
    const src = img?.currentSrc || img?.src || '';
    if (!src) return false;
    try {
        const u = new URL(src, location.href);
        return u.origin === location.origin;
    } catch {
        return false;
    }
}
function ensureFaceApi() {
    if (faceApiReady) return faceApiReady;
    faceApiReady = new Promise((resolve, reject) => {
        const LOCAL_JS = '/static/vendor/face-api/face-api.min.js';
        const LOCAL_WEIGHTS = '/static/vendor/face-api/weights/';

        function onReady() {
            faceapi.nets.tinyFaceDetector.loadFromUri(LOCAL_WEIGHTS)
                .then(() => {
                    isFaceApiReady = true;
                    resolve(true);
                })
                .catch(err => {
                    reject(err);
                });
        }

        if (window.faceapi) {
            onReady();
            return;
        }

        const s = document.createElement('script');
        s.src = LOCAL_JS;
        s.async = true;
        s.onload = onReady;
        s.onerror = (e) => reject(e);
        document.head.appendChild(s);
    });
    return faceApiReady;
}

async function detectFacesFaceApi(img, inputSize = 320, scoreThreshold = 0.45) {
    const options = new faceapi.TinyFaceDetectorOptions({ inputSize, scoreThreshold });
    return faceapi.detectAllFaces(img, options);
}

function withTimeout(promise, ms) {
    let t;
    const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); });
    return Promise.race([promise.finally(() => clearTimeout(t)), timeout]);
}

async function tryDetectQuickly(img) {
    if (faceDetector) {
        try {
            const faces = await faceDetector.detect(img);
            if (faces && faces.length > 0) {
                const box = faces[0].boundingBox;
                const w = img.clientWidth || 1;
                const h = img.clientHeight || 1;
                let cx = ((box.x + box.width / 2) / w) * 100;
                let cy = ((box.y + box.height / 2) / h) * 100;
                cx = clamp(cx, 5, 95);
                cy = clamp(cy, 5, 95);
                img.dataset.faceX = cx.toFixed(1);
                img.dataset.faceY = cy.toFixed(1);
                if (faceDebugEnabled) {
                    const slide = img.closest('.article-slide');
                    drawFaceBoxes(slide, [{ x: box.x, y: box.y, width: box.width, height: box.height }]);
                }
                return true;
            }
        } catch {}
    }
    if (isFaceApiReady && window.faceapi && canUseFaceApiOnImage(img)) {
        try {
            let results = await detectFacesFaceApi(img, 320, 0.45);
            if (!results || results.length === 0) {
                results = await detectFacesFaceApi(img, 416, 0.35);
            }
            if (results && results.length > 0) {
                const best = results.reduce((m, r) => (r.box.width * r.box.height > m.box.width * m.box.height ? r : m), results[0]);
                const map = mapNaturalToDisplay(img);
                let cxPx = best.box.x * map.scale - map.offsetX + best.box.width * map.scale / 2;
                let cyPx = best.box.y * map.scale - map.offsetY + best.box.height * map.scale / 2;
                let cx = (cxPx / (img.clientWidth || 1)) * 100;
                let cy = (cyPx / (img.clientHeight || 1)) * 100;
                cx = clamp(cx, 5, 95);
                cy = clamp(cy, 5, 95);
                img.dataset.faceX = cx.toFixed(1);
                img.dataset.faceY = cy.toFixed(1);
                if (faceDebugEnabled) {
                    const slide = img.closest('.article-slide');
                    const map2 = mapNaturalToDisplay(img);
                    const boxes = results.map(r => ({
                        x: r.box.x * map2.scale - map2.offsetX,
                        y: r.box.y * map2.scale - map2.offsetY,
                        width: r.box.width * map2.scale,
                        height: r.box.height * map2.scale
                    }));
                    drawFaceBoxes(slide, boxes);
                }
                return true;
            }
        } catch {}
    }
    return false;
}

async function detectFaceForImage(img) {
    if (!img) return;
    try {
        if (faceDetector) {
            const faces = await faceDetector.detect(img);
            if (faces && faces.length > 0) {
                const box = faces[0].boundingBox;
                const w = img.clientWidth || 1;
                const h = img.clientHeight || 1;
                let cx = ((box.x + box.width / 2) / w) * 100;
                let cy = ((box.y + box.height / 2) / h) * 100;
                cx = clamp(cx, 5, 95);
                cy = clamp(cy, 5, 95);
                img.dataset.faceX = cx.toFixed(1);
                img.dataset.faceY = cy.toFixed(1);
                if (faceDebugEnabled) {
                    const slide = img.closest('.article-slide');
                    drawFaceBoxes(slide, faces.map(f => ({ x: f.boundingBox.x, y: f.boundingBox.y, width: f.boundingBox.width, height: f.boundingBox.height })));
                }
                return true;
            }
        }
    } catch (e) {}
    try {
        if (!canUseFaceApiOnImage(img)) return false;
        await ensureFaceApi();
        if (!window.faceapi) return false;
        let results = await detectFacesFaceApi(img, 416, 0.4);
        if (!results || results.length === 0) {
            results = await detectFacesFaceApi(img, 512, 0.35);
        }
        if (results && results.length > 0) {
            const best = results.reduce((m, r) => (r.box.width * r.box.height > m.box.width * m.box.height ? r : m), results[0]);
            const map = mapNaturalToDisplay(img);
            let cxPx = best.box.x * map.scale - map.offsetX + best.box.width * map.scale / 2;
            let cyPx = best.box.y * map.scale - map.offsetY + best.box.height * map.scale / 2;
            let cx = (cxPx / (img.clientWidth || 1)) * 100;
            let cy = (cyPx / (img.clientHeight || 1)) * 100;
            cx = clamp(cx, 5, 95);
            cy = clamp(cy, 5, 95);
            img.dataset.faceX = cx.toFixed(1);
            img.dataset.faceY = cy.toFixed(1);
            if (faceDebugEnabled) {
                const slide = img.closest('.article-slide');
                const map2 = mapNaturalToDisplay(img);
                const boxes = results.map(r => ({
                    x: r.box.x * map2.scale - map2.offsetX,
                    y: r.box.y * map2.scale - map2.offsetY,
                    width: r.box.width * map2.scale,
                    height: r.box.height * map2.scale
                }));
                drawFaceBoxes(slide, boxes);
            }
            return true;
        }
    } catch (e) {}
    return false;
}

function setRandomZoom(slide) {
    const img = slide.querySelector('.article-bg img');
    if (!img) return;
    const hasFace = !!(img.dataset.faceX && img.dataset.faceY);
    const direction = (!hasFace && FACE_DETECTION_ENABLED) ? 'out' : (Math.random() < 0.5 ? 'in' : 'out');
    const startMin = 1.0, startMax = 1.2;
    const endMin = 1.6, endMax = 2.2;
    let from, to;
    if (direction === 'in') {
        from = rand(startMin, startMax);
        to = rand(Math.max(from + 0.3, 1.4), endMax);
    } else {
        from = rand(endMin, endMax);
        to = rand(startMin, Math.min(from - 0.3, 1.2));
    }
    img.style.setProperty('--scale-from', from.toFixed(3));
    img.style.setProperty('--scale-to', to.toFixed(3));
    img.style.setProperty('--anim-duration', scrollDuration + 'ms');
    if (hasFace) {
        const fx = parseFloat(img.dataset.faceX);
        const fy = parseFloat(img.dataset.faceY);
        const cw = img.clientWidth || 1;
        const ch = img.clientHeight || 1;
        let dx = (0.5 - fx / 100) * cw;
        let dy = (0.5 - fy / 100) * ch;

        const minScale = Math.min(from, to);
        const reqScaleX = 1 + (2 * Math.abs(dx)) / cw;
        const reqScaleY = 1 + (2 * Math.abs(dy)) / ch;
        const requiredMinScale = Math.max(reqScaleX, reqScaleY, 1.0);

        if (requiredMinScale > minScale) {
            if (direction === 'in') {
                from = Math.min(requiredMinScale, to - 0.1);
                if (from < requiredMinScale) {
                    to = Math.max(to, requiredMinScale + 0.1);
                }
            } else {
                const delta = requiredMinScale - minScale;
                from += delta;
                to += delta;
            }
        }

        const lowScale = Math.min(from, to);
        const maxShiftX = (lowScale - 1) * cw / 2;
        const maxShiftY = (lowScale - 1) * ch / 2;
        dx = Math.max(-maxShiftX, Math.min(maxShiftX, dx));
        dy = Math.max(-maxShiftY, Math.min(maxShiftY, dy));

        img.style.setProperty('--scale-from', from.toFixed(3));
        img.style.setProperty('--scale-to', to.toFixed(3));
        img.style.setProperty('--tx', dx.toFixed(1) + 'px');
        img.style.setProperty('--ty', dy.toFixed(1) + 'px');
        img.style.transformOrigin = '50% 50%';
    } else {
        img.style.setProperty('--tx', '0px');
        img.style.setProperty('--ty', '0px');
        const ox = Math.round(rand(20, 80));
        const oy = Math.round(rand(20, 80));
        img.style.transformOrigin = `${ox}% ${oy}%`;
    }
}

function ensureImageLoaded(img, { eager } = { eager: false }) {
    return new Promise((resolve) => {
        if (!img) return resolve(false);
        const ds = img.getAttribute('data-src');
        const srcNow = img.currentSrc || img.src || '';
        const isPlaceholder = !srcNow || srcNow.startsWith('data:');
        const isRealAssigned = ds ? srcNow === ds : !isPlaceholder;
        // Already loaded with a real image (avoid counting 1x1 placeholder as loaded)
        if (!isPlaceholder && isRealAssigned && img.complete && img.naturalWidth > 1) {
            img.dataset.loaded = '1';
            return resolve(true);
        }
        // Force eager load when we're about to show this image (fixes shuffle not loading)
        try {
            img.setAttribute('loading', 'eager');
            if ('fetchPriority' in img) {
                img.fetchPriority = 'high';
            }
        } catch {}
        // Assign src from data-src if not set or currently a placeholder
        if (ds && (isPlaceholder)) {
            img.src = ds;
        }
        // Prefer decode() for a microtask-based completion
        if (img.decode) {
            img.decode().then(() => {
                img.dataset.loaded = '1';
                resolve(true);
            }).catch(() => {
                // Fallback to load event
                img.addEventListener('load', () => { img.dataset.loaded = '1'; resolve(true); }, { once: true });
                img.addEventListener('error', () => resolve(false), { once: true });
            });
        } else {
            img.addEventListener('load', () => { img.dataset.loaded = '1'; resolve(true); }, { once: true });
            img.addEventListener('error', () => resolve(false), { once: true });
        }
    });
}

function preloadSlideImage(slide) {
    const img = slide?.querySelector('.article-bg img');
    if (!img) return;
    const ds = img.getAttribute('data-src');
    if (ds && (img.src.startsWith('data:') || !img.src)) {
        img.src = ds;
    }
}

async function showArticle(index) {
    if(index < 0 || index >= totalArticles) return;
    if (typeof stopOverlaySync === 'function') { try { stopOverlaySync(); } catch {} }
    currentIndex = index;
    articles.forEach(a => a.classList.remove('active'));

    const slide = articles[currentIndex];
    const img = slide.querySelector('.article-bg img');
    clearFaceCanvas(slide);

    const hasCachedFace = img && img.dataset.faceX && img.dataset.faceY;
    let usedFastFace = false;

    if (!FACE_DETECTION_ENABLED) {
        setFaceStatus(slide, 'hidden');
    } else if (!img) {
        setFaceStatus(slide, 'hidden');
    } else if (hasCachedFace) {
        setFaceStatus(slide, 'found');
    } else {
        setFaceStatus(slide, 'searching');
    }

    // Ensure the image is loaded before detection/zoom
    if (img) {
        try { await ensureImageLoaded(img, { eager: true }); } catch {}
    }

    if (FACE_DETECTION_ENABLED && img && !hasCachedFace) {
        try {
            usedFastFace = await withTimeout(tryDetectQuickly(img), 400);
            if (usedFastFace) setFaceStatus(slide, 'found');
        } catch {}
    }

    setRandomZoom(slide);
    slide.classList.add('active');
    startOverlaySync(slide);
    const counterEl = document.getElementById('counter');
    if (counterEl) counterEl.textContent = `${currentIndex + 1} / ${totalArticles}`;
    resetProgress();

    if (FACE_DETECTION_ENABLED && img && !hasCachedFace && !usedFastFace) {
        const localIndex = currentIndex;
        detectFaceForImage(img).then(found => {
            if (currentIndex === localIndex) {
                const fStatus = found ? 'found' : 'not-found';
                setFaceStatus(slide, fStatus);
            }
        });
    }

    // Preload the next slide's image to prevent visible delay
    const nextIdx = (currentIndex + 1) % totalArticles;
    const nextSlide = articles[nextIdx];
    preloadSlideImage(nextSlide);
}

function startOverlaySync(slide) {
    const img = slide?.querySelector('.article-bg img');
    const canvas = slide?.querySelector('.article-bg .face-canvas');
    if (!img || !canvas) {
        stopOverlaySync = null;
        return;
    }
    let rafId = 0;
    const tick = () => {
        if (!slide.classList.contains('active')) return;
        const cs = getComputedStyle(img);
        canvas.style.transformOrigin = cs.transformOrigin;
        canvas.style.transform = cs.transform;
        fpsOnFrame();
        rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    stopOverlaySync = () => { if (rafId) cancelAnimationFrame(rafId); rafId = 0; };
}

function nextArticle() {
    if (isShuffleMode) {
        shuffleArticle();
    } else {
        showArticle((currentIndex + 1) % totalArticles);
        restartTimer();
    }
}

function prevArticle() {
    showArticle(currentIndex === 0 ? totalArticles - 1 : currentIndex - 1);
    restartTimer();
}

function shuffleArticle() {
    let randomIndex;
    do {
        randomIndex = Math.floor(Math.random() * totalArticles);
    } while (randomIndex === currentIndex && totalArticles > 1);
    showArticle(randomIndex);
    restartTimer();
}

function toggleShuffle() {
    isShuffleMode = !isShuffleMode;
    const shuffleBtn = document.getElementById('shuffleBtn');
    if (isShuffleMode) {
        shuffleBtn.style.background = 'rgba(102, 126, 234, 0.6)';
        shuffleBtn.style.transform = 'scale(1.1)';
    } else {
        shuffleBtn.style.background = 'rgba(255,255,255,0.2)';
        shuffleBtn.style.transform = 'scale(1)';
    }
}

function togglePlay() {
    isPlaying = !isPlaying;
    const pauseBtn = document.getElementById('pauseBtn');
    if (pauseBtn) pauseBtn.textContent = isPlaying ? '⏸' : '▶';
    if(isPlaying) {
        startAutoScroll();
    } else {
        stopAutoScroll();
    }
}

function startAutoScroll() {
    stopAutoScroll();
    autoScrollTimer = setTimeout(() => {
        if(isPlaying) nextArticle();
    }, scrollDuration);
    startProgress();
}

function stopAutoScroll() {
    if(autoScrollTimer) clearTimeout(autoScrollTimer);
    if(progressTimer) clearInterval(progressTimer);
}

function restartTimer() {
    if(isPlaying) startAutoScroll();
}

function startProgress() {
    const progressFill = document.getElementById('progressFill');
    if (!progressFill) return;
    progressFill.style.height = '0%';
    let progress = 0;
    const increment = 100 / (scrollDuration / 100);
    progressTimer = setInterval(() => {
        if(!isPlaying) return;
        progress += increment;
        if(progress >= 100) progress = 0;
        progressFill.style.height = progress + '%';
    }, 100);
}

function resetProgress() {
    const progressFill = document.getElementById('progressFill');
    if (progressFill) progressFill.style.height = '0%';
}

function setFaceStatus(slide, state) {
    const el = slide?.querySelector('.article-meta .face-status');
    if (!el) return;
    if (!FACE_DETECTION_ENABLED || state === 'hidden') {
        el.style.display = 'none';
        el.textContent = '';
        return;
    }
    el.style.display = '';
    if (state === 'found') {
        el.textContent = 'Found';
    } else if (state === 'searching') {
        el.textContent = 'Searching for face';
    } else {
        el.textContent = 'No face detected';
    }
}

function mapNaturalToDisplay(img) {
    const cw = img.clientWidth || 1;
    const ch = img.clientHeight || 1;
    const nw = img.naturalWidth || cw;
    const nh = img.naturalHeight || ch;
    const scale = Math.max(cw / nw, ch / nh);
    const scaledW = nw * scale;
    const scaledH = nh * scale;
    const offsetX = (scaledW - cw) / 2;
    const offsetY = (scaledH - ch) / 2;
    return { scale, offsetX, offsetY, cw, ch };
}

function getFaceCanvas(slide) {
    if (!slide) return null;
    const canvas = slide.querySelector('.article-bg .face-canvas');
    return canvas || null;
}

function clearFaceCanvas(slide) {
    const canvas = getFaceCanvas(slide);
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const bg = slide.querySelector('.article-bg');
    if (bg) {
        canvas.width = bg.clientWidth;
        canvas.height = bg.clientHeight;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    canvas.style.display = 'none';
}

function drawFaceBoxes(slide, boxes) {
    if (!faceDebugEnabled) return;
    const canvas = getFaceCanvas(slide);
    if (!canvas) return;
    const bg = slide.querySelector('.article-bg');
    if (!bg) return;
    canvas.width = bg.clientWidth;
    canvas.height = bg.clientHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = 'rgba(255,0,0,0.95)';
    ctx.lineWidth = 2;
    boxes.forEach(b => {
        ctx.strokeRect(b.x, b.y, b.width, b.height);
    });
    canvas.style.display = '';
}

function fpsOnFrame() {
    const now = performance.now();
    fpsWindow.frames++;
    fpsWindow.secFrames++;
    const secElapsed = now - fpsWindow.lastSecondStart;
    if (secElapsed >= 1000) {
        fpsWindow.currentFps = Math.round((fpsWindow.secFrames * 1000) / secElapsed);
        fpsWindow.secFrames = 0;
        fpsWindow.lastSecondStart = now;
    }
    const winElapsed = now - fpsWindow.start;
    if (winElapsed >= 10000) {
        const avg = (fpsWindow.frames * 1000) / winElapsed;
        console.log(`[Perf] FPS avg ${avg.toFixed(1)} | lastSec ${fpsWindow.currentFps ?? 'n/a'}`);
        fpsWindow.start = now;
        fpsWindow.frames = 0;
    }
}

document.addEventListener('keydown', (e) => {
    if(e.key === 'ArrowUp' || e.key === 'w') {
        e.preventDefault();
        prevArticle();
    } else if(e.key === 'ArrowDown' || e.key === 's') {
        e.preventDefault();
        nextArticle();
    } else if(e.key === ' ') {
        e.preventDefault();
        togglePlay();
    }
});

let wheelTimeout;
document.addEventListener('wheel', (e) => {
    e.preventDefault();
    clearTimeout(wheelTimeout);
    wheelTimeout = setTimeout(() => {
        if(e.deltaY > 0) nextArticle();
        else prevArticle();
    }, 50);
}, { passive: false });

let startY = 0;
document.addEventListener('touchstart', (e) => {
    startY = e.touches[0].clientY;
});
document.addEventListener('touchend', (e) => {
    const endY = e.changedTouches[0].clientY;
    const diff = startY - endY;
    if(Math.abs(diff) > 50) {
        if(diff > 0) nextArticle();
        else prevArticle();
    }
});

const pauseBtn = document.getElementById('pauseBtn');
if (pauseBtn) pauseBtn.addEventListener('click', togglePlay);
const prevBtn = document.getElementById('prevBtn');
if (prevBtn) prevBtn.addEventListener('click', () => { prevArticle(); });
const nextBtn = document.getElementById('nextBtn');
if (nextBtn) nextBtn.addEventListener('click', () => { nextArticle(); });
const shuffleBtnEl = document.getElementById('shuffleBtn');
if (shuffleBtnEl) shuffleBtnEl.addEventListener('click', toggleShuffle);

const toggleDebugBtn = document.getElementById('toggleDebugBtn');
if (toggleDebugBtn) {
    toggleDebugBtn.addEventListener('click', async () => {
        faceDebugEnabled = !faceDebugEnabled;
        toggleDebugBtn.style.background = faceDebugEnabled ? 'rgba(220, 38, 38, 0.7)' : 'rgba(0,0,0,0.45)';
        toggleDebugBtn.style.borderColor = faceDebugEnabled ? 'rgba(255, 99, 99, 0.9)' : 'rgba(255,255,255,0.25)';

        const slide = articles[currentIndex];
        const img = slide?.querySelector('.article-bg img');
        if (!img) {
            clearFaceCanvas(slide);
            return;
        }
        if (faceDebugEnabled) {
            let drew = false;
            try {
                drew = await tryDetectQuickly(img);
            } catch {}
            if (!drew) await detectFaceForImage(img);
        } else {
            clearFaceCanvas(slide);
        }
    });
}

const topNav = document.querySelector('.top-nav');
let hideNavTimer;

function showTopNav() {
    if (!topNav) return;
    topNav.classList.remove('hidden');
    clearTimeout(hideNavTimer);
    hideNavTimer = setTimeout(() => {
        topNav.classList.add('hidden');
    }, 3000);
}

function checkMousePosition(e) {
    if (e.clientY < 100) {
        showTopNav();
    }
}

document.addEventListener('mousemove', checkMousePosition);
const cursorContainer = document.getElementById('slideshowContainer');
if (cursorContainer) {
    cursorContainer.addEventListener('mousemove', (e) => {
        moveCustomCursor(e.clientX, e.clientY);
        showCustomCursor(true);
    });
    cursorContainer.addEventListener('mouseleave', () => {
        showCustomCursor(false);
    });
    cursorContainer.addEventListener('mouseenter', (e) => {
        moveCustomCursor(e.clientX, e.clientY);
        showCustomCursor(true);
    });
    cursorContainer.addEventListener('mousedown', () => {
        customCursor.style.transform += ' scale(0.85)';
        customCursor.style.borderColor = 'rgba(255,255,255,0.95)';
    });
    cursorContainer.addEventListener('mouseup', () => {
        customCursor.style.transform = customCursor.style.transform.replace(/scale\([^)]*\)/, 'scale(1)');
        customCursor.style.borderColor = 'rgba(255,255,255,0.7)';
    });
    cursorContainer.addEventListener('touchstart', (e) => {
        if (e.touches && e.touches[0]) {
            moveCustomCursor(e.touches[0].clientX, e.touches[0].clientY);
            showCustomCursor(true);
            customCursor.style.transform += ' scale(0.95)';
        }
    }, { passive: true });
    cursorContainer.addEventListener('touchmove', (e) => {
        if (e.touches && e.touches[0]) {
            moveCustomCursor(e.touches[0].clientX, e.touches[0].clientY);
        }
    }, { passive: true });
    cursorContainer.addEventListener('touchend', () => {
        showCustomCursor(false);
        customCursor.style.transform = customCursor.style.transform.replace(/scale\([^)]*\)/, 'scale(1)');
    });
}

setTimeout(() => {
    if (topNav) topNav.classList.add('hidden');
}, 3000);

(async () => {
    const overlayStart = performance.now();
    const minOverlayMs = 1500;
    if (FACE_DETECTION_ENABLED) {
        try {
            await ensureFaceApi();
        } catch (e) {
            const overlay = document.getElementById('loadingOverlay');
            if (overlay) {
                overlay.innerHTML = '<div><div style="text-align:center;margin-bottom:0.75rem;opacity:0.85;">Face detection files missing locally.</div><div style="text-align:center;opacity:0.7;">Place face-api.min.js and weights under /static/vendor/face-api/</div></div>';
                // Fail open: continue without face-api; reveal the UI
                setTimeout(() => { try { overlay.remove(); } catch {} }, 800);
            }
            // Do not return; continue to reveal the UI
        }

        const elapsed = performance.now() - overlayStart;
        const waitMs = Math.max(0, minOverlayMs - elapsed);
        if (waitMs > 0) {
            await new Promise(r => setTimeout(r, waitMs));
        }

        const overlay = document.getElementById('loadingOverlay');
        if (overlay) overlay.remove();
    }
    const container = document.getElementById('slideshowContainer');
    const nav = document.querySelector('.nav-controls');
    const bar = document.querySelector('.progress-bar');
    const counter = document.getElementById('counter');
    if (container) container.style.display = '';
    if (nav) nav.style.display = '';
    if (bar) bar.style.display = '';
    if (counter) counter.style.display = '';

    if(totalArticles > 0) {
        await showArticle(0);
        startAutoScroll();
    }
})();
