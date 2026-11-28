import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { writeFileSync } from 'fs';
import { resolve } from 'path';

const buildTimestamp = Date.now().toString();

function versionJsonPlugin() {
    return {
        name: 'generate-version-json',
        closeBundle() {
            writeFileSync(
                resolve(__dirname, 'dist', 'version.json'),
                JSON.stringify({ buildTimestamp, updatedAt: new Date().toISOString() })
            );
        },
    };
}

let cachedTidalToken = null;
let cachedTidalTokenExpiry = 0;

async function getTidalBearerToken() {
    if (cachedTidalToken && Date.now() < cachedTidalTokenExpiry) {
        return cachedTidalToken;
    }
    try {
        const res = await fetch('https://auth.tidal.com/v1/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'grant_type=client_credentials&client_id=txNoH4kkV41MfH25&client_secret=' + encodeURIComponent('dQjy0MinCEvxi1O4UmxvxWnDjt4cgHBPw8ll6nYBk98='),
            signal: AbortSignal.timeout(4000),
        });
        if (res.ok) {
            const data = await res.json();
            cachedTidalToken = data.access_token;
            cachedTidalTokenExpiry = Date.now() + ((data.expires_in || 14400) - 300) * 1000;
            return cachedTidalToken;
        }
    } catch (e) {
        console.warn('[Vite Charts] Failed to get Tidal Bearer token:', e.message);
    }
    return null;
}

async function searchTidal(query, type) {
    const token = await getTidalBearerToken();
    if (!token) return null;
    try {
        const url = `https://api.tidal.com/v1/search?query=${encodeURIComponent(query)}&limit=1&types=${type}&countryCode=US`;
        const res = await fetch(url, {
            headers: { 'Authorization': `Bearer ${token}`, 'User-Agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(3500),
        });
        if (res.ok) return await res.json();
    } catch (_) {}
    return null;
}

const streamBufferCache = new Map();
const streamInflightCache = new Map();
const STREAM_CACHE_MAX_TRACKS = 5;
const STREAM_CACHE_MAX_BYTES = 180 * 1024 * 1024;
let streamCacheTotalBytes = 0;

function evictStreamCacheIfNeeded(incomingSize = 0) {
    while (
        streamBufferCache.size > 0 &&
        (streamBufferCache.size >= STREAM_CACHE_MAX_TRACKS ||
            streamCacheTotalBytes + incomingSize > STREAM_CACHE_MAX_BYTES)
    ) {
        const oldestKey = streamBufferCache.keys().next().value;
        const oldest = streamBufferCache.get(oldestKey);
        if (oldest?.buffer) streamCacheTotalBytes -= oldest.buffer.byteLength;
        streamBufferCache.delete(oldestKey);
    }
}

function parseByteRange(rangeHeader, totalSize) {
    if (!rangeHeader || typeof rangeHeader !== 'string') return null;
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!match) return null;
    let start = match[1] === '' ? null : parseInt(match[1], 10);
    let end = match[2] === '' ? null : parseInt(match[2], 10);
    if (start === null && end === null) return null;
    if (start === null) {
        const suffix = end;
        start = Math.max(0, totalSize - suffix);
        end = totalSize - 1;
    } else {
        if (end === null || end >= totalSize) end = totalSize - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalSize) {
        return { invalid: true, totalSize };
    }
    return { start, end };
}

const WORKER_STREAM_BASE = 'https://tunes-music-app.naolmid-tg.workers.dev/api/stream';

async function fetchClosedWorkerSlice(trackId, start, sliceBytes = 3 * 1024 * 1024, signal) {
    const workerUrl = `${WORKER_STREAM_BASE}?trackId=${encodeURIComponent(trackId)}`;
    const end = start + sliceBytes - 1;
    const res = await fetch(workerUrl, {
        headers: { Range: `bytes=${start}-${end}` },
        signal: signal || AbortSignal.timeout(15000),
    });
    const ct = res.headers.get('content-type') || '';
    const cr = res.headers.get('content-range') || '';
    const crMatch = /bytes\s+(\d+)-(\d+)\/(\d+)/i.exec(cr);
    if ((res.status !== 206 && res.status !== 200) || ct.includes('text/html') || !crMatch) {
        return null;
    }
    return {
        res,
        start: parseInt(crMatch[1], 10),
        end: parseInt(crMatch[2], 10),
        totalSize: parseInt(crMatch[3], 10),
        contentType: ct && !ct.includes('octet-stream') ? ct : 'audio/flac',
    };
}

function warmStreamInBackground(cacheKey, targetUrl, trackId = null) {
    if (streamBufferCache.has(cacheKey)) return streamBufferCache.get(cacheKey);
    if (streamInflightCache.has(cacheKey)) return streamInflightCache.get(cacheKey);

    const state = {
        chunks: [],
        chunkStarts: [],
        receivedBytes: 0,
        totalSize: null,
        contentType: 'audio/flac',
        done: false,
        failed: false,
        listeners: new Set(),
        pushChunk(buf) {
            this.chunkStarts.push(this.receivedBytes);
            this.chunks.push(buf);
            this.receivedBytes += buf.byteLength;
        },
        notify() {
            for (const fn of this.listeners) fn();
        },
        readSlice(start, maxLen = 2 * 1024 * 1024) {
            if (this.fullBuffer) {
                const end = Math.min(this.fullBuffer.byteLength - 1, start + maxLen - 1);
                return this.fullBuffer.subarray(start, end + 1);
            }
            if (start >= this.receivedBytes || this.chunks.length === 0) return null;
            // O(log N) binary search across chunkStarts to avoid O(N^2) Buffer.concat allocations
            let lo = 0;
            let hi = this.chunkStarts.length - 1;
            while (lo < hi) {
                const mid = (lo + hi + 1) >> 1;
                if (this.chunkStarts[mid] <= start) lo = mid;
                else hi = mid - 1;
            }
            const chunk = this.chunks[lo];
            const offsetInChunk = start - this.chunkStarts[lo];
            const sliceEnd = Math.min(chunk.byteLength, offsetInChunk + maxLen);
            return chunk.subarray(offsetInChunk, sliceEnd);
        },
    };

    const finishSuccess = () => {
        if (state.receivedBytes >= 1024) {
            const fullBuf = Buffer.concat(state.chunks);
            state.fullBuffer = fullBuf;
            state.totalSize = fullBuf.byteLength;
            state.chunks = [];
            state.chunkStarts = [];
            evictStreamCacheIfNeeded(fullBuf.byteLength);
            streamBufferCache.set(cacheKey, {
                buffer: fullBuf,
                contentType: state.contentType,
            });
            streamCacheTotalBytes += fullBuf.byteLength;
        } else {
            state.failed = true;
        }
        state.done = true;
        state.notify();
    };

    const isValidAudioResponse = (res) => {
        if (!res || (!res.ok && res.status !== 206)) return false;
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        return !ct.includes('text/html') && !ct.includes('application/json');
    };

    const downloadViaClosedWorkerSlices = async () => {
        if (!trackId) return false;
        let offset = state.receivedBytes;
        while (state.totalSize === null || offset < state.totalSize) {
            const slice = await fetchClosedWorkerSlice(trackId, offset, 3 * 1024 * 1024);
            if (!slice) return false;
            state.totalSize = slice.totalSize;
            state.contentType = slice.contentType;
            state.notify();
            if (!slice.res.body) break;
            const reader = slice.res.body.getReader();
            let sliceRead = 0;
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                const chunkBuf = Buffer.from(value);
                state.pushChunk(chunkBuf);
                sliceRead += chunkBuf.byteLength;
                state.notify();
            }
            if (sliceRead === 0) break;
            offset = state.receivedBytes;
        }
        return state.totalSize !== null && state.receivedBytes >= state.totalSize;
    };

    const fetchWithIdleTimeout = async (url, fetchOpts = {}, connectMs = 15000) => {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(new Error('Connect timeout')), connectMs);
        try {
            const res = await fetch(url, { ...fetchOpts, signal: ac.signal });
            clearTimeout(timer);
            return res;
        } catch (err) {
            clearTimeout(timer);
            throw err;
        }
    };

    const job = (async () => {
        try {
            let upstream = null;
            const backoffMs = [0, 750, 1600, 2600];

            for (let attempt = 0; attempt < backoffMs.length; attempt++) {
                if (backoffMs[attempt] > 0) {
                    await new Promise((r) => setTimeout(r, backoffMs[attempt]));
                }

                try {
                    const candidate = await fetchWithIdleTimeout(targetUrl, {
                        headers: { 'User-Agent': 'Mozilla/5.0' },
                    }, 18000);
                    if (isValidAudioResponse(candidate)) {
                        upstream = candidate;
                        break;
                    }
                } catch {
                    /* retry */
                }

                // Between retries on monochrome 429, try worker closed-slice/open-range only if it returns actual audio
                if (attempt === 1 && trackId) {
                    try {
                        const workerUrl = `${WORKER_STREAM_BASE}?trackId=${encodeURIComponent(trackId)}`;
                        const wCandidate = await fetchWithIdleTimeout(workerUrl, {
                            headers: { Range: 'bytes=0-' },
                        }, 15000);
                        if (isValidAudioResponse(wCandidate)) {
                            upstream = wCandidate;
                            break;
                        }
                    } catch {
                        /* continue retries */
                    }

                    const ok = await downloadViaClosedWorkerSlices();
                    if (ok) {
                        finishSuccess();
                        return;
                    }
                }
            }

            if (!isValidAudioResponse(upstream) || !upstream.body) {
                state.failed = true;
                state.done = true;
                state.notify();
                return;
            }

            const pumpStreamBody = async (resObj) => {
                const reader = resObj.body.getReader();
                while (true) {
                    let idleTimer;
                    const readResult = await Promise.race([
                        reader.read(),
                        new Promise((_, reject) => {
                            idleTimer = setTimeout(() => reject(new Error('Stream chunk stalled')), 25000);
                        }),
                    ]).finally(() => clearTimeout(idleTimer));
                    const { done, value } = readResult;
                    if (done) break;
                    const chunkBuf = Buffer.from(value);
                    state.pushChunk(chunkBuf);
                    state.notify();
                }
            };

            const ct = upstream.headers.get('content-type') || '';
            const cr = upstream.headers.get('content-range') || '';
            const crTotal = /\/(\d+)$/.exec(cr);
            const cl = parseInt((crTotal?.[1]) || upstream.headers.get('content-length') || '0', 10);
            if (Number.isFinite(cl) && cl > 0) state.totalSize = cl;
            state.contentType = ct && !ct.includes('octet-stream') ? ct : 'audio/flac';
            state.notify();

            try {
                await pumpStreamBody(upstream);
            } catch {
                /* resume loop below recovers remaining bytes if partial EOF / drop */
            }

            // Resume remaining bytes seamlessly via HTTP Range if upstream drops mid-file (e.g. >35MB tracks)
            for (let resumePass = 0; resumePass < 4 && state.totalSize && state.receivedBytes < state.totalSize; resumePass++) {
                await new Promise((r) => setTimeout(r, 400 + resumePass * 400));
                try {
                    const resumeHeaders = {
                        'User-Agent': 'Mozilla/5.0',
                        Range: `bytes=${state.receivedBytes}-`,
                    };
                    const rCandidate = await fetchWithIdleTimeout(targetUrl, { headers: resumeHeaders }, 15000);
                    if (isValidAudioResponse(rCandidate) && rCandidate.status === 206 && rCandidate.body) {
                        await pumpStreamBody(rCandidate);
                        continue;
                    }
                } catch {
                    /* try worker closed-slices below */
                }
                if (trackId) {
                    const ok = await downloadViaClosedWorkerSlices();
                    if (ok) break;
                }
            }

            if (state.totalSize && state.receivedBytes < state.totalSize) {
                state.failed = true;
                state.done = true;
                state.notify();
                return;
            }

            finishSuccess();
        } catch (_) {
            state.failed = true;
            state.done = true;
            state.notify();
        } finally {
            streamInflightCache.delete(cacheKey);
        }
    })();

    state.promise = job;
    streamInflightCache.set(cacheKey, state);
    return state;
}

function attachStreamProxy(middlewares) {
    middlewares.use('/api/stream', async (req, res) => {
        if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
            return res.end();
        }

        const reqUrl = new URL(req.url || '/', 'http://localhost');
        const trackId = reqUrl.searchParams.get('trackId');
        const rawUrl = reqUrl.searchParams.get('url');
        const targetUrl = trackId
            ? `https://tracks.monochrome.st/track/${encodeURIComponent(trackId)}`
            : rawUrl;

        if (!targetUrl || !targetUrl.startsWith('http')) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ error: 'Missing trackId or url' }));
        }

        const cacheKey = trackId || targetUrl;
        const rangeHeader = req.headers.range;

        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
        res.setHeader('Accept-Ranges', 'bytes');

        const sendBufferResponse = (buf, mime) => {
            const totalSize = buf.byteLength;
            res.setHeader('Content-Type', mime || 'audio/flac');

            if (rangeHeader) {
                const parsed = parseByteRange(rangeHeader, totalSize);
                if (parsed?.invalid) {
                    res.statusCode = 416;
                    res.setHeader('Content-Range', `bytes */${totalSize}`);
                    return res.end();
                }
                if (parsed) {
                    const chunk = buf.subarray(parsed.start, parsed.end + 1);
                    res.statusCode = 206;
                    res.setHeader('Content-Range', `bytes ${parsed.start}-${parsed.end}/${totalSize}`);
                    res.setHeader('Content-Length', String(chunk.byteLength));
                    if (req.method === 'HEAD') return res.end();
                    return res.end(chunk);
                }
            }

            res.statusCode = 200;
            res.setHeader('Content-Length', String(totalSize));
            if (req.method === 'HEAD') return res.end();
            return res.end(buf);
        };

        // 1. Complete RAM cache hit — instant 0ms byte-exact seeks
        const cached = streamBufferCache.get(cacheKey);
        if (cached?.buffer) {
            return sendBufferResponse(cached.buffer, cached.contentType);
        }

        // 2. Start or join single progressive download (avoids 429 bursts on seeks!)
        const dlState = warmStreamInBackground(cacheKey, targetUrl, trackId);
        const requestedStart = (() => {
            const m = rangeHeader && /^bytes=(\d+)-/i.exec(rangeHeader.trim());
            return m ? parseInt(m[1], 10) : 0;
        })();
        const requestedEnd = (() => {
            const m = rangeHeader && /^bytes=\d+-(\d+)/i.exec(rangeHeader.trim());
            return m ? parseInt(m[1], 10) : null;
        })();

        // Wait until shared single-flight stream has bytes at requestedStart (no duplicate upstream requests!)
        const ac = new AbortController();
        req.on('close', () => ac.abort());

        if (dlState.receivedBytes <= requestedStart && !dlState.done && !dlState.failed) {
            await new Promise((resolve) => {
                const timer = setTimeout(() => {
                    dlState.listeners.delete(check);
                    resolve();
                }, 15000);
                const check = () => {
                    if (ac.signal.aborted || dlState.receivedBytes > requestedStart || dlState.done || dlState.failed) {
                        clearTimeout(timer);
                        dlState.listeners.delete(check);
                        resolve();
                    }
                };
                ac.signal.addEventListener('abort', check, { once: true });
                dlState.listeners.add(check);
            });
        }

        if (ac.signal.aborted) return res.end();

        if (dlState.fullBuffer) {
            return sendBufferResponse(dlState.fullBuffer, dlState.contentType);
        }

        if (dlState.receivedBytes > requestedStart && dlState.totalSize) {
            const totalSize = dlState.totalSize;
            if (requestedStart >= totalSize) {
                res.statusCode = 416;
                res.setHeader('Content-Range', `bytes */${totalSize}`);
                return res.end();
            }
            const endTarget =
                requestedEnd !== null && requestedEnd < totalSize
                    ? requestedEnd
                    : totalSize - 1;
            res.setHeader('Content-Type', dlState.contentType || 'audio/flac');
            if (rangeHeader) {
                res.statusCode = 206;
                res.setHeader('Content-Range', `bytes ${requestedStart}-${endTarget}/${totalSize}`);
                res.setHeader('Content-Length', String(endTarget - requestedStart + 1));
            } else {
                res.statusCode = 200;
                res.setHeader('Content-Length', String(totalSize));
            }
            if (req.method === 'HEAD') return res.end();

            // Stream chunks progressively from the shared download as they arrive
            let cursor = requestedStart;
            const pushAvailable = () => {
                while (!ac.signal.aborted && !res.writableEnded && cursor <= endTarget) {
                    const availableEnd = Math.min(dlState.receivedBytes - 1, endTarget);
                    if (cursor > availableEnd) break;
                    const slice = dlState.readSlice(cursor, availableEnd - cursor + 1);
                    if (!slice || slice.byteLength === 0) break;
                    res.write(slice);
                    cursor += slice.byteLength;
                }
                if (cursor > endTarget || (dlState.done && cursor >= dlState.receivedBytes)) {
                    dlState.listeners.delete(pushAvailable);
                    if (dlState.failed && cursor <= endTarget) {
                        if (!res.destroyed) res.destroy(new Error('Upstream stream incomplete'));
                    } else if (!res.writableEnded) {
                        res.end();
                    }
                }
            };
            dlState.listeners.add(pushAvailable);
            ac.signal.addEventListener('abort', () => dlState.listeners.delete(pushAvailable), { once: true });
            pushAvailable();
            return;
        }

        res.statusCode = 502;
        return res.end(JSON.stringify({ error: 'Stream unavailable for seek range' }));
    });
}

function chartsPlugin() {
    return {
        name: 'charts-proxy-fallback',
        configureServer(server) {
            attachStreamProxy(server.middlewares);
            server.middlewares.use('/api/charts/top-albums', async (req, res) => {
                res.setHeader('Content-Type', 'application/json');
                res.setHeader('Access-Control-Allow-Origin', '*');

                // 1. Try Billboard 200 (2.5s timeout)
                try {
                    const bbRes = await fetch('https://www.billboard.com/charts/billboard-200/', {
                        headers: {
                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                        },
                        signal: AbortSignal.timeout(2500),
                    });
                    if (bbRes.ok) {
                        const html = await bbRes.text();
                        const rows = html.match(/<ul[^>]*class="[^"]*o-chart-results-list-row[^"]*"[^>]*>[\s\S]*?<\/ul>/g) || [];
                        const candidates = [];
                        for (let i = 0; i < Math.min(rows.length, 25); i++) {
                            const row = rows[i];
                            const h3Match = row.match(/<h3[^>]*id="title-of-a-story"[^>]*>([\s\S]*?)<\/h3>/);
                            if (!h3Match) continue;
                            const title = h3Match[1].replace(/<[^>]+>/g, '').replace(/&#039;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').trim();
                            const afterH3 = row.slice(row.indexOf(h3Match[0]) + h3Match[0].length);
                            const artistMatch = afterH3.match(/<span[^>]*class="[^"]*c-label[^"]*"[^>]*>([\s\S]*?)<\/span>/);
                            const artist = artistMatch ? artistMatch[1].replace(/<[^>]+>/g, '').replace(/&#039;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').trim() : '';
                            if (title && artist) {
                                candidates.push({ name: title, artistName: artist });
                            }
                        }

                        // Concurrently resolve Tidal covers & IDs, keeping ONLY matches that exist in our streaming API
                        const resolved = await Promise.all(
                            candidates.map(async (c) => {
                                try {
                                    const tData = await searchTidal(c.name + ' ' + c.artistName, 'ALBUMS');
                                    const album = tData?.albums?.items?.[0];
                                    if (album?.id && album.cover) {
                                        const path = album.cover.replace(/-/g, '/');
                                        return {
                                            name: c.name,
                                            artistName: c.artistName,
                                            albumId: album.id,
                                            artworkUrl: `https://resources.tidal.com/images/${path}/1280x1280.jpg`,
                                        };
                                    }
                                } catch (_) {}
                                return null;
                            })
                        );

                        const validMatches = resolved.filter(Boolean);
                        if (validMatches.length >= 5) {
                            const results = validMatches.slice(0, 10).map((item, idx) => ({
                                ...item,
                                kicker: `#${idx + 1}`,
                            }));
                            return res.end(JSON.stringify({ source: 'billboard', feed: { results } }));
                        }
                    }
                } catch (e) {
                    console.warn('[Vite Charts] Billboard failed, falling back to Apple:', e.message);
                }

                // 2. Fallback to Apple Music Charts
                try {
                    const appleRes = await fetch('https://rss.marketingtools.apple.com/api/v2/us/music/most-played/10/albums.json', {
                        headers: { 'User-Agent': 'Mozilla/5.0' },
                        signal: AbortSignal.timeout(3000),
                    });
                    const d = await appleRes.json();
                    const results = (d.feed?.results || []).map((r, idx) => ({
                        name: r.name,
                        artistName: r.artistName,
                        artworkUrl100: r.artworkUrl100,
                        kicker: `#${idx + 1}`,
                    }));
                    return res.end(JSON.stringify({ source: 'apple', feed: { results } }));
                } catch (e) {
                    res.statusCode = 502;
                    return res.end(JSON.stringify({ error: e.message }));
                }
            });

            server.middlewares.use('/api/charts/top-artists', async (req, res) => {
                res.setHeader('Content-Type', 'application/json');
                res.setHeader('Access-Control-Allow-Origin', '*');

                // 1. Try Billboard Artist 100
                try {
                    const bbRes = await fetch('https://www.billboard.com/charts/artist-100/', {
                        headers: {
                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                        },
                        signal: AbortSignal.timeout(2500),
                    });
                    if (bbRes.ok) {
                        const html = await bbRes.text();
                        const rows = html.match(/<ul[^>]*class="[^"]*o-chart-results-list-row[^"]*"[^>]*>[\s\S]*?<\/ul>/g) || [];
                        const names = [];
                        for (let i = 0; i < Math.min(rows.length, 25); i++) {
                            const row = rows[i];
                            const h3Match = row.match(/<h3[^>]*id="title-of-a-story"[^>]*>([\s\S]*?)<\/h3>/);
                            if (!h3Match) continue;
                            const name = h3Match[1].replace(/<[^>]+>/g, '').replace(/&#039;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').trim();
                            if (name) names.push(name);
                        }

                        // Resolve against Tidal API to get valid artist ID, name & picture
                        const resolved = await Promise.all(
                            names.map(async (name) => {
                                try {
                                    const tData = await searchTidal(name, 'ARTISTS');
                                    const artist = tData?.artists?.items?.[0];
                                    if (artist?.id && artist.picture) {
                                        const path = artist.picture.replace(/-/g, '/');
                                        return {
                                            id: artist.id,
                                            name: artist.name,
                                            picture: artist.picture,
                                            pictureUrl: `https://resources.tidal.com/images/${path}/750x750.jpg`,
                                            popularity: artist.popularity || 0,
                                        };
                                    }
                                } catch (_) {}
                                return null;
                            })
                        );

                        const valid = resolved.filter(Boolean);
                        if (valid.length >= 6) {
                            return res.end(JSON.stringify({ source: 'billboard', artists: valid.slice(0, 15) }));
                        }
                    }
                } catch (e) {
                    console.warn('[Vite Charts] Billboard artists failed, falling back:', e.message);
                }

                // 2. Fallback to curated popular Tidal artists
                try {
                    const fallbackNames = [
                        'The Weeknd', 'Drake', 'Taylor Swift', 'Billie Eilish', 'Bruno Mars',
                        'Kendrick Lamar', 'Ariana Grande', 'Post Malone', 'SZA', 'Travis Scott',
                        'Dua Lipa', 'Morgan Wallen', 'Rihanna', 'Justin Bieber', 'Bad Bunny'
                    ];
                    const fallbackResolved = await Promise.all(
                        fallbackNames.map(async (name) => {
                            try {
                                const tData = await searchTidal(name, 'ARTISTS');
                                const artist = tData?.artists?.items?.[0];
                                if (artist?.id && artist.picture) {
                                    const path = artist.picture.replace(/-/g, '/');
                                    return {
                                        id: artist.id,
                                        name: artist.name,
                                        picture: artist.picture,
                                        pictureUrl: `https://resources.tidal.com/images/${path}/750x750.jpg`,
                                        popularity: artist.popularity || 0,
                                    };
                                }
                            } catch (_) {}
                            return null;
                        })
                    );
                    const valid = fallbackResolved.filter(Boolean);
                    return res.end(JSON.stringify({ source: 'curated', artists: valid }));
                } catch (e) {
                    res.statusCode = 502;
                    return res.end(JSON.stringify({ error: e.message }));
                }
            });

            let topTracksCache = null;
            let topTracksCacheTime = 0;

            server.middlewares.use('/api/charts/top-tracks', async (req, res) => {
                res.setHeader('Content-Type', 'application/json');
                res.setHeader('Access-Control-Allow-Origin', '*');

                const isBypass = req.url && req.url.includes('?t=');
                if (!isBypass && topTracksCache && Date.now() - topTracksCacheTime < 30 * 60 * 1000) {
                    return res.end(topTracksCache);
                }

                // 1. Try Billboard Hot 100
                try {
                    const bbRes = await fetch('https://www.billboard.com/charts/hot-100/', {
                        headers: {
                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                        },
                        signal: AbortSignal.timeout(2500),
                    });
                    if (bbRes.ok) {
                        const html = await bbRes.text();
                        const rows = html.match(/<ul[^>]*class="[^"]*o-chart-results-list-row[^"]*"[^>]*>[\s\S]*?<\/ul>/g) || [];
                        const candidates = [];
                        for (let i = 0; i < Math.min(rows.length, 25); i++) {
                            const row = rows[i];
                            const h3Match = row.match(/<h3[^>]*id="title-of-a-story"[^>]*>([\s\S]*?)<\/h3>/);
                            if (!h3Match) continue;
                            const title = h3Match[1].replace(/<[^>]+>/g, '').replace(/&#039;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').trim();
                            const afterH3 = row.slice(row.indexOf(h3Match[0]) + h3Match[0].length);
                            const artistMatch = afterH3.match(/<span[^>]*class="[^"]*c-label[^"]*"[^>]*>([\s\S]*?)<\/span>/);
                            const artist = artistMatch ? artistMatch[1].replace(/<[^>]+>/g, '').replace(/&#039;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').trim() : '';
                            if (title && artist) candidates.push({ title, artist });
                        }

                        const resolved = await Promise.all(
                            candidates.map(async (c) => {
                                try {
                                    const tData = await searchTidal(c.title + ' ' + c.artist, 'TRACKS');
                                    const item = tData?.tracks?.items?.[0];
                                    if (item?.id && item.allowStreaming) {
                                        return {
                                            id: item.id,
                                            title: item.title || c.title,
                                            duration: item.duration,
                                            explicit: item.explicit,
                                            audioQuality: item.audioQuality,
                                            artist: item.artist || item.artists?.[0] || { name: c.artist },
                                            artists: item.artists || (item.artist ? [item.artist] : [{ name: c.artist }]),
                                            album: item.album,
                                            mixes: item.mixes,
                                            allowStreaming: item.allowStreaming,
                                        };
                                    }
                                } catch (_) {}
                                return null;
                            })
                        );

                        const valid = resolved.filter(Boolean);
                        if (valid.length >= 5) {
                            topTracksCache = JSON.stringify({ source: 'billboard', tracks: valid.slice(0, 15) });
                            topTracksCacheTime = Date.now();
                            return res.end(topTracksCache);
                        }
                    }
                } catch (e) {
                    console.warn('[Vite Charts] Billboard Hot 100 failed, trying Apple Music:', e.message);
                }

                // 2. Try Apple Music Top Songs RSS
                try {
                    const appleRes = await fetch('https://itunes.apple.com/us/rss/topsongs/limit=30/json', {
                        headers: { 'User-Agent': 'Mozilla/5.0' },
                        signal: AbortSignal.timeout(4000),
                    });
                    if (appleRes.ok) {
                        const appleData = await appleRes.json();
                        const entries = (appleData.feed?.entry || []).slice(0, 25);
                        const candidates = [];
                        for (const entry of entries) {
                            const rawTitle = entry['im:name']?.label || '';
                            const rawArtist = entry['im:artist']?.label || '';
                            const cleanTitle = rawTitle.replace(/\s*\(feat\.[^)]+\)/i, '').replace(/\s*-\s*Single$/i, '').trim();
                            const mainArtist = rawArtist.split(/,|&|feat\./i)[0].trim();
                            if (cleanTitle && mainArtist) {
                                candidates.push({ rawTitle, cleanTitle, mainArtist, rawArtist });
                            }
                        }

                        const chunks = [];
                        for (let i = 0; i < Math.min(candidates.length, 16); i += 4) {
                            chunks.push(candidates.slice(i, i + 4));
                        }
                        const resolved = [];
                        for (const chunk of chunks) {
                            const batch = await Promise.all(
                                chunk.map(async (c) => {
                                    try {
                                        const tData = await searchTidal(c.cleanTitle + ' ' + c.mainArtist, 'TRACKS');
                                        const item = tData?.tracks?.items?.[0];
                                        if (item?.id && item.allowStreaming) {
                                            return {
                                                id: item.id,
                                                title: item.title || c.rawTitle,
                                                duration: item.duration,
                                                explicit: item.explicit,
                                                audioQuality: item.audioQuality,
                                                artist: item.artist || item.artists?.[0] || { name: c.rawArtist },
                                                artists: item.artists || (item.artist ? [item.artist] : [{ name: c.rawArtist }]),
                                                album: item.album || { title: c.cleanTitle, cover: null },
                                                mixes: item.mixes,
                                                allowStreaming: item.allowStreaming,
                                            };
                                        }
                                    } catch (_) {}
                                    return null;
                                })
                            );
                            resolved.push(...batch);
                        }

                        const valid = resolved.filter(Boolean);
                        if (valid.length >= 5) {
                            topTracksCache = JSON.stringify({ source: 'apple', tracks: valid.slice(0, 15) });
                            topTracksCacheTime = Date.now();
                            return res.end(topTracksCache);
                        }
                    }
                } catch (e) {
                    console.warn('[Vite Charts] Apple Music top tracks failed, falling back:', e.message);
                }

                // 3. Fallback to curated popular tracks
                try {
                    const fallbackQueries = [
                        'Espresso Sabrina Carpenter',
                        'Birds of a Feather Billie Eilish',
                        'Die With A Smile Bruno Mars',
                        'Not Like Us Kendrick Lamar',
                        'Taste Sabrina Carpenter',
                        'Good Luck, Babe! Chappell Roan',
                        'A Bar Song Shaboozey',
                        'Timeless The Weeknd',
                        'Please Please Please Sabrina Carpenter',
                        'Lose Control Teddy Swims',
                    ];
                    const fallbackResolved = await Promise.all(
                        fallbackQueries.map(async (q) => {
                            try {
                                const tData = await searchTidal(q, 'TRACKS');
                                const item = tData?.tracks?.items?.[0];
                                if (item?.id && item.allowStreaming) {
                                    return {
                                        id: item.id,
                                        title: item.title,
                                        duration: item.duration,
                                        explicit: item.explicit,
                                        audioQuality: item.audioQuality,
                                        artist: item.artist || item.artists?.[0],
                                        artists: item.artists,
                                        album: item.album,
                                        mixes: item.mixes,
                                        allowStreaming: item.allowStreaming,
                                    };
                                }
                            } catch (_) {}
                            return null;
                        })
                    );
                    const valid = fallbackResolved.filter(Boolean);
                    topTracksCache = JSON.stringify({ source: 'curated', tracks: valid });
                    topTracksCacheTime = Date.now();
                    return res.end(topTracksCache);
                } catch (e) {
                    res.statusCode = 502;
                    return res.end(JSON.stringify({ error: e.message }));
                }
            });
        },
        configurePreviewServer(server) {
            attachStreamProxy(server.middlewares);
        },
    };
}

export default defineConfig({
    base: './',
    define: {
        '__BUILD_TIMESTAMP__': JSON.stringify(buildTimestamp),
        '__APP_VERSION__': JSON.stringify('1.1.6'),
    },
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        assetsInlineLimit: 102400,
        sourcemap: false,
        minify: 'esbuild',
        rollupOptions: {
            output: {
                manualChunks(id) {
                    if (id.includes('dashjs')) return 'vendor-dashjs';
                    if (id.includes('@supabase')) return 'vendor-supabase';
                    if (id.includes('html2canvas')) return 'vendor-html2canvas';
                    if (id.includes('gsap')) return 'vendor-gsap';
                    if (id.includes('lenis')) return 'vendor-lenis';
                },
            },
        },
    },
    plugins: [
        chartsPlugin(),
        versionJsonPlugin(),
        {
            name: 'strip-local-crossorigin',
            enforce: 'post',
            transformIndexHtml(html) {
                return html
                    .replace(/<script([^>]*) crossorigin([^>]*) src="\.\/assets\//g, '<script$1$2 src="./assets/')
                    .replace(/<link([^>]*) crossorigin([^>]*) href="\.\/assets\//g, '<link$1$2 href="./assets/')
                    .replace(/<script([^>]*) src="\.\/assets\/([^"]*)"([^>]*) crossorigin/g, '<script$1 src="./assets/$2"$3');
            },
        },
        VitePWA({
            registerType: 'autoUpdate',
            workbox: {
                globPatterns: ['**/*.{js,css,html,ico,png,svg,json,woff2,woff,map}'],
                maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
                cleanupOutdatedCaches: true,
                skipWaiting: true,
                clientsClaim: true,
                navigateFallback: '/index.html',
                navigateFallbackDenylist: [/\/api\//, /\.(js|css|ico|png|svg|woff2?|json|map)$/i],
                // Define runtime caching strategies
                runtimeCaching: [
                    {
                        urlPattern: /^https:\/\/resources\.tidal\.com\/.*/i,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'tidal-images',
                            expiration: { maxEntries: 50000 },
                            cacheableResponse: { statuses: [0, 200] },
                        },
                    },
                    {
                        urlPattern: /^https:\/\/(arran\.monochrome\.tf|api\.monochrome\.tf|tidal-api\.binimum\.org|monochrome-api\.samidy\.com|triton\.squid\.wtf|wolf\.qqdl\.site|hifi-(one|two)\.spotisaver\.net|maus\.qqdl\.site|vogel\.qqdl\.site|hund\.qqdl\.site|tidal\.kinoplus\.online)\/(search|album|artist|track|playlist)\/.*/i,
                        handler: 'StaleWhileRevalidate',
                        options: {
                            cacheName: 'api-metadata',
                            expiration: { maxEntries: 50000 },
                            cacheableResponse: { statuses: [0, 200] },
                        },
                    },
                    {
                        urlPattern: /^https:\/\/tunes-music-app\.naolmideksa\.workers\.dev\/api\/.*/i,
                        handler: 'NetworkFirst',
                        options: {
                            cacheName: 'worker-api',
                            expiration: { maxEntries: 5000 },
                            networkTimeoutSeconds: 8,
                            cacheableResponse: { statuses: [0, 200] },
                        },
                    },
                    {
                        urlPattern: /^https:\/\/lrclib\.net\/api\/.*/i,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'lyrics-api',
                            expiration: { maxEntries: 50000 },
                            cacheableResponse: { statuses: [0, 200] },
                        },
                    },
                    {
                        urlPattern: /\/api\/lyrics\/word-synced/,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'word-synced-lyrics',
                            expiration: { maxEntries: 50000 },
                            cacheableResponse: { statuses: [0, 200] },
                        },
                    },
                    {
                        urlPattern: /^https:\/\/(lyricsplus\.(atomix\.one|binimum\.org|prjktla\.workers\.dev)|lyrics-plus-backend\.vercel\.app|lyricsplus-seven\.vercel\.app|.*\.qqdl\.site|.*\.monochrome\.tf|.*\.spotisaver\.net|tidal\.kinoplus\.online|triton\.squid\.wtf)\/.*/i,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'am-lyrics-api',
                            expiration: { maxEntries: 50000 },
                            cacheableResponse: { statuses: [0, 200] },
                        },
                    },
                    {
                        urlPattern: /^https:\/\/translate\.googleapis\.com\/.*/i,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'translate-api',
                            expiration: { maxEntries: 50000 },
                            cacheableResponse: { statuses: [0, 200] },
                        },
                    },
                    {
                        urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/.*/i,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'cdn-scripts',
                            expiration: { maxEntries: 10000 },
                            cacheableResponse: { statuses: [0, 200] },
                        },
                    },
                    {
                        urlPattern: /^https:\/\/unpkg\.com\/.*/i,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'cdn-unpkg',
                            expiration: { maxEntries: 10000 },
                            cacheableResponse: { statuses: [0, 200] },
                        },
                    },
                    {
                        urlPattern: ({ request }) => request.destination === 'image',
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'images',
                            expiration: { maxEntries: 500 }, // Rolling cache of 500 images
                        },
                    },
                    {
                        urlPattern: /^https:\/\/.*\.supabase\.co\/.*/i,
                        handler: 'NetworkFirst',
                        options: {
                            cacheName: 'supabase-api',
                            expiration: { maxEntries: 5000 },
                            networkTimeoutSeconds: 10,
                            cacheableResponse: { statuses: [0, 200] },
                        },
                    },
                ],
            },
            includeAssets: ['instances.json', 'offline.html'],
            manifest: false, // Use existing public/manifest.json
        }),
    ],
});
