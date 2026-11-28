//js/api.js
import {
    RATE_LIMIT_ERROR_MESSAGE,
    deriveTrackQuality,
    delay,
    isTrackUnavailable,
    getExtensionFromBlob,
} from './utils.js';
import { trackDateSettings } from './storage.js';
import { APICache } from './cache.js';
import { addMetadataToAudio } from './metadata.js';
import { DashDownloader } from './dash-downloader.js';
import { tracksStreamerAPI, normalizeTracksTrack, scoreTrackCandidate } from './tracks-api.js';

export const DASH_MANIFEST_UNAVAILABLE_CODE = 'DASH_MANIFEST_UNAVAILABLE';

class ConcurrencyLimiter {
    constructor(maxConcurrent = 10) {
        this.max = maxConcurrent;
        this.running = 0;
        this.queue = [];
    }

    async acquire(priority = false) {
        if (this.running < this.max) {
            this.running++;
            return;
        }
        return new Promise((resolve) => {
            if (priority) {
                this.queue.unshift(resolve);
            } else {
                this.queue.push(resolve);
            }
        });
    }

    release() {
        this.running--;
        if (this.queue.length > 0) {
            this.running++;
            const next = this.queue.shift();
            next();
        }
    }

    async run(fn, priority = false) {
        await this.acquire(priority);
        try {
            return await fn();
        } finally {
            this.release();
        }
    }
}

const apiLimiter = new ConcurrencyLimiter(10);

// Network-aware helpers using navigator.connection API
export const networkInfo = {
    // Returns 'slow-2g', '2g', '3g', or '4g' (default '4g' if unsupported)
    getEffectiveType() {
        return navigator.connection?.effectiveType || '4g';
    },

    isSlow() {
        const type = this.getEffectiveType();
        return type === 'slow-2g' || type === '2g';
    },

    isModerate() {
        return this.getEffectiveType() === '3g';
    },

    // Get recommended timeout based on network quality
    getTimeout(defaultMs = 6000) {
        if (this.isSlow()) return Math.min(defaultMs, 4000);
        if (this.isModerate()) return Math.min(defaultMs, 5000);
        return defaultMs;
    },

    // How many home sections to load (1 on very slow, 3 on fast)
    getHomeSectionCount() {
        if (this.isSlow()) return 1;       // Songs only
        if (this.isModerate()) return 2;   // Songs + albums
        return 3;                          // All sections
    },
};

export class LosslessAPI {
    constructor(settings) {
        this.settings = settings;
        this.cache = new APICache({
            maxSize: 500,
            ttl: 1000 * 60 * 60,
        });
        this.streamCache = new Map();

        this._cacheCleanupInterval = setInterval(
            () => {
                if (document.hidden) return;
                this.cache.clearExpired();
                this.pruneStreamCache();
            },
            1000 * 60 * 5
        );
    }

    pruneStreamCache() {
        const now = Date.now();
        for (const [key, entry] of this.streamCache) {
            if (now - entry.time > 10 * 60 * 1000) this.streamCache.delete(key);
        }
        if (this.streamCache.size > 50) {
            const entries = Array.from(this.streamCache.entries());
            const toDelete = entries.slice(0, entries.length - 50);
            toDelete.forEach(([key]) => this.streamCache.delete(key));
        }
    }

    clearStreamCache(trackId) {
        for (const key of this.streamCache.keys()) {
            if (key.includes(`stream_${trackId}`)) this.streamCache.delete(key);
        }
    }

    async fetchWithRetry(relativePath, options = {}) {
        if (options.type === 'streaming' || options.priority) {
            return this._doFetchWithRetry(relativePath, options);
        }
        return apiLimiter.run(() => this._doFetchWithRetry(relativePath, options));
    }

    async _doFetchWithRetry(relativePath, options = {}) {
        // For search, directly query Tidal API first for instantaneous results
        if (relativePath.startsWith('/search/')) {
            const directRes = await this._fetchTidalSearchDirect(relativePath, options);
            if (directRes && directRes.ok) return directRes;
        }

        const type = options.type || 'api';
        const instances = await this.settings.getInstances(type);
        if (!instances || instances.length === 0) {
            if (relativePath.startsWith('/search/')) {
                const directRes = await this._fetchTidalSearchDirect(relativePath, options);
                if (directRes && directRes.ok) return directRes;
            }
            throw new Error(`No API instances configured for type: ${type}`);
        }

        const maxTotalAttempts = Math.min(instances.length, 2); // Try up to 2 instances before falling back
        let lastError = null;
        let instanceIndex = 0;

        for (let attempt = 1; attempt <= maxTotalAttempts; attempt++) {
            const baseUrl = instances[instanceIndex % instances.length];
            const url = baseUrl.endsWith('/') ? `${baseUrl}${relativePath.substring(1)}` : `${baseUrl}${relativePath}`;

            try {
                let signal = options.signal;
                let timeoutId;
                if (!signal && type !== 'streaming') {
                    const controller = new AbortController();
                    signal = controller.signal;
                    timeoutId = setTimeout(() => controller.abort(), 2500);
                }
                const response = await fetch(url, { signal }).finally(() => { if (timeoutId) clearTimeout(timeoutId); });

                if (response.status === 429) {
                    console.warn(`Rate limit hit on ${baseUrl}.`);
                    if (relativePath.startsWith('/search/')) {
                        const directRes = await this._fetchTidalSearchDirect(relativePath, options);
                        if (directRes && directRes.ok) return directRes;
                    }
                    instanceIndex++;
                    await delay(200);
                    continue;
                }

                if (response.ok) {
                    return response;
                }

                if (response.status === 401) {
                    let errorData = await response.clone().json();
                    if (errorData?.subStatus === 11002) {
                        console.warn(`Auth failed on ${baseUrl}. Trying next instance...`);
                        instanceIndex++;
                        continue;
                    }
                }

                if (response.status >= 500) {
                    console.warn(`Server error ${response.status} on ${baseUrl}. Trying next instance...`);
                    instanceIndex++;
                    continue;
                }

                lastError = new Error(`Request failed with status ${response.status}`);
                instanceIndex++;
            } catch (error) {
                if (error.name === 'AbortError' && options.signal?.aborted) throw error;
                lastError = error;
                console.warn(`Network error on ${baseUrl}: ${error.message}.`);
                instanceIndex++;
            }
        }

        if (relativePath.startsWith('/search/')) {
            const directRes = await this._fetchTidalSearchDirect(relativePath, options);
            if (directRes && directRes.ok) return directRes;
        }

        throw lastError || new Error(`All API instances failed for: ${relativePath}`);
    }

    async getTidalToken() {
        if (this._tidalToken && Date.now() < (this._tidalTokenExpires || 0)) {
            return this._tidalToken;
        }
        try {
            const res = await fetch('https://auth.tidal.com/v1/oauth2/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: 'grant_type=client_credentials&client_id=txNoH4kkV41MfH25&client_secret=' + encodeURIComponent('dQjy0MinCEvxi1O4UmxvxWnDjt4cgHBPw8ll6nYBk98=')
            });
            if (res.ok) {
                const data = await res.json();
                this._tidalToken = data.access_token;
                this._tidalTokenExpires = Date.now() + ((data.expires_in || 14400) - 300) * 1000;
                return this._tidalToken;
            }
        } catch (e) {
            console.warn('[LosslessAPI] Failed to get Tidal OAuth token:', e);
        }
        return null;
    }

    async _fetchTidalSearchDirect(relativePath, options = {}) {
        try {
            const queryStr = relativePath.includes('?') ? relativePath.substring(relativePath.indexOf('?') + 1) : '';
            const params = new URLSearchParams(queryStr);
            let typeParam = 'TRACKS';
            let query = '';
            if (params.has('s')) { typeParam = 'TRACKS'; query = params.get('s'); }
            else if (params.has('a')) { typeParam = 'ARTISTS'; query = params.get('a'); }
            else if (params.has('al')) { typeParam = 'ALBUMS'; query = params.get('al'); }
            else if (params.has('p')) { typeParam = 'PLAYLISTS'; query = params.get('p'); }

            if (!query) return null;

            const token = await this.getTidalToken();
            if (token) {
                const searchUrl = `https://api.tidal.com/v1/search?query=${encodeURIComponent(query)}&limit=25&types=${typeParam}&countryCode=US`;
                const res = await fetch(searchUrl, {
                    headers: { 'Authorization': `Bearer ${token}` },
                    signal: options.signal
                });
                if (res.ok) return res;
            }

            // Fallback to tracks.monochrome.st search
            if (typeParam === 'TRACKS') {
                const res = await fetch(`https://tracks.monochrome.st/search/tracks?q=${encodeURIComponent(query)}&limit=25`, { signal: options.signal });
                if (res.ok) {
                    const data = await res.json();
                    const formatted = { tracks: { items: (data.tracks || []).map(normalizeTracksTrack).filter(Boolean) } };
                    return new Response(JSON.stringify(formatted), { headers: { 'Content-Type': 'application/json' } });
                }
            }
            return null;
        } catch (err) {
            console.warn('Direct Tidal search fallback failed:', err);
            return null;
        }
    }

    findSearchSection(source, key, visited) {
        if (!source || typeof source !== 'object') return;

        if (Array.isArray(source)) {
            for (const e of source) {
                const f = this.findSearchSection(e, key, visited);
                if (f) return f;
            }
            return;
        }

        if (visited.has(source)) return;
        visited.add(source);

        if ('items' in source && Array.isArray(source.items)) return source;

        if (key in source) {
            const f = this.findSearchSection(source[key], key, visited);
            if (f) return f;
        }

        for (const v of Object.values(source)) {
            const f = this.findSearchSection(v, key, visited);
            if (f) return f;
        }
    }

    buildSearchResponse(section) {
        const items = section?.items ?? [];
        return {
            items,
            limit: section?.limit ?? items.length,
            offset: section?.offset ?? 0,
            totalNumberOfItems: section?.totalNumberOfItems ?? items.length,
        };
    }

    normalizeSearchResponse(data, key) {
        const section = this.findSearchSection(data, key, new Set());
        return this.buildSearchResponse(section);
    }

    prepareTrack(track) {
        let normalized = track;

        if (!track.artist && Array.isArray(track.artists) && track.artists.length > 0) {
            normalized = { ...track, artist: track.artists[0] };
        }

        const derivedQuality = deriveTrackQuality(normalized);
        if (derivedQuality && normalized.audioQuality !== derivedQuality) {
            normalized = { ...normalized, audioQuality: derivedQuality };
        }

        normalized.isUnavailable = isTrackUnavailable(normalized);

        return normalized;
    }

    prepareAlbum(album) {
        if (!album.artist && Array.isArray(album.artists) && album.artists.length > 0) {
            return { ...album, artist: album.artists[0] };
        }
        return album;
    }

    preparePlaylist(playlist) {
        return playlist;
    }

    prepareArtist(artist) {
        if (!artist.type && Array.isArray(artist.artistTypes) && artist.artistTypes.length > 0) {
            return { ...artist, type: artist.artistTypes[0] };
        }
        return artist;
    }

    async enrichTracksWithAlbumDates(tracks) {
        if (!trackDateSettings.useAlbumYear()) return tracks;

        const albumIdsToFetch = [];
        for (const track of tracks) {
            if (!track.album?.releaseDate && track.album?.id && !albumIdsToFetch.includes(track.album.id)) {
                albumIdsToFetch.push(track.album.id);
            }
        }

        if (albumIdsToFetch.length === 0) return tracks;

        const albumDateMap = new Map();
        const results = await Promise.allSettled(albumIdsToFetch.map((id) => this.getAlbum(id)));

        for (let i = 0; i < results.length; i++) {
            const result = results[i];
            if (result.status === 'fulfilled' && result.value.album?.releaseDate) {
                albumDateMap.set(albumIdsToFetch[i], result.value.album.releaseDate);
            }
        }

        return tracks.map((track) => {
            if (!track.album?.releaseDate && track.album?.id && albumDateMap.has(track.album.id)) {
                return { ...track, album: { ...track.album, releaseDate: albumDateMap.get(track.album.id) } };
            }
            return track;
        });
    }

    parseTrackLookup(data) {
        const entries = Array.isArray(data) ? data : [data];
        let track, info, originalTrackUrl;

        for (const entry of entries) {
            if (!entry || typeof entry !== 'object') continue;

            if (!track && 'duration' in entry) {
                track = entry;
                continue;
            }

            if (!info && 'manifest' in entry) {
                info = entry;
                continue;
            }

            if (!originalTrackUrl && 'OriginalTrackUrl' in entry) {
                const candidate = entry.OriginalTrackUrl;
                if (typeof candidate === 'string') {
                    originalTrackUrl = candidate;
                }
            }
        }

        if (!track || !info) {
            throw new Error('Malformed track response');
        }

        return { track, info, originalTrackUrl };
    }

    extractStreamUrlFromManifest(manifest) {
        try {
            const decoded = atob(manifest);

            // Check if it's a DASH manifest (XML)
            if (decoded.includes('<MPD')) {
                const blob = new Blob([decoded], { type: 'application/dash+xml' });
                return URL.createObjectURL(blob);
            }

            try {
                const parsed = JSON.parse(decoded);
                if (parsed?.urls?.[0]) {
                    return parsed.urls[0];
                }
            } catch {
                const match = decoded.match(/https?:\/\/[\w\-.~:?#[@!$&'()*+,;=%/]+/);
                return match ? match[0] : null;
            }
        } catch (error) {
            console.error('Failed to decode manifest:', error);
            return null;
        }
    }

    deduplicateAlbums(albums) {
        const unique = new Map();

        for (const album of albums) {
            // Key based on normalized title and numberOfTracks (excluding duration and explicit)
            const normTitle = (album.title || '').trim().toLowerCase();
            const key = JSON.stringify([normTitle, album.numberOfTracks || 0]);

            if (unique.has(key)) {
                const existing = unique.get(key);

                // Priority 1: Explicit
                if (album.explicit && !existing.explicit) {
                    unique.set(key, album);
                    continue;
                }
                if (!album.explicit && existing.explicit) {
                    continue;
                }

                // Priority 2: Popularity (canonical album over alternate Atmos/regional masters)
                const existingPop = existing.popularity || 0;
                const newPop = album.popularity || 0;
                if (newPop > existingPop) {
                    unique.set(key, album);
                    continue;
                }
                if (newPop < existingPop) {
                    continue;
                }

                // Priority 3: More Metadata Tags
                const existingTags = existing.mediaMetadata?.tags?.length || 0;
                const newTags = album.mediaMetadata?.tags?.length || 0;

                if (newTags > existingTags) {
                    unique.set(key, album);
                }
            } else {
                unique.set(key, album);
            }
        }

        return Array.from(unique.values());
    }

    async searchTracks(query, options = {}) {
        const cached = await this.cache.get('search_tracks', query);
        if (cached) return cached;

        try {
            const response = await this.fetchWithRetry(`/search/?s=${encodeURIComponent(query)}`, { ...options, priority: true });
            const data = await response.json();
            const normalized = this.normalizeSearchResponse(data, 'tracks');
            const preparedTracks = normalized.items.map((t) => this.prepareTrack(t));
            // Note: Skipping enrichTracksWithAlbumDates for search results to avoid excessive album API calls
            const result = {
                ...normalized,
                items: preparedTracks,
            };

            await this.cache.set('search_tracks', query, result);
            return result;
        } catch (error) {
            if (error.name === 'AbortError') throw error;
            console.error('Track search failed:', error);
            return { items: [], limit: 0, offset: 0, totalNumberOfItems: 0 };
        }
    }

    async searchArtists(query, options = {}) {
        const cached = await this.cache.get('search_artists', query);
        if (cached) return cached;

        try {
            const response = await this.fetchWithRetry(`/search/?a=${encodeURIComponent(query)}`, { ...options, priority: true });
            const data = await response.json();
            const normalized = this.normalizeSearchResponse(data, 'artists');
            const result = {
                ...normalized,
                items: normalized.items.map((a) => this.prepareArtist(a)),
            };

            await this.cache.set('search_artists', query, result);
            return result;
        } catch (error) {
            if (error.name === 'AbortError') throw error;
            console.error('Artist search failed:', error);
            return { items: [], limit: 0, offset: 0, totalNumberOfItems: 0 };
        }
    }

    async searchAlbums(query, options = {}) {
        const cached = await this.cache.get('search_albums', query);
        if (cached) return cached;

        try {
            const response = await this.fetchWithRetry(`/search/?al=${encodeURIComponent(query)}`, { ...options, priority: true });
            const data = await response.json();
            const normalized = this.normalizeSearchResponse(data, 'albums');
            const preparedItems = normalized.items.map((a) => this.prepareAlbum(a));
            const result = {
                ...normalized,
                items: this.deduplicateAlbums(preparedItems),
            };

            await this.cache.set('search_albums', query, result);
            return result;
        } catch (error) {
            if (error.name === 'AbortError') throw error;
            console.error('Album search failed:', error);
            return { items: [], limit: 0, offset: 0, totalNumberOfItems: 0 };
        }
    }

    async searchPlaylists(query, options = {}) {
        const cached = await this.cache.get('search_playlists', query);
        if (cached) return cached;

        try {
            const response = await this.fetchWithRetry(`/search/?p=${encodeURIComponent(query)}`, { ...options, priority: true });
            const data = await response.json();
            const normalized = this.normalizeSearchResponse(data, 'playlists');
            const result = {
                ...normalized,
                items: normalized.items.map((p) => this.preparePlaylist(p)),
            };

            await this.cache.set('search_playlists', query, result);
            return result;
        } catch (error) {
            if (error.name === 'AbortError') throw error;
            console.error('Playlist search failed:', error);
            return { items: [], limit: 0, offset: 0, totalNumberOfItems: 0 };
        }
    }

    // --- Last.fm popularity helpers ---
    static LASTFM_API_KEY = '0ecf01914957b40c17030db822845a76';
    static LASTFM_API_URL = 'https://ws.audioscrobbler.com/2.0/';

    async getLastFmTrackPopularity(query, options = {}) {
        try {
            const url = `${LosslessAPI.LASTFM_API_URL}?method=track.search&track=${encodeURIComponent(query)}&api_key=${LosslessAPI.LASTFM_API_KEY}&format=json&limit=30`;
            const response = await fetch(url, { signal: options.signal });
            const data = await response.json();
            const tracks = data?.results?.trackmatches?.track || [];
            const map = new Map();
            for (const t of tracks) {
                const key = `${(t.name || '').toLowerCase()}|${(t.artist || '').toLowerCase()}`;
                const listeners = parseInt(t.listeners, 10) || 0;
                if (!map.has(key) || listeners > map.get(key)) {
                    map.set(key, listeners);
                }
            }
            return map;
        } catch (error) {
            if (error.name === 'AbortError') throw error;
            console.error('Last.fm track search failed:', error);
            return new Map();
        }
    }

    async getLastFmArtistPopularity(query, options = {}) {
        try {
            const url = `${LosslessAPI.LASTFM_API_URL}?method=artist.search&artist=${encodeURIComponent(query)}&api_key=${LosslessAPI.LASTFM_API_KEY}&format=json&limit=30`;
            const response = await fetch(url, { signal: options.signal });
            const data = await response.json();
            const artists = data?.results?.artistmatches?.artist || [];
            const map = new Map();
            for (const a of artists) {
                const key = (a.name || '').toLowerCase();
                const listeners = parseInt(a.listeners, 10) || 0;
                if (!map.has(key) || listeners > map.get(key)) {
                    map.set(key, listeners);
                }
            }
            return map;
        } catch (error) {
            if (error.name === 'AbortError') throw error;
            console.error('Last.fm artist search failed:', error);
            return new Map();
        }
    }


    async getAlbum(id) {
        const cached = await this.cache.get('album', id);
        if (cached) return cached;

        try {
            const response = await this.fetchWithRetry(`/album/?id=${id}`);
            const jsonData = await response.json();

            // Unwrap the data property if it exists
            const data = jsonData.data || jsonData;

            let album, tracksSection;

            if (data && typeof data === 'object' && !Array.isArray(data)) {
                // Check for album metadata at root level
                if ('numberOfTracks' in data || 'title' in data) {
                    album = this.prepareAlbum(data);
                }

                // Set tracksSection if items exist
                if ('items' in data) {
                    tracksSection = data;

                    // If we still don't have album but have items with tracks, try to extract album from first track
                    if (!album && data.items && data.items.length > 0) {
                        const firstItem = data.items[0];
                        const track = firstItem.item || firstItem;

                        // Check if track has album property
                        if (track && track.album) {
                            album = this.prepareAlbum(track.album);
                        }
                    }
                }
            }

            if (album) {
                // If album exists but has no artist, try to extract from tracks
                if (!album.artist && tracksSection?.items && tracksSection.items.length > 0) {
                    const firstTrack = tracksSection.items[0];
                    const track = firstTrack.item || firstTrack;
                    if (track && track.artist) {
                        album = { ...album, artist: track.artist };
                    }
                }

                // If album exists but has no releaseDate, try to extract from tracks
                if (!album.releaseDate && tracksSection?.items && tracksSection.items.length > 0) {
                    const firstTrack = tracksSection.items[0];
                    const track = firstTrack.item || firstTrack;

                    if (track) {
                        if (track.album && track.album.releaseDate) {
                            album = { ...album, releaseDate: track.album.releaseDate };
                        } else if (track.streamStartDate) {
                            album = { ...album, releaseDate: track.streamStartDate.split('T')[0] };
                        }
                    }
                }

                let tracks = (tracksSection?.items || []).map((i) => this.prepareTrack(i.item || i));

                // Handle pagination if there are more tracks
                if (album && album.numberOfTracks > tracks.length) {
                    let offset = tracks.length;
                    const SAFE_MAX_TRACKS = 10000;

                    while (tracks.length < album.numberOfTracks && tracks.length < SAFE_MAX_TRACKS) {
                        try {
                            const nextResponse = await this.fetchWithRetry(`/album/?id=${id}&offset=${offset}&limit=500`);
                            const nextJson = await nextResponse.json();
                            const nextData = nextJson.data || nextJson;

                            let nextItems = [];

                            if (nextData.items) {
                                nextItems = nextData.items;
                            } else if (Array.isArray(nextData)) {
                                for (const entry of nextData) {
                                    if (entry && typeof entry === 'object' && 'items' in entry && Array.isArray(entry.items)) {
                                        nextItems = entry.items;
                                        break;
                                    }
                                }
                            }

                            if (!nextItems || nextItems.length === 0) break;

                            const preparedItems = nextItems.map((i) => this.prepareTrack(i.item || i));
                            if (preparedItems.length === 0) break;

                            if (tracks.length > 0 && preparedItems[0].id === tracks[0].id) {
                                break;
                            }

                            tracks = tracks.concat(preparedItems);
                            offset += preparedItems.length;
                        } catch (error) {
                            console.error(`Error fetching album tracks at offset ${offset}:`, error);
                            break;
                        }
                    }
                }

                // Enrich tracks with album releaseDate if available
                if (album?.releaseDate) {
                    tracks = tracks.map((track) => {
                        if (track.album && !track.album.releaseDate) {
                            return { ...track, album: { ...track.album, releaseDate: album.releaseDate } };
                        }
                        return track;
                    });
                }

                const result = { album, tracks };
                await this.cache.set('album', id, result);
                return result;
            }
        } catch (err) {
            console.warn(`[LosslessAPI] /album/?id=${id} failed, trying Tidal direct fallback:`, err);
        }

        // Direct Tidal metadata fallback for album
        try {
            const token = await this.getTidalToken();
            if (token) {
                const cleanId = String(id).replace(/^(?:tracks|mono):(?:album:)?/, '');
                const [albumRes, tracksRes] = await Promise.all([
                    fetch(`https://api.tidal.com/v1/albums/${cleanId}?countryCode=US`, {
                        headers: { 'Authorization': `Bearer ${token}` }
                    }),
                    fetch(`https://api.tidal.com/v1/albums/${cleanId}/tracks?countryCode=US&limit=50`, {
                        headers: { 'Authorization': `Bearer ${token}` }
                    })
                ]);
                if (albumRes.ok) {
                    const rawAlbum = await albumRes.json();
                    const tracksData = tracksRes.ok ? await tracksRes.json() : { items: [] };
                    const album = this.prepareAlbum(rawAlbum);
                    const tracks = (tracksData.items || []).map((t) => {
                        const prepared = this.prepareTrack(t);
                        if (!prepared.album) prepared.album = album;
                        return prepared;
                    });
                    const result = { album, tracks };
                    await this.cache.set('album', id, result);
                    return result;
                }
            }
        } catch (e) {
            console.warn('[LosslessAPI] Direct Tidal album fallback failed:', e);
        }

        throw new Error(`Failed to load album details for id ${id}`);
    }

    async getPlaylist(id) {
        const cached = await this.cache.get('playlist', id);
        if (cached) return cached;

        const response = await this.fetchWithRetry(`/playlist/?id=${id}`);
        const jsonData = await response.json();

        // Unwrap the data property if it exists
        const data = jsonData.data || jsonData;

        let playlist = null;
        let tracksSection = null;

        // Check for direct playlist property (common in v2 responses)
        if (data.playlist) {
            playlist = data.playlist;
        }

        // Check for direct items property
        if (data.items) {
            tracksSection = { items: data.items };
        }

        // Fallback: iterate if we still missed something or if structure is flat array
        if (!playlist || !tracksSection) {
            const entries = Array.isArray(data) ? data : [data];
            for (const entry of entries) {
                if (!entry || typeof entry !== 'object') continue;

                if (
                    !playlist &&
                    ('uuid' in entry || 'numberOfTracks' in entry || ('title' in entry && 'id' in entry))
                ) {
                    playlist = entry;
                }

                if (!tracksSection && 'items' in entry) {
                    tracksSection = entry;
                }
            }
        }

        // Fallback 2: If we have a list of entries but no explicit playlist object, try to find one that looks like a playlist
        if (!playlist && Array.isArray(data)) {
            for (const entry of data) {
                if (entry && typeof entry === 'object' && ('uuid' in entry || 'numberOfTracks' in entry)) {
                    playlist = entry;
                    break;
                }
            }
        }

        if (!playlist) throw new Error('Playlist not found');

        let tracks = (tracksSection?.items || []).map((i) => this.prepareTrack(i.item || i));

        // Handle pagination if there are more tracks
        if (playlist.numberOfTracks > tracks.length) {
            let offset = tracks.length;
            const SAFE_MAX_TRACKS = 10000;

            while (tracks.length < playlist.numberOfTracks && tracks.length < SAFE_MAX_TRACKS) {
                try {
                    const nextResponse = await this.fetchWithRetry(`/playlist/?id=${id}&offset=${offset}`);
                    const nextJson = await nextResponse.json();
                    const nextData = nextJson.data || nextJson;

                    let nextItems = [];

                    if (nextData.items) {
                        nextItems = nextData.items;
                    } else if (Array.isArray(nextData)) {
                        for (const entry of nextData) {
                            if (entry && typeof entry === 'object' && 'items' in entry && Array.isArray(entry.items)) {
                                nextItems = entry.items;
                                break;
                            }
                        }
                    }

                    if (!nextItems || nextItems.length === 0) break;

                    const preparedItems = nextItems.map((i) => this.prepareTrack(i.item || i));
                    if (preparedItems.length === 0) break;

                    // Safeguard: If API ignores offset, it returns the first page again.
                    // Check if the first new item matches the very first track we have.
                    if (tracks.length > 0 && preparedItems[0].id === tracks[0].id) {
                        break;
                    }

                    tracks = tracks.concat(preparedItems);
                    offset += preparedItems.length;
                } catch (error) {
                    console.error(`Error fetching playlist tracks at offset ${offset}:`, error);
                    break;
                }
            }
        }

        // Enrich tracks with album release dates
        tracks = await this.enrichTracksWithAlbumDates(tracks);

        const result = { playlist, tracks };

        await this.cache.set('playlist', id, result);
        return result;
    }

    async getMix(id) {
        const cached = await this.cache.get('mix', id);
        if (cached) return cached;

        const response = await this.fetchWithRetry(`/mix/?id=${id}`, { type: 'api' });
        const data = await response.json();

        const mixData = data.mix;
        const items = data.items || [];

        if (!mixData) {
            throw new Error('Mix metadata not found');
        }

        let tracks = items.map((i) => this.prepareTrack(i.item || i));

        // Enrich tracks with album release dates
        tracks = await this.enrichTracksWithAlbumDates(tracks);

        const mix = {
            id: mixData.id,
            title: mixData.title,
            subTitle: mixData.subTitle,
            description: mixData.description,
            mixType: mixData.mixType,
            cover: mixData.images?.LARGE?.url || mixData.images?.MEDIUM?.url || mixData.images?.SMALL?.url || null,
        };

        const result = { mix, tracks };
        await this.cache.set('mix', id, result);
        return result;
    }

    _organizeArtistReleases(rawReleases) {
        const isVariant = (title = '') =>
            /\((Explicit|Deluxe|Video|Alternate|Alt|Clean|Edited|Remaster|Anniversary|Platinum|Special|Bonus|Extended|Complete|Collector|Limited|Japan|UK|International|Live|Acoustic|Instrumental|Stripped|Commentary|Tour|Expanded|Super Deluxe|Ultimate)[^)]*\)/i.test(title);

        const allReleases = this.deduplicateAlbums(rawReleases).sort((a, b) => {
            const aVariant = isVariant(a.title);
            const bVariant = isVariant(b.title);
            if (aVariant !== bVariant) return aVariant ? 1 : -1;
            return (b.popularity || 0) - (a.popularity || 0);
        });

        const eps = allReleases.filter((a) => a.type === 'EP' || a.type === 'SINGLE');
        const albums = allReleases.filter((a) => !eps.includes(a));
        return { albums, eps };
    }

    async getArtist(artistId) {
        const cached = await this.cache.get('artist_v2', artistId);
        if (cached) return cached;

        try {
            const [primaryResponse, contentResponse] = await Promise.all([
                this.fetchWithRetry(`/artist/?id=${artistId}`),
                this.fetchWithRetry(`/artist/?f=${artistId}&skip_tracks=true`),
            ]);

            const primaryJsonData = await primaryResponse.json();

            // Unwrap data property if it exists, then unwrap artist property if it exists
            let primaryData = primaryJsonData.data || primaryJsonData;
            const rawArtist = primaryData.artist || (Array.isArray(primaryData) ? primaryData[0] : primaryData);

            if (rawArtist) {
                const artist = {
                    ...this.prepareArtist(rawArtist),
                    picture: rawArtist.picture || primaryData.cover || null,
                    name: rawArtist.name || 'Unknown Artist',
                };

                const contentJsonData = await contentResponse.json();
                // Unwrap data property if it exists
                const contentData = contentJsonData.data || contentJsonData;
                const entries = Array.isArray(contentData) ? contentData : [contentData];

                const albumMap = new Map();
                const trackMap = new Map();

                const isTrack = (v) => v?.id && v.duration && v.album;
                const isAlbum = (v) => v?.id && 'numberOfTracks' in v;

                const scan = (value, visited = new Set()) => {
                    if (!value || typeof value !== 'object' || visited.has(value)) return;
                    visited.add(value);

                    if (Array.isArray(value)) {
                        value.forEach((item) => scan(item, visited));
                        return;
                    }

                    const item = value.item || value;
                    if (isAlbum(item)) albumMap.set(item.id, this.prepareAlbum(item));
                    if (isTrack(item)) trackMap.set(item.id, this.prepareTrack(item));

                    Object.values(value).forEach((nested) => scan(nested, visited));
                };

                entries.forEach((entry) => scan(entry));

                // Attempt to find more albums/EPs via search since the direct feed might be limited
                try {
                    const searchResults = await this.searchAlbums(artist.name);
                    if (searchResults && searchResults.items) {
                        const numericArtistId = Number(artistId);

                        for (const item of searchResults.items) {
                            const itemArtistId = item.artist?.id;
                            const matchesArtist =
                                itemArtistId === numericArtistId ||
                                (Array.isArray(item.artists) && item.artists.some((a) => a.id === numericArtistId));

                            if (matchesArtist && !albumMap.has(item.id)) {
                                albumMap.set(item.id, item);
                            }
                        }
                    }
                } catch (e) {
                    console.warn('Failed to fetch additional albums via search:', e);
                }

                const { albums, eps } = this._organizeArtistReleases(Array.from(albumMap.values()));

                const topTracks = Array.from(trackMap.values())
                    .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
                    .slice(0, 15);

                // Enrich tracks with album release dates
                const tracks = await this.enrichTracksWithAlbumDates(topTracks);

                const result = { ...artist, albums, eps, tracks };

                await this.cache.set('artist_v2', artistId, result);
                return result;
            }
        } catch (err) {
            console.warn(`[LosslessAPI] /artist/?id=${artistId} failed, trying Tidal direct fallback:`, err);
        }

        // Direct Tidal metadata fallback for artist
        try {
            const token = await this.getTidalToken();
            if (token) {
                const cleanId = String(artistId).replace(/^(?:tracks|mono):(?:artist:)?/, '');
                const headers = { 'Authorization': `Bearer ${token}` };
                const [artistRes, topTracksRes, albumsPage1Res, albumsPage2Res, epsRes] = await Promise.all([
                    fetch(`https://api.tidal.com/v1/artists/${cleanId}?countryCode=US`, { headers }),
                    fetch(`https://api.tidal.com/v1/artists/${cleanId}/toptracks?countryCode=US&limit=25`, { headers }),
                    fetch(`https://api.tidal.com/v1/artists/${cleanId}/albums?countryCode=US&limit=50&offset=0&filter=ALBUMS`, { headers }),
                    fetch(`https://api.tidal.com/v1/artists/${cleanId}/albums?countryCode=US&limit=50&offset=50&filter=ALBUMS`, { headers }),
                    fetch(`https://api.tidal.com/v1/artists/${cleanId}/albums?countryCode=US&limit=50&offset=0&filter=EPSANDSINGLES`, { headers }),
                ]);
                if (artistRes.ok) {
                    const rawArtist = await artistRes.json();
                    const topTracksData = topTracksRes.ok ? await topTracksRes.json() : { items: [] };
                    const albumsPage1 = albumsPage1Res.ok ? await albumsPage1Res.json() : { items: [] };
                    const albumsPage2 = albumsPage2Res.ok ? await albumsPage2Res.json() : { items: [] };
                    const epsData = epsRes.ok ? await epsRes.json() : { items: [] };

                    const preparedTracks = (topTracksData.items || []).map((t) => this.prepareTrack(t));
                    const rawAlbums = [
                        ...(albumsPage1.items || []),
                        ...(albumsPage2.items || []),
                        ...(epsData.items || []),
                    ];
                    const releaseMap = new Map();
                    for (const rawAlbum of rawAlbums) {
                        if (rawAlbum?.id && !releaseMap.has(rawAlbum.id)) {
                            releaseMap.set(rawAlbum.id, this.prepareAlbum(rawAlbum));
                        }
                    }

                    const { albums, eps } = this._organizeArtistReleases(Array.from(releaseMap.values()));

                    const artist = {
                        ...this.prepareArtist(rawArtist),
                        picture: rawArtist.picture || null,
                        name: rawArtist.name || 'Unknown Artist',
                        tracks: preparedTracks,
                        topTracks: preparedTracks,
                        albums,
                        eps,
                    };
                    await this.cache.set('artist_v2', artistId, artist);
                    return artist;
                }
            }
        } catch (e) {
            console.warn('[LosslessAPI] Direct Tidal artist fallback failed:', e);
        }

        throw new Error(`Failed to load artist details for id ${artistId}`);
    }

    async getSimilarArtists(artistId) {
        const cached = await this.cache.get('similar_artists', artistId);
        if (cached) return cached;

        try {
            const response = await this.fetchWithRetry(`/artist/similar/?id=${artistId}`, { type: 'api' });
            const data = await response.json();

            // Handle various response structures
            const items = data.artists || data.items || data.data || (Array.isArray(data) ? data : []);

            const result = items.map((artist) => this.prepareArtist(artist));

            await this.cache.set('similar_artists', artistId, result);
            return result;
        } catch (e) {
            console.warn('Failed to fetch similar artists:', e);
            return [];
        }
    }

    async getSimilarAlbums(albumId) {
        const cached = await this.cache.get('similar_albums', albumId);
        if (cached) return cached;

        try {
            const response = await this.fetchWithRetry(`/album/similar/?id=${albumId}`, { type: 'api' });
            const data = await response.json();

            const items = data.items || data.albums || data.data || (Array.isArray(data) ? data : []);

            const result = items.map((album) => this.prepareAlbum(album));

            await this.cache.set('similar_albums', albumId, result);
            return result;
        } catch (e) {
            console.warn('Failed to fetch similar albums:', e);
            return [];
        }
    }

    async getRecommendedTracksForPlaylist(tracks, limit = 20) {
        const artistMap = new Map();

        // Check if tracks already have artist info (some might)
        for (const track of tracks) {
            if (track.artist && track.artist.id) {
                artistMap.set(track.artist.id, track.artist);
            }
            if (track.artists && Array.isArray(track.artists)) {
                for (const artist of track.artists) {
                    if (artist.id) {
                        artistMap.set(artist.id, artist);
                    }
                }
            }
        }

        if (artistMap.size < 3) {
            console.log('Not enough artists from stored data, trying search approach...');

            for (const track of tracks.slice(0, 5)) {
                try {
                    // Search for the track to get full metadata
                    const searchQuery = `"${track.title}" ${track.artist?.name || ''}`.trim();
                    const searchResult = await this.searchTracks(searchQuery, { signal: AbortSignal.timeout(5000) });

                    if (searchResult.items && searchResult.items.length > 0) {
                        const foundTrack = searchResult.items[0];
                        if (foundTrack.artist && foundTrack.artist.id) {
                            artistMap.set(foundTrack.artist.id, foundTrack.artist);
                        }
                        if (foundTrack.artists && Array.isArray(foundTrack.artists)) {
                            for (const artist of foundTrack.artists) {
                                if (artist.id) {
                                    artistMap.set(artist.id, artist);
                                }
                            }
                        }
                    }
                } catch (e) {
                    console.warn(`Search failed for track "${track.title}":`, e);
                }
            }
        }

        const artists = Array.from(artistMap.values());
        console.log(`Found ${artists.length} unique artists from ${tracks.length} tracks`);

        if (artists.length === 0) {
            console.log('No artists found, cannot generate recommendations');
            return [];
        }

        const recommendedTracks = [];
        const seenTrackIds = new Set(tracks.map((t) => t.id));

        const artistsToProcess = artists.slice(0, Math.min(5, artists.length));
        console.log(`Processing ${artistsToProcess.length} artists for recommendations`);

        for (const artist of artistsToProcess) {
            try {
                console.log(`Fetching tracks for artist: ${artist.name} (ID: ${artist.id})`);
                const artistData = await this.getArtist(artist.id);
                if (artistData && artistData.tracks && artistData.tracks.length > 0) {
                    const newTracks = artistData.tracks.filter((track) => !seenTrackIds.has(track.id)).slice(0, 4);

                    console.log(`Found ${newTracks.length} new tracks from ${artist.name}`);
                    recommendedTracks.push(...newTracks);
                    newTracks.forEach((t) => seenTrackIds.add(t.id));
                } else {
                    console.warn(`No tracks found for artist ${artist.name}`);
                }
            } catch (e) {
                console.warn(`Failed to get tracks for artist ${artist.name}:`, e);
            }
        }

        console.log(`Total recommended tracks found: ${recommendedTracks.length}`);

        const shuffled = recommendedTracks.sort(() => 0.5 - Math.random());
        return shuffled.slice(0, limit);
    }

    normalizeTrackResponse(apiResponse) {
        if (!apiResponse || typeof apiResponse !== 'object') {
            return apiResponse;
        }

        // unwrap { version, data } if present
        const raw = apiResponse.data ?? apiResponse;

        // fabricate the track object expected by parseTrackLookup
        const trackStub = {
            duration: raw.duration ?? 0,
            id: raw.trackId ?? null,
        };

        // return exactly what parseTrackLookup expects
        return [trackStub, raw];
    }

    async getTrackMetadata(id) {
        const cacheKey = `meta_${id}`;
        const cached = await this.cache.get('track', cacheKey);
        if (cached) return cached;

        try {
            const response = await this.fetchWithRetry(`/info/?id=${id}`, { type: 'api' });
            if (response && response.ok) {
                const json = await response.json();
                const data = json.data || json;

                let track;
                const items = Array.isArray(data) ? data : [data];
                const found = items.find((i) => i.id == id || (i.item && i.item.id == id));

                if (found) {
                    track = this.prepareTrack(found.item || found);
                    await this.cache.set('track', cacheKey, track);
                    return track;
                }
            }
        } catch (err) {
            console.warn(`[LosslessAPI] /info/?id=${id} failed, trying Tidal direct metadata:`, err);
        }

        // Direct Tidal metadata fallback
        try {
            const token = await this.getTidalToken();
            if (token) {
                const cleanId = String(id).replace(/^(?:tracks|mono):(?:track:)?/, '');
                const res = await fetch(`https://api.tidal.com/v1/tracks/${cleanId}?countryCode=US`, {
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                if (res.ok) {
                    const data = await res.json();
                    const track = this.prepareTrack(data);
                    await this.cache.set('track', cacheKey, track);
                    return track;
                }
            }
        } catch (err) {
            console.warn('[LosslessAPI] Direct Tidal track metadata failed:', err);
        }

        // Fallback from tracksStreamerAPI cache
        const cleanIdStr = String(id).replace(/^(?:tracks|mono):(?:track:)?/, '');
        if (tracksStreamerAPI.trackCache.has(cleanIdStr)) {
            const cachedTrack = tracksStreamerAPI.trackCache.get(cleanIdStr);
            if (cachedTrack) {
                const track = this.prepareTrack(cachedTrack);
                await this.cache.set('track', cacheKey, track);
                return track;
            }
        }

        throw new Error('Track metadata not found');
    }

    async getTrack(id, quality = 'HIGH') {
        const cacheKey = `${id}_${quality}`;
        const cached = await this.cache.get('track', cacheKey);
        if (cached) return cached;

        try {
            const response = await this.fetchWithRetry(`/track/?id=${id}&quality=${quality}`, { type: 'streaming' });
            if (response && response.ok) {
                const jsonResponse = await response.json();
                const result = this.parseTrackLookup(this.normalizeTrackResponse(jsonResponse));
                await this.cache.set('track', cacheKey, result);
                return result;
            }
        } catch (e) {
            console.warn(`[LosslessAPI] getTrack ${id} on instance failed:`, e);
        }

        // Direct stream info construction fallback
        const trackMeta = await this.getTrackMetadata(id);
        const streamUrl = await this.getStreamUrl(trackMeta, quality);
        const result = {
            track: trackMeta,
            info: { url: streamUrl, quality },
            originalTrackUrl: streamUrl,
        };
        await this.cache.set('track', cacheKey, result);
        return result;
    }

    async getStreamUrl(trackOrId, quality = 'HIGH', options = {}) {
        let track = trackOrId;
        if (typeof trackOrId === 'string' || typeof trackOrId === 'number') {
            try {
                track = await this.getTrackMetadata(trackOrId);
            } catch (err) {
                console.warn('Failed to fetch track metadata for stream URL:', err);
                track = { id: String(trackOrId) };
            }
        }

        const id = track?.id || String(trackOrId);
        if (track?.audioUrl && /^https?:\/\//i.test(track.audioUrl) && !track.isRadio) {
            return track.audioUrl;
        }
        const requestedQuality = quality || 'HIGH';
        const preferDirect = Boolean(options?.preferDirect);
        const isLocalVite =
            typeof window !== 'undefined' &&
            (window.location?.hostname === 'localhost' ||
                window.location?.hostname === '127.0.0.1' ||
                window.location?.port === '5173' ||
                window.location?.port === '3000') &&
            !window.__TUNES_NATIVE__;
        const cacheKey = `stream_${id}_${requestedQuality}_${preferDirect ? 'direct' : isLocalVite ? 'local' : 'proxy'}`;

        if (!options?.skipCache && this.streamCache.has(cacheKey)) {
            const entry = this.streamCache.get(cacheKey);
            if (Date.now() - entry.time < 10 * 60 * 1000) return entry.url;
            this.streamCache.delete(cacheKey);
        }

        const workerBase = 'https://tunes-music-app.naolmid-tg.workers.dev';
        const localStreamOrigin = typeof window !== 'undefined' ? window.location.origin : '';
        const toWorkerStreamUrl = (monoUrl) => {
            const trackIdPart = String(monoUrl).split('/track/')[1];
            // On localhost (Vite dev/preview), use local seekable /api/stream proxy (RAM-cached 206 Ranges);
            // naolmid-tg.workers.dev returns text/html on open-ended browser Range seeks, so outside localhost
            // prefer direct tracks.monochrome.st unless explicitly disabled.
            if (isLocalVite && localStreamOrigin) {
                return trackIdPart
                    ? `${localStreamOrigin}/api/stream?trackId=${trackIdPart}`
                    : `${localStreamOrigin}/api/stream?url=${encodeURIComponent(monoUrl)}`;
            }
            return monoUrl;
        };

        const cleanId = String(id).replace(/^(?:tracks|mono):(?:track:)?/, '');

        // 0. When 320kbps ('HIGH') or 'LOW' is requested for a Tidal numeric track ID,
        // quickly attempt direct 320kbps AAC/M4A HTTP BTS stream first; automatically fall back to FLAC below if unavailable.
        if ((requestedQuality === 'HIGH' || requestedQuality === 'LOW') && /^\d{1,12}$/.test(cleanId)) {
            try {
                const token = await this.getTidalToken();
                if (token) {
                    const infoRes = await fetch(
                        `https://api.tidal.com/v1/tracks/${cleanId}/playbackinfo?audioquality=${requestedQuality}&playbackmode=STREAM&assetpresentation=FULL&countryCode=US`,
                        {
                            headers: { Authorization: `Bearer ${token}` },
                            signal: AbortSignal.timeout(1500),
                        }
                    );
                    if (infoRes.ok) {
                        const infoData = await infoRes.json();
                        if (infoData.assetPresentation === 'FULL' && infoData.manifest) {
                            const direct320Url = this.extractStreamUrlFromManifest(infoData.manifest);
                            if (direct320Url && direct320Url.startsWith('http')) {
                                this.streamCache.set(cacheKey, { url: direct320Url, time: Date.now() });
                                return direct320Url;
                            }
                        }
                    }
                }
            } catch {
                // Fast silent fallback to FLAC below when 320kbps BTS stream is unreachable
            }
        }

        // 1. Resolve via tracksStreamerAPI (LOSSLESS FLAC fallback when 320kbps isn't available)
        let resolved = null;
        try {
            resolved = await tracksStreamerAPI.resolveTrackStream(track, requestedQuality, { track });
        } catch (err) {
            console.warn('[LosslessAPI] tracksStreamerAPI resolve error:', err);
        }

        if (resolved?.url) {
            const streamUrl = !preferDirect || resolved.rateLimited ? toWorkerStreamUrl(resolved.url) : resolved.url;
            this.streamCache.set(cacheKey, { url: streamUrl, time: Date.now() });
            return streamUrl;
        }

        // 2. Direct Monochrome track candidate fallback
        if (/^\d{17,20}$/.test(cleanId)) {
            const monoUrl = `https://tracks.monochrome.st/track/${cleanId}`;
            const directUrl = preferDirect ? monoUrl : toWorkerStreamUrl(monoUrl);
            this.streamCache.set(cacheKey, { url: directUrl, time: Date.now() });
            return directUrl;
        }

        // 3. Fallback to worker search with candidate scoring (edge-proxied full audio)
        const artistName =
            track?.artist?.name ||
            track?.artists?.[0]?.name ||
            (typeof track?.artist === 'string' ? track.artist : '');
        const rawTitle = track?.title || track?.name || '';
        const strippedTitle = rawTitle
            .replace(/\s*\((?:feat|featuring|ft|with)\.?[^)]*\)/gi, '')
            .replace(/\s*\[[^\]]*\]/g, '')
            .trim();
        const searchQueries = [...new Set([`${rawTitle} ${artistName}`.trim(), `${strippedTitle} ${artistName}`.trim()].filter(Boolean))];

        for (const q of searchQueries) {
            try {
                const workerRes = await fetch(`${workerBase}/api/search?query=${encodeURIComponent(q)}`, {
                    signal: AbortSignal.timeout(5000),
                });
                if (!workerRes.ok) continue;

                const data = await workerRes.json();
                const items = data.results || data.tracks || [];
                const scored = items
                    .filter((item) => item && (item.stream_url || item.media_url))
                    .map((item) => {
                        const artistParts = String(item.artist || '')
                            .split(/[,&]/)
                            .map((name) => name.trim())
                            .filter(Boolean)
                            .map((name) => ({ name }));
                        return {
                            item,
                            score: rawTitle
                                ? scoreTrackCandidate(
                                      {
                                          title: item.title,
                                          artist: artistParts[0] || { name: item.artist },
                                          artists: artistParts,
                                          duration: item.duration,
                                      },
                                      track
                                  )
                                : 100,
                        };
                    })
                    .filter((entry) => entry.score >= 80)
                    .sort((a, b) => b.score - a.score);

                if (scored.length > 0) {
                    const matchedUrl = scored[0].item.stream_url || scored[0].item.media_url;
                    this.streamCache.set(cacheKey, { url: matchedUrl, time: Date.now() });
                    return matchedUrl;
                }
            } catch (err) {
                console.warn('[LosslessAPI] Worker search fallback failed:', err);
            }
        }

        // 4. Final fallback to Tidal direct playbackinfo ONLY when assetPresentation === 'FULL' (never 30s PREVIEW)
        try {
            const token = await this.getTidalToken();
            if (token && /^\d{1,12}$/.test(cleanId)) {
                const infoRes = await fetch(
                    `https://api.tidal.com/v1/tracks/${cleanId}/playbackinfo?audioquality=${requestedQuality}&playbackmode=STREAM&assetpresentation=FULL&countryCode=US`,
                    {
                        headers: { Authorization: `Bearer ${token}` },
                        signal: AbortSignal.timeout(4000),
                    }
                );
                if (infoRes.ok) {
                    const infoData = await infoRes.json();
                    if (infoData.assetPresentation === 'FULL' && infoData.manifest) {
                        const dashUrl = this.extractStreamUrlFromManifest(infoData.manifest);
                        if (dashUrl) {
                            this.streamCache.set(cacheKey, { url: dashUrl, time: Date.now() });
                            return dashUrl;
                        }
                    }
                }
            }
        } catch (e) {
            console.warn('[LosslessAPI] Direct Tidal playbackinfo fallback failed:', e);
        }

        throw new Error('No full stream found for this track');
    }

    async downloadTrack(id, quality = 'HIGH', filename, options = {}) {
        const { onProgress, track } = options;

        try {
            let streamUrl = await this.getStreamUrl(id, quality);
            let blob;

            // Handle DASH streams (blob URLs)
            if (streamUrl.startsWith('blob:')) {
                try {
                    const downloader = new DashDownloader();
                    blob = await downloader.downloadDashStream(streamUrl, {
                        signal: options.signal,
                        onProgress: options.onProgress,
                    });
                } catch (dashError) {
                    console.error('DASH download failed:', dashError);
                    // Fallback to LOSSLESS if DASH fails
                    if (quality !== 'LOSSLESS') {
                        console.warn('Falling back to LOSSLESS (16-bit) download.');
                        return this.downloadTrack(id, 'LOSSLESS', filename, options);
                    }
                    throw dashError;
                }
            } else {
                const response = await fetch(streamUrl, {
                    cache: 'no-store',
                    signal: options.signal,
                });

                if (!response.ok) {
                    throw new Error(`Fetch failed: ${response.status}`);
                }

                // ... (standard handling for Content-Length and body reader)
                const contentLength = response.headers.get('Content-Length');
                const totalBytes = contentLength ? parseInt(contentLength, 10) : 0;

                let receivedBytes = 0;

                if (response.body && onProgress) {
                    const reader = response.body.getReader();
                    const chunks = [];

                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;

                        if (value) {
                            chunks.push(value);
                            receivedBytes += value.byteLength;

                            onProgress({
                                stage: 'downloading',
                                receivedBytes,
                                totalBytes: totalBytes || undefined,
                            });
                        }
                    }

                    blob = new Blob(chunks, { type: response.headers.get('Content-Type') || 'audio/flac' });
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

            // Add metadata if track information is provided
            if (track) {
                if (onProgress) {
                    onProgress({
                        stage: 'processing',
                        message: 'Adding metadata...',
                    });
                }
                blob = await addMetadataToAudio(blob, track, this, quality);
            }

            // Detect actual format and fix filename extension if needed
            const detectedExtension = await getExtensionFromBlob(blob);
            let finalFilename = filename;

            // Replace extension if it doesn't match detected format
            const currentExtension = filename.split('.').pop()?.toLowerCase();
            if (currentExtension && currentExtension !== detectedExtension) {
                finalFilename = filename.replace(/\.[^.]+$/, `.${detectedExtension}`);
            }

            this.triggerDownload(blob, finalFilename);
        } catch (error) {
            if (error.name === 'AbortError') {
                throw error;
            }
            console.error('Download failed:', error);
            if (error.message === RATE_LIMIT_ERROR_MESSAGE) {
                throw error;
            }
            throw new Error('Download failed. The stream may require a proxy.');
        }
    }

    triggerDownload(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    getCoverUrl(id, size = '320') {
        if (!id) {
            return "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3Crect width='1' height='1' fill='%23151715'/%3E%3C/svg%3E";
        }

        if (typeof id === 'string' && (id.startsWith('http') || id.startsWith('blob:') || id.startsWith('assets/') || id.startsWith('/assets/'))) {
            return id.startsWith('assets/') ? `/${id}` : id;
        }

        const validSizes = ['80', '160', '320', '640', '1280'];
        let s = String(size);
        if (!validSizes.includes(s)) {
            const num = parseInt(s, 10);
            s = isNaN(num) ? '320' : (num <= 80 ? '80' : num <= 240 ? '160' : num <= 480 ? '320' : num <= 960 ? '640' : '1280');
        }

        const formattedId = id.replace(/-/g, '/');
        return `https://resources.tidal.com/images/${formattedId}/${s}x${s}.jpg`;
    }

    getArtistPictureUrl(id, size = '320') {
        if (!id) {
            return "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3Crect width='1' height='1' fill='%23151715'/%3E%3C/svg%3E";
        }

        if (typeof id === 'string' && (id.startsWith('http') || id.startsWith('blob:') || id.startsWith('assets/') || id.startsWith('/assets/'))) {
            return id.startsWith('assets/') ? `/${id}` : id;
        }

        // Tidal artist assets do not support 640x640 or 1280x1280 (returns 403). Safe sizes: 80, 160, 320.
        let s = String(size);
        if (s === '640' || s === '1280' || s === '750') {
            s = '320';
        } else if (!['80', '160', '320'].includes(s)) {
            const num = parseInt(s, 10);
            s = isNaN(num) ? '320' : (num <= 80 ? '80' : num <= 160 ? '160' : '320');
        }

        const formattedId = id.replace(/-/g, '/');
        return `https://resources.tidal.com/images/${formattedId}/${s}x${s}.jpg`;
    }

    async getRadioStations({ tag = '', query = '', limit = 30 } = {}) {
        const cacheKey = `radio_stations_${tag}_${query}_${limit}`;
        const cached = this.cache.get(cacheKey);
        if (cached) return cached;

        const mirrors = [
            'https://de1.api.radio-browser.info',
            'https://nl1.api.radio-browser.info',
            'https://at1.api.radio-browser.info'
        ];

        let path = '';
        if (query) {
            path = `/json/stations/byname/${encodeURIComponent(query)}?hidebroken=true&order=clickcount&reverse=true&limit=${limit}`;
        } else if (tag && tag !== 'all') {
            path = `/json/stations/search?tag=${encodeURIComponent(tag)}&hidebroken=true&order=clickcount&reverse=true&limit=${limit}`;
        } else {
            path = `/json/stations/topclick/${limit}`;
        }

        for (const mirror of mirrors) {
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 6000);
                const res = await fetch(`${mirror}${path}`, {
                    signal: controller.signal,
                    headers: { 'User-Agent': 'TunesApp/2.0' }
                });
                clearTimeout(timeoutId);
                if (!res.ok) continue;
                const rawStations = await res.json();
                const normalized = rawStations
                    .filter(s => s && (s.url_resolved || s.url) && !s.url_resolved?.endsWith('.m3u8'))
                    .map(s => this._normalizeRadioStation(s));

                this.cache.set(cacheKey, normalized, 1000 * 60 * 10);
                return normalized;
            } catch (err) {
                console.warn(`[RadioAPI] Mirror ${mirror} failed:`, err.message);
            }
        }
        return [];
    }

    _normalizeRadioStation(s) {
        const title = (s.name || 'Live Station').trim();
        const tags = (s.tags || '').split(',').map(t => t.trim()).filter(Boolean);
        const genre = tags.slice(0, 2).join(' / ').toUpperCase() || (s.country ? s.country.toUpperCase() : 'LIVE RADIO');
        const streamUrl = s.url_resolved || s.url;
        const bitrate = s.bitrate ? `${s.bitrate} kbps` : (s.codec || 'Live');
        const country = s.country || 'Global';

        return {
            id: `radio_${s.stationuuid || Math.random().toString(36).slice(2)}`,
            title: title,
            artist: `${country} • ${bitrate}`,
            artists: [{ id: 'radio', name: country }],
            album: {
                id: `radio_stream_${s.stationuuid || ''}`,
                title: genre,
                cover: s.favicon && s.favicon.startsWith('http') ? s.favicon : ''
            },
            audioUrl: streamUrl,
            duration: Infinity,
            isRadio: true,
            codec: s.codec,
            bitrate: s.bitrate,
            country: s.country,
            countryCode: s.countrycode,
            votes: s.votes,
            clickcount: s.clickcount,
            tags: tags,
            homepage: s.homepage
        };
    }

    async clearCache() {
        await this.cache.clear();
        this.streamCache.clear();
    }

    getCacheStats() {
        return {
            ...this.cache.getCacheStats(),
            streamUrls: this.streamCache.size,
        };
    }
}