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

function chartsPlugin() {
    return {
        name: 'charts-proxy-fallback',
        configureServer(server) {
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
                        const tidalToken = 'CzET4vdadNUFQ5JU';
                        const resolved = await Promise.all(
                            candidates.map(async (c) => {
                                try {
                                    const searchUrl = `https://tidal.com/v1/search?query=${encodeURIComponent(c.name + ' ' + c.artistName)}&limit=1&types=ALBUMS&countryCode=US`;
                                    const tRes = await fetch(searchUrl, {
                                        headers: { 'x-tidal-token': tidalToken, 'User-Agent': 'Mozilla/5.0' },
                                        signal: AbortSignal.timeout(2500),
                                    });
                                    if (tRes.ok) {
                                        const tData = await tRes.json();
                                        const album = tData.albums?.items?.[0];
                                        if (album?.id && album.cover) {
                                            const path = album.cover.replace(/-/g, '/');
                                            return {
                                                name: c.name,
                                                artistName: c.artistName,
                                                albumId: album.id,
                                                artworkUrl: `https://resources.tidal.com/images/${path}/1280x1280.jpg`,
                                            };
                                        }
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

                const tidalToken = 'CzET4vdadNUFQ5JU';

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
                                    const searchUrl = `https://tidal.com/v1/search?query=${encodeURIComponent(name)}&limit=1&types=ARTISTS&countryCode=US`;
                                    const tRes = await fetch(searchUrl, {
                                        headers: { 'x-tidal-token': tidalToken, 'User-Agent': 'Mozilla/5.0' },
                                        signal: AbortSignal.timeout(2500),
                                    });
                                    if (tRes.ok) {
                                        const tData = await tRes.json();
                                        const artist = tData.artists?.items?.[0];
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
                                const searchUrl = `https://tidal.com/v1/search?query=${encodeURIComponent(name)}&limit=1&types=ARTISTS&countryCode=US`;
                                const tRes = await fetch(searchUrl, {
                                    headers: { 'x-tidal-token': tidalToken, 'User-Agent': 'Mozilla/5.0' },
                                    signal: AbortSignal.timeout(2500),
                                });
                                if (tRes.ok) {
                                    const tData = await tRes.json();
                                    const artist = tData.artists?.items?.[0];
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

                const tidalToken = 'CzET4vdadNUFQ5JU';

                // 1. Try Apple Music Top Songs RSS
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
                                        const searchUrl = `https://tidal.com/v1/search?query=${encodeURIComponent(c.cleanTitle + ' ' + c.mainArtist)}&limit=1&types=TRACKS&countryCode=US`;
                                        const tRes = await fetch(searchUrl, {
                                            headers: { 'x-tidal-token': tidalToken, 'User-Agent': 'Mozilla/5.0' },
                                            signal: AbortSignal.timeout(5000),
                                        });
                                        if (tRes.ok) {
                                            const tData = await tRes.json();
                                            const item = tData.tracks?.items?.[0];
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

                // 2. Fallback to Billboard Hot 100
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
                                    const searchUrl = `https://tidal.com/v1/search?query=${encodeURIComponent(c.title + ' ' + c.artist)}&limit=1&types=TRACKS&countryCode=US`;
                                    const tRes = await fetch(searchUrl, {
                                        headers: { 'x-tidal-token': tidalToken, 'User-Agent': 'Mozilla/5.0' },
                                        signal: AbortSignal.timeout(2500),
                                    });
                                    if (tRes.ok) {
                                        const tData = await tRes.json();
                                        const item = tData.tracks?.items?.[0];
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
                    console.warn('[Vite Charts] Billboard Hot 100 failed, falling back:', e.message);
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
                                const searchUrl = `https://tidal.com/v1/search?query=${encodeURIComponent(q)}&limit=1&types=TRACKS&countryCode=US`;
                                const tRes = await fetch(searchUrl, {
                                    headers: { 'x-tidal-token': tidalToken, 'User-Agent': 'Mozilla/5.0' },
                                    signal: AbortSignal.timeout(2500),
                                });
                                if (tRes.ok) {
                                    const tData = await tRes.json();
                                    const item = tData.tracks?.items?.[0];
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
