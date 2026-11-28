// js/downloads.js — Pure In-App Offline Vault Caching + Reactive Progress Tracker
import {
    RATE_LIMIT_ERROR_MESSAGE,
    getTrackArtists,
    getTrackTitle,
} from './utils.js';
import { DashDownloader } from './dash-downloader.js';
import { apiUrl } from './platform.js';
import { db } from './db.js';

const CATALOG_KEY = 'tunes-downloaded-catalog';
const ongoingDownloads = new Set();
const activeJobs = new Map(); // jobId -> job object
const downloadListeners = new Set();

function _getCatalog() {
    try {
        return JSON.parse(localStorage.getItem(CATALOG_KEY) || '[]');
    } catch {
        return [];
    }
}

function _saveCatalog(catalog) {
    try {
        localStorage.setItem(CATALOG_KEY, JSON.stringify(catalog));
    } catch {
        /* quota */
    }
}

/**
 * Record a successfully cached track in the local Offline Vault catalog.
 */
export function catalogDownloadedTrack(track, collectionInfo = null) {
    if (!track || !track.id) return;
    const catalog = _getCatalog();
    const existingIdx = catalog.findIndex((t) => String(t.id) === String(track.id));

    const entry = {
        id: track.id,
        title: track.title || '',
        artist: track.artist?.name || track.artists?.[0]?.name || '',
        artistId: track.artist?.id || track.artists?.[0]?.id || null,
        artistPicture: track.artist?.picture || track.artists?.[0]?.picture || null,
        album: track.album?.title || '',
        albumId: track.album?.id || null,
        cover: track.album?.cover || track.cover || null,
        duration: track.duration || 0,
        trackNumber: track.trackNumber || null,
        discNumber: track.discNumber || null,
        downloadedAt: existingIdx >= 0 ? (catalog[existingIdx].downloadedAt || Date.now()) : Date.now(),
    };

    if (collectionInfo) {
        if (collectionInfo.playlistId) entry.playlistId = collectionInfo.playlistId;
        if (collectionInfo.playlistName) entry.playlistName = collectionInfo.playlistName;
        if (collectionInfo.playlistCover) entry.playlistCover = collectionInfo.playlistCover;
    }

    if (existingIdx >= 0) {
        catalog[existingIdx] = { ...catalog[existingIdx], ...entry };
    } else {
        catalog.push(entry);
    }
    _saveCatalog(catalog);
}

/** Return the full downloaded catalog array. */
export function getDownloadedCatalog() {
    return _getCatalog();
}

/** Remove a single track from the catalog by trackId. */
export function removeFromDownloadedCatalog(trackId) {
    const catalog = _getCatalog();
    _saveCatalog(catalog.filter((t) => String(t.id) !== String(trackId)));
}

/**
 * Remove all tracks belonging to an album from the catalog.
 */
export function removeAlbumFromDownloadedCatalog(albumId) {
    const catalog = _getCatalog();
    const removed = catalog.filter((t) => String(t.albumId) === String(albumId));
    _saveCatalog(catalog.filter((t) => String(t.albumId) !== String(albumId)));
    return removed;
}

export function removePlaylistFromDownloadedCatalog(playlistId) {
    const catalog = _getCatalog();
    const removed = catalog.filter((t) => String(t.playlistId) === String(playlistId));
    _saveCatalog(catalog.filter((t) => String(t.playlistId) !== String(playlistId)));
    return removed;
}

/* ── Reactive Download Progress & Library Indicator ──────────────────────── */

function _snapshotJobs() {
    return Array.from(activeJobs.values()).map((j) => ({
        id: j.id,
        kind: j.kind,
        title: j.title,
        subtitle: j.subtitle,
        cover: j.cover,
        status: j.status,
        current: j.current,
        total: j.total,
        currentTrackTitle: j.currentTrackTitle,
        receivedBytes: j.receivedBytes,
        totalBytes: j.totalBytes,
        percent: j.percent,
        error: j.error,
        startedAt: j.startedAt,
    }));
}

function _syncLibraryIndicators(jobs) {
    if (typeof document === 'undefined') return;

    // Ensure no legacy floating bubble ever lingers
    const legacyNotif = document.getElementById('download-notifications');
    if (legacyNotif) legacyNotif.remove();

    const downloadingJobs = jobs.filter((j) => j.status === 'downloading');
    const hasActive = downloadingJobs.length > 0;

    document.body.classList.toggle('has-active-downloads', hasActive);

    document.querySelectorAll('[data-tab="library"]').forEach((tabEl) => {
        tabEl.classList.toggle('has-active-downloads', hasActive);
        if (hasActive) {
            tabEl.setAttribute('data-dl-count', String(downloadingJobs.length));
        } else {
            tabEl.removeAttribute('data-dl-count');
        }
    });

    const libRow = document.getElementById('lib-downloads-row');
    if (libRow) {
        libRow.classList.toggle('is-downloading', hasActive);
        const subEl = libRow.querySelector('.boxy-track-artist');
        if (subEl) {
            if (hasActive) {
                const top = downloadingJobs[0];
                const pctText = Number.isFinite(top.percent) ? `${top.percent}%` : '...';
                const label = top.total > 1
                    ? `Downloading ${top.current}/${top.total} (${pctText})`
                    : `Downloading • ${pctText}`;
                subEl.textContent = label;
            } else {
                const count = _getCatalog().length;
                subEl.textContent = `Playlist • ${count} track${count === 1 ? '' : 's'}`;
            }
        }
    }
}

let _notifyTimer = null;
function _emitDownloadsUpdate(immediate = false) {
    const dispatch = () => {
        _notifyTimer = null;
        const snapshot = _snapshotJobs();
        _syncLibraryIndicators(snapshot);
        for (const cb of downloadListeners) {
            try {
                cb(snapshot);
            } catch (e) {
                console.warn('[Downloads] listener error:', e);
            }
        }
    };

    if (immediate) {
        if (_notifyTimer) {
            clearTimeout(_notifyTimer);
            _notifyTimer = null;
        }
        dispatch();
        return;
    }

    if (!_notifyTimer) {
        _notifyTimer = setTimeout(dispatch, 80);
    }
}

export function getActiveDownloads() {
    return _snapshotJobs();
}

export function subscribeDownloads(listener) {
    if (typeof listener !== 'function') return () => {};
    downloadListeners.add(listener);
    listener(_snapshotJobs());
    return () => {
        downloadListeners.delete(listener);
    };
}

export function cancelDownloadJob(jobId) {
    const job = activeJobs.get(String(jobId));
    if (!job) return;
    try {
        job.abortController?.abort();
    } catch {
        /* ignore */
    }
    activeJobs.delete(String(jobId));
    _emitDownloadsUpdate(true);
}

export function dismissCompletedDownloadJob(jobId) {
    const job = activeJobs.get(String(jobId));
    if (!job || job.status === 'downloading') return;
    activeJobs.delete(String(jobId));
    _emitDownloadsUpdate(true);
}

/* ── Toast Helper (for errors / confirmations, NOT download bubbles) ─────── */

export function showNotification(message) {
    if (typeof document === 'undefined') return;
    let container = document.getElementById('toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toast-container';
        const host = document.querySelector('.app-container') || document.body;
        container.style.cssText =
            'position:absolute;bottom:84px;left:50%;transform:translateX(-50%);z-index:9999;display:flex;flex-direction:column;align-items:center;gap:6px;pointer-events:none;width:calc(100% - 32px);max-width:400px;';
        host.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.className = 'toast-notification';
    toast.textContent = message;
    toast.style.cssText =
        'background:#151715;color:#dcdcc5;padding:9px 16px;border-radius:0;font-size:0.78rem;font-weight:600;font-family:"Clash Grotesk",-apple-system,sans-serif;border:1px solid rgba(0,229,255,0.45);box-shadow:0 8px 24px rgba(0,0,0,0.65);opacity:0;transform:translateY(8px);transition:opacity 0.18s,transform 0.18s;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis;letter-spacing:-0.01em;';
    container.appendChild(toast);
    requestAnimationFrame(() => {
        toast.style.opacity = '1';
        toast.style.transform = 'translateY(0)';
    });
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(8px)';
        setTimeout(() => toast.remove(), 250);
    }, 2200);
}

/* ── Legacy task exports mapped into in-app reactive jobs ────────────────── */

export function addDownloadTask(trackId, track, _filename, api, abortController) {
    const jobId = `track-${trackId}`;
    const cover = api?.getCoverUrl ? api.getCoverUrl(track?.album?.cover || track?.cover, '160') : '';
    const job = {
        id: jobId,
        kind: 'track',
        title: getTrackTitle(track),
        subtitle: getTrackArtists(track),
        cover,
        status: 'downloading',
        current: 0,
        total: 1,
        currentTrackTitle: getTrackTitle(track),
        receivedBytes: 0,
        totalBytes: 0,
        percent: 0,
        error: null,
        startedAt: Date.now(),
        abortController: abortController || new AbortController(),
    };
    activeJobs.set(jobId, job);
    _emitDownloadsUpdate(true);
    return { abortController: job.abortController };
}

export function updateDownloadProgress(trackId, progress) {
    const job = activeJobs.get(`track-${trackId}`);
    if (!job || job.status !== 'downloading') return;
    if (progress?.stage === 'downloading') {
        job.receivedBytes = progress.receivedBytes || 0;
        job.totalBytes = progress.totalBytes || 0;
        job.percent = job.totalBytes
            ? Math.min(99, Math.round((job.receivedBytes / job.totalBytes) * 100))
            : job.percent;
        _emitDownloadsUpdate(false);
    }
}

export function completeDownloadTask(trackId, success = true, message = null) {
    const jobId = `track-${trackId}`;
    const job = activeJobs.get(jobId);
    if (!job) return;
    if (success) {
        job.status = 'completed';
        job.percent = 100;
        job.current = job.total;
        _emitDownloadsUpdate(true);
        setTimeout(() => {
            if (activeJobs.get(jobId)?.status === 'completed') {
                activeJobs.delete(jobId);
                _emitDownloadsUpdate(true);
            }
        }, 3500);
    } else {
        job.status = 'failed';
        job.error = message || 'Download failed';
        _emitDownloadsUpdate(true);
        setTimeout(() => {
            if (activeJobs.get(jobId)?.status === 'failed') {
                activeJobs.delete(jobId);
                _emitDownloadsUpdate(true);
            }
        }, 6000);
    }
}

/* ── Core In-App Cache Download Pipeline (No File Export) ────────────────── */

async function cacheTrackSideAssets(track, api, lyricsManager) {
    // 1. Offline Lyrics
    if (lyricsManager?.fetchLyrics && track?.id) {
        try {
            await lyricsManager.fetchLyrics(track.id, track, false);
        } catch {
            /* non-blocking */
        }
    }

    // 2. Offline Artwork (direct Tidal CDN first, local/worker proxy fallback)
    try {
        const coverId = track?.album?.cover || track?.cover;
        const artistPicId = track?.artist?.picture || track?.artists?.[0]?.picture;
        const normalizedKey = (prefix, id) => (id ? `${prefix}-${String(id).replace(/\//g, '-')}` : null);

        const fetchAndCache = async (imageId, prefix, size = '320x320') => {
            if (!imageId || String(imageId).startsWith('data:')) return;
            const key = normalizedKey(prefix, imageId);
            const existing = await db.getCachedImage(key);
            if (existing) return;

            const directUrl = String(imageId).startsWith('http')
                ? imageId
                : `https://resources.tidal.com/images/${String(imageId).replace(/-/g, '/')}/${size}.jpg`;

            try {
                const directResp = await fetch(directUrl, { signal: AbortSignal.timeout(5000) });
                if (directResp.ok) {
                    const imgBlob = await directResp.blob();
                    if (imgBlob.size > 200) {
                        await db.cacheImage(key, imgBlob);
                        return;
                    }
                }
            } catch {
                /* fallback below */
            }

            try {
                const proxyResp = await fetch(apiUrl(`/api/image-proxy?url=${encodeURIComponent(directUrl)}`), {
                    signal: AbortSignal.timeout(5000),
                });
                if (proxyResp.ok) {
                    const imgBlob = await proxyResp.blob();
                    if (imgBlob.size > 200) await db.cacheImage(key, imgBlob);
                }
            } catch {
                /* non-blocking */
            }
        };

        await Promise.allSettled([
            fetchAndCache(coverId, 'cover', '640x640'),
            fetchAndCache(artistPicId, 'artist', '320x320'),
        ]);
    } catch {
        /* non-blocking */
    }
}

async function downloadTrackBlob(track, quality = 'HIGH', api, _lyricsManager = null, signal = null, onProgress = null) {
    const requestedQuality = quality || 'HIGH';
    const maxAttempts = 3;
    let lastError = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (signal?.aborted) {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
        }

        if (attempt > 0) {
            await new Promise((r) => setTimeout(r, attempt === 1 ? 800 : 1800));
            if (signal?.aborted) {
                const abortErr = new Error('Aborted');
                abortErr.name = 'AbortError';
                throw abortErr;
            }
        }

        const attemptQuality = attempt > 0 && requestedQuality !== 'LOSSLESS' ? 'LOSSLESS' : requestedQuality;

        try {
            const streamUrl = await api.getStreamUrl(track, attemptQuality, {
                skipCache: attempt > 0,
            });
            if (!streamUrl) {
                throw new Error('Could not resolve stream URL');
            }

            let blob;
            if (streamUrl.startsWith('blob:')) {
                const downloader = new DashDownloader();
                blob = await downloader.downloadDashStream(streamUrl, { signal, onProgress });
            } else {
                const response = await fetch(streamUrl, {
                    cache: attempt > 0 ? 'no-store' : 'force-cache',
                    signal,
                });
                if (!response.ok) {
                    throw new Error(`Stream HTTP ${response.status}`);
                }

                const ct = (response.headers.get('content-type') || '').toLowerCase();
                if (ct.includes('text/html') || ct.includes('application/json')) {
                    throw new Error(`Unexpected response type: ${ct}`);
                }

                const totalBytes = parseInt(response.headers.get('content-length') || '0', 10) || 0;
                if (response.body && onProgress) {
                    const reader = response.body.getReader();
                    const chunks = [];
                    let receivedBytes = 0;
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        if (value) {
                            chunks.push(value);
                            receivedBytes += value.byteLength;
                            onProgress({
                                stage: 'downloading',
                                receivedBytes,
                                totalBytes,
                            });
                        }
                    }
                    blob = new Blob(chunks, { type: ct || 'audio/mp4' });
                } else {
                    blob = await response.blob();
                    if (onProgress) {
                        onProgress({
                            stage: 'downloading',
                            receivedBytes: blob.size,
                            totalBytes: blob.size,
                        });
                    }
                }
            }

            if (!blob || blob.size < 16384) {
                throw new Error('Downloaded audio payload was empty or incomplete');
            }

            return { blob, qualityUsed: attemptQuality };
        } catch (error) {
            if (error?.name === 'AbortError') throw error;
            lastError = error;
            console.warn(
                `[Downloads] Attempt ${attempt + 1}/${maxAttempts} (${attemptQuality}) failed for "${track?.title}":`,
                error?.message || error
            );
        }
    }

    throw lastError || new Error('Download failed');
}

async function cacheSingleTrackInVault(track, quality, api, lyricsManager, signal, onProgress = null, collectionInfo = null) {
    let enrichedTrack = {
        ...track,
        artist: track.artist || (track.artists && track.artists.length > 0 ? track.artists[0] : null),
    };

    if (enrichedTrack.album && (!enrichedTrack.album.title || !enrichedTrack.album.artist) && enrichedTrack.album.id) {
        try {
            const albumData = await api.getAlbum(enrichedTrack.album.id);
            if (albumData?.album) {
                enrichedTrack.album = { ...enrichedTrack.album, ...albumData.album };
            }
        } catch {
            /* ignore metadata enrichment failure */
        }
    }

    // Tier-1 Instant Promotion: if user already streamed this track and it is cached in IndexedDB, pin it immediately (0 network bytes)
    const existingRecord = await db.getCachedAudioRecord(enrichedTrack.id).catch(() => null);
    if (existingRecord?.blob && existingRecord.blob.size > 16384) {
        await db.promoteTrackToPinned(enrichedTrack.id, quality || existingRecord.quality || 'HIGH');
        if (onProgress) {
            onProgress({
                stage: 'downloading',
                receivedBytes: existingRecord.blob.size,
                totalBytes: existingRecord.blob.size,
            });
        }
        catalogDownloadedTrack(enrichedTrack, collectionInfo);
        cacheTrackSideAssets(enrichedTrack, api, lyricsManager);
        return existingRecord.blob;
    }

    // Download audio chunks cleanly into IndexedDB Tier-2 Offline Vault
    const { blob, qualityUsed } = await downloadTrackBlob(
        enrichedTrack,
        quality || 'HIGH',
        api,
        lyricsManager,
        signal,
        onProgress
    );

    await db.cacheTrackBlob(enrichedTrack.id, blob, {
        pinned: true,
        quality: qualityUsed || quality || 'HIGH',
    });

    catalogDownloadedTrack(enrichedTrack, collectionInfo);
    cacheTrackSideAssets(enrichedTrack, api, lyricsManager);
    return blob;
}

/* ── Single Track Download ───────────────────────────────────────────────── */

export async function downloadTrackWithMetadata(track, quality = 'HIGH', api, lyricsManager = null, abortController = null) {
    if (!track) {
        showNotification('No track selected');
        return;
    }

    const downloadKey = `track-${track.id}`;
    if (ongoingDownloads.has(downloadKey)) {
        return;
    }
    ongoingDownloads.add(downloadKey);

    const controller = abortController || new AbortController();
    addDownloadTask(track.id, track, '', api, controller);

    try {
        await cacheSingleTrackInVault(
            track,
            quality || 'HIGH',
            api,
            lyricsManager,
            controller.signal,
            (progress) => updateDownloadProgress(track.id, progress)
        );
        completeDownloadTask(track.id, true);
    } catch (error) {
        if (error?.name === 'AbortError') {
            cancelDownloadJob(downloadKey);
        } else {
            const errorMsg =
                error?.message === RATE_LIMIT_ERROR_MESSAGE
                    ? error.message
                    : (error?.message || 'Download failed. Please try again.');
            completeDownloadTask(track.id, false, errorMsg);
            showNotification(errorMsg);
        }
    } finally {
        ongoingDownloads.delete(downloadKey);
    }
}

/* ── Bulk In-App Downloads (Queue / Album / Playlist / Liked / Discography) */

async function startBulkJob(type, title, totalCount, cover = '') {
    const jobId = `bulk-${type}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const abortController = new AbortController();
    const labelMap = {
        album: 'Album',
        playlist: 'Playlist',
        liked: 'Liked Songs',
        queue: 'Queue',
        discography: 'Discography',
    };
    const job = {
        id: jobId,
        kind: type,
        title: title || labelMap[type] || 'Collection',
        subtitle: labelMap[type] || 'Downloads',
        cover,
        status: 'downloading',
        current: 0,
        total: totalCount,
        currentTrackTitle: 'Preparing...',
        receivedBytes: 0,
        totalBytes: 0,
        percent: 0,
        error: null,
        startedAt: Date.now(),
        abortController,
    };
    activeJobs.set(jobId, job);
    _emitDownloadsUpdate(true);
    return job;
}

function finalizeBulkJob(job, success, errorMessage = null) {
    if (!job || !activeJobs.has(job.id)) return;
    if (success) {
        job.status = 'completed';
        job.current = job.total;
        job.percent = 100;
        job.currentTrackTitle = 'Saved to Offline Vault';
        _emitDownloadsUpdate(true);
        setTimeout(() => {
            if (activeJobs.get(job.id)?.status === 'completed') {
                activeJobs.delete(job.id);
                _emitDownloadsUpdate(true);
            }
        }, 4000);
    } else {
        job.status = 'failed';
        job.error = errorMessage || 'Download failed';
        _emitDownloadsUpdate(true);
        setTimeout(() => {
            if (activeJobs.get(job.id)?.status === 'failed') {
                activeJobs.delete(job.id);
                _emitDownloadsUpdate(true);
            }
        }, 6000);
    }
}

async function runBulkCache(job, tracks, api, quality, lyricsManager, collectionInfo = null) {
    const signal = job.abortController.signal;
    const total = tracks.length;
    job.total = total;

    let succeeded = 0;
    for (let i = 0; i < total; i++) {
        if (signal.aborted) {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
        }
        const track = tracks[i];
        const trackTitle = getTrackTitle(track);
        job.current = i;
        job.currentTrackTitle = trackTitle;
        job.percent = total > 0 ? Math.round((i / total) * 100) : 0;
        _emitDownloadsUpdate(false);

        try {
            await cacheSingleTrackInVault(
                track,
                quality || 'HIGH',
                api,
                lyricsManager,
                signal,
                (p) => {
                    const trackRatio = p?.totalBytes ? Math.min(1, p.receivedBytes / p.totalBytes) : 0;
                    job.receivedBytes = p?.receivedBytes || 0;
                    job.totalBytes = p?.totalBytes || 0;
                    job.percent = total > 0 ? Math.min(99, Math.round(((i + trackRatio) / total) * 100)) : 0;
                    _emitDownloadsUpdate(false);
                },
                collectionInfo
            );
            succeeded++;
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            console.error(`[Downloads] Failed caching "${trackTitle}":`, err);
        }
    }
    return succeeded;
}

export async function downloadTracks(tracks, api, quality = 'HIGH', lyricsManager = null) {
    if (!Array.isArray(tracks) || tracks.length === 0) return;
    const firstCover = tracks.find((t) => t.album?.cover || t.cover);
    const cover = firstCover && api?.getCoverUrl ? api.getCoverUrl(firstCover.album?.cover || firstCover.cover, '160') : '';
    const job = await startBulkJob('queue', 'Queue', tracks.length, cover);
    try {
        const okCount = await runBulkCache(job, tracks, api, quality, lyricsManager, null);
        finalizeBulkJob(job, okCount > 0, okCount === 0 ? 'Failed to download tracks' : null);
    } catch (err) {
        if (err?.name === 'AbortError') cancelDownloadJob(job.id);
        else finalizeBulkJob(job, false, err?.message);
    }
}

export async function downloadAlbumAsZip(album, tracks, api, quality = 'HIGH', lyricsManager = null) {
    if (!Array.isArray(tracks) || tracks.length === 0) return;
    const coverId = album?.cover || album?.album?.cover || album?.coverId || tracks.find((t) => t.album?.cover)?.album?.cover;
    const cover = coverId && api?.getCoverUrl ? api.getCoverUrl(coverId, '160') : '';
    const job = await startBulkJob('album', album?.title || 'Album', tracks.length, cover);
    try {
        const okCount = await runBulkCache(job, tracks, api, quality, lyricsManager, null);
        finalizeBulkJob(job, okCount > 0, okCount === 0 ? 'Album download failed' : null);
    } catch (err) {
        if (err?.name === 'AbortError') cancelDownloadJob(job.id);
        else finalizeBulkJob(job, false, err?.message);
    }
}

export async function downloadPlaylistAsZip(playlist, tracks, api, quality = 'HIGH', lyricsManager = null) {
    if (!Array.isArray(tracks) || tracks.length === 0) return;
    const coverFallback = tracks.find((t) => t.album?.cover)?.album?.cover || null;
    const coverId = playlist?.squareImage || playlist?.image || playlist?.cover || coverFallback;
    const cover = coverId && api?.getCoverUrl ? api.getCoverUrl(coverId, '160') : '';
    const collectionInfo = playlist
        ? {
              playlistId: playlist.uuid || playlist.id || null,
              playlistName: playlist.title || playlist.name || 'Playlist',
              playlistCover: coverId,
          }
        : null;

    const job = await startBulkJob('playlist', playlist?.title || playlist?.name || 'Playlist', tracks.length, cover);
    try {
        const okCount = await runBulkCache(job, tracks, api, quality, lyricsManager, collectionInfo);
        finalizeBulkJob(job, okCount > 0, okCount === 0 ? 'Playlist download failed' : null);
    } catch (err) {
        if (err?.name === 'AbortError') cancelDownloadJob(job.id);
        else finalizeBulkJob(job, false, err?.message);
    }
}

export async function downloadDiscography(artist, selectedReleases, api, quality = 'HIGH', lyricsManager = null) {
    if (!Array.isArray(selectedReleases) || selectedReleases.length === 0) return;
    const cover = artist?.picture && api?.getArtistPictureUrl ? api.getArtistPictureUrl(artist.picture, '160') : '';
    const job = await startBulkJob('discography', artist?.name || 'Discography', selectedReleases.length, cover);
    const signal = job.abortController.signal;

    try {
        const allTracks = [];
        for (const release of selectedReleases) {
            if (signal.aborted) break;
            const { tracks } = await api.getAlbum(release.id);
            if (Array.isArray(tracks)) allTracks.push(...tracks);
        }
        job.total = allTracks.length;
        const okCount = await runBulkCache(job, allTracks, api, quality, lyricsManager, null);
        finalizeBulkJob(job, okCount > 0, okCount === 0 ? 'Discography download failed' : null);
    } catch (err) {
        if (err?.name === 'AbortError') cancelDownloadJob(job.id);
        else finalizeBulkJob(job, false, err?.message);
    }
}

export async function downloadLikedTracks(tracks, api, quality = 'HIGH', lyricsManager = null) {
    if (!Array.isArray(tracks) || tracks.length === 0) return;
    const firstCover = tracks.find((t) => t.album?.cover || t.cover);
    const cover = firstCover && api?.getCoverUrl ? api.getCoverUrl(firstCover.album?.cover || firstCover.cover, '160') : '';
    const job = await startBulkJob('liked', 'Liked Songs', tracks.length, cover);
    try {
        const okCount = await runBulkCache(job, tracks, api, quality, lyricsManager, null);
        finalizeBulkJob(job, okCount > 0, okCount === 0 ? 'Liked Songs download failed' : null);
    } catch (err) {
        if (err?.name === 'AbortError') cancelDownloadJob(job.id);
        else finalizeBulkJob(job, false, err?.message);
    }
}
