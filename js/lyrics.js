// js/lyrics.js — Fullscreen lyrics matching monochrome.st (am-lyrics + live Kawarp background)
import { getTrackTitle, getTrackArtists } from './utils.js';
import { lyricsBackground } from './fullscreen-background.js';
import { db } from './db.js';

let _amLyricsEl = null;
let _rafId = null;
let _audioPlayer = null;
let _syncCleanup = null;
let _isOpen = false;
let _currentTrackId = null;
let _swipeStartX = 0;
let _swipeStartY = 0;
let _componentReady = null;

// Exact shadow tweaks from monochrome.st (apple spring transitions, hidden scrollbar, inactive dimming, active scale)
const MONOCHROME_SHADOW_TWEAKS = `
    .lyrics-header,
    .header-controls {
        display: none !important;
    }

    .lyrics-container {
        scrollbar-width: none !important;
        -ms-overflow-style: none !important;
    }

    .lyrics-container::-webkit-scrollbar {
        width: 0 !important;
        height: 0 !important;
        display: none !important;
        background: transparent !important;
    }

    .lyrics-line {
        transform-origin: left center;
        transition:
            opacity 0.42s ease,
            transform 0.55s cubic-bezier(0.22, 1, 0.36, 1) var(--lyrics-line-delay, 0ms),
            filter 0.48s cubic-bezier(0.22, 1, 0.36, 1) !important;
    }

    .lyrics-line:not(.active):not(.pre-active) {
        opacity: 0.44;
    }

    .lyrics-line-container {
        transition:
            transform 0.72s cubic-bezier(0.22, 1, 0.36, 1),
            background-color 0.3s ease,
            color 0.3s ease !important;
    }

    .lyrics-line.active .lyrics-line-container,
    .lyrics-line.pre-active .lyrics-line-container {
        transition:
            transform 0.56s cubic-bezier(0.22, 1, 0.36, 1),
            background-color 0.22s ease,
            color 0.22s ease !important;
    }

    .lyrics-line.active .lyrics-line-container {
        transform: scale(1.015);
    }
`;

function _getOverlay() {
    return document.getElementById('lyrics-fullscreen-overlay');
}

function _getContentEl() {
    return document.getElementById('lyrics-fs-content');
}

function _waitForComponent() {
    if (_componentReady) return _componentReady;
    _componentReady = Promise.race([
        customElements.whenDefined('am-lyrics'),
        new Promise(r => setTimeout(r, 5000))
    ]).catch(() => {});
    return _componentReady;
}

function _applyMonochromeShadowTweaks(amLyrics) {
    if (!amLyrics) return;
    const injectStyle = () => {
        const root = amLyrics.shadowRoot;
        if (!root) return false;
        let styleEl = root.getElementById('monochrome-fullscreen-lyrics-tweaks');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'monochrome-fullscreen-lyrics-tweaks';
            root.appendChild(styleEl);
        }
        styleEl.textContent = MONOCHROME_SHADOW_TWEAKS;
        return true;
    };
    if (injectStyle()) return;

    let attempts = 0;
    const tryInject = () => {
        if (injectStyle()) return;
        if (++attempts < 24) requestAnimationFrame(tryInject);
    };
    requestAnimationFrame(tryInject);
}

async function _ensureAmLyrics() {
    const content = _getContentEl();
    if (!content) return null;

    await _waitForComponent();

    if (_amLyricsEl && content.contains(_amLyricsEl)) {
        _applyMonochromeShadowTweaks(_amLyricsEl);
        return _amLyricsEl;
    }

    content.innerHTML = '';

    _amLyricsEl = document.createElement('am-lyrics');
    _amLyricsEl.setAttribute('highlight-color', '#fff');
    _amLyricsEl.setAttribute('hover-background-color', 'color-mix(in srgb, var(--primary, #ffffff) 16%, transparent)');
    _amLyricsEl.setAttribute('autoscroll', '');
    _amLyricsEl.setAttribute('interpolate', '');
    _amLyricsEl.style.height = '100%';
    _amLyricsEl.style.width = '100%';

    _amLyricsEl.addEventListener('line-click', (e) => {
        if (_audioPlayer && e.detail?.timestamp != null) {
            _audioPlayer.currentTime = e.detail.timestamp / 1000;
            if (_audioPlayer.paused) _audioPlayer.play();
        }
    });

    content.appendChild(_amLyricsEl);
    _applyMonochromeShadowTweaks(_amLyricsEl);
    return _amLyricsEl;
}

function _freezeAmLyricsAt(timeMs) {
    if (!_amLyricsEl) return;
    if (_amLyricsEl.animationFrameId) {
        cancelAnimationFrame(_amLyricsEl.animationFrameId);
        _amLyricsEl.animationFrameId = undefined;
    }
    _amLyricsEl.interpolate = false;
    _amLyricsEl.currentTime = timeMs;
}

function _resumeAmLyricsAt(timeMs) {
    if (!_amLyricsEl) return;
    _amLyricsEl.interpolate = true;
    _amLyricsEl.currentTime = timeMs;
    _amLyricsEl.startAnimationFromTime?.(timeMs);
}

function _startSyncLoop() {
    _stopSyncLoop();
    if (!_audioPlayer || !_amLyricsEl) return;

    let baseTimeMs = _audioPlayer.currentTime * 1000;
    let lastTimestamp = performance.now();
    let lastObservedAudioMs = baseTimeMs;
    let lastAudioMovedWallMs = lastTimestamp;
    let isBuffering = false;

    const isActivelyPlaying = () =>
        Boolean(
            _audioPlayer &&
            !_audioPlayer.paused &&
            !_audioPlayer.ended &&
            !isBuffering &&
            _audioPlayer.readyState >= 3
        );

    const updateTime = () => {
        if (!_audioPlayer || !_amLyricsEl) return;
        const now = performance.now();
        const audioMs = _audioPlayer.currentTime * 1000;
        if (Math.abs(audioMs - lastObservedAudioMs) > 1) {
            lastObservedAudioMs = audioMs;
            lastAudioMovedWallMs = now;
        }
        baseTimeMs = audioMs;
        lastTimestamp = now;
        if (isActivelyPlaying()) {
            _amLyricsEl.interpolate = true;
            _amLyricsEl.currentTime = audioMs;
        } else {
            _freezeAmLyricsAt(audioMs);
        }
    };

    const tick = () => {
        if (_amLyricsEl && _audioPlayer) {
            const now = performance.now();
            const audioMs = _audioPlayer.currentTime * 1000;

            if (Math.abs(audioMs - lastObservedAudioMs) > 1) {
                lastObservedAudioMs = audioMs;
                lastAudioMovedWallMs = now;
                baseTimeMs = audioMs;
                lastTimestamp = now;
            }

            if (isActivelyPlaying()) {
                // Prevent runaway drift if audio silently stalls without firing 'waiting'
                if (now - lastAudioMovedWallMs > 450) {
                    _freezeAmLyricsAt(audioMs);
                } else {
                    if (!_amLyricsEl.interpolate) _resumeAmLyricsAt(audioMs);
                    _amLyricsEl.currentTime = baseTimeMs + (now - lastTimestamp);
                }
            } else if (_amLyricsEl.interpolate || _amLyricsEl.animationFrameId) {
                _freezeAmLyricsAt(audioMs);
            }
        }
        _refreshFullscreenPlayerUI();
        _rafId = requestAnimationFrame(tick);
    };

    const onPlayOrPlaying = () => {
        if (!_audioPlayer) return;
        isBuffering = false;
        const now = performance.now();
        const audioMs = _audioPlayer.currentTime * 1000;
        lastObservedAudioMs = audioMs;
        lastAudioMovedWallMs = now;
        baseTimeMs = audioMs;
        lastTimestamp = now;
        if (isActivelyPlaying()) {
            _resumeAmLyricsAt(audioMs);
        }
    };

    const onFreeze = () => {
        if (!_audioPlayer) return;
        isBuffering = true;
        _freezeAmLyricsAt(_audioPlayer.currentTime * 1000);
        _refreshFullscreenPlayerUI();
    };

    const onPauseOrEnded = () => {
        if (!_audioPlayer) return;
        _freezeAmLyricsAt(_audioPlayer.currentTime * 1000);
        _refreshFullscreenPlayerUI();
    };

    const onSeeking = () => {
        if (!_audioPlayer) return;
        _freezeAmLyricsAt(_audioPlayer.currentTime * 1000);
    };

    const onSeeked = () => {
        if (!_audioPlayer) return;
        const now = performance.now();
        const audioMs = _audioPlayer.currentTime * 1000;
        lastObservedAudioMs = audioMs;
        lastAudioMovedWallMs = now;
        baseTimeMs = audioMs;
        lastTimestamp = now;
        if (isActivelyPlaying()) _resumeAmLyricsAt(audioMs);
        else _freezeAmLyricsAt(audioMs);
        _refreshFullscreenPlayerUI();
    };

    _audioPlayer.addEventListener('timeupdate', updateTime);
    _audioPlayer.addEventListener('seeking', onSeeking);
    _audioPlayer.addEventListener('seeked', onSeeked);
    _audioPlayer.addEventListener('play', onPlayOrPlaying);
    _audioPlayer.addEventListener('playing', onPlayOrPlaying);
    _audioPlayer.addEventListener('canplay', onPlayOrPlaying);
    _audioPlayer.addEventListener('waiting', onFreeze);
    _audioPlayer.addEventListener('stalled', onFreeze);
    _audioPlayer.addEventListener('pause', onPauseOrEnded);
    _audioPlayer.addEventListener('ended', onPauseOrEnded);

    _syncCleanup = () => {
        _audioPlayer?.removeEventListener('timeupdate', updateTime);
        _audioPlayer?.removeEventListener('seeking', onSeeking);
        _audioPlayer?.removeEventListener('seeked', onSeeked);
        _audioPlayer?.removeEventListener('play', onPlayOrPlaying);
        _audioPlayer?.removeEventListener('playing', onPlayOrPlaying);
        _audioPlayer?.removeEventListener('canplay', onPlayOrPlaying);
        _audioPlayer?.removeEventListener('waiting', onFreeze);
        _audioPlayer?.removeEventListener('stalled', onFreeze);
        _audioPlayer?.removeEventListener('pause', onPauseOrEnded);
        _audioPlayer?.removeEventListener('ended', onPauseOrEnded);
    };

    updateTime();
    _rafId = requestAnimationFrame(tick);
}

function _stopSyncLoop() {
    if (_rafId) {
        cancelAnimationFrame(_rafId);
        _rafId = null;
    }
    if (_syncCleanup) {
        _syncCleanup();
        _syncCleanup = null;
    }
    if (_amLyricsEl && _amLyricsEl.animationFrameId) {
        cancelAnimationFrame(_amLyricsEl.animationFrameId);
        _amLyricsEl.animationFrameId = undefined;
    }
}

function _setBackground(track, api) {
    const overlay = _getOverlay();
    if (!overlay) return;
    const bg = overlay.querySelector('.lyrics-fs-bg');
    const coverId = track.album?.cover || track.cover;
    const coverUrl = coverId && api ? api.getCoverUrl(coverId, '640') : '';

    if (bg) {
        bg.style.backgroundImage = coverUrl ? `url(${coverUrl})` : 'none';
    }
    if (coverUrl) {
        lyricsBackground.start(coverUrl);
    } else {
        lyricsBackground.start();
    }
}

function _setTrackInfo(track) {
    const titleEl = document.getElementById('lyrics-fs-title');
    const artistEl = document.getElementById('lyrics-fs-artist');
    if (titleEl) titleEl.textContent = getTrackTitle(track);
    if (artistEl) artistEl.textContent = getTrackArtists(track);
}

function _setupLyricsControls(audioPlayer) {
    const playBtn = document.getElementById('lyrics-play-pause-btn');
    const prevBtn = document.getElementById('lyrics-prev-btn');
    const nextBtn = document.getElementById('lyrics-next-btn');
    const progressBar = document.getElementById('lyrics-progress-bar');

    if (playBtn) {
        playBtn.onclick = (e) => {
            e.stopPropagation();
            if (!audioPlayer) return;
            if (audioPlayer.paused) audioPlayer.play();
            else audioPlayer.pause();
            _refreshFullscreenPlayerUI();
        };
    }

    if (prevBtn) {
        prevBtn.onclick = (e) => {
            e.stopPropagation();
            const mainPrev = document.getElementById('fs-prev-btn') || document.querySelector('.player-controls .prev-btn');
            if (mainPrev) mainPrev.click();
        };
    }

    if (nextBtn) {
        nextBtn.onclick = (e) => {
            e.stopPropagation();
            const mainNext = document.getElementById('fs-next-btn') || document.querySelector('.player-controls .next-btn');
            if (mainNext) mainNext.click();
        };
    }

    if (progressBar) {
        progressBar.onclick = (e) => {
            e.stopPropagation();
            if (!audioPlayer || !audioPlayer.duration) return;
            const rect = progressBar.getBoundingClientRect();
            const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            audioPlayer.currentTime = pos * audioPlayer.duration;
            _refreshFullscreenPlayerUI();
        };
    }
}

function _refreshFullscreenPlayerUI() {
    const playBtn = document.getElementById('fs-play-pause-btn');
    const lyricsPlayBtn = document.getElementById('lyrics-play-pause-btn');
    const progressFill = document.getElementById('fs-progress-fill');
    const lyricsProgressFill = document.getElementById('lyrics-progress-fill');
    const currentTimeEl = document.getElementById('fs-current-time');
    const lyricsCurrentTimeEl = document.getElementById('lyrics-current-time');
    const remainingTimeEl = document.getElementById('fs-remaining-time');
    const lyricsRemainingTimeEl = document.getElementById('lyrics-remaining-time');

    if (!_audioPlayer) return;

    const isPaused = _audioPlayer.paused;
    const playSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
    const pauseSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';

    if (lyricsPlayBtn) {
        lyricsPlayBtn.innerHTML = isPaused ? playSvg : pauseSvg;
    }

    const dur = _audioPlayer.duration || 0;
    const cur = _audioPlayer.currentTime || 0;
    const pct = dur > 0 ? (cur / dur) * 100 : 0;

    if (progressFill) progressFill.style.width = `${pct}%`;
    if (lyricsProgressFill) lyricsProgressFill.style.width = `${pct}%`;

    const m = Math.floor(cur / 60);
    const s = Math.floor(cur % 60);
    const timeStr = `${m}:${s < 10 ? '0' : ''}${s}`;
    if (currentTimeEl) currentTimeEl.textContent = timeStr;
    if (lyricsCurrentTimeEl) lyricsCurrentTimeEl.textContent = timeStr;

    const rem = Math.max(0, dur - cur);
    const remM = Math.floor(rem / 60);
    const remS = Math.floor(rem % 60);
    const remStr = `-${remM}:${remS < 10 ? '0' : ''}${remS}`;
    if (remainingTimeEl) remainingTimeEl.textContent = remStr;
    if (lyricsRemainingTimeEl) lyricsRemainingTimeEl.textContent = remStr;
}

export async function openLyricsFullscreen(track, audioPlayer, api) {
    if (!track) return;
    const overlay = _getOverlay();
    if (!overlay) return;

    try {
        _audioPlayer = audioPlayer;
        _currentTrackId = track.id;

        _setBackground(track, api);
        _setTrackInfo(track, api);
        _setupLyricsControls(audioPlayer);

        overlay.style.transform = '';
        overlay.style.opacity = '';
        overlay.style.transition = '';
        overlay.style.display = 'flex';
        overlay.classList.add('lyrics-fs-open');
        document.body.classList.add('lyrics-fs-open');
        _isOpen = true;

        if (window.__TUNES_NATIVE__ && window.NativeBridge) {
            window.NativeBridge.call('setRefreshEnabled', { enabled: false }).catch(() => {});
        }

        const lyricsPath = `/track/${track.id}/lyrics`;
        if (window.location.pathname !== lyricsPath) {
            window.history.pushState({ lyricsFullscreen: true, trackId: track.id }, '', lyricsPath);
        }

        const el = await _ensureAmLyrics();
        if (!el || !_isOpen) return;

        const title = getTrackTitle(track);
        const artist = getTrackArtists(track);
        const album = track.album?.title || '';
        const duration = track.duration ? Math.round(track.duration * 1000) : undefined;
        const isrc = (track.isrc || track.mediaMetadata?.isrc || track.audioQuality?.isrc || '').trim();

        el.setAttribute('song-title', title);
        el.setAttribute('song-artist', artist);
        if (album) el.setAttribute('song-album', album);
        else el.removeAttribute('song-album');
        if (duration) el.setAttribute('song-duration', String(duration));
        else el.removeAttribute('song-duration');
        if (isrc) el.setAttribute('isrc', isrc);
        else el.removeAttribute('isrc');
        el.setAttribute('query', `${title} ${artist}`.trim());

        el.currentTime = audioPlayer ? audioPlayer.currentTime * 1000 : 0;

        _startSyncLoop();
    } catch (err) {
        console.error('[Lyrics] Failed to open fullscreen lyrics:', err);
        closeLyricsFullscreen();
    }
}

export function closeLyricsFullscreen() {
    if (!_isOpen) return;
    const overlay = _getOverlay();
    if (!overlay) return;

    _stopSyncLoop();
    lyricsBackground.stop();
    overlay.style.display = 'none';
    overlay.style.transform = '';
    overlay.style.opacity = '';
    overlay.style.transition = '';
    overlay.classList.remove('lyrics-fs-open');
    document.body.classList.remove('lyrics-fs-open');
    _isOpen = false;

    if (_amLyricsEl) {
        _amLyricsEl.setAttribute('duration', '-1');
    }

    if (window.location.pathname.endsWith('/lyrics')) {
        const trackPath = `/track/${_currentTrackId || ''}`;
        window.history.pushState({ fullscreen: true, trackId: _currentTrackId }, '', trackPath);
    }

    requestAnimationFrame(() => _refreshFullscreenPlayerUI());
}

export function isLyricsOpen() {
    return _isOpen;
}

export async function updateLyricsTrack(track, api) {
    if (!_isOpen || !track || !_amLyricsEl) return;
    if (track.id === _currentTrackId) return;
    _currentTrackId = track.id;

    const title = getTrackTitle(track);
    const artist = getTrackArtists(track);
    const album = track.album?.title || '';
    const duration = track.duration ? Math.round(track.duration * 1000) : undefined;
    const isrc = (track.isrc || track.mediaMetadata?.isrc || track.audioQuality?.isrc || '').trim();

    _amLyricsEl.setAttribute('song-title', title);
    _amLyricsEl.setAttribute('song-artist', artist);
    if (album) _amLyricsEl.setAttribute('song-album', album);
    else _amLyricsEl.removeAttribute('song-album');
    if (duration) _amLyricsEl.setAttribute('song-duration', String(duration));
    else _amLyricsEl.removeAttribute('song-duration');
    if (isrc) _amLyricsEl.setAttribute('isrc', isrc);
    else _amLyricsEl.removeAttribute('isrc');
    _amLyricsEl.setAttribute('query', `${title} ${artist}`.trim());

    _amLyricsEl.currentTime = 0;

    _setBackground(track, api);
    _setTrackInfo(track, api);
}

export function initLyricsOverlayGestures() {
    const overlay = _getOverlay();
    if (!overlay) return;

    const closeBtn = document.getElementById('close-lyrics-fullscreen-btn');
    if (closeBtn) {
        closeBtn.onclick = (e) => {
            e.stopPropagation();
            closeLyricsFullscreen();
        };
    }

    const grabber = document.getElementById('close-lyrics-grabber');
    if (grabber) {
        let dragStartY = 0;
        let dragDist = 0;
        let isDragging = false;
        let activePointerId = null;

        grabber.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 && e.pointerType === 'mouse') return;
            e.stopPropagation();
            isDragging = true;
            activePointerId = e.pointerId;
            dragStartY = e.clientY;
            dragDist = 0;
            grabber.setPointerCapture?.(e.pointerId);
            overlay.style.transition = 'none';
        });

        grabber.addEventListener('pointermove', (e) => {
            if (!isDragging || e.pointerId !== activePointerId) return;
            e.stopPropagation();
            dragDist = Math.max(0, e.clientY - dragStartY);
            if (dragDist > 0) {
                const pct = Math.min(dragDist / 320, 1);
                overlay.style.transform = `translateY(${dragDist}px)`;
                overlay.style.opacity = String(1 - pct * 0.45);
            }
        });

        const endGrab = (e) => {
            if (!isDragging || e.pointerId !== activePointerId) return;
            e.stopPropagation();
            isDragging = false;
            activePointerId = null;
            if (dragDist >= 60 || dragDist < 8) {
                closeLyricsFullscreen();
            } else {
                overlay.style.transition = 'transform 0.18s ease-out, opacity 0.18s ease-out';
                overlay.style.transform = '';
                overlay.style.opacity = '';
            }
            dragDist = 0;
        };

        grabber.addEventListener('pointerup', endGrab);
        grabber.addEventListener('pointercancel', endGrab);
    }

    overlay.addEventListener('touchstart', (e) => {
        _swipeStartX = e.touches[0].clientX;
        _swipeStartY = e.touches[0].clientY;
    }, { passive: true });

    overlay.addEventListener('touchend', (e) => {
        const dx = (e.changedTouches[0]?.clientX || 0) - _swipeStartX;
        const dy = (e.changedTouches[0]?.clientY || 0) - _swipeStartY;
        if (dy > 120 && Math.abs(dx) < 80) closeLyricsFullscreen();
        if (dx > 80 && Math.abs(dy) < 80 && _swipeStartX < 40) closeLyricsFullscreen();
    }, { passive: true });
}

export class LyricsManager {
    constructor(api = null) {
        this.api = api;
        this._inflight = new Map();
    }

    async fetchLyrics(trackId, track = null, forceCache = false) {
        const key = String(trackId || track?.id || '');
        if (!key) return null;

        if (!forceCache) {
            try {
                const cached = await db.getCachedLyrics(key);
                if (cached && cached.subtitles && cached.subtitles.trim().length > 0) {
                    return cached;
                }
            } catch {
                // ignore cache read error
            }
        }

        if (this._inflight.has(key)) {
            return this._inflight.get(key);
        }

        const task = (async () => {
            try {
                const title = getTrackTitle(track || {});
                const artist = getTrackArtists(track || {});
                const album = track?.album?.title || '';
                const duration = Number(track?.duration) > 0 ? Math.round(track.duration) : 0;

                if (!title || title === 'Unknown Title') return null;

                let match = null;
                if (artist && artist !== 'Unknown Artist') {
                    const params = new URLSearchParams({
                        track_name: title,
                        artist_name: artist,
                    });
                    if (album) params.set('album_name', album);
                    if (duration > 0) params.set('duration', String(duration));
                    try {
                        const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
                            signal: AbortSignal.timeout(5000),
                        });
                        if (res.ok) match = await res.json();
                    } catch {
                        match = null;
                    }
                }

                if (!match || (!match.syncedLyrics && !match.plainLyrics)) {
                    const q = `${title} ${artist && artist !== 'Unknown Artist' ? artist : ''}`.trim();
                    try {
                        const searchRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
                            signal: AbortSignal.timeout(5000),
                        });
                        if (searchRes.ok) {
                            const list = await searchRes.json();
                            if (Array.isArray(list) && list.length > 0) {
                                match = list.find((item) => item.syncedLyrics) || list.find((item) => item.plainLyrics) || null;
                            }
                        }
                    } catch {
                        match = null;
                    }
                }

                if (!match || (!match.syncedLyrics && !match.plainLyrics)) {
                    return null;
                }

                const subtitles = (match.syncedLyrics || match.plainLyrics || '').trim();
                if (!subtitles) return null;

                const lyricsData = {
                    subtitles,
                    syncedLyrics: match.syncedLyrics || '',
                    plainLyrics: match.plainLyrics || '',
                    lyricsProvider: 'lrclib',
                    instrumental: Boolean(match.instrumental),
                };

                await db.cacheLyrics(key, lyricsData).catch(() => {});
                return lyricsData;
            } finally {
                this._inflight.delete(key);
            }
        })();

        this._inflight.set(key, task);
        return task;
    }

    generateLRCContent(lyricsData, track = null) {
        if (!lyricsData?.subtitles) return '';
        const title = getTrackTitle(track || {});
        const artist = getTrackArtists(track || {});
        const header = title ? `[ti:${title}]\n[ar:${artist}]\n` : '';
        return `${header}${lyricsData.subtitles}\n`;
    }
}
export function openLyricsPanel() {}
export function clearLyricsPanelSync() {}
