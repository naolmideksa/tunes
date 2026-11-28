//js/ui.js
import { isOnline } from './networkMonitor.js';
import {
    showNotification,
    getDownloadedCatalog,
    removeFromDownloadedCatalog,
    removeAlbumFromDownloadedCatalog,
    getActiveDownloads,
    subscribeDownloads,
    cancelDownloadJob,
    dismissCompletedDownloadJob,
} from './downloads.js';
import {
    SVG_PLAY,
    SVG_DOWNLOAD,
    SVG_MENU,
    SVG_CLOCK,
    SVG_HEART,
    SVG_VOLUME,
    SVG_MUTE,
    formatTime,
    createPlaceholder,
    trackDataStore,
    hasExplicitContent,
    getTrackArtists,
    getTrackTitle,
    getTrackYearDisplay,
    createQualityBadgeHTML,
    calculateTotalDuration,
    formatDuration,
    escapeHtml,
    showConfirmDialog,
    copyToClipboard,
    hapticLight,
    hapticMedium,
} from './utils.js';
import { openLyricsFullscreen, closeLyricsFullscreen, isLyricsOpen } from './lyrics.js';
import { fullscreenBackground } from './fullscreen-background.js';
import {
    recentActivityManager,
    backgroundSettings,
    cardSettings,
    homePageSettings,
    streamingQualitySettings,
} from './storage.js';
import { authManager } from './accounts/auth.js';
import { buildAccountPageData, getAvatarUrl } from './accounts/profile.js';
import { db } from './db.js';
import { getVibrantColorFromImage } from './vibrant-color.js';
import { syncManager } from './accounts/supabaseSync.js';
import { navigate } from './router.js';
import { apiUrl, isNative } from './platform.js';

function sortTracks(tracks, sortType) {
    if (sortType === 'custom') return [...tracks];
    const sorted = [...tracks];
    switch (sortType) {
        case 'added-newest':
            return sorted.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
        case 'added-oldest':
            return sorted.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
        case 'title':
            return sorted.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
        case 'artist':
            return sorted.sort((a, b) => {
                const artistA = a.artist?.name || a.artists?.[0]?.name || '';
                const artistB = b.artist?.name || b.artists?.[0]?.name || '';
                return artistA.localeCompare(artistB);
            });
        case 'album':
            return sorted.sort((a, b) => {
                const albumA = a.album?.title || '';
                const albumB = b.album?.title || '';
                const albumCompare = albumA.localeCompare(albumB);
                if (albumCompare !== 0) return albumCompare;
                const trackNumA = a.trackNumber || a.position || 0;
                const trackNumB = b.trackNumber || b.position || 0;
                return trackNumA - trackNumB;
            });
        default:
            return sorted;
    }
}

export const CURATED_HOME_PLAYLISTS = [
    { uuid: 'edf3b7d2-cb42-41d7-93c0-afa2a395521b', title: "Top Hits", coverUrl: '/assets/playlists/playlist-1.webp' },
    { uuid: '1ce1dc84-2b53-44fa-ba84-f7241f98f00d', title: 'Night Drive', coverUrl: '/assets/playlists/playlist-2.webp' },
    { uuid: '19bbde7f-1fa0-4822-b285-fcbce44a18c4', title: 'Hip-Hop Hits', coverUrl: '/assets/playlists/playlist-3.webp' },
    { uuid: 'f2e0f969-2e48-49bc-b03f-9354ad50fe14', title: 'Lo-Fi Beats', coverUrl: '/assets/playlists/playlist-4.webp' },
    { uuid: '3dd419f2-ab69-4c94-b418-9e8f7595c684', title: 'R&B Hits', coverUrl: '/assets/playlists/playlist-5.webp' },
    { uuid: '870b1baa-a778-4e9e-9f02-2bc27775701b', title: 'Workout Hits', coverUrl: '/assets/playlists/playlist-6.webp' },
    { uuid: '0d718050-bb32-46b5-a7c4-e76b667473fa', title: 'Electronic Dance', coverUrl: '/assets/playlists/playlist-7.webp' },
    { uuid: '53ba44bb-dcab-42fb-9419-5040b2d3233d', title: 'Indie Pop', coverUrl: '/assets/playlists/playlist-8.webp' },
    { uuid: 'ae24e029-6024-4fc4-9c83-f77487a77bc7', title: 'Coffee & Chill', coverUrl: '/assets/playlists/playlist-9.webp' },
    { uuid: '1b418bb8-90a7-4f87-901d-707993838346', title: 'Fresh Finds', coverUrl: '/assets/playlists/playlist-10.webp' },
    { uuid: '36ea71a8-445e-41a4-82ab-6628c581535d', title: 'Pop Hits', coverUrl: '/assets/playlists/playlist-11.webp' },
    { uuid: '5d287640-c384-44b1-bf73-d9c97d46f241', title: 'Dance Hits', coverUrl: '/assets/playlists/playlist-12.webp' },
    { uuid: '7ab5d2b6-93fb-4181-a008-a1d18e2cebfa', title: 'Study Station', coverUrl: '/assets/playlists/playlist-13.webp' },
    { uuid: 'cd1d80e2-43c3-45c8-8f10-9a8c91b7777e', title: 'LoFi Dreaming', coverUrl: '/assets/playlists/playlist-14.webp' }
];

export class UIRenderer {
    constructor(api, player) {
        this.api = api;
        this.player = player;
        this.currentTrack = null;
        this.searchAbortController = null;
        this.vibrantColorCache = new Map();
        this.visualizer = null;
        this._pageHtmlCache = new Map();
        this._pageDataCache = new Map();
        this._homeDataCache = { songs: null, albums: null, artists: null, songsTime: 0, albumsTime: 0, artistsTime: 0 };
        this._homeSessionRefreshed = false;
        this._forceHomeRefresh = false;
        this._homeRefreshAbort = null;
        this._scrollPositions = {};
        this._currentPageId = null;
        this._activeRootTab = 'home';
    }

    // Helper for Heart Icon
    createHeartIcon(filled = false) {
        if (filled) {
            return SVG_HEART.replace('class="heart-icon"', 'class="heart-icon filled"');
        }
        return SVG_HEART;
    }

    // Helper for Modern Apple Music Favorite Star Icon (iOS 17/18 / 2026)
    createStarIcon(filled = false) {
        if (filled) {
            return '<svg class="star-icon filled" width="24" height="24" viewBox="0 0 24 24" fill="#ffd60a" stroke="#ffd60a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>';
        }
        return '<svg class="star-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>';
    }

    async extractAndApplyColor(url) {
        if (!backgroundSettings.isEnabled() || !url) {
            this.resetVibrantColor();
            return;
        }

        // Check cache first
        if (this.vibrantColorCache.has(url)) {
            const cachedColor = this.vibrantColorCache.get(url);
            if (cachedColor) {
                this.setVibrantColor(cachedColor);
                return;
            }
        }

        const img = new Image();
        img.crossOrigin = 'Anonymous';
        // Add cache buster to bypass opaque response in cache
        const separator = url.includes('?') ? '&' : '?';
        img.src = `${url}${separator}not-from-cache-please`;

        img.onload = () => {
            try {
                const color = getVibrantColorFromImage(img);
                if (color) {
                    this.vibrantColorCache.set(url, color);
                    this.setVibrantColor(color);
                } else {
                    this.vibrantColorCache.set(url, null);
                    this.resetVibrantColor();
                }
            } catch {
                this.vibrantColorCache.set(url, null);
                this.resetVibrantColor();
            }
        };

        img.onerror = () => {
            this.vibrantColorCache.set(url, null);
            this.resetVibrantColor();
        };
    }

    async updateLikeState(element, type, id) {
        if (!element) return;
        const isLiked = await db.isFavorite(type, id);
        const btn = element.id === 'fs-like-btn' || element.classList?.contains('apple-like-btn')
            ? element
            : (element.querySelector?.('#fs-like-btn') || element.querySelector?.('.like-btn') || (element.classList?.contains('like-btn') ? element : null));
        if (btn) {
            btn.innerHTML = this.createHeartIcon(isLiked);
            btn.classList.toggle('active', isLiked);
            btn.title = isLiked ? 'Remove from Liked' : 'Add to Liked';
        }
    }

    setCurrentTrack(track) {
        this.currentTrack = track;
        this.updateGlobalTheme();

        const likeBtn = document.getElementById('now-playing-like-btn');
        const addPlaylistBtn = document.getElementById('now-playing-add-playlist-btn');
        const mobileAddPlaylistBtn = document.getElementById('mobile-add-playlist-btn');
        const lyricsBtn = document.getElementById('toggle-lyrics-btn');
        const fsLikeBtn = document.getElementById('fs-like-btn');
        const fsAddPlaylistBtn = document.getElementById('fs-add-playlist-btn');

        if (track) {
            const isLocal = track.isLocal;
            const isTracker = track.isTracker || (track.id && String(track.id).startsWith('tracker-'));
            const shouldHideLikes = isLocal || isTracker;

            if (likeBtn) {
                if (shouldHideLikes) {
                    likeBtn.style.display = 'none';
                } else {
                    likeBtn.style.display = 'flex';
                    this.updateLikeState(likeBtn.parentElement, 'track', track.id);
                }
            }

            // For tracker tracks: show add playlist, hide lyrics
            // For normal tracks: hide add playlist, show lyrics (unless local)
            if (addPlaylistBtn) {
                if (isTracker) {
                    addPlaylistBtn.style.removeProperty('display');
                    addPlaylistBtn.style.display = 'flex';
                } else {
                    addPlaylistBtn.style.setProperty('display', 'none', 'important');
                }
            }
            if (mobileAddPlaylistBtn) {
                if (isTracker) {
                    mobileAddPlaylistBtn.style.removeProperty('display');
                    mobileAddPlaylistBtn.style.display = 'flex';
                } else {
                    mobileAddPlaylistBtn.style.setProperty('display', 'none', 'important');
                }
            }
            if (lyricsBtn) {
                if (isLocal || isTracker) lyricsBtn.style.display = 'none';
                else lyricsBtn.style.removeProperty('display');
            }

            if (fsLikeBtn) {
                if (shouldHideLikes) {
                    fsLikeBtn.style.display = 'none';
                } else {
                    fsLikeBtn.style.display = 'flex';
                    this.updateLikeState(fsLikeBtn.parentElement, 'track', track.id);
                }
            }
            if (fsAddPlaylistBtn) {
                if (shouldHideLikes) fsAddPlaylistBtn.style.display = 'none';
                else fsAddPlaylistBtn.style.display = 'flex';
            }
        } else {
            if (likeBtn) likeBtn.style.display = 'none';
            if (addPlaylistBtn) addPlaylistBtn.style.setProperty('display', 'none', 'important');
            if (mobileAddPlaylistBtn) mobileAddPlaylistBtn.style.setProperty('display', 'none', 'important');
            if (lyricsBtn) lyricsBtn.style.display = 'none';
            if (fsLikeBtn) fsLikeBtn.style.display = 'none';
            if (fsAddPlaylistBtn) fsAddPlaylistBtn.style.display = 'none';
        }
    }

    updateGlobalTheme() {
        // Check if we are currently viewing an album page
        const isAlbumPage = document.getElementById('page-album').classList.contains('active');

        if (isAlbumPage) {
            // The album page render logic handles its own coloring.
            // We shouldn't override it here.
            return;
        }

        if (backgroundSettings.isEnabled() && this.currentTrack?.album?.cover) {
            this.extractAndApplyColor(this.api.getCoverUrl(this.currentTrack.album.cover, '80'));
        } else {
            this.resetVibrantColor();
        }
    }

    createExplicitBadge() {
        return '<span class="explicit-badge" title="Explicit">E</span>';
    }

    adjustTitleFontSize(element, text) {
        element.classList.remove('long-title', 'very-long-title');
        if (!text) return;
        if (text.length > 40) {
            element.classList.add('very-long-title');
        } else if (text.length > 25) {
            element.classList.add('long-title');
        }
    }

    createTrackItemHTML(track, index, showCover = false, hasMultipleDiscs = false, useTrackNumber = false) {
        const isUnavailable = track.isUnavailable;
        const coverSrc = track.album?.cover
            ? this.api.getCoverUrl(track.album.cover)
            : (track.artist?.picture
                ? this.api.getArtistPictureUrl(track.artist.picture)
                : '/assets/default.png');
        const trackImageHTML = showCover
            ? `<img src="${coverSrc}" alt="Track Cover" class="track-item-cover" loading="lazy" data-cover-id="${track.album?.cover || ''}" onerror="window.__imgErr(this)">`
            : '';

        let displayIndex;
        if (hasMultipleDiscs && !showCover) {
            const discNum = track.volumeNumber ?? track.discNumber ?? 1;
            displayIndex = `${discNum}-${track.trackNumber}`;
        } else if (useTrackNumber && track.trackNumber) {
            displayIndex = track.trackNumber;
        } else {
            displayIndex = index + 1;
        }

        const trackNumberHTML = `<div class="track-number">${showCover ? trackImageHTML : displayIndex}</div>`;
        const explicitBadge = hasExplicitContent(track) ? this.createExplicitBadge() : '';
        const qualityBadge = createQualityBadgeHTML(track);
        const trackArtists = getTrackArtists(track);
        const trackTitle = getTrackTitle(track);
        const isCurrentTrack = this.player?.currentTrack?.id === track.id;

        if (track.isLocal) {
            showCover = false;
        }

        const yearDisplay = getTrackYearDisplay(track);

        const actionsHTML = isUnavailable
            ? ''
            : `
            <button class="track-menu-btn" type="button" title="More options" ${track.isLocal ? 'style="display:none"' : ''}>
                ${SVG_MENU}
            </button>
        `;

        return `
            <div class="track-item ${isCurrentTrack ? 'playing' : ''} ${isUnavailable ? 'unavailable' : ''}" 
                 data-track-id="${track.id}" 
                 ${track.isLocal ? 'data-is-local="true"' : ''}
                 ${isUnavailable ? 'title="This track is currently unavailable"' : ''}>
                ${trackNumberHTML}
                <div class="track-item-info">
                    <div class="track-item-details">
                        <div class="title">
                            ${escapeHtml(trackTitle)}
                            ${explicitBadge}
                            ${qualityBadge}
                        </div>
                        <div class="artist">${escapeHtml(trackArtists)}${yearDisplay}</div>
                    </div>
                </div>
                <div class="track-item-duration">${isUnavailable ? '--:--' : track.duration ? formatTime(track.duration) : '--:--'}</div>
                <div class="track-item-actions">
                    ${actionsHTML}
                </div>
            </div>
        `;
    }

    createBaseCardHTML({
        type,
        id,
        href,
        title,
        subtitle,
        imageHTML,
        actionButtonsHTML,
        isCompact,
        extraAttributes = '',
        extraClasses = '',
    }) {
        const playBtnHTML =
            type !== 'artist'
                ? `
            <button class="play-btn card-play-btn" data-action="play-card" data-type="${type}" data-id="${id}" title="Play">
                ${SVG_PLAY}
            </button>
            <button class="card-menu-btn" data-action="card-menu" data-type="${type}" data-id="${id}" title="Menu">
                ${SVG_MENU}
            </button>
        `
                : '';

        const cardContent = `
            <div class="card-info">
                <h4 class="card-title">${title}</h4>
                ${subtitle ? `<p class="card-subtitle">${subtitle}</p>` : ''}
            </div>`;

        // In compact mode, move the play button outside the wrapper to position it on the right side of the card
        const buttonsInWrapper = !isCompact ? playBtnHTML : '';
        const buttonsOutside = isCompact ? playBtnHTML : '';

        return `
            <div class="card ${extraClasses} ${isCompact ? 'compact' : ''}" data-${type}-id="${id}" data-href="${href}" style="cursor: pointer;" ${extraAttributes}>
                <div class="card-image-wrapper">
                    ${imageHTML}
                    ${actionButtonsHTML}
                    ${buttonsInWrapper}
                </div>
                ${cardContent}
                ${buttonsOutside}
            </div>
        `;
    }

    createPlaylistCardHTML(playlist, eagerLoad = false) {
        // Use squareImage first, then image, but only if they're valid UUIDs/IDs (not empty strings)
        let imageId = playlist.squareImage || playlist.image;
        // Only use UUID as last resort if no valid image ID exists
        if (!imageId || imageId === playlist.uuid) {
            imageId = playlist.uuid;
        }
        const isCompact = cardSettings.isCompactAlbum();
        const loadingAttr = eagerLoad ? 'eager' : 'lazy';
        const fetchPriority = eagerLoad ? 'fetchpriority="high"' : '';
        const coverUrl = this.api.getCoverUrl(imageId);

        return this.createBaseCardHTML({
            type: 'playlist',
            id: playlist.uuid,
            href: `/playlist/${playlist.uuid}`,
            title: playlist.title,
            subtitle: `${playlist.numberOfTracks || 0} track${(playlist.numberOfTracks || 0) !== 1 ? 's' : ''}`,
            imageHTML: `<img src="${coverUrl}" alt="${playlist.title}" class="card-image" loading="${loadingAttr}" ${fetchPriority} onerror="window.__imgErr(this)">`,
            actionButtonsHTML: `
                <button class="like-btn card-like-btn" data-action="toggle-like" data-type="playlist" title="Add to Liked">
                    ${this.createHeartIcon(false)}
                </button>
            `,
            isCompact,
        });
    }

    createFolderCardHTML(folder) {
        const imageSrc = folder.cover || 'assets/folder.png';
        const isCompact = cardSettings.isCompactAlbum();

        return this.createBaseCardHTML({
            type: 'folder',
            id: folder.id,
            href: `/folder/${folder.id}`,
            title: escapeHtml(folder.name),
            subtitle: `${folder.playlists ? folder.playlists.length : 0} playlists`,
            imageHTML: `<img src="${imageSrc}" alt="${escapeHtml(folder.name)}" class="card-image" loading="lazy" onerror="window.__imgErr(this,'assets/folder.png')">`,
            actionButtonsHTML: '',
            isCompact,
        });
    }

    createMixCardHTML(mix) {
        const imageSrc = mix.cover || '/assets/default.png';
        const description = mix.subTitle || mix.description || '';
        const isCompact = cardSettings.isCompactAlbum();

        return this.createBaseCardHTML({
            type: 'mix',
            id: mix.id,
            href: `/mix/${mix.id}`,
            title: mix.title,
            subtitle: description,
            imageHTML: `<img src="${imageSrc}" alt="${mix.title}" class="card-image" loading="lazy">`,
            actionButtonsHTML: `
                <button class="like-btn card-like-btn" data-action="toggle-like" data-type="mix" title="Add to Liked">
                    ${this.createHeartIcon(false)}
                </button>
            `,
            isCompact,
        });
    }

    createUserPlaylistCardHTML(playlist) {
        let imageHTML = '';
        if (playlist.cover) {
            imageHTML = `<img src="${playlist.cover}" alt="${playlist.name}" class="card-image" loading="lazy">`;
        } else {
            const tracks = playlist.tracks || [];
            let uniqueCovers = playlist.images || [];
            const seenCovers = new Set(uniqueCovers);

            if (uniqueCovers.length === 0) {
                for (const track of tracks) {
                    const cover = track.album?.cover;
                    if (cover && !seenCovers.has(cover)) {
                        seenCovers.add(cover);
                        uniqueCovers.push(cover);
                        if (uniqueCovers.length >= 4) break;
                    }
                }
            }

            if (uniqueCovers.length >= 2) {
                const count = Math.min(uniqueCovers.length, 4);
                const itemsClass = count < 4 ? `items-${count}` : '';
                const covers = uniqueCovers.slice(0, 4);
                imageHTML = `
                    <div class="card-image card-collage ${itemsClass}">
                        ${covers.map((cover) => `<img src="${this.api.getCoverUrl(cover)}" alt="" loading="lazy">`).join('')}
                    </div>
                `;
            } else if (uniqueCovers.length > 0) {
                imageHTML = `<img src="${this.api.getCoverUrl(uniqueCovers[0])}" alt="${playlist.name}" class="card-image" loading="lazy">`;
            } else {
                imageHTML = `<img src="/assets/default.png" alt="${playlist.name}" class="card-image" loading="lazy">`;
            }
        }

        const isCompact = cardSettings.isCompactAlbum();

        return this.createBaseCardHTML({
            type: 'user-playlist', // Note: data-type logic in base might need adjustment if it uses this for buttons.
            // Actually Base uses type for data attributes. play-card uses data-type="user-playlist" which is correct.
            id: playlist.id,
            href: `/userplaylist/${playlist.id}`,
            title: escapeHtml(playlist.name),
            subtitle: (() => { const c = playlist.tracks ? playlist.tracks.length : playlist.numberOfTracks || 0; return `${c} track${c !== 1 ? 's' : ''}`; })(),
            imageHTML: imageHTML,
            actionButtonsHTML: `
                <button class="edit-playlist-btn" data-action="edit-playlist" title="Edit Playlist">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>
                        <path d="m15 5 4 4"/>
                    </svg>
                </button>
            `,
            isCompact,
            extraAttributes: 'draggable="true"',
            extraClasses: 'user-playlist',
        });
    }

    createAlbumCardHTML(album) {
        const explicitBadge = hasExplicitContent(album) ? this.createExplicitBadge() : '';
        const qualityBadge = createQualityBadgeHTML(album);
        let yearDisplay = '';
        if (album.releaseDate) {
            const date = new Date(album.releaseDate);
            if (!isNaN(date.getTime())) yearDisplay = `${date.getFullYear()}`;
        }

        let typeLabel = '';
        if (album.type === 'EP') typeLabel = ' • EP';
        else if (album.type === 'SINGLE') typeLabel = ' • Single';

        const isCompact = cardSettings.isCompactAlbum();

        return this.createBaseCardHTML({
            type: 'album',
            id: album.id,
            href: `/album/${album.id}`,
            title: `${escapeHtml(album.title)} ${explicitBadge} ${qualityBadge}`,
            subtitle: `${escapeHtml(album.artist?.name ?? '')} • ${yearDisplay}${typeLabel}`,
            imageHTML: `<img src="${this.api.getCoverUrl(album.cover)}" alt="${escapeHtml(album.title)}" class="card-image" loading="lazy" data-cover-id="${album.cover || ''}" onerror="window.__imgErr(this)">`,
            actionButtonsHTML: `
                <button class="like-btn card-like-btn" data-action="toggle-like" data-type="album" title="Add to Liked">
                    ${this.createHeartIcon(false)}
                </button>
            `,
            isCompact,
            extraClasses: 'boxy-album-card',
        });
    }

    createArtistCardHTML(artist) {
        const isCompact = cardSettings.isCompactArtist();

        return this.createBaseCardHTML({
            type: 'artist',
            id: artist.id,
            href: `/artist/${artist.id}`,
            title: escapeHtml(artist.name),
            subtitle: 'Artist',
            imageHTML: `<img src="${this.api.getArtistPictureUrl(artist.picture)}" alt="${escapeHtml(artist.name)}" class="card-image" loading="lazy" data-cover-id="${artist.picture || ''}" onerror="window.__imgErr(this)">`,
            actionButtonsHTML: `
                <button class="like-btn card-like-btn" data-action="toggle-like" data-type="artist" title="Add to Liked">
                    ${this.createHeartIcon(false)}
                </button>
            `,
            isCompact,
            extraClasses: 'artist',
        });
    }

    createBoxyArtistCardHTML(artist) {
        const id = artist.id || '';
        const name = artist.name || '';
        let picUrl = artist.pictureUrl || '';
        if (picUrl && picUrl.includes('640x640')) {
            picUrl = picUrl.replace('640x640', '750x750');
        }
        if (!picUrl && artist.picture) {
            picUrl = this.api.getArtistPictureUrl(artist.picture, '750');
        }
        const hasCover = Boolean(picUrl);

        return `
            <div class="card boxy-artist-card" data-artist-id="${id}" data-href="/artist/${id}" ${hasCover ? 'data-has-cover="true"' : ''} style="cursor: pointer;">
                <div class="artist-bg-image" ${hasCover ? `style="background-image: url('${picUrl}')"` : ''}></div>
                <div class="artist-gradient-overlay"></div>
                <div class="artist-content">
                    <span class="artist-badge">ARTIST</span>
                    <h3 class="artist-name">${escapeHtml(name)}</h3>
                </div>
            </div>
        `;
    }

    createBoxyArtistSkeletons(count = 8) {
        return Array.from({ length: count }, () => `
            <div class="card boxy-artist-card is-skeleton">
                <div class="artist-gradient-overlay"></div>
                <div class="artist-content">
                    <span class="artist-badge" style="opacity: 0.5;">ARTIST</span>
                    <h3 class="artist-name"></h3>
                </div>
            </div>
        `).join('');
    }

    createBoxyPlaylistCardHTML(playlist) {
        const uuid = playlist.uuid || '';
        const title = playlist.title || 'Playlist';
        const coverUrl = playlist.coverUrl || '/assets/default.png';

        return `
            <div class="card boxy-artist-card boxy-playlist-card" data-playlist-id="${uuid}" data-href="/playlist/${uuid}" data-has-cover="true" style="cursor: pointer;">
                <div class="artist-bg-image" style="background-image: url('${coverUrl}')"></div>
                <div class="artist-gradient-overlay"></div>
                <div class="artist-content">
                    <h3 class="artist-name" title="${escapeHtml(title)}">${escapeHtml(title)}</h3>
                </div>
            </div>
        `;
    }

    createBoxySongCardHTML(track) {
        const id = track.id || '';
        const title = getTrackTitle(track) || track.title || '';
        const artist = getTrackArtists(track) || track.artist?.name || track.artists?.[0]?.name || '';
        const coverId = track.album?.cover || track.cover || '';
        const coverUrl = coverId ? this.api.getCoverUrl(coverId, '640') : '';
        const hasCover = Boolean(coverUrl);

        return `
            <div class="card boxy-artist-card boxy-song-card" data-track-id="${id}" style="cursor: pointer;">
                <div class="artist-bg-image" ${hasCover ? `style="background-image: url('${coverUrl}')"` : ''}></div>
                <div class="artist-gradient-overlay"></div>
                <div class="song-play-overlay">
                    <div class="song-play-btn-circle">
                        <span class="material-symbols-rounded" style="font-size: 1.5rem; margin-left: 2px;">play_arrow</span>
                    </div>
                </div>
                <div class="artist-content">
                    <span class="artist-badge" style="color: #00e5ff;">SONG</span>
                    <h3 class="artist-name" title="${escapeHtml(title)}">${escapeHtml(title)}</h3>
                    <p class="song-subartist" title="${escapeHtml(artist)}">${escapeHtml(artist)}</p>
                </div>
            </div>
        `;
    }

    createBoxySongSkeletons(count = 8) {
        return Array.from({ length: count }, () => `
            <div class="card boxy-artist-card boxy-song-card is-skeleton">
                <div class="artist-gradient-overlay"></div>
                <div class="artist-content">
                    <span class="artist-badge" style="opacity: 0.5; color: #00e5ff;">SONG</span>
                    <h3 class="artist-name"></h3>
                    <div class="song-subartist" style="width: 50%; height: 0.65rem; border-radius: 2px; background: rgba(220,220,197,0.08); margin-top: 3px;"></div>
                </div>
            </div>
        `).join('');
    }

    createBoxyTrackRowHTML(track, index, showCover = true) {
        const id = track.id || '';
        const title = getTrackTitle(track) || track.title || '';
        const artist = getTrackArtists(track) || track.artist?.name || track.artists?.[0]?.name || '';
        const coverId = track.album?.cover || track.cover || '';
        const coverUrl = coverId ? this.api.getCoverUrl(coverId, '160') : '/assets/default.png';
        const isCurrentTrack = this.player?.currentTrack?.id === track.id;
        const explicitBadge = hasExplicitContent(track) ? this.createExplicitBadge() : '';

        const thumbHTML = showCover ? `
                <div class="boxy-track-thumb-wrap">
                    <img src="${coverUrl}" alt="" class="boxy-track-thumb" loading="lazy" onerror="window.__imgErr(this)">
                    <div class="boxy-track-play-hover">
                        <span class="material-symbols-rounded">play_arrow</span>
                    </div>
                </div>` : '';

        const durationHTML = track.duration ? `<div class="boxy-track-duration">${formatTime(track.duration)}</div>` : '';

        return `
            <div class="track-item boxy-track-row ${isCurrentTrack ? 'playing' : ''}" data-track-id="${id}">
                <span class="boxy-track-rank">${String(index + 1).padStart(2, '0')}</span>
                ${thumbHTML}
                <div class="boxy-track-info">
                    <div class="boxy-track-title" title="${escapeHtml(title)}">
                        <span>${escapeHtml(title)}</span>${explicitBadge}
                    </div>
                    <div class="boxy-track-artist" title="${escapeHtml(artist)}">${escapeHtml(artist)}</div>
                </div>
                ${durationHTML}
                <button class="track-menu-btn boxy-track-menu" type="button" title="More options">
                    ${SVG_MENU}
                </button>
            </div>
        `;
    }

    createBoxyTrackSkeletons(count = 10, showCover = true) {
        return Array.from({ length: count }, (_, i) => `
            <div class="track-item boxy-track-row is-skeleton">
                <span class="boxy-track-rank">${String(i + 1).padStart(2, '0')}</span>
                ${showCover ? `
                <div class="boxy-track-thumb-wrap">
                    <div class="boxy-track-thumb"></div>
                </div>` : ''}
                <div class="boxy-track-info">
                    <div class="boxy-track-title" style="width: 62%; height: 0.85rem;"></div>
                    <div class="boxy-track-artist" style="width: 38%; height: 0.7rem; margin-top: 3px;"></div>
                </div>
            </div>
        `).join('');
    }

    createSkeletonTrack(showCover = false) {
        return `
            <div class="skeleton-track">
                ${showCover ? '<div class="skeleton skeleton-track-cover"></div>' : '<div class="skeleton skeleton-track-number"></div>'}
                <div class="skeleton-track-info">
                    <div class="skeleton-track-details">
                        <div class="skeleton skeleton-track-title"></div>
                        <div class="skeleton skeleton-track-artist"></div>
                    </div>
                </div>
                <div class="skeleton skeleton-track-duration"></div>
            </div>
        `;
    }

    createSkeletonCard(isArtist = false) {
        return `
            <div class="skeleton-card ${isArtist ? 'artist' : ''}">
                <div class="skeleton skeleton-card-image"></div>
                <div class="skeleton skeleton-card-title"></div>
                ${!isArtist ? '<div class="skeleton skeleton-card-subtitle"></div>' : ''}
            </div>
        `;
    }

    createTrackListHeaderHTML() {
        return `
            <div class="track-list-header">
                <span class="track-header-num" style="width: 40px; text-align: center;">#</span>
                <span class="track-header-title">Title</span>
                <span class="duration-header" style="display: flex; justify-content: flex-end; align-items: center;" title="Duration">${SVG_CLOCK}</span>
                <span class="track-header-actions" style="width: 40px;"></span>
            </div>
        `;
    }

    createSkeletonTracks(count = 5, showCover = false) {
        return `<div class="skeleton-container">${Array(count)
            .fill(0)
            .map(() => this.createSkeletonTrack(showCover))
            .join('')}</div>`;
    }

    createSkeletonCards(count = 6, isArtist = false) {
        return `<div class="card-grid">${Array(count)
            .fill(0)
            .map(() => this.createSkeletonCard(isArtist))
            .join('')}</div>`;
    }

    /** Skeletons for horizontal scroll rows (home albums/artists) — no grid wrapper */
    createSkeletonScrollCards(count = 6, isArtist = false) {
        return Array(count)
            .fill(0)
            .map(() => `
                <div class="skeleton-scroll-card ${isArtist ? 'artist' : ''}">
                    <div class="skeleton skeleton-card-image"></div>
                    <div class="skeleton skeleton-card-title"></div>
                    ${!isArtist ? '<div class="skeleton skeleton-card-subtitle"></div>' : ''}
                </div>
            `)
            .join('');
    }

    setupSearchClearButton(inputElement, clearBtnSelector = '.search-clear-btn') {
        if (!inputElement) return;

        const clearBtn = inputElement.parentElement?.querySelector(clearBtnSelector);
        if (!clearBtn) return;

        // Remove old listener if exists
        const oldListener = clearBtn._clearListener;
        if (oldListener) clearBtn.removeEventListener('click', oldListener);

        // Toggle visibility based on input value
        const toggleVisibility = () => {
            clearBtn.style.display = inputElement.value.trim() ? 'flex' : 'none';
        };

        // Clear input on click
        const clearListener = () => {
            inputElement.value = '';
            inputElement.dispatchEvent(new Event('input'));
            inputElement.focus();
        };

        inputElement.addEventListener('input', toggleVisibility);
        clearBtn._clearListener = clearListener;
        clearBtn.addEventListener('click', clearListener);
    }

    setupTracklistSearch(
        searchInputId = 'track-list-search-input',
        tracklistContainerId = 'playlist-detail-tracklist'
    ) {
        const searchInput = document.getElementById(searchInputId);
        const tracklistContainer = document.getElementById(tracklistContainerId);

        if (!searchInput || !tracklistContainer) return;

        // Setup clear button
        this.setupSearchClearButton(searchInput);

        // Remove previous listener if exists
        const oldListener = searchInput._searchListener;
        if (oldListener) {
            searchInput.removeEventListener('input', oldListener);
        }

        // Create new listener
        const listener = () => {
            const query = searchInput.value.toLowerCase().trim();
            const trackItems = tracklistContainer.querySelectorAll('.track-item');

            trackItems.forEach((item) => {
                const trackData = trackDataStore.get(item);
                if (!trackData) {
                    item.style.display = '';
                    return;
                }

                const title = (trackData.title || '').toLowerCase();
                const artist = (trackData.artist?.name || trackData.artists?.[0]?.name || '').toLowerCase();
                const album = (trackData.album?.title || '').toLowerCase();

                const matches = title.includes(query) || artist.includes(query) || album.includes(query);
                item.style.display = matches ? '' : 'none';
            });
        };

        searchInput._searchListener = listener;
        searchInput.addEventListener('input', listener);
    }

    renderListWithTracks(container, tracks, showCover, append = false, useTrackNumber = false) {
        if (!container) return;
        const fragment = document.createDocumentFragment();
        const tempDiv = document.createElement('div');

        // Check if there are multiple discs in the tracks array
        const hasMultipleDiscs = tracks.some((t) => (t.volumeNumber || t.discNumber || 1) > 1);

        tempDiv.innerHTML = tracks
            .map((track, i) => this.createTrackItemHTML(track, i, showCover, hasMultipleDiscs, useTrackNumber))
            .join('');

        // Bind data to elements immediately using index, avoiding selector ambiguity
        Array.from(tempDiv.children).forEach((element, index) => {
            const track = tracks[index];
            if (element && track) {
                trackDataStore.set(element, track);
                // Async update for like button
                this.updateLikeState(element, 'track', track.id);
            }
        });

        while (tempDiv.firstChild) {
            fragment.appendChild(tempDiv.firstChild);
        }

        if (!append) container.innerHTML = '';
        container.appendChild(fragment);
    }

    setPageBackground(imageUrl) {
        const bgElement = document.getElementById('page-background');
        if (backgroundSettings.isEnabled() && imageUrl) {
            bgElement.style.backgroundImage = `url('${imageUrl}')`;
            bgElement.classList.add('active');
            document.body.classList.add('has-page-background');
        } else {
            bgElement.classList.remove('active');
            document.body.classList.remove('has-page-background');
            // Delay clearing the image to allow transition
            setTimeout(() => {
                if (!bgElement.classList.contains('active')) {
                    bgElement.style.backgroundImage = '';
                }
            }, 500);
        }
    }

    setVibrantColor(color) {
        if (!color) return;

        const root = document.documentElement;
        const theme = root.getAttribute('data-theme');
        const isLightMode = theme === 'light';

        let hex = color.replace('#', '');
        // Handle shorthand hex
        if (hex.length === 3) {
            hex = hex
                .split('')
                .map((char) => char + char)
                .join('');
        }

        let r = parseInt(hex.substr(0, 2), 16);
        let g = parseInt(hex.substr(2, 2), 16);
        let b = parseInt(hex.substr(4, 2), 16);

        // Calculate perceived brightness
        let brightness = (r * 299 + g * 587 + b * 114) / 1000;

        if (isLightMode) {
            // In light mode, the background is white.
            // We need the color (used for text/highlights) to be dark enough.
            // If brightness is too high (> 150), darken it.
            while (brightness > 150) {
                r = Math.floor(r * 0.9);
                g = Math.floor(g * 0.9);
                b = Math.floor(b * 0.9);
                brightness = (r * 299 + g * 587 + b * 114) / 1000;
            }
        } else {
            // In dark mode, the background is dark.
            // We need the color to be light enough.
            // If brightness is too low (< 80), lighten it.
            while (brightness < 80) {
                r = Math.min(255, Math.max(r + 1, Math.floor(r * 1.15)));
                g = Math.min(255, Math.max(g + 1, Math.floor(g * 1.15)));
                b = Math.min(255, Math.max(b + 1, Math.floor(b * 1.15)));
                brightness = (r * 299 + g * 587 + b * 114) / 1000;
                // Break if we hit white or can't get brighter to avoid infinite loop
                if (r >= 255 && g >= 255 && b >= 255) break;
            }
        }

        const adjustedColor = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;

        // Calculate contrast text color for buttons (text on top of the vibrant color)
        const foreground = brightness > 128 ? '#000000' : '#ffffff';

        // Set global CSS variables
        root.style.setProperty('--primary', adjustedColor);
        root.style.setProperty('--primary-foreground', foreground);
        root.style.setProperty('--highlight', adjustedColor);
        root.style.setProperty('--highlight-rgb', `${r}, ${g}, ${b}`);
        root.style.setProperty('--active-highlight', adjustedColor);
        root.style.setProperty('--ring', adjustedColor);

        // Calculate a safe hover color
        let hoverColor;
        if (brightness > 200) {
            const dr = Math.floor(r * 0.85);
            const dg = Math.floor(g * 0.85);
            const db = Math.floor(b * 0.85);
            hoverColor = `rgba(${dr}, ${dg}, ${db}, 0.25)`;
        } else {
            hoverColor = `rgba(${r}, ${g}, ${b}, 0.15)`;
        }
        root.style.setProperty('--track-hover-bg', hoverColor);
    }

    resetVibrantColor() {
        const root = document.documentElement;
        root.style.removeProperty('--primary');
        root.style.removeProperty('--primary-foreground');
        root.style.removeProperty('--highlight');
        root.style.removeProperty('--highlight-rgb');
        root.style.removeProperty('--active-highlight');
        root.style.removeProperty('--ring');
        root.style.removeProperty('--track-hover-bg');
    }

    async updateFullscreenMetadata(track, nextTrack) {
        if (!track) return;
        const overlay = document.getElementById('fullscreen-cover-overlay');
        const image = document.getElementById('fullscreen-cover-image');
        const title = document.getElementById('fullscreen-track-title');
        const artist = document.getElementById('fullscreen-track-artist');
        const nextTrackEl = document.getElementById('fullscreen-next-track');

        const coverId = track.album?.cover || track.cover;
        const coverUrl = coverId ? this.api.getCoverUrl(coverId, '1280') : '';
        const isOffline = !isOnline();

        const fsLikeBtn = document.getElementById('fs-like-btn');
        if (fsLikeBtn) {
            const shouldHide = track.isLocal || track.isTracker || (track.id && String(track.id).startsWith('tracker-'));
            fsLikeBtn.style.display = shouldHide ? 'none' : 'flex';
            this.updateLikeState(fsLikeBtn.parentElement, 'track', track.id);
        }

        const coverCacheKey = (id) => (id ? `cover-${String(id).replace(/\//g, '-')}` : null);

        let resolvedUrl = null;
        if (coverId) {
            try {
                await db.open();
                let cached = await db.getCachedImage(coverCacheKey(coverId));
                if (!cached && String(coverId).includes('-')) {
                    cached = await db.getCachedImage(`cover-${coverId}`);
                }
                if (cached) {
                    resolvedUrl = URL.createObjectURL(cached);
                }
            } catch (e) { /* ignore */ }
        }
        if (!resolvedUrl && !isOffline && coverUrl) {
            resolvedUrl = coverUrl;
        }
        if (!resolvedUrl) {
            resolvedUrl = 'assets/everywhere.png';
        }

        if (image.src !== resolvedUrl) {
            image.src = resolvedUrl;
            overlay.style.setProperty('--bg-image', `url('${resolvedUrl}')`);
            this.extractAndApplyColor(resolvedUrl);

            const fsBg = document.getElementById('fs-page-background');
            if (fsBg) {
                fsBg.style.backgroundImage = `url('${resolvedUrl}')`;
            }
            try {
                fullscreenBackground.loadCover(resolvedUrl);
            } catch (_) {}

            if (resolvedUrl === coverUrl) {
                image.onerror = async () => {
                    try {
                        if (!coverId) return;
                        await db.open();
                        let cached = await db.getCachedImage(coverCacheKey(coverId));
                        if (!cached) cached = await db.getCachedImage(`cover-${coverId}`);
                        if (cached) {
                            const blobUrl = URL.createObjectURL(cached);
                            image.src = blobUrl;
                            overlay.style.setProperty('--bg-image', `url('${blobUrl}')`);
                            if (fsBg) fsBg.style.backgroundImage = `url('${blobUrl}')`;
                            try { fullscreenBackground.loadCover(blobUrl); } catch (_) {}
                            return;
                        }
                        const proxyUrl = apiUrl(`/api/image-proxy?url=${encodeURIComponent(coverUrl)}`);
                        image.src = proxyUrl;
                        overlay.style.setProperty('--bg-image', `url('${proxyUrl}')`);
                        if (fsBg) fsBg.style.backgroundImage = `url('${proxyUrl}')`;
                        try { fullscreenBackground.loadCover(proxyUrl); } catch (_) {}
                    } catch (e) { /* ignore */ }
                };
            }
        }

        const qualityBadge = createQualityBadgeHTML(track);
        title.innerHTML = `${escapeHtml(track.title)} ${qualityBadge}`;
        artist.textContent = getTrackArtists(track);

        if (nextTrackEl) {
            if (nextTrack) {
                nextTrackEl.style.display = 'flex';
                const valEl = nextTrackEl.querySelector('.value');
                if (valEl) valEl.textContent = `${nextTrack.title} • ${getTrackArtists(nextTrack)}`;
            } else {
                nextTrackEl.style.display = 'none';
            }
        }
    }

    async showFullscreenCover(track, nextTrack, api, audioPlayer) {
        if (!track) return;
        const trackPath = `/track/${track.id}`;
        if (window.location.pathname !== trackPath && !window.location.pathname.startsWith('/track/')) {
            window.history.pushState({ fullscreen: true, trackId: track.id }, '', trackPath);
        }
        const overlay = document.getElementById('fullscreen-cover-overlay');
        if (!overlay) return;
        const nextTrackEl = document.getElementById('fullscreen-next-track');
        const lyricsToggleBtn = document.getElementById('toggle-fullscreen-lyrics-btn');

        await this.updateFullscreenMetadata(track, nextTrack);

        try {
            fullscreenBackground.start();
        } catch (_) {}

        if (nextTrackEl) {
            if (nextTrack) {
                nextTrackEl.classList.remove('animate-in');
                void nextTrackEl.offsetWidth;
                nextTrackEl.classList.add('animate-in');
            } else {
                nextTrackEl.classList.remove('animate-in');
            }
        }

        if (lyricsToggleBtn) {
            if (api && audioPlayer) {
                lyricsToggleBtn.style.display = 'flex';
                lyricsToggleBtn.classList.remove('active');

                if (this._fsLyricsToggleHandler) {
                    lyricsToggleBtn.removeEventListener('click', this._fsLyricsToggleHandler);
                }
                this._fsLyricsToggleHandler = () => {
                    if (isLyricsOpen()) {
                        closeLyricsFullscreen();
                        lyricsToggleBtn.classList.remove('active');
                    } else {
                        openLyricsFullscreen(track, audioPlayer, api);
                        lyricsToggleBtn.classList.add('active');
                    }
                };
                lyricsToggleBtn.addEventListener('click', this._fsLyricsToggleHandler);
            } else {
                lyricsToggleBtn.style.display = 'none';
            }
        }

        document.body.classList.add('fullscreen-open');
        this._fsOverlayVisible = true;

        const backBtn = document.getElementById('mobile-back-btn');
        if (backBtn && backBtn.classList.contains('inline-back')) {
            this._backBtnWasInline = true;
            document.body.insertBefore(backBtn, document.querySelector('.app-container'));
            backBtn.classList.remove('inline-back');
        }

        this.setupFullscreenControls(audioPlayer);

        overlay.classList.remove('fs-closing');
        overlay.classList.add('fs-visible');
        overlay.style.display = 'flex';
        overlay.classList.add('fs-opening');
        overlay.addEventListener('animationend', () => overlay.classList.remove('fs-opening'), { once: true });
    }

    closeFullscreenCover() {
        if (!this._fsOverlayVisible) return;
        this._fsOverlayVisible = false;
        this._fsControlsAbort?.abort();
        this._fsControlsAbort = null;

        const overlay = document.getElementById('fullscreen-cover-overlay');
        document.body.classList.remove('fullscreen-open');

        try {
            fullscreenBackground.stop();
        } catch (_) {}

        if (window.location.pathname.startsWith('/track/')) {
            window.history.pushState({}, '', '/');
        }

        if (this._backBtnWasInline) {
            this._backBtnWasInline = false;
            const backBtn = document.getElementById('mobile-back-btn');
            const mainHdr = document.querySelector('.main-header');
            if (backBtn && mainHdr && document.body.classList.contains('on-explore-page')) {
                mainHdr.appendChild(backBtn);
                backBtn.classList.add('inline-back');
            }
        }

        const lyricsToggleBtn = document.getElementById('toggle-fullscreen-lyrics-btn');
        if (lyricsToggleBtn) lyricsToggleBtn.classList.remove('active');

        if (this.fullscreenUpdateInterval) {
            cancelAnimationFrame(this.fullscreenUpdateInterval);
            this.fullscreenUpdateInterval = null;
        }

        if (this.visualizer) {
            this.visualizer.stop();
        }

        if (!overlay) return;
        overlay.classList.remove('fs-opening', 'fs-visible');
        overlay.style.transition = '';
        overlay.style.transform = '';
        overlay.style.opacity = '';
        overlay.classList.add('fs-closing');
        const finishClose = () => {
            if (!this._fsOverlayVisible) {
                overlay.style.display = 'none';
                overlay.classList.remove('fs-closing');
                overlay.style.transform = '';
                overlay.style.opacity = '';
            }
        };
        overlay.addEventListener('animationend', finishClose, { once: true });
        setTimeout(finishClose, 300);
    }

    async openTrackView(trackId, isLyrics = false) {
        if (!trackId) return;
        let track = this.player?.currentTrack?.id == trackId ? this.player.currentTrack : null;
        if (!track && this.api) {
            try {
                track = await this.api.getTrackMetadata(trackId);
            } catch (e) {
                console.warn('[UI] Failed to fetch track metadata for route:', e);
            }
        }
        if (track) {
            if (this.player && (!this.player.currentTrack || this.player.currentTrack.id != track.id)) {
                this.player.queue = [track];
                this.player.currentQueueIndex = 0;
                await this.player.playTrackFromQueue();
            }
            const aPlayer = this.audioPlayer || this.player?.audio;
            await this.showFullscreenCover(track, this.player?.getNextTrack?.(), this.api, aPlayer);
            if (isLyrics) {
                openLyricsFullscreen(track, aPlayer, this.api);
            }
        }
    }

    setupFullscreenControls(audioPlayer) {
        if (!audioPlayer) return;
        this._fsControlsAbort?.abort();
        this._fsControlsAbort = new AbortController();
        const { signal } = this._fsControlsAbort;

        const playBtn = document.getElementById('fs-play-pause-btn');
        const prevBtn = document.getElementById('fs-prev-btn');
        const nextBtn = document.getElementById('fs-next-btn');
        const shuffleBtn = document.getElementById('fs-shuffle-btn');
        const repeatBtn = document.getElementById('fs-repeat-btn');
        const progressBar = document.getElementById('fs-progress-bar');
        const progressFill = document.getElementById('fs-progress-fill');
        const currentTimeEl = document.getElementById('fs-current-time');
        const remainingTimeEl = document.getElementById('fs-remaining-time');
        const totalDurationEl = document.getElementById('fs-total-duration');
        const artFrame = document.getElementById('fullscreen-art-frame');
        const grabberWrap = document.getElementById('fullscreen-grabber-wrap');
        const fsLikeBtn = document.getElementById('fs-like-btn');
        const fsAddPlaylistBtn = document.getElementById('fs-add-playlist-btn');
        const fsDownloadBtn = document.getElementById('fs-download-btn');
        const fsCastBtn = document.getElementById('fs-cast-btn');
        const fsQueueBtn = document.getElementById('fs-queue-btn');
        const artistEl = document.getElementById('fullscreen-track-artist');

        if (grabberWrap) {
            const overlay = document.getElementById('fullscreen-cover-overlay');
            let dragStartY = 0;
            let dragDist = 0;
            let isGrabDragging = false;
            let activePointerId = null;

            grabberWrap.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true, signal });

            grabberWrap.addEventListener('pointerdown', (e) => {
                if (e.button !== 0 && e.pointerType === 'mouse') return;
                e.stopPropagation();
                isGrabDragging = true;
                activePointerId = e.pointerId;
                dragStartY = e.clientY;
                dragDist = 0;
                grabberWrap.setPointerCapture?.(e.pointerId);
                if (overlay) overlay.style.transition = 'none';
            }, { signal });

            grabberWrap.addEventListener('pointermove', (e) => {
                if (!isGrabDragging || e.pointerId !== activePointerId) return;
                e.stopPropagation();
                dragDist = Math.max(0, e.clientY - dragStartY);
                if (overlay && dragDist > 0) {
                    const pct = Math.min(dragDist / 320, 1);
                    overlay.style.transform = `translateY(${dragDist}px)`;
                    overlay.style.opacity = String(1 - pct * 0.45);
                }
            }, { signal });

            const endGrabDrag = (e) => {
                if (!isGrabDragging || e.pointerId !== activePointerId) return;
                e.stopPropagation();
                isGrabDragging = false;
                activePointerId = null;
                if (dragDist >= 60 || dragDist < 8) {
                    this.closeFullscreenCover();
                } else if (overlay) {
                    overlay.style.transition = 'transform 0.18s ease-out, opacity 0.18s ease-out';
                    overlay.style.transform = '';
                    overlay.style.opacity = '';
                }
                dragDist = 0;
            };

            grabberWrap.addEventListener('pointerup', endGrabDrag, { signal });
            grabberWrap.addEventListener('pointercancel', endGrabDrag, { signal });
        }

        if (artistEl) {
            artistEl.style.cursor = 'pointer';
            artistEl.onclick = () => {
                if (this.player.currentTrack && this.player.currentTrack.artist) {
                    this.closeFullscreenCover();
                    navigate(`/artist/${this.player.currentTrack.artist.id}`);
                }
            };
        }

        let lastPausedState = null;
        const updatePlayBtn = () => {
            const isPaused = audioPlayer.paused;
            if (isPaused === lastPausedState) return;
            lastPausedState = isPaused;

            if (artFrame) {
                artFrame.classList.toggle('is-paused', isPaused);
                artFrame.classList.toggle('is-playing', !isPaused);
            }

            if (!playBtn) return;
            if (isPaused) {
                playBtn.innerHTML =
                    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="currentColor"><path d="M6.906 4c-.85-.53-1.906.08-1.906 1.08v13.84c0 1 1.056 1.61 1.906 1.08l11.094-6.92c.81-.505.81-1.655 0-2.16L6.906 4z"/></svg>';
            } else {
                playBtn.innerHTML =
                    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="3" width="5" height="18" rx="1.5"/><rect x="14" y="3" width="5" height="18" rx="1.5"/></svg>';
            }
        };

        updatePlayBtn();

        if (playBtn) {
            playBtn.onclick = () => {
                hapticMedium();
                this.player.handlePlayPause();
                updatePlayBtn();
            };
        }

        if (prevBtn) prevBtn.onclick = () => { hapticLight(); this.player.playPrev(); };
        if (nextBtn) nextBtn.onclick = () => { hapticLight(); this.player.playNext(); };

        if (shuffleBtn) {
            shuffleBtn.onclick = () => {
                hapticLight();
                this.player.toggleShuffle();
                shuffleBtn.classList.toggle('active', this.player.shuffleActive);
            };
        }

        if (repeatBtn) {
            repeatBtn.onclick = () => {
                hapticLight();
                const mode = this.player.toggleRepeat();
                repeatBtn.classList.toggle('active', mode !== 0);
                if (mode === 2) {
                    repeatBtn.innerHTML =
                        '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/><path d="M11 10h1v4"/></svg>';
                } else {
                    repeatBtn.innerHTML =
                        '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>';
                }
            };
        }

        // Progress bar with drag support (never pause/re-trigger playback mid-seek)
        let isFsSeeking = false;
        let lastFsSeekPosition = 0;

        const getFsDuration = () =>
            (Number.isFinite(audioPlayer.duration) && audioPlayer.duration > 0)
                ? audioPlayer.duration
                : (this.player?.currentTrack?.duration || 0);

        const updateFsTimeDisplay = (current, duration) => {
            if (progressFill) {
                const percent = duration > 0 ? Math.max(0, Math.min(100, (current / duration) * 100)) : 0;
                progressFill.style.width = `${percent}%`;
            }
            if (currentTimeEl) currentTimeEl.textContent = formatTime(current);
            if (remainingTimeEl) remainingTimeEl.textContent = `-${formatTime(Math.max(0, duration - current))}`;
            if (totalDurationEl) totalDurationEl.textContent = formatTime(duration);
        };

        const updateFsSeekUI = (position) => {
            const duration = getFsDuration();
            if (duration > 0) {
                updateFsTimeDisplay(position * duration, duration);
            }
        };

        const getSeekPosition = (clientX) => {
            if (!progressBar) return 0;
            const rect = progressBar.getBoundingClientRect();
            if (!rect.width) return 0;
            return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        };

        if (progressBar) {
            progressBar.addEventListener('mousedown', (e) => {
                isFsSeeking = true;
                lastFsSeekPosition = getSeekPosition(e.clientX);
                updateFsSeekUI(lastFsSeekPosition);
            }, { signal });

            progressBar.addEventListener('touchstart', (e) => {
                e.preventDefault();
                isFsSeeking = true;
                const touch = e.touches[0];
                lastFsSeekPosition = getSeekPosition(touch.clientX);
                updateFsSeekUI(lastFsSeekPosition);
            }, { passive: false, signal });

            document.addEventListener('mousemove', (e) => {
                if (isFsSeeking) {
                    lastFsSeekPosition = getSeekPosition(e.clientX);
                    updateFsSeekUI(lastFsSeekPosition);
                }
            }, { signal });

            document.addEventListener('touchmove', (e) => {
                if (isFsSeeking) {
                    const touch = e.touches[0];
                    lastFsSeekPosition = getSeekPosition(touch.clientX);
                    updateFsSeekUI(lastFsSeekPosition);
                }
            }, { passive: false, signal });

            const finishSeek = () => {
                if (!isFsSeeking) return;
                const duration = getFsDuration();
                if (duration > 0) {
                    this.player.seekToTime(lastFsSeekPosition * duration);
                }
                isFsSeeking = false;
            };

            document.addEventListener('mouseup', finishSeek, { signal });
            document.addEventListener('touchend', finishSeek, { signal });
        }

        if (fsLikeBtn) {
            fsLikeBtn.onclick = () => { hapticMedium(); document.getElementById('now-playing-like-btn')?.click(); };
        }
        if (fsAddPlaylistBtn) {
            fsAddPlaylistBtn.onclick = () => document.getElementById('now-playing-add-playlist-btn')?.click();
        }
        if (fsDownloadBtn) {
            fsDownloadBtn.onclick = () => document.getElementById('download-current-btn')?.click();
        }
        if (fsCastBtn) {
            if (isNative) {
                fsCastBtn.style.display = 'none'; // Casting unavailable on native
            } else {
                fsCastBtn.onclick = () => document.getElementById('cast-btn')?.click();
            }
        }
        if (fsQueueBtn) {
            fsQueueBtn.onclick = () => {
                document.getElementById('queue-btn')?.click();
            };
        }
        const fsQueueInlineBtn = document.getElementById('fs-queue-inline-btn');
        if (fsQueueInlineBtn) {
            fsQueueInlineBtn.onclick = () => {
                document.getElementById('queue-btn')?.click();
            };
        }

        if (shuffleBtn) shuffleBtn.classList.toggle('active', this.player.shuffleActive);
        if (repeatBtn) {
            const mode = this.player.repeatMode;
            repeatBtn.classList.toggle('active', mode !== 0);
            if (mode === 2) {
                repeatBtn.innerHTML =
                    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/><path d="M11 10h1v4"/></svg>';
            }
        }

        // Fullscreen volume controls
        const fsVolumeBtn = document.getElementById('fs-volume-btn');
        const fsVolumeBar = document.getElementById('fs-volume-bar');
        const fsVolumeFill = document.getElementById('fs-volume-fill');

        if (fsVolumeBtn && fsVolumeBar && fsVolumeFill) {
            const updateFsVolumeUI = () => {
                const { muted } = audioPlayer;
                const volume = this.player.userVolume;
                fsVolumeBtn.innerHTML = muted || volume === 0 ? SVG_MUTE : SVG_VOLUME;
                fsVolumeBtn.classList.toggle('muted', muted || volume === 0);
                const effectiveVolume = muted ? 0 : volume * 100;
                fsVolumeFill.style.setProperty('--fs-volume-level', `${effectiveVolume}%`);
                fsVolumeFill.style.width = `${effectiveVolume}%`;
            };

            fsVolumeBtn.onclick = () => {
                audioPlayer.muted = !audioPlayer.muted;
                localStorage.setItem('muted', audioPlayer.muted);
                updateFsVolumeUI();
            };

            const setFsVolume = (e) => {
                const rect = fsVolumeBar.getBoundingClientRect();
                const position = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                const newVolume = position;
                this.player.setVolume(newVolume);
                if (audioPlayer.muted && newVolume > 0) {
                    audioPlayer.muted = false;
                    localStorage.setItem('muted', false);
                }
                updateFsVolumeUI();
            };

            let isAdjustingFsVolume = false;

            fsVolumeBar.addEventListener('mousedown', (e) => {
                isAdjustingFsVolume = true;
                setFsVolume(e);
            }, { signal });

            fsVolumeBar.addEventListener(
                'touchstart',
                (e) => {
                    e.preventDefault();
                    isAdjustingFsVolume = true;
                    const touch = e.touches[0];
                    setFsVolume({ clientX: touch.clientX });
                },
                { passive: false, signal }
            );

            document.addEventListener('mousemove', (e) => {
                if (isAdjustingFsVolume) {
                    setFsVolume(e);
                }
            }, { signal });

            document.addEventListener(
                'touchmove',
                (e) => {
                    if (isAdjustingFsVolume) {
                        const touch = e.touches[0];
                        setFsVolume({ clientX: touch.clientX });
                    }
                },
                { passive: false, signal }
            );

            document.addEventListener('mouseup', () => {
                isAdjustingFsVolume = false;
            }, { signal });

            document.addEventListener('touchend', () => {
                isAdjustingFsVolume = false;
            }, { signal });

            audioPlayer.addEventListener('volumechange', updateFsVolumeUI, { signal });
            updateFsVolumeUI();
        }

        const update = () => {
            if (!this._fsOverlayVisible) {
                this.fullscreenUpdateInterval = null;
                return;
            }

            const duration = audioPlayer.duration || 0;
            const current = audioPlayer.currentTime || 0;

            if (duration > 0 && !isFsSeeking) {
                updateFsTimeDisplay(current, duration);
            }

            updatePlayBtn();
            if (!audioPlayer.paused) {
                this.fullscreenUpdateInterval = requestAnimationFrame(update);
            } else {
                this.fullscreenUpdateInterval = null;
            }
        };

        const scheduleUpdate = () => {
            if (this._fsOverlayVisible && !this.fullscreenUpdateInterval) {
                this.fullscreenUpdateInterval = requestAnimationFrame(update);
            }
        };

        audioPlayer.addEventListener('play', scheduleUpdate, { signal });
        audioPlayer.addEventListener('timeupdate', () => {
            if (this._fsOverlayVisible && !isFsSeeking) {
                const duration = audioPlayer.duration || 0;
                const current = audioPlayer.currentTime || 0;
                if (duration > 0) updateFsTimeDisplay(current, duration);
            }
        }, { signal });

        if (this.fullscreenUpdateInterval) cancelAnimationFrame(this.fullscreenUpdateInterval);
        this.fullscreenUpdateInterval = requestAnimationFrame(update);
    }

    showPage(pageId) {
        const targetEl = document.getElementById(`page-${pageId}`);
        if (!targetEl) { pageId = 'home'; }

        const actualPageId = pageId === 'settings' ? 'account' : pageId;
        document.querySelectorAll('.page').forEach((page) => {
            const shouldBeActive = page.id === `page-${actualPageId}`;
            if (shouldBeActive) {
                page.classList.add('active');
            } else {
                page.classList.remove('active');
            }
        });

        document.querySelectorAll('.sidebar-nav a').forEach((link) => {
            link.classList.toggle(
                'active',
                link.pathname === `/${pageId}` || (pageId === 'home' && link.pathname === '/')
            );
        });

        const mainContent = document.querySelector('.main-content');
        const detailPages = new Set(['album', 'artist', 'playlist', 'mix']);
        if (this._currentPageId && !detailPages.has(this._currentPageId)) {
            this._scrollPositions[this._currentPageId] = mainContent.scrollTop;
        }
        this._currentPageId = pageId;
        if (detailPages.has(pageId)) {
            mainContent.scrollTop = 0;
        } else {
            const saved = this._scrollPositions[pageId];
            if (saved != null) {
                requestAnimationFrame(() => { mainContent.scrollTop = saved; });
            } else {
                mainContent.scrollTop = 0;
            }
        }

        // Universal header: always visible and centered with tunes logo across all pages
        const mainHeader = document.querySelector('.main-header');
        if (mainHeader) {
            mainHeader.classList.add('search-hidden', 'on-home');
            mainHeader.classList.remove('search-page-hidden');
        }

        if (pageId === 'search') {
            requestAnimationFrame(() => {
                document.getElementById('search-input')?.focus();
            });
        }

        // Keep the last root tab active while visiting detail pages to avoid visual flicker.
        const rootTabs = new Set(['home', 'search', 'radio', 'library', 'settings', 'account']);
        const tabKey = pageId === 'account' ? 'settings' : pageId;
        if (rootTabs.has(pageId)) {
            this._activeRootTab = tabKey;
        }
        const mobileActiveTab = rootTabs.has(pageId) ? tabKey : this._activeRootTab;

        // Update active tab in mobile tab bar
        document.querySelectorAll('.mobile-tab-bar .tab-item').forEach((tab) => {
            const tabId = tab.dataset.tab;
            tab.classList.toggle('active', tabId === mobileActiveTab);
        });

        // Hide mobile tab bar on admin page (slide-down)
        document.body.classList.toggle('hide-tab-bar', pageId === 'admin');

        // Track explore page for back button repositioning
        document.body.classList.toggle('on-explore-page', pageId === 'search');

        // Update back button: hide on home, show everywhere else
        const backBtn = document.getElementById('mobile-back-btn');
        const mainHdr = document.querySelector('.main-header');
        if (backBtn) {
            backBtn.classList.toggle('on-home', pageId === 'home');

            if (pageId === 'search' && window.innerWidth <= 768) {
                if (!backBtn.classList.contains('inline-back')) {
                    mainHdr.appendChild(backBtn);
                    backBtn.classList.add('inline-back');
                }
            } else if (backBtn.classList.contains('inline-back')) {
                document.body.insertBefore(backBtn, document.querySelector('.app-container'));
                backBtn.classList.remove('inline-back');
            }
        }

        // (no special page overrides needed)

        // Clear background and color if not on album, artist, playlist, or mix page
        if (!['album', 'artist', 'playlist', 'mix'].includes(pageId)) {
            this.setPageBackground(null);
            this.updateGlobalTheme();
        }

        if (pageId === 'settings') {
            this.renderApiSettings();
        }

        if (window.__TUNES_NATIVE__ && window.NativeBridge) {
            window.NativeBridge.call('setRefreshEnabled', { enabled: pageId === 'home' }).catch(() => {});
        }
    }

    async renderLibraryPage() {
        this.showPage('library');
        const container = document.getElementById('page-library');
        if (!container) return;

        // Fetch user data in parallel
        const [likedTracks, favAlbums, favArtists, favPlaylists, userPlaylists, historyTracks, userFolders] = await Promise.all([
            db.getFavorites('track').catch(() => []),
            db.getFavorites('album').catch(() => []),
            db.getFavorites('artist').catch(() => []),
            db.getFavorites('playlist').catch(() => []),
            db.getPlaylists().catch(() => []),
            db.getHistory().catch(() => []),
            db.getFolders().catch(() => []),
        ]);
        const dlCatalog = getDownloadedCatalog() || [];

        // Build item models
        const items = [];

        // 1. Recently Played (pinned on top if any history)
        if (historyTracks.length > 0) {
            items.push({
                id: 'recent',
                type: 'recent',
                title: 'Recently Played',
                meta: `Playlist • ${historyTracks.length} track${historyTracks.length === 1 ? '' : 's'}`,
                pinned: true,
                isRecentGradient: true,
                href: '/recent',
                date: Infinity,
                creator: 'History',
            });
        }

        // 2. Downloads (pinned)
        items.push({
            id: 'downloads',
            type: 'download',
            title: 'Downloads',
            meta: `Playlist • ${dlCatalog.length} track${dlCatalog.length === 1 ? '' : 's'}`,
            pinned: true,
            isDownloadsGradient: true,
            href: '/downloads',
            date: Infinity - 2,
            creator: 'Offline Vault',
        });

        // 2c. User folders
        for (const f of userFolders) {
            const count = (f.playlists || []).length;
            items.push({
                id: f.id,
                type: 'folder',
                title: f.name || 'Untitled Folder',
                meta: `Folder • ${count} playlist${count === 1 ? '' : 's'}`,
                cover: f.cover || '/assets/folder.png',
                pinned: false,
                href: `/folder/${f.id}`,
                date: f.createdAt || 0,
                creator: 'You',
            });
        }

        // 3. User created playlists
        for (const p of userPlaylists) {
            const count = (p.tracks || []).length;
            const trackCover = p.tracks?.[0]?.album?.cover || p.tracks?.[0]?.cover;
            const coverVal = p.cover || trackCover;
            items.push({
                id: p.id,
                type: 'playlist',
                title: p.name || 'Untitled Playlist',
                meta: `Playlist • You • ${count} track${count === 1 ? '' : 's'}`,
                cover: coverVal ? this.api.getCoverUrl(coverVal, '320') : '/assets/default.png',
                pinned: false,
                href: `/userplaylist/${p.id}`,
                date: p.updatedAt || p.createdAt || 0,
                creator: 'You',
            });
        }

        // 4. Saved/favorited external playlists
        for (const p of favPlaylists) {
            const creatorName = p.creator?.name || 'Curated';
            const trackCover = p.tracks?.[0]?.album?.cover || p.tracks?.[0]?.cover;
            const coverVal = p.cover || p.image || p.squareImage || trackCover;
            items.push({
                id: p.uuid || p.id,
                type: 'playlist',
                title: p.title || p.name || 'Playlist',
                meta: `Playlist • ${creatorName}`,
                cover: coverVal ? this.api.getCoverUrl(coverVal, '320') : '/assets/default.png',
                pinned: false,
                href: `/playlist/${p.uuid || p.id}`,
                date: p.addedAt || 0,
                creator: creatorName,
            });
        }

        // 5. Saved albums
        for (const a of favAlbums) {
            const artistName = a.artist?.name || a.artist || 'Unknown Artist';
            const coverVal = a.cover || a.image;
            items.push({
                id: a.id,
                type: 'album',
                title: a.title || 'Album',
                meta: `Album • ${artistName}`,
                cover: coverVal ? this.api.getCoverUrl(coverVal, '320') : '/assets/default.png',
                pinned: false,
                href: `/album/${a.id}`,
                date: a.addedAt || 0,
                creator: artistName,
            });
        }

        // 6. Followed artists
        for (const ar of favArtists) {
            const picVal = ar.picture || ar.image;
            items.push({
                id: ar.id,
                type: 'artist',
                title: ar.name || 'Artist',
                meta: 'Artist',
                cover: picVal ? this.api.getArtistPictureUrl(picVal, '320') : '/assets/default.png',
                isCircle: false,
                pinned: false,
                href: `/artist/${ar.id}`,
                date: ar.addedAt || 0,
                creator: ar.name || '',
            });
        }

        // View preferences
        let activeFilter = 'all';
        let searchQuery = '';
        let sortMode = 'recents';
        let viewMode = localStorage.getItem('spotify_lib_view') || 'list';

        const sortLabels = {
            recents: 'RECENTS',
            alphabetical: 'A - Z',
            creator: 'CREATOR',
        };

        // Render base shell with Boxy design
        container.innerHTML = `
            <div class="boxy-library-wrap">
                <div class="apple-page-header boxy-page-header boxy-library-header">
                    <div>
                        <div class="apple-caption boxy-caption">COLLECTION</div>
                        <h1 class="apple-title boxy-title">Your Library</h1>
                    </div>
                    <button id="spot-lib-search-btn" class="boxy-icon-btn" title="Search Library" aria-label="Search Library">
                        <span class="material-symbols-rounded">search</span>
                    </button>
                </div>

                <div id="spot-lib-search-bar" class="boxy-lib-search">
                    <span class="material-symbols-rounded" style="color: #00e5ff; font-size: 20px;">search</span>
                    <input id="spot-lib-search-input" type="text" placeholder="FIND IN LIBRARY..." autocomplete="off" />
                    <button id="spot-lib-search-clear" style="background: none; border: none; color: #dcdcc5; cursor: pointer; display: none;" title="Clear">
                        <span class="material-symbols-rounded">close</span>
                    </button>
                </div>

                <div class="boxy-chips-row" role="tablist">
                    <button class="boxy-chip active" data-filter="all">ALL</button>
                    <button class="boxy-chip" data-filter="playlists">PLAYLISTS</button>
                    <button class="boxy-chip" data-filter="artists">ARTISTS</button>
                    <button class="boxy-chip" data-filter="albums">ALBUMS</button>
                    <button class="boxy-chip" data-filter="folders">FOLDERS</button>
                    <button class="boxy-chip" data-filter="downloaded">DOWNLOADED</button>
                </div>

                <div class="boxy-library-divider"></div>

                <div id="spot-lib-stream"></div>
            </div>
        `;

        const streamEl = document.getElementById('spot-lib-stream');
        const searchBarEl = document.getElementById('spot-lib-search-bar');
        const searchInputEl = document.getElementById('spot-lib-search-input');
        const searchClearEl = document.getElementById('spot-lib-search-clear');

        const renderStream = () => {
            let filtered = [...items];

            // Filter chips
            if (activeFilter === 'playlists') {
                filtered = filtered.filter(i => i.type === 'playlist' || i.id === 'liked');
            } else if (activeFilter === 'artists') {
                filtered = filtered.filter(i => i.type === 'artist');
            } else if (activeFilter === 'albums') {
                filtered = filtered.filter(i => i.type === 'album');
            } else if (activeFilter === 'folders') {
                filtered = filtered.filter(i => i.type === 'folder');
            } else if (activeFilter === 'downloaded') {
                filtered = filtered.filter(i => i.type === 'download' || i.id === 'downloads');
            }

            // Search query filter
            const q = searchQuery.toLowerCase().trim();
            if (q) {
                filtered = filtered.filter(i =>
                    (i.title || '').toLowerCase().includes(q) ||
                    (i.meta || '').toLowerCase().includes(q) ||
                    (i.creator || '').toLowerCase().includes(q)
                );
            }

            // Sorting
            filtered.sort((a, b) => {
                if (a.pinned && !b.pinned) return -1;
                if (!a.pinned && b.pinned) return 1;

                if (sortMode === 'alphabetical') {
                    return (a.title || '').localeCompare(b.title || '');
                } else if (sortMode === 'creator') {
                    return (a.creator || '').localeCompare(b.creator || '');
                } else {
                    return (b.date || 0) - (a.date || 0);
                }
            });

            if (!filtered.length) {
                streamEl.innerHTML = `
                    <div class="boxy-empty-state">
                        <div class="material-symbols-rounded empty-icon">${searchQuery ? 'search_off' : 'library_music'}</div>
                        <div class="empty-title">${searchQuery ? 'NO RESULTS' : 'LIBRARY IS EMPTY'}</div>
                        <div class="empty-desc">${searchQuery ? 'No match found for “' + escapeHtml(searchQuery) + '”.' : 'Save songs, albums, and artists to build your collection.'}</div>
                        ${!searchQuery ? `<button class="boxy-empty-btn" id="spot-lib-explore-btn"><span class="material-symbols-rounded">explore</span>EXPLORE MUSIC</button>` : ''}
                    </div>
                `;
                const exploreBtn = document.getElementById('spot-lib-explore-btn');
                if (exploreBtn) {
                    exploreBtn.addEventListener('click', () => navigate('/search'));
                }
                return;
            }

            // 4-Card Liked Shortcuts Shelf
            let shelfHTML = '';
            if (activeFilter === 'all' && !searchQuery) {
                const firstLikedCover = likedTracks[0]?.cover ? (likedTracks[0].cover.startsWith('http') ? likedTracks[0].cover : this.api.getCoverUrl(likedTracks[0].cover, '300')) : null;
                const firstAlbumCover = favAlbums[0]?.cover ? (favAlbums[0].cover.startsWith('http') ? favAlbums[0].cover : this.api.getCoverUrl(favAlbums[0].cover, '300')) : null;
                const firstArtistPic = favArtists[0]?.picture ? (favArtists[0].picture.startsWith('http') ? favArtists[0].picture : this.api.getArtistPictureUrl(favArtists[0].picture)) : null;
                const firstPlaylist = userPlaylists[0] || favPlaylists[0];
                const firstPlaylistCover = firstPlaylist?.cover ? (firstPlaylist.cover.startsWith('http') ? firstPlaylist.cover : this.api.getCoverUrl(firstPlaylist.cover, '300')) : null;

                shelfHTML = `
                    <div class="boxy-lib-shelf">
                        <div class="card" data-href="/playlist/liked" style="cursor: pointer;">
                            <div class="card-image-wrapper">
                                <img src="/assets/liked-songs.png" alt="Liked Songs" class="card-image" loading="lazy" onerror="window.__imgErr(this)">
                            </div>
                            <div class="card-info">
                                <h4 class="card-title">Liked Songs</h4>
                                <p class="card-subtitle">${likedTracks.length} track${likedTracks.length === 1 ? '' : 's'}</p>
                            </div>
                        </div>

                        <div class="card" data-filter-chip="albums" style="cursor: pointer;">
                            <div class="card-image-wrapper">
                                <img src="/assets/liked-albums.png" alt="Liked Albums" class="card-image" loading="lazy" onerror="window.__imgErr(this)">
                            </div>
                            <div class="card-info">
                                <h4 class="card-title">Liked Albums</h4>
                                <p class="card-subtitle">${favAlbums.length} album${favAlbums.length === 1 ? '' : 's'}</p>
                            </div>
                        </div>

                        <div class="card" data-filter-chip="artists" style="cursor: pointer;">
                            <div class="card-image-wrapper">
                                <img src="/assets/liked-artists.png" alt="Liked Artists" class="card-image" loading="lazy" onerror="window.__imgErr(this)">
                            </div>
                            <div class="card-info">
                                <h4 class="card-title">Liked Artists</h4>
                                <p class="card-subtitle">${favArtists.length} artist${favArtists.length === 1 ? '' : 's'}</p>
                            </div>
                        </div>

                        <div class="card" data-filter-chip="playlists" style="cursor: pointer;">
                            <div class="card-image-wrapper">
                                <img src="/assets/liked-playlists.png" alt="Liked Playlists" class="card-image" loading="lazy" onerror="window.__imgErr(this)">
                            </div>
                            <div class="card-info">
                                <h4 class="card-title">Liked Playlists</h4>
                                <p class="card-subtitle">${favPlaylists.length + userPlaylists.length} playlist${favPlaylists.length + userPlaylists.length === 1 ? '' : 's'}</p>
                            </div>
                        </div>
                    </div>
                `;
            }

            const recentItem = (activeFilter === 'all' && !searchQuery) ? filtered.find(i => i.id === 'recent') : null;
            const downloadItem = (activeFilter === 'all' && !searchQuery) ? filtered.find(i => i.id === 'downloads') : null;
            const remainingItems = filtered.filter(i => {
                if (recentItem && i.id === 'recent') return false;
                if (downloadItem && i.id === 'downloads') return false;
                return true;
            });

            const activeJobsNow = getActiveDownloads().filter((j) => j.status === 'downloading');
            const isDlActive = activeJobsNow.length > 0;
            const dlTop = activeJobsNow[0];
            const dlActiveLabel = isDlActive
                ? (dlTop.total > 1
                    ? `Downloading ${dlTop.current}/${dlTop.total} (${dlTop.percent || 0}%)`
                    : `Downloading • ${dlTop.percent || 0}%`)
                : null;

            const renderRow = (item) => {
                const isDownloadsRow = item.id === 'downloads';
                const rowIdAttr = isDownloadsRow ? 'id="lib-downloads-row"' : '';
                const rowExtraClass = isDownloadsRow && isDlActive ? 'is-downloading' : '';
                const rowMeta = isDownloadsRow && dlActiveLabel ? dlActiveLabel : item.meta;
                return `
                <div ${rowIdAttr} class="track-item boxy-track-row ${rowExtraClass}" data-href="${item.href}" style="cursor: pointer;">
                    <div class="boxy-track-thumb-wrap">
                        ${item.isDownloadsGradient
                            ? `<div class="boxy-track-thumb dl-thumb-box" style="background: rgba(0, 229, 255, 0.08); display: flex !important; align-items: center !important; justify-content: center !important; border: 1px solid rgba(0, 229, 255, 0.2);"><span class="material-symbols-rounded" style="color: #00e5ff; font-size: 22px; display: block;">${isDownloadsRow && isDlActive ? 'downloading' : 'download'}</span></div>`
                            : item.isRecentGradient
                                ? `<div class="boxy-track-thumb" style="background: rgba(0, 229, 255, 0.08); display: flex !important; align-items: center !important; justify-content: center !important; border: 1px solid rgba(0, 229, 255, 0.2);"><img src="/assets/history-icon-cyan.png" alt="Recently Played" style="width: 22px; height: 22px; object-fit: contain; display: block;"></div>`
                                : `<img src="${item.cover}" alt="" class="boxy-track-thumb" loading="lazy" onerror="window.__imgErr(this)">`
                        }
                    </div>
                    <div class="boxy-track-info">
                        <div class="boxy-track-title" title="${escapeHtml(item.title)}">
                            <span>${escapeHtml(item.title)}</span>
                        </div>
                        <div class="boxy-track-artist">${escapeHtml(rowMeta)}</div>
                    </div>
                    <span class="material-symbols-rounded" style="color: rgba(220, 220, 197, 0.35); font-size: 18px; margin-left: auto;">chevron_right</span>
                </div>
            `;
            };

            let streamHTML = '';
            if (recentItem) {
                streamHTML += renderRow(recentItem);
            }
            if (shelfHTML) {
                streamHTML += shelfHTML;
            }
            if (downloadItem) {
                streamHTML += renderRow(downloadItem);
                streamHTML += '<div class="boxy-library-divider" style="margin: 6px 0 !important;"></div>';
            }
            streamHTML += remainingItems.map(renderRow).join('');

            streamEl.innerHTML = `<div class="track-list boxy-track-list">${streamHTML}</div>`;
        };

        // Initial stream render
        renderStream();

        // Row/Card navigation and shelf filter clicks
        streamEl.addEventListener('click', (e) => {
            const filterTarget = e.target.closest('[data-filter-chip]');
            if (filterTarget && filterTarget.dataset.filterChip) {
                const targetFilter = filterTarget.dataset.filterChip;
                activeFilter = activeFilter === targetFilter ? 'all' : targetFilter;
                chipEls.forEach(c => c.classList.toggle('active', c.dataset.filter === activeFilter));
                renderStream();
                return;
            }

            const target = e.target.closest('[data-href]');
            if (target && target.dataset.href) {
                navigate(target.dataset.href);
            }
        });

        // Filter chips
        const chipEls = container.querySelectorAll('.boxy-chip');
        chipEls.forEach(chip => {
            chip.addEventListener('click', () => {
                const filter = chip.dataset.filter;
                if (activeFilter === filter && filter !== 'all') {
                    activeFilter = 'all';
                } else {
                    activeFilter = filter;
                }
                chipEls.forEach(c => c.classList.toggle('active', c.dataset.filter === activeFilter));
                renderStream();
            });
        });

        // Search toggle button
        const searchBtn = document.getElementById('spot-lib-search-btn');
        if (searchBtn) {
            searchBtn.addEventListener('click', () => {
                const isActive = searchBarEl.classList.toggle('active');
                if (isActive) {
                    searchInputEl.focus();
                } else {
                    searchQuery = '';
                    searchInputEl.value = '';
                    searchClearEl.style.display = 'none';
                    renderStream();
                }
            });
        }

        // Search input
        if (searchInputEl) {
            searchInputEl.addEventListener('input', (e) => {
                searchQuery = e.target.value;
                searchClearEl.style.display = searchQuery ? 'flex' : 'none';
                renderStream();
            });
        }

        // Search clear button
        if (searchClearEl) {
            searchClearEl.addEventListener('click', () => {
                searchQuery = '';
                searchInputEl.value = '';
                searchClearEl.style.display = 'none';
                searchInputEl.focus();
                renderStream();
            });
        }
    }

    async renderDownloadsPage() {
        this.showPage('downloads');
        const container = document.getElementById('page-downloads');
        if (!container) return;

        if (this._dlPageUnsub) {
            this._dlPageUnsub();
            this._dlPageUnsub = null;
        }

        const normalizeCatalogData = (catalog) => {
            const tracks = (catalog || []).map((entry) => ({
                ...entry,
                id: entry.id,
                title: entry.title || 'Untitled',
                duration: entry.duration || 0,
                artist: typeof entry.artist === 'object' && entry.artist ? entry.artist : {
                    id: entry.artistId || null,
                    name: entry.artist || 'Unknown Artist',
                    picture: entry.artistPicture || null,
                },
                album: typeof entry.album === 'object' && entry.album ? entry.album : {
                    id: entry.albumId || null,
                    title: entry.album || 'Unknown Album',
                    cover: entry.cover || null,
                },
                cover: entry.cover || null,
                downloadedAt: entry.downloadedAt || 0,
            }));

            const albumMap = new Map();
            for (const t of tracks) {
                const key = String(t.album?.id || t.album?.title || 'unknown');
                if (!albumMap.has(key)) {
                    albumMap.set(key, {
                        id: t.album?.id || key,
                        title: t.album?.title || 'Unknown Album',
                        artist: t.artist,
                        cover: t.album?.cover || t.cover || null,
                        tracks: [],
                    });
                }
                albumMap.get(key).tracks.push(t);
            }

            const artistMap = new Map();
            for (const t of tracks) {
                const key = String(t.artist?.id || t.artist?.name || 'unknown');
                if (!artistMap.has(key)) {
                    artistMap.set(key, {
                        id: t.artist?.id || key,
                        name: t.artist?.name || 'Unknown Artist',
                        picture: t.artist?.picture || null,
                        tracks: [],
                    });
                }
                artistMap.get(key).tracks.push(t);
            }

            return {
                tracks,
                albums: Array.from(albumMap.values()),
                artists: Array.from(artistMap.values()),
            };
        };

        let rawCatalog = getDownloadedCatalog() || [];
        let { tracks: allTracks, albums: allAlbums, artists: allArtists } = normalizeCatalogData(rawCatalog);

        let activeTab = 'tracks';
        let searchQuery = '';

        container.innerHTML = `
            <div class="boxy-library-wrap">
                <div class="apple-page-header boxy-page-header boxy-library-header">
                    <div>
                        <div class="apple-caption boxy-caption">OFFLINE VAULT</div>
                        <h1 class="apple-title boxy-title">Your Downloads</h1>
                    </div>
                    <button id="dl-page-search-btn" class="boxy-icon-btn" title="Search Downloads" aria-label="Search Downloads">
                        <span class="material-symbols-rounded">search</span>
                    </button>
                </div>

                <div id="dl-page-search-bar" class="boxy-lib-search">
                    <span class="material-symbols-rounded" style="color: #00e5ff; font-size: 20px;">search</span>
                    <input id="dl-page-search-input" type="text" placeholder="FIND IN DOWNLOADS..." autocomplete="off" />
                    <button id="dl-page-search-clear" style="background: none; border: none; color: #dcdcc5; cursor: pointer; display: none;" title="Clear">
                        <span class="material-symbols-rounded">close</span>
                    </button>
                </div>

                <div class="boxy-chips-row" role="tablist">
                    <button class="boxy-chip active" data-tab="tracks">TRACKS</button>
                    <button class="boxy-chip" data-tab="albums">ALBUMS</button>
                    <button class="boxy-chip" data-tab="artists">ARTISTS</button>
                </div>

                <div class="boxy-library-divider"></div>

                <div id="dl-active-jobs" class="dl-active-jobs" style="display: none;"></div>
                <div id="dl-vault-storage" class="dl-vault-storage"></div>

                <div id="dl-page-controls-bar" class="boxy-controls-bar" style="margin-bottom: 1rem;">
                    <div id="dl-playback-actions" style="display: flex; gap: 8px;">
                        <button class="boxy-chip active" id="dl-play-all-btn" style="padding: 6px 14px; font-size: 0.75rem; display: inline-flex; align-items: center; gap: 6px;">
                            <span class="material-symbols-rounded" style="font-size: 16px;">play_arrow</span> PLAY ALL
                        </button>
                        <button class="boxy-chip" id="dl-shuffle-btn" style="padding: 6px 14px; font-size: 0.75rem; display: inline-flex; align-items: center; gap: 6px;">
                            <span class="material-symbols-rounded" style="font-size: 16px;">shuffle</span> SHUFFLE
                        </button>
                    </div>
                    <div id="dl-count-badge" style="font-family: 'Clash Grotesk', sans-serif; font-size: 0.75rem; font-weight: 600; text-transform: uppercase; color: rgba(220, 220, 197, 0.55); letter-spacing: 0.04em;"></div>
                </div>

                <div id="dl-page-content"></div>
            </div>
        `;

        const contentEl = document.getElementById('dl-page-content');
        const activeJobsEl = document.getElementById('dl-active-jobs');
        const storageEl = document.getElementById('dl-vault-storage');
        const countBadgeEl = document.getElementById('dl-count-badge');
        const playbackActionsEl = document.getElementById('dl-playback-actions');
        const searchBarEl = document.getElementById('dl-page-search-bar');
        const searchInputEl = document.getElementById('dl-page-search-input');
        const searchClearEl = document.getElementById('dl-page-search-clear');
        const chipEls = container.querySelectorAll('.boxy-chip[data-tab]');

        const formatMB = (bytes) => `${(Math.max(0, bytes || 0) / (1024 * 1024)).toFixed(1)} MB`;

        const renderStorageBar = async () => {
            if (!storageEl || !document.body.contains(storageEl)) return;
            try {
                const stats = await db.getCacheStats();
                if (!document.body.contains(storageEl)) return;
                storageEl.innerHTML = `
                    <div class="dl-vault-meta">
                        <span class="dl-vault-dot"></span>
                        <span>VAULT: <strong>${stats.pinnedCount}</strong> (${formatMB(stats.pinnedBytes)})</span>
                        <span class="dl-vault-sep">•</span>
                        <span>STREAM CACHE: <strong>${stats.autoCount}</strong> (${formatMB(stats.autoBytes)})</span>
                    </div>
                    ${stats.autoCount > 0 ? `<button id="dl-clear-auto-cache-btn" class="dl-clear-cache-btn" type="button">CLEAR CACHE</button>` : ''}
                `;
                const clearBtn = document.getElementById('dl-clear-auto-cache-btn');
                if (clearBtn) {
                    clearBtn.onclick = async () => {
                        await db.clearAutoCache();
                        showNotification('Cleared unpinned stream cache');
                        renderStorageBar();
                    };
                }
            } catch {
                storageEl.innerHTML = '';
            }
        };

        const renderActiveJobs = (jobs) => {
            if (!activeJobsEl || !document.body.contains(activeJobsEl)) return;
            if (!Array.isArray(jobs) || jobs.length === 0) {
                activeJobsEl.style.display = 'none';
                activeJobsEl.innerHTML = '';
                return;
            }
            activeJobsEl.style.display = 'flex';
            activeJobsEl.innerHTML = `
                <div class="dl-jobs-header">
                    <span class="dl-jobs-kicker">DOWNLOAD QUEUE • ${jobs.length}</span>
                </div>
                ${jobs.map((job) => {
                    const isDone = job.status === 'completed';
                    const isFailed = job.status === 'failed';
                    const pct = Math.max(0, Math.min(100, job.percent || 0));
                    let subLine = '';
                    if (isFailed) {
                        subLine = escapeHtml(job.error || 'Download failed');
                    } else if (isDone) {
                        subLine = 'Saved to Offline Vault';
                    } else if (job.total > 1) {
                        const trackNum = Math.min(job.total, (job.current || 0) + 1);
                        subLine = `${trackNum}/${job.total} • ${escapeHtml(job.currentTrackTitle || 'Caching...')} (${pct}%)`;
                    } else if (job.totalBytes > 0) {
                        subLine = `${formatMB(job.receivedBytes)} / ${formatMB(job.totalBytes)} (${pct}%)`;
                    } else {
                        subLine = `Caching audio... ${pct > 0 ? `${pct}%` : ''}`;
                    }
                    const fallbackImg = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3Crect width='1' height='1' fill='%23151715'/%3E%3C/svg%3E";
                    return `
                        <div class="dl-job-card ${isDone ? 'is-complete' : ''} ${isFailed ? 'is-failed' : ''}" data-job-id="${escapeHtml(job.id)}">
                            <img src="${escapeHtml(job.cover || fallbackImg)}" alt="" class="dl-job-cover" onerror="this.src='${fallbackImg}'" />
                            <div class="dl-job-main">
                                <div class="dl-job-top">
                                    <span class="dl-job-title">${escapeHtml(job.title || 'Downloading')}</span>
                                    <span class="dl-job-pct">${isFailed ? 'ERR' : `${pct}%`}</span>
                                </div>
                                <div class="dl-job-sub">${subLine}</div>
                                <div class="dl-job-bar">
                                    <div class="dl-job-bar-fill" style="width: ${pct}%;"></div>
                                </div>
                            </div>
                            <button class="dl-job-action-btn" type="button" title="${isDone || isFailed ? 'Dismiss' : 'Cancel'}" data-action="${isDone || isFailed ? 'dismiss' : 'cancel'}" data-job-id="${escapeHtml(job.id)}">
                                <span class="material-symbols-rounded">${isDone ? 'check' : 'close'}</span>
                            </button>
                        </div>
                    `;
                }).join('')}
            `;

            activeJobsEl.querySelectorAll('.dl-job-action-btn').forEach((btn) => {
                btn.onclick = () => {
                    const id = btn.dataset.jobId;
                    if (btn.dataset.action === 'dismiss') dismissCompletedDownloadJob(id);
                    else cancelDownloadJob(id);
                };
            });
        };

        const renderView = () => {
            const q = searchQuery.toLowerCase().trim();

            if (activeTab === 'tracks') {
                if (playbackActionsEl) playbackActionsEl.style.display = 'flex';
                let list = allTracks;
                if (q) {
                    list = list.filter(t =>
                        (t.title || '').toLowerCase().includes(q) ||
                        (t.artist?.name || '').toLowerCase().includes(q) ||
                        (t.album?.title || '').toLowerCase().includes(q)
                    );
                }
                if (countBadgeEl) {
                    countBadgeEl.textContent = `${list.length} TRACK${list.length === 1 ? '' : 'S'}`;
                }

                if (!list.length) {
                    contentEl.innerHTML = `
                        <div class="boxy-empty-state">
                            <div class="material-symbols-rounded empty-icon">download_for_offline</div>
                            <div class="empty-title">${q ? 'NO TRACKS MATCH' : 'NO DOWNLOADS YET'}</div>
                            <div class="empty-desc">${q ? 'No downloaded tracks match “' + escapeHtml(searchQuery) + '”.' : 'Music you download for offline playback will appear here.'}</div>
                            ${!q ? `<button class="boxy-empty-btn" id="dl-explore-btn"><span class="material-symbols-rounded">explore</span>EXPLORE MUSIC</button>` : ''}
                        </div>
                    `;
                    const exploreBtn = document.getElementById('dl-explore-btn');
                    if (exploreBtn) exploreBtn.addEventListener('click', () => navigate('/search'));
                    return;
                }

                contentEl.innerHTML = `<div class="track-list boxy-track-list">${list.map((t, i) => this.createBoxyTrackRowHTML(t, i)).join('')}</div>`;
                contentEl.querySelectorAll('.boxy-track-row').forEach((row, i) => {
                    const track = list[i];
                    if (track) {
                        trackDataStore.set(row, track);
                        this.updateLikeState(row, 'track', track.id);
                    }
                });

                const playAllBtn = document.getElementById('dl-play-all-btn');
                if (playAllBtn) {
                    playAllBtn.onclick = () => {
                        if (list.length > 0) {
                            this.player.setQueue(list, 0);
                            this.player.playTrackFromQueue();
                        }
                    };
                }
                const shuffleBtn = document.getElementById('dl-shuffle-btn');
                if (shuffleBtn) {
                    shuffleBtn.onclick = () => {
                        if (list.length > 0) {
                            const shuffled = [...list].sort(() => Math.random() - 0.5);
                            this.player.setQueue(shuffled, 0);
                            this.player.playTrackFromQueue();
                        }
                    };
                }

            } else if (activeTab === 'albums') {
                if (playbackActionsEl) playbackActionsEl.style.display = 'none';
                let list = allAlbums;
                if (q) {
                    list = list.filter(a =>
                        (a.title || '').toLowerCase().includes(q) ||
                        (a.artist?.name || '').toLowerCase().includes(q)
                    );
                }
                if (countBadgeEl) {
                    countBadgeEl.textContent = `${list.length} ALBUM${list.length === 1 ? '' : 'S'}`;
                }

                if (!list.length) {
                    contentEl.innerHTML = `
                        <div class="boxy-empty-state">
                            <div class="material-symbols-rounded empty-icon">album</div>
                            <div class="empty-title">${q ? 'NO ALBUMS MATCH' : 'NO DOWNLOADED ALBUMS'}</div>
                            <div class="empty-desc">${q ? 'No downloaded albums match “' + escapeHtml(searchQuery) + '”.' : 'Albums from your downloaded tracks will appear here.'}</div>
                            ${!q ? `<button class="boxy-empty-btn" id="dl-explore-btn"><span class="material-symbols-rounded">explore</span>EXPLORE MUSIC</button>` : ''}
                        </div>
                    `;
                    const exploreBtn = document.getElementById('dl-explore-btn');
                    if (exploreBtn) exploreBtn.addEventListener('click', () => navigate('/search'));
                    return;
                }

                contentEl.innerHTML = `<div class="card-grid">${list.map(a => this.createAlbumCardHTML(a)).join('')}</div>`;
                contentEl.querySelectorAll('.card').forEach((card, i) => {
                    const album = list[i];
                    if (album) {
                        trackDataStore.set(card, album);
                        this.updateLikeState(card, 'album', album.id);
                    }
                });

            } else if (activeTab === 'artists') {
                if (playbackActionsEl) playbackActionsEl.style.display = 'none';
                let list = allArtists;
                if (q) {
                    list = list.filter(ar => (ar.name || '').toLowerCase().includes(q));
                }
                if (countBadgeEl) {
                    countBadgeEl.textContent = `${list.length} ARTIST${list.length === 1 ? '' : 'S'}`;
                }

                if (!list.length) {
                    contentEl.innerHTML = `
                        <div class="boxy-empty-state">
                            <div class="material-symbols-rounded empty-icon">person</div>
                            <div class="empty-title">${q ? 'NO ARTISTS MATCH' : 'NO DOWNLOADED ARTISTS'}</div>
                            <div class="empty-desc">${q ? 'No downloaded artists match “' + escapeHtml(searchQuery) + '”.' : 'Artists from your downloaded tracks will appear here.'}</div>
                            ${!q ? `<button class="boxy-empty-btn" id="dl-explore-btn"><span class="material-symbols-rounded">explore</span>EXPLORE MUSIC</button>` : ''}
                        </div>
                    `;
                    const exploreBtn = document.getElementById('dl-explore-btn');
                    if (exploreBtn) exploreBtn.addEventListener('click', () => navigate('/search'));
                    return;
                }

                contentEl.innerHTML = `<div class="card-grid">${list.map(ar => this.createBoxyArtistCardHTML(ar)).join('')}</div>`;
                contentEl.querySelectorAll('.card').forEach((card, i) => {
                    const artist = list[i];
                    if (artist) {
                        trackDataStore.set(card, artist);
                        this.updateLikeState(card, 'artist', artist.id);
                    }
                });
            }
        };

        // Initial render + live downloads subscription
        renderView();
        renderStorageBar();

        let lastKnownCatalogLen = rawCatalog.length;
        this._dlPageUnsub = subscribeDownloads((jobs) => {
            if (!document.body.contains(container)) {
                this._dlPageUnsub?.();
                this._dlPageUnsub = null;
                return;
            }
            renderActiveJobs(jobs);
            const latest = getDownloadedCatalog() || [];
            if (latest.length !== lastKnownCatalogLen) {
                lastKnownCatalogLen = latest.length;
                rawCatalog = latest;
                const rebuilt = normalizeCatalogData(rawCatalog);
                allTracks = rebuilt.tracks;
                allAlbums = rebuilt.albums;
                allArtists = rebuilt.artists;
                renderView();
                renderStorageBar();
            }
        });

        // Tab switching
        chipEls.forEach(chip => {
            chip.addEventListener('click', () => {
                const tab = chip.dataset.tab;
                if (!tab || activeTab === tab) return;
                activeTab = tab;
                chipEls.forEach(c => c.classList.toggle('active', c.dataset.tab === activeTab));
                renderView();
            });
        });

        // Search toggle button
        const searchBtn = document.getElementById('dl-page-search-btn');
        if (searchBtn) {
            searchBtn.addEventListener('click', () => {
                const isActive = searchBarEl.classList.toggle('active');
                if (isActive) {
                    searchInputEl.focus();
                } else {
                    searchQuery = '';
                    searchInputEl.value = '';
                    searchClearEl.style.display = 'none';
                    renderView();
                }
            });
        }

        // Search input
        if (searchInputEl) {
            searchInputEl.addEventListener('input', (e) => {
                searchQuery = e.target.value;
                searchClearEl.style.display = searchQuery ? 'flex' : 'none';
                renderView();
            });
        }

        // Search clear button
        if (searchClearEl) {
            searchClearEl.addEventListener('click', () => {
                searchQuery = '';
                searchInputEl.value = '';
                searchClearEl.style.display = 'none';
                searchInputEl.focus();
                renderView();
            });
        }

        // Card navigation clicks
        contentEl.addEventListener('click', (e) => {
            const card = e.target.closest('[data-href]');
            if (card && card.dataset.href && !e.target.closest('.like-btn') && !e.target.closest('.track-menu-btn')) {
                navigate(card.dataset.href);
            }
        });
    }

    async _showWrappedBannerIfAvailable() {
        const wrappedBanner = document.getElementById('home-wrapped-banner');
        if (!wrappedBanner) return;
        try {
            const [{ isWrappedAvailable, getWrappedBannerHTML }, { supabase, isAdminEmail }] = await Promise.all([
                import('./wrapped.js'),
                import('./accounts/config.js'),
            ]);
            if (!supabase) return;
            const { data: { session } } = await supabase.auth.getSession();
            const email = session?.user?.email || '';
            const isAdmin = isAdminEmail(email);
            if (email && isWrappedAvailable(isAdmin, email)) {
                wrappedBanner.innerHTML = getWrappedBannerHTML();
                wrappedBanner.style.display = '';
                const bannerEl = wrappedBanner.querySelector('[data-navigate]');
                if (bannerEl) {
                    bannerEl.addEventListener('click', (e) => {
                        e.preventDefault();
                        navigate(bannerEl.dataset.navigate);
                    });
                }
            } else {
                wrappedBanner.style.display = 'none';
            }
        } catch (e) {
            console.warn('[Home] Wrapped banner check failed:', e);
        }
    }

    async renderWrappedPage() {
        this.showPage('wrapped');
        const { initWrapped } = await import('./wrapped.js');
        await initWrapped(this.api);
    }

    async renderRadioPage() {
        this.showPage('radio');

        const heroTitle = document.getElementById('radio-hero-station-title');
        const heroDesc = document.getElementById('radio-hero-station-desc');
        const heroFreq = document.getElementById('radio-hero-station-freq');
        const heroTuneBtn = document.getElementById('radio-hero-tune-btn');
        const presetBtns = document.querySelectorAll('.radio-preset-btn');
        const genreChips = document.querySelectorAll('.radio-chip');
        const searchInput = document.getElementById('radio-search-input');
        const clearBtn = document.getElementById('radio-search-clear-btn');
        const stationsGrid = document.getElementById('radio-stations-grid');
        const stationCount = document.getElementById('radio-station-count');
        const artistMixesGrid = document.getElementById('radio-artist-mixes-grid');
        const customUrlInput = document.getElementById('radio-custom-url-input');
        const customTuneBtn = document.getElementById('radio-custom-tune-btn');

        const HERO_PRESETS = {
            nightwave: {
                title: 'Nightwave Plaza',
                desc: '24/7 Vaporwave, Future Funk & Cyber Dreamscape live internet broadcast.',
                freq: '104.2 FM • 320 KBPS HI-FI',
                url: 'https://radio.plaza.one/mp3',
                tags: 'VAPORWAVE / FUTURE FUNK',
                country: 'Global Cyber',
                cover: ''
            },
            lofi: {
                title: 'Lofi 24/7 Chill',
                desc: 'Smooth beats, relaxing lofi hip-hop and chillhop streams for coding & dreaming.',
                freq: '96.8 FM • 192 KBPS STREAM',
                url: 'https://play.streamafrica.net/lofiradio',
                tags: 'LO-FI / CHILL BEATS',
                country: 'Worldwide',
                cover: ''
            },
            defected: {
                title: 'Defected Radio',
                desc: 'In Our House We Are All Equal. The finest House music, disco cuts and club sessions.',
                freq: '107.5 FM • 256 KBPS STEREO',
                url: 'https://stream.defected.com/radio/8000/radio.mp3',
                tags: 'HOUSE / DEEP TECHNO',
                country: 'United Kingdom',
                cover: ''
            }
        };

        let currentPresetKey = 'nightwave';

        const updateHeroUI = (key) => {
            const p = HERO_PRESETS[key] || HERO_PRESETS.nightwave;
            currentPresetKey = key;
            if (heroTitle) heroTitle.textContent = p.title;
            if (heroDesc) heroDesc.textContent = p.desc;
            if (heroFreq) heroFreq.textContent = p.freq;
            presetBtns.forEach(btn => {
                btn.classList.toggle('active', btn.dataset.preset === key);
            });
        };

        presetBtns.forEach(btn => {
            btn.onclick = () => {
                updateHeroUI(btn.dataset.preset);
            };
        });

        if (heroTuneBtn) {
            heroTuneBtn.onclick = () => {
                const p = HERO_PRESETS[currentPresetKey];
                const track = {
                    id: `radio-hero-${currentPresetKey}`,
                    title: p.title,
                    artist: `${p.country} • ${p.freq}`,
                    artists: [{ id: 'live-radio', name: p.country }],
                    album: { id: `radio-album-${currentPresetKey}`, title: p.tags, cover: p.cover || '' },
                    audioUrl: p.url,
                    duration: Infinity,
                    isRadio: true
                };
                this.player.setQueue([track], 0);
                this.player.playTrackFromQueue();
            };
        }

        // Render Artist Infinite Mixes
        const ARTIST_MIXES = [
            { id: '18021', name: 'Kanye West', genre: 'HIP-HOP // EXPERIMENTAL', mixId: '0019488f7639f7ea5a1bc3cf3a1e06' },
            { id: '4082260', name: 'Travis Scott', genre: 'TRAP // PSYCHEDELIC', mixId: '00156d10fbf9fbff9e7c53d9e8432a' },
            { id: '3688173', name: 'Kendrick Lamar', genre: 'CONSCIOUS RAP // WEST COAST', mixId: '0016e75529f79cb8a994efbebb68bb' },
            { id: '35294', name: 'Daft Punk', genre: 'FRENCH TOUCH // ELECTRONIC', mixId: '001f31f9b33a5fa1c96939b4f9b8c0' },
            { id: '4173322', name: 'The Weeknd', genre: 'DARK R&B // SYNTH POP', mixId: '001f0ae099bfa5f6174a78ce6c8d7b' },
            { id: '4397754', name: 'Tyler, The Creator', genre: 'NEO-SOUL // HIP-HOP', mixId: '001e38fae6dae33b664724c96a3013' },
            { id: '2867', name: 'MF DOOM', genre: 'UNDERGROUND // BOOM BAP', mixId: '0013b0d238bfa79fbc94ebf2ff84ee' },
            { id: '4768310', name: 'Frank Ocean', genre: 'AVANT-GARDE R&B // AMBIENT', mixId: '001f372df57454228945cf450507e1' }
        ];

        if (artistMixesGrid) {
            artistMixesGrid.innerHTML = ARTIST_MIXES.map(am => `
                <div class="radio-artist-card" data-artist-id="${am.id}" data-mix-id="${am.mixId}" data-artist-name="${escapeHtml(am.name)}">
                    <div class="radio-artist-header">
                        <span class="radio-artist-beacon"><span class="beacon-dot"></span> LIVE MIX</span>
                        <span class="radio-artist-genre">${am.genre}</span>
                    </div>
                    <div class="radio-artist-name">${escapeHtml(am.name)}</div>
                    <div class="radio-artist-desc">Continuous algorithmic mix radio based on discography.</div>
                    <button class="radio-artist-play-btn" type="button">
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14z"/></svg>
                        <span>START RADIO</span>
                    </button>
                </div>
            `).join('');

            artistMixesGrid.querySelectorAll('.radio-artist-card').forEach(card => {
                card.onclick = async () => {
                    const mixId = card.dataset.mixId;
                    const artistName = card.dataset.artistName;
                    try {
                        let mixTracks = [];
                        if (mixId) {
                            const mixData = await this.api.getMix(mixId);
                            mixTracks = mixData?.tracks || [];
                        }
                        if (!mixTracks.length) {
                            const searchRes = await this.api.searchTracks(artistName, 20);
                            mixTracks = searchRes?.items || [];
                        }
                        if (mixTracks.length) {
                            this.player.setQueue(mixTracks, 0);
                            this.player.playTrackFromQueue();
                        }
                    } catch (err) {
                        console.warn('[Radio] Failed to load artist mix:', err);
                    }
                };
            });
        }

        // Custom Stream Receiver
        if (customTuneBtn && customUrlInput) {
            customTuneBtn.onclick = () => {
                const url = customUrlInput.value.trim();
                if (!url) return;
                const track = {
                    id: `custom-radio-${Date.now()}`,
                    title: 'Custom Live Receiver',
                    artist: 'Direct Stream Broadcast',
                    artists: [{ id: 'live-radio', name: 'Direct' }],
                    album: { id: `custom-album-${Date.now()}`, title: 'CUSTOM AUDIO STREAM', cover: '' },
                    audioUrl: url,
                    duration: Infinity,
                    isRadio: true
                };
                this.player.setQueue([track], 0);
                this.player.playTrackFromQueue();
            };
        }

        // Stations Grid loader
        let activeTag = 'all';
        let activeQuery = '';

        const loadStations = async () => {
            if (!stationsGrid) return;
            if (stationCount) stationCount.textContent = 'SCANNING FREQUENCIES...';
            stationsGrid.innerHTML = Array.from({ length: 8 }, () => `
                <div class="radio-station-card is-skeleton">
                    <div class="skeleton" style="height: 14px; width: 40%; margin-bottom: 8px;"></div>
                    <div class="skeleton" style="height: 22px; width: 75%; margin-bottom: 6px;"></div>
                    <div class="skeleton" style="height: 12px; width: 60%;"></div>
                </div>
            `).join('');

            try {
                const stations = await this.api.getRadioStations({
                    tag: activeTag,
                    query: activeQuery,
                    limit: 30
                });

                if (!stations.length) {
                    stationsGrid.innerHTML = `
                        <div class="radio-empty-state">
                            <span class="material-symbols-rounded">radio</span>
                            <h3>No stations detected on this frequency</h3>
                            <p>Try searching another genre or query.</p>
                        </div>
                    `;
                    if (stationCount) stationCount.textContent = '0 STATIONS';
                    return;
                }

                if (stationCount) stationCount.textContent = `${stations.length} STATIONS DETECTED`;

                const currentPlayingId = this.player?.currentTrack?.id;

                stationsGrid.innerHTML = stations.map((st, idx) => {
                    const isPlaying = currentPlayingId === st.id;
                    const freqNum = (88 + (idx * 0.7) % 20).toFixed(1);
                    return `
                        <div class="radio-station-card ${isPlaying ? 'is-playing' : ''}" data-station-id="${st.id}">
                            <div class="radio-station-top">
                                <span class="radio-station-freq">${freqNum} FM</span>
                                <span class="radio-station-bitrate">${escapeHtml(st.bitrate || st.codec || 'LIVE')}</span>
                                ${st.country ? `<span class="radio-station-country">${escapeHtml(st.country)}</span>` : ''}
                            </div>
                            <h3 class="radio-station-title">${escapeHtml(st.title)}</h3>
                            <div class="radio-station-tags">${escapeHtml(st.album?.title || 'LIVE BROADCAST')}</div>
                            <div class="radio-station-footer">
                                <button class="radio-station-play-btn" type="button" title="Tune In">
                                    <svg class="play-icon" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14z"/></svg>
                                    <span class="btn-text">${isPlaying ? 'ON AIR' : 'TUNE IN'}</span>
                                </button>
                                <div class="radio-station-eq">
                                    <span class="eq-mini-bar"></span>
                                    <span class="eq-mini-bar"></span>
                                    <span class="eq-mini-bar"></span>
                                </div>
                            </div>
                        </div>
                    `;
                }).join('');

                stationsGrid.querySelectorAll('.radio-station-card').forEach((card, idx) => {
                    const stationTrack = stations[idx];
                    card.onclick = () => {
                        this.player.setQueue([stationTrack], 0);
                        this.player.playTrackFromQueue();
                        stationsGrid.querySelectorAll('.radio-station-card').forEach(c => {
                            c.classList.remove('is-playing');
                            const txt = c.querySelector('.btn-text');
                            if (txt) txt.textContent = 'TUNE IN';
                        });
                        card.classList.add('is-playing');
                        const txt = card.querySelector('.btn-text');
                        if (txt) txt.textContent = 'ON AIR';
                    };
                });
            } catch (err) {
                console.error('[Radio] Error loading stations:', err);
                stationsGrid.innerHTML = `
                    <div class="radio-empty-state">
                        <span class="material-symbols-rounded">signal_disconnected</span>
                        <h3>Signal connection error</h3>
                        <p>Could not fetch live frequencies from radio radar.</p>
                    </div>
                `;
            }
        };

        // Wire Genre Chips
        genreChips.forEach(chip => {
            chip.onclick = () => {
                genreChips.forEach(c => c.classList.remove('active'));
                chip.classList.add('active');
                activeTag = chip.dataset.tag || 'all';
                activeQuery = '';
                if (searchInput) searchInput.value = '';
                if (clearBtn) clearBtn.style.display = 'none';
                loadStations();
            };
        });

        // Wire Search Input
        let debounceTimer = null;
        if (searchInput) {
            searchInput.oninput = () => {
                const q = searchInput.value.trim();
                if (clearBtn) clearBtn.style.display = q ? 'block' : 'none';
                clearTimeout(debounceTimer);
                debounceTimer = setTimeout(() => {
                    activeQuery = q;
                    loadStations();
                }, 350);
            };
        }

        if (clearBtn) {
            clearBtn.onclick = () => {
                if (searchInput) searchInput.value = '';
                clearBtn.style.display = 'none';
                activeQuery = '';
                loadStations();
            };
        }

        await loadStations();
    }

    async renderHomePage() {
        this.showPage('home');

        if (this._homeSessionRefreshed && !this._forceHomeRefresh) {
            return;
        }

        this._showWrappedBannerIfAvailable();

        const contentEl = document.getElementById('home-content');
        if (contentEl) contentEl.style.display = 'block';

        this._bindHomeRefreshButtons();

        const cached = this._readHomeSnapshot();

        if (!isOnline()) {
            if (cached) {
                this._renderHomeSectionsFromCache(cached);
                this._applyCachedCovers(document.getElementById('home-content'));
            }
            this._renderOfflineDownloads();
            const shell = document.getElementById('app-loading-shell');
            if (shell) shell.remove();
        } else if (cached) {
            this._renderHomeSectionsFromCache(cached);
            const shell = document.getElementById('app-loading-shell');
            if (shell) shell.remove();
            this._forceHomeRefresh = false;
            this._refreshHomeAndPersistCache().then(() => {
                this._homeSessionRefreshed = true;
            });
        } else {
            const shell = document.getElementById('app-loading-shell');
            if (shell) {
                shell.style.display = 'flex';
                let statusEl = shell.querySelector('.loading-status');
                if (!statusEl) {
                    statusEl = document.createElement('div');
                    statusEl.className = 'loading-status';
                    statusEl.style.cssText = 'color:rgba(255,255,255,0.5);font-size:0.75rem;letter-spacing:0.03em;';
                    shell.appendChild(statusEl);
                }
                statusEl.textContent = 'Preparing your homepage\u2026';
            }

            const runInitialLoad = async () => {
                const results = await Promise.allSettled([
                    this.renderHomeArtists(),
                    this.renderHomePlaylists(),
                    this.renderHomeAlbums(),
                    this.renderHomeSongs(),
                    this.renderHomeTrending()
                ]);
                return results.some((r) => r.status === 'fulfilled');
            };

            let homeLoadSucceeded = false;
            try {
                homeLoadSucceeded = await runInitialLoad();
                if (!homeLoadSucceeded) {
                    console.warn('[Home] Initial load failed, retrying in 3s');
                    await new Promise(r => setTimeout(r, 3000));
                    homeLoadSucceeded = await runInitialLoad();
                    if (!homeLoadSucceeded) {
                        console.warn('[Home] Retry also failed');
                    }
                }
            } catch (e) {
                console.warn('[Home] Initial load threw unexpectedly:', e);
            }

            if (shell) {
                shell.style.opacity = '0';
                shell.style.transition = 'opacity 0.25s';
                setTimeout(() => shell.remove(), 300);
            }

            if (homeLoadSucceeded) {
                this._persistHomeCache();
            }
        }
    }

    _applyCachedCovers(container) {
        if (!container) return;
        const imgs = container.querySelectorAll('img[data-cover-id]');
        for (const img of imgs) {
            const coverId = img.dataset.coverId;
            if (!coverId) continue;
            const key = `cover-${String(coverId).replace(/\//g, '-')}`;
            db.getCachedImage(key).then(blob => {
                if (blob) img.src = URL.createObjectURL(blob);
            }).catch(() => {});
        }
    }

    _renderOfflineDownloads() {
        const contentEl = document.getElementById('home-content');
        if (!contentEl) return;
        const catalog = getDownloadedCatalog();
        if (!catalog || !catalog.length) {
            contentEl.insertAdjacentHTML('beforeend',
                '<div style="text-align:center;padding:2rem 1rem;color:rgba(255,255,255,0.5);">' +
                '<span class="material-symbols-rounded" style="font-size:2.5rem;display:block;margin-bottom:0.5rem;">cloud_off</span>' +
                'You\'re offline. Download tracks to listen without internet.</div>');
            return;
        }
        const tracks = catalog.slice(0, 20).map(t => ({
            id: t.id, title: t.title,
            artist: { name: t.artist },
            artists: [{ name: t.artist }],
            album: { id: t.albumId, title: t.album, cover: t.cover },
            duration: t.duration,
        }));
        const albums = {};
        for (const t of catalog) {
            if (t.albumId && !albums[t.albumId]) {
                albums[t.albumId] = { id: t.albumId, title: t.album, cover: t.cover, artist: t.artist };
            }
        }
        const albumList = Object.values(albums).slice(0, 10);

        const section = document.createElement('div');
        section.className = 'content-section';
        section.innerHTML = '<div class="section-header"><h2>Downloaded Tracks</h2></div><div id="home-offline-tracks" class="track-list"></div>';
        contentEl.appendChild(section);
        const trackList = section.querySelector('#home-offline-tracks');
        if (trackList) {
            this.renderListWithTracks(trackList, tracks, true);
            this._applyCachedCovers(trackList);
        }

        if (albumList.length > 0) {
            const albumSection = document.createElement('div');
            albumSection.className = 'content-section';
            albumSection.innerHTML = '<div class="section-header"><h2>Downloaded Albums</h2></div><div class="card-grid" id="home-offline-albums"></div>';
            contentEl.appendChild(albumSection);
            const albumsGrid = albumSection.querySelector('#home-offline-albums');
            albumsGrid.innerHTML = albumList.map(a => this.createAlbumCardHTML({
                id: a.id,
                title: a.title,
                cover: a.cover,
                artist: { name: a.artist }
            })).join('');
            this._applyCachedCovers(albumsGrid);
        }



        this._applyCachedCovers(section);
    }

    _bindHomeRefreshButtons() {
        const refreshSongsBtn = document.getElementById('refresh-songs-btn');
        const refreshAlbumsBtn = document.getElementById('refresh-albums-btn');
        const refreshArtistsBtn = document.getElementById('refresh-artists-btn');

        if (refreshSongsBtn) refreshSongsBtn.onclick = () => this.renderHomeSongs(true);
        if (refreshAlbumsBtn) refreshAlbumsBtn.onclick = () => this.renderHomeAlbums(true);
        if (refreshArtistsBtn) refreshArtistsBtn.onclick = () => this.renderHomeArtists(true);

        const carousel = document.getElementById('top-picks-carousel');
        if (carousel && !carousel._boundClick) {
            carousel._boundClick = true;
            carousel.querySelectorAll('.boxy-hero-card').forEach((card) => {
                const id = card.dataset.albumId;
                if (id) {
                    const albumObj = { id, title: card.querySelector('.hero-title')?.textContent || '' };
                    trackDataStore.set(card, albumObj);
                    const btn = card.querySelector('.hero-play-btn');
                    if (btn) trackDataStore.set(btn, albumObj);
                }
            });
            carousel.addEventListener('click', async (e) => {
                const card = e.target.closest('.boxy-hero-card');
                if (!card) return;

                const playBtn = e.target.closest('.hero-play-btn');
                let albumId = card.dataset.albumId;

                if (!albumId) {
                    const title = card.dataset.album;
                    const artist = card.dataset.artist;
                    if (title && artist) {
                        try {
                            const search = await this.api.searchAlbums(`${title} ${artist}`);
                            if (search?.items?.[0]?.id) {
                                albumId = search.items[0].id;
                                card.dataset.albumId = albumId;
                                card.dataset.href = `/album/${albumId}`;
                                card.setAttribute('data-href', `/album/${albumId}`);
                                card.setAttribute('data-album-id', albumId);
                            }
                        } catch (_) {}
                    }
                }

                if (playBtn) {
                    e.stopPropagation();
                    e.preventDefault();
                    if (albumId) {
                        try {
                            const res = await this.api.getAlbum(albumId);
                            if (res?.tracks?.length > 0) {
                                this.player.setQueue(res.tracks, 0);
                            }
                        } catch (err) {
                            console.warn('Failed to play top pick album:', err);
                        }
                    }
                    return;
                }

                if (albumId) {
                    navigate(`/album/${albumId}`);
                }
            });
        }

        this.loadTopPicksFromLiveFeed();
    }

    _applyTopPicksCards(carousel, results) {
        if (!carousel || !Array.isArray(results) || results.length === 0) return;
        const cards = carousel.querySelectorAll('.boxy-hero-card');
        results.slice(0, cards.length).forEach((item, idx) => {
            const card = cards[idx];
            if (!card) return;

            const title = item.name || '';
            const artist = item.artistName || '';
            let coverUrl = item.artworkUrl || item.artworkUrl100 || '';
            if (coverUrl.includes('mzstatic.com')) {
                coverUrl = coverUrl.replace(/\/\d+x\d+bb\.\w+$/, '/1000x1000bb.jpg');
            }

            card.dataset.album = title;
            card.dataset.artist = artist;

            if (item.albumId) {
                card.dataset.albumId = item.albumId;
                card.dataset.href = `/album/${item.albumId}`;
                card.setAttribute('data-href', `/album/${item.albumId}`);
                card.setAttribute('data-album-id', item.albumId);
                const albumObj = { id: item.albumId, title };
                trackDataStore.set(card, albumObj);
                const playBtn = card.querySelector('.hero-play-btn');
                if (playBtn) {
                    playBtn.dataset.id = item.albumId;
                    trackDataStore.set(playBtn, albumObj);
                }
            }

            const titleEl = card.querySelector('.hero-title');
            const subEl = card.querySelector('.hero-subtitle');
            const bgEl = card.querySelector('.hero-bg-image');
            const kickerEl = card.querySelector('.hero-kicker');

            if (titleEl && titleEl.textContent !== title) titleEl.textContent = title;
            if (subEl && subEl.textContent !== artist) subEl.textContent = artist;
            if (kickerEl) kickerEl.textContent = item.kicker || `#${idx + 1}`;
            if (bgEl && coverUrl) {
                bgEl.style.backgroundImage = `url('${coverUrl}')`;
                card.dataset.hasCover = 'true';
            }
        });
    }

    async loadTopPicksFromLiveFeed(force = false) {
        const carousel = document.getElementById('top-picks-carousel');
        if (!carousel) return;

        // Render from cache immediately to prevent loading flicker
        if (!force && !this._topPicksLoaded) {
            try {
                const cached = JSON.parse(localStorage.getItem('tunes-top-picks') || 'null');
                if (Array.isArray(cached) && cached.length > 0) {
                    this._applyTopPicksCards(carousel, cached);
                    this._topPicksLoaded = true;
                }
            } catch (_) {}
        }

        try {
            let res;
            const endpoint = force ? `/api/charts/top-albums?t=${Date.now()}` : '/api/charts/top-albums';
            try {
                res = await fetch(endpoint);
                if (!res.ok) throw new Error(`Proxy status ${res.status}`);
            } catch (proxyErr) {
                res = await fetch(apiUrl(endpoint));
            }
            if (!res.ok) return;

            const data = await res.json();
            const results = data.feed?.results;
            if (!Array.isArray(results) || results.length === 0) return;

            this._applyTopPicksCards(carousel, results);
            this._topPicksLoaded = true;
            try {
                localStorage.setItem('tunes-top-picks', JSON.stringify(results));
            } catch (_) {}

            const cards = carousel.querySelectorAll('.boxy-hero-card');
            // Pre-resolve Tidal streaming IDs in the background only if missing
            results.slice(0, cards.length).forEach(async (item, idx) => {
                const card = cards[idx];
                if (!card || card.dataset.albumId) return;
                const title = item.name || '';
                const artist = item.artistName || '';
                try {
                    const search = await this.api.searchAlbums(`${title} ${artist}`);
                    const albumItem = search?.items?.[0];
                    if (albumItem?.id) {
                        card.dataset.albumId = albumItem.id;
                        card.dataset.href = `/album/${albumItem.id}`;
                        card.setAttribute('data-href', `/album/${albumItem.id}`);
                        card.setAttribute('data-album-id', albumItem.id);
                        const albumObj = { id: albumItem.id, title: albumItem.title || title };
                        trackDataStore.set(card, albumObj);
                        const playBtn = card.querySelector('.hero-play-btn');
                        if (playBtn) {
                            playBtn.dataset.id = albumItem.id;
                            trackDataStore.set(playBtn, albumObj);
                        }
                        const bgEl = card.querySelector('.hero-bg-image');
                        if (bgEl && albumItem.cover) {
                            const coverUrl = this.api.getCoverUrl(albumItem.cover, '1280') || this.api.getCoverUrl(albumItem.cover, '640');
                            if (coverUrl) {
                                bgEl.style.backgroundImage = `url('${coverUrl}')`;
                                card.dataset.hasCover = 'true';
                            }
                        }
                    }
                } catch (_) {}
            });
        } catch (err) {
            console.warn('[TopPicks] Live feed error, keeping current snapshot:', err);
        }
    }

    async _refreshHomeInBackground() {
        await this._refreshHomeAndPersistCache();
    }

    _invalidateHomeDataCache() {
        this._homeDataCache = { songs: null, albums: null, artists: null, songsTime: 0, albumsTime: 0, artistsTime: 0 };
        this._seedsCache = null;
        this._seedsCacheTime = 0;
        this._homeArtistsLoaded = false;
        this._homeSongsLoaded = false;
    }

    _renderHomeSectionsFromCache(cached) {
        if (cached.artists?.length) {
            const c = document.getElementById('home-recommended-artists');
            const s = c?.closest('.home-section') || c?.closest('.content-section') || document.getElementById('home-artists-section');
            if (c) {
                if (s) s.style.display = '';
                this._homeDataCache.artists = cached.artists;
                this._homeDataCache.artistsTime = Date.now();
                c.innerHTML = cached.artists.map(a => this.createBoxyArtistCardHTML(a)).join('');
                cached.artists.forEach(a => {
                    const el = c.querySelector(`[data-artist-id="${a.id}"]`);
                    if (el) { trackDataStore.set(el, a); this.updateLikeState(el, 'artist', a.id); }
                });
                this._homeArtistsLoaded = true;
            }
        } else {
            const c = document.getElementById('home-recommended-artists');
            const s = document.getElementById('home-artists-section');
            if (s) s.style.display = '';
            if (c && !c.children.length) {
                c.innerHTML = this.createBoxyArtistSkeletons(8);
            }
        }

        if (cached.albums?.length) {
            const c = document.getElementById('home-recommended-albums');
            const s = c?.closest('.home-section') || document.getElementById('home-albums-section');
            if (c) {
                if (s) s.style.display = '';
                this._homeDataCache.albums = cached.albums;
                this._homeDataCache.albumsTime = Date.now();
                c.innerHTML = cached.albums.map(a => this.createAlbumCardHTML(a)).join('');
                cached.albums.forEach(a => {
                    const el = c.querySelector(`[data-album-id="${a.id}"]`);
                    if (el) { trackDataStore.set(el, a); this.updateLikeState(el, 'album', a.id); }
                });
            }
        } else {
            const s = document.getElementById('home-albums-section');
            if (s) s.style.display = 'none';
        }

        this.renderHomePlaylists();

        if (cached.songs?.length) {
            const c = document.getElementById('home-recommended-songs');
            const s = c?.closest('.home-section') || document.getElementById('home-songs-section');
            if (c) {
                if (s) s.style.display = '';
                const tracks = cached.songs.slice(0, 10);
                this._homeDataCache.songs = tracks;
                this._homeDataCache.songsTime = Date.now();
                c.innerHTML = tracks.map((t, i) => this.createBoxyTrackRowHTML(t, i)).join('');
                tracks.forEach(t => {
                    const el = c.querySelector(`[data-track-id="${t.id}"]`);
                    if (el) { trackDataStore.set(el, t); this.updateLikeState(el, 'track', t.id); }
                });
                this._homeSongsLoaded = true;
            }
        } else {
            const s = document.getElementById('home-songs-section');
            if (s) s.style.display = 'none';
        }

        if (cached.trendingAlbums?.length) {
            const sec = document.getElementById('home-trending-albums-section');
            const c = document.getElementById('home-trending-albums');
            if (sec && c) {
                sec.style.display = '';
                this._lastTrendingAlbums = cached.trendingAlbums;
                c.classList.toggle('few-items', cached.trendingAlbums.length <= 3);
                c.innerHTML = cached.trendingAlbums.map(a => this.createAlbumCardHTML(a)).join('');
                cached.trendingAlbums.forEach(a => {
                    const el = c.querySelector(`[data-album-id="${a.id}"]`);
                    if (el) { trackDataStore.set(el, a); this.updateLikeState(el, 'album', a.id); }
                });
            }
        }

        if (cached.trendingTracks?.length) {
            const sec = document.getElementById('home-trending-tracks-section');
            const c = document.getElementById('home-trending-tracks');
            if (sec && c) {
                sec.style.display = '';
                this._lastTrendingTracks = cached.trendingTracks;
                this.renderListWithTracks(c, cached.trendingTracks, true);
            }
        }

        if (cached.trendingArtists?.length) {
            const sec = document.getElementById('home-trending-artists-section');
            const c = document.getElementById('home-trending-artists');
            if (sec && c) {
                sec.style.display = '';
                this._lastTrendingArtists = cached.trendingArtists;
                c.classList.toggle('few-items', cached.trendingArtists.length <= 3);
                c.innerHTML = cached.trendingArtists.map(a => this.createArtistCardHTML(a)).join('');
                cached.trendingArtists.forEach(a => {
                    const el = c.querySelector(`[data-artist-id="${a.id}"]`);
                    if (el) { trackDataStore.set(el, a); this.updateLikeState(el, 'artist', a.id); }
                });
            }
        }
    }

    _renderHomeRecentlyPlayedFromCache(tracks) {
        const container = document.getElementById('home-recently-played');
        const section = document.getElementById('home-recently-played-section');
        if (!container || !section) return;

        if (tracks.length < 3) { section.style.display = 'none'; return; }
        section.style.display = '';

        container.innerHTML = tracks.map(t => {
            const coverUrl = t.album?.cover ? this.api.getCoverUrl(t.album.cover, '160') : '/assets/default.png';
            const title = escapeHtml(getTrackTitle(t));
            const artist = escapeHtml(getTrackArtists(t));
            return `<div class="card recent-play-card" data-href="/album/${t.album?.id || ''}" data-track-id="${t.id}" style="min-width:130px;max-width:130px;">
                <div class="card-cover" style="border-radius:10px;overflow:hidden;aspect-ratio:1;"><img src="${coverUrl}" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover;"></div>
                <div class="card-title" style="font-size:0.78rem;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${title}</div>
                <div class="card-subtitle" style="font-size:0.68rem;opacity:0.5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${artist}</div>
            </div>`;
        }).join('');

        container.querySelectorAll('.recent-play-card').forEach(card => {
            const trackId = card.dataset.trackId;
            const track = tracks.find(t => String(t.id) === String(trackId));
            if (track) trackDataStore.set(card, track);
            card.addEventListener('click', (e) => {
                e.stopPropagation();
                e.preventDefault();
                if (track) {
                    this.player.setQueue(tracks, tracks.indexOf(track));
                    this.player.playAtIndex(tracks.indexOf(track));
                }
            });
        });
    }

    _readHomeSnapshot() {
        try {
            return JSON.parse(localStorage.getItem('tunes-home-snapshot') || 'null');
        } catch { return null; }
    }

    _saveHomeSnapshot(data) {
        const existing = this._readHomeSnapshot() || {};
        const merged = { ...existing };
        for (const [k, v] of Object.entries(data)) {
            if (Array.isArray(v) && v.length > 0) {
                merged[k] = v;
            }
        }
        try {
            localStorage.setItem('tunes-home-snapshot', JSON.stringify(merged));
        } catch { /* quota -- keep existing */ }
    }

    async _persistHomeCache() {
        try {
            const data = {
                songs: this._homeDataCache.songs || null,
                albums: this._homeDataCache.albums || null,
                artists: this._homeDataCache.artists || null,
                shortcuts: this._lastShortcutItems || null,
                recentlyPlayed: this._lastRecentlyPlayed || null,
                trendingAlbums: this._lastTrendingAlbums || null,
                trendingTracks: this._lastTrendingTracks || null,
                trendingArtists: this._lastTrendingArtists || null,
            };
            this._saveHomeSnapshot(data);
            this._cacheHomeCoverArt(data);
        } catch {}
    }

    _cacheHomeCoverArt(data) {
        const urls = new Map();
        const collectCover = (id) => {
            if (!id) return;
            const key = `cover-${String(id).replace(/\//g, '-')}`;
            if (!urls.has(key)) {
                urls.set(key, this.api.getCoverUrl(id, '320'));
            }
        };
        const collectArtist = (id) => {
            if (!id) return;
            const key = `cover-${String(id).replace(/\//g, '-')}`;
            if (!urls.has(key)) {
                urls.set(key, this.api.getArtistPictureUrl(id, '320'));
            }
        };

        (data.songs || []).forEach(t => collectCover(t.album?.cover));
        (data.albums || []).forEach(a => collectCover(a.cover));
        (data.artists || []).forEach(a => collectArtist(a.picture));
        (data.trendingAlbums || []).forEach(a => collectCover(a.cover));
        (data.trendingTracks || []).forEach(t => collectCover(t.album?.cover));
        (data.trendingArtists || []).forEach(a => collectArtist(a.picture));

        for (const [key, url] of urls) {
            db.getCachedImage(key).then(existing => {
                if (existing) return;
                fetch(url).then(r => r.ok ? r.blob() : null).then(blob => {
                    if (blob) db.cacheImage(key, blob);
                }).catch(() => {});
            }).catch(() => {});
        }
    }

    async _refreshHomeAndPersistCache() {
        if (!isOnline()) return;
        if (this._homeRefreshAbort) this._homeRefreshAbort.abort();
        this._homeRefreshAbort = new AbortController();
        const signal = this._homeRefreshAbort.signal;

        try {
            await Promise.all([
                this.renderHomeSongs(true),
                this.renderHomePlaylists(true),
                this.renderHomeAlbums(true),
                this.renderHomeArtists(true),
                this.renderHomeTrending()
            ]);
            if (signal.aborted) return;
        } catch (e) {
            if (signal.aborted) return;
            console.warn('[Home] Background refresh partially failed:', e);
        }
        this._persistHomeCache();
    }

    _savePageDataToCache(cacheKey, data) {
        this._pageDataCache.set(cacheKey, data);
        try { db.savePageCache(cacheKey, data); } catch {}
    }

    async _getPageDataFromCache(cacheKey) {
        const mem = this._pageDataCache.get(cacheKey);
        if (mem) return mem;
        try {
            const dbData = await db.getPageCache(cacheKey);
            if (dbData) {
                this._pageDataCache.set(cacheKey, dbData);
                return dbData;
            }
        } catch {}
        return null;
    }

    _applyCacheReveal(pageId) {
        const el = document.getElementById(`page-${pageId}`);
        if (!el) return;
        el.classList.remove('page-cache-reveal');
        void el.offsetWidth;
        el.classList.add('page-cache-reveal');
        el.addEventListener('animationend', () => el.classList.remove('page-cache-reveal'), { once: true });
    }

    _showOfflineFallback(pageId) {
        const page = document.getElementById(`page-${pageId}`);
        if (!page) return;
        const container = page.querySelector('.detail-tracklist, .content-section, .page-content') || page;
        container.innerHTML = `
            <div style="text-align:center;padding:3rem 1rem;color:rgba(255,255,255,0.5);">
                <span class="material-symbols-rounded" style="font-size:2.5rem;display:block;margin-bottom:0.5rem;">wifi_off</span>
                This page isn't available offline.<br>
                <span style="font-size:0.85rem;margin-top:0.5rem;display:inline-block;">Browse your downloads from the Library tab.</span>
            </div>`;
    }

    async _renderHomeShortcuts(cachedItems) {
        const grid = document.getElementById('home-shortcuts-grid');
        if (!grid) return;

        let items;
        if (cachedItems?.length) {
            items = cachedItems;
        } else {
            items = [];
            items.push({ label: 'Liked Songs', icon: 'favorite', iconClass: 'liked', action: 'liked' });
            items.push({ label: 'Recently Played', icon: 'history', iconClass: 'recent', action: 'history' });

            try {
                const { getDownloadedCatalog } = await import('./downloads.js');
                const dlCount = getDownloadedCatalog().length;
                if (dlCount > 0) items.push({ label: 'Downloads', icon: 'download', iconClass: 'downloads', action: 'downloads' });
            } catch {}

            const history = await db.getHistory();
            const albumCounts = {};
            history.forEach(t => {
                if (t.album?.id) albumCounts[t.album.id] = (albumCounts[t.album.id] || 0) + 1;
            });
            const topAlbumIds = Object.entries(albumCounts).sort((a, b) => b[1] - a[1]).slice(0, 8 - items.length).map(e => e[0]);

            for (const aid of topAlbumIds) {
                const t = history.find(h => String(h.album?.id) === String(aid));
                if (t) {
                    const coverUrl = t.album.cover ? this.api.getCoverUrl(t.album.cover, '80') : '/assets/default.png';
                    items.push({ label: t.album.title || 'Album', art: coverUrl, action: 'album', id: aid });
                }
            }
        }

        this._lastShortcutItems = items;

        grid.innerHTML = items.slice(0, 8).map(item => {
            const artHtml = item.art
                ? `<img class="home-shortcut-art" src="${item.art}" alt="">`
                : `<div class="home-shortcut-icon ${item.iconClass}"><span class="material-symbols-rounded">${item.icon}</span></div>`;
            return `<div class="home-shortcut-card" data-shortcut-action="${item.action}" data-shortcut-id="${item.id || ''}">${artHtml}<span class="home-shortcut-label">${escapeHtml(item.label)}</span></div>`;
        }).join('');

        if (!grid._shortcutHandlerAttached) {
        grid.addEventListener('click', async (e) => {
            const card = e.target.closest('.home-shortcut-card');
            if (!card) return;
            const action = card.dataset.shortcutAction;
            if (action === 'liked') {
                navigate('/playlist/liked');
            } else if (action === 'history') {
                navigate('/recent');
            } else if (action === 'downloads') {
                navigate('/downloads');
            } else if (action === 'album') {
                navigate('/album/' + card.dataset.shortcutId);
            }
        });
        grid._shortcutHandlerAttached = true;
        }
    }

    async _renderHomeRecentlyPlayed() {
        const container = document.getElementById('home-recently-played');
        const section = document.getElementById('home-recently-played-section');
        if (!container || !section) return;

        const history = await db.getHistory();
        const seen = new Set();
        const unique = history.filter(t => {
            const key = String(t.id);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        }).slice(0, 12);

        this._lastRecentlyPlayed = unique;

        if (unique.length < 3) { section.style.display = 'none'; return; }
        section.style.display = '';

        container.innerHTML = unique.map(t => {
            const coverUrl = t.album?.cover ? this.api.getCoverUrl(t.album.cover, '160') : '/assets/default.png';
            const title = escapeHtml(getTrackTitle(t));
            const artist = escapeHtml(getTrackArtists(t));
            return `<div class="card recent-play-card" data-href="/album/${t.album?.id || ''}" data-track-id="${t.id}" style="min-width:130px;max-width:130px;">
                <div class="card-cover" style="border-radius:10px;overflow:hidden;aspect-ratio:1;"><img src="${coverUrl}" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover;"></div>
                <div class="card-title" style="font-size:0.78rem;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${title}</div>
                <div class="card-subtitle" style="font-size:0.68rem;opacity:0.5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${artist}</div>
            </div>`;
        }).join('');

        container.querySelectorAll('.recent-play-card').forEach(card => {
            const trackId = card.dataset.trackId;
            const track = unique.find(t => String(t.id) === String(trackId));
            if (track) trackDataStore.set(card, track);
            card.addEventListener('click', (e) => {
                e.stopPropagation();
                e.preventDefault();
                if (track) {
                    this.player.setQueue(unique, unique.indexOf(track));
                    this.player.playAtIndex(unique.indexOf(track));
                }
            });
        });
    }

    async getSeeds() {
        if (this._seedsCache && Date.now() - this._seedsCacheTime < 30000) {
            return this._seedsCache;
        }
        const history = await db.getHistory();
        const favorites = await db.getFavorites('track');
        const playlists = await db.getPlaylists(true);
        const playlistTracks = playlists.flatMap((p) => p.tracks || []);

        const shuffle = (arr) => [...arr].sort(() => Math.random() - 0.5);

        const seeds = [
            ...shuffle(playlistTracks).slice(0, 20),
            ...shuffle(favorites).slice(0, 20),
            ...shuffle(history).slice(0, 10),
        ];

        this._seedsCache = shuffle(seeds);
        this._seedsCacheTime = Date.now();
        return this._seedsCache;
    }

    async renderHomeSongs(forceRefresh = false) {
        const songsContainer = document.getElementById('home-recommended-songs');
        const section = songsContainer?.closest('.home-section') || document.getElementById('home-songs-section');

        if (!homePageSettings.shouldShowRecommendedSongs()) {
            if (section) section.style.display = 'none';
            return;
        }

        if (section) section.style.display = '';
        if (!songsContainer) return;

        const renderTracks = (tracks) => {
            const list = tracks.slice(0, 10);
            songsContainer.innerHTML = list.map((t, i) => this.createBoxyTrackRowHTML(t, i)).join('');
            songsContainer.querySelectorAll('.boxy-track-row').forEach((row, i) => {
                const track = list[i];
                if (track) {
                    trackDataStore.set(row, track);
                    this.updateLikeState(row, 'track', track.id);
                }
            });
        };

        // 1. Instant render from memory or localStorage snapshot if available
        if (!forceRefresh && !this._homeSongsLoaded) {
            try {
                const cached = this._homeDataCache.songs || JSON.parse(localStorage.getItem('tunes-top-songs') || 'null');
                if (Array.isArray(cached) && cached.length > 0) {
                    this._homeDataCache.songs = cached;
                    this._homeDataCache.songsTime = Date.now();
                    renderTracks(cached);
                    this._homeSongsLoaded = true;
                }
            } catch (_) {}
        }

        const songsHasReal = songsContainer.children.length > 0 && !songsContainer.querySelector('.is-skeleton');
        if (!songsHasReal && songsContainer.children.length === 0) {
            songsContainer.innerHTML = this.createBoxyTrackSkeletons(10);
        }

        try {
            let res;
            const endpoint = forceRefresh ? `/api/charts/top-tracks?t=${Date.now()}` : '/api/charts/top-tracks';
            try {
                res = await fetch(endpoint);
                if (!res.ok) throw new Error(`Proxy status ${res.status}`);
            } catch (err) {
                res = await fetch(apiUrl(endpoint));
            }

            if (res.ok) {
                const data = await res.json();
                const tracks = data.tracks;
                if (Array.isArray(tracks) && tracks.length > 0) {
                    this._homeDataCache.songs = tracks;
                    this._homeDataCache.songsTime = Date.now();
                    renderTracks(tracks);
                    this._homeSongsLoaded = true;
                    try {
                        localStorage.setItem('tunes-top-songs', JSON.stringify(tracks));
                    } catch (_) {}
                    return;
                }
            }
        } catch (err) {
            console.warn('[HomeSongs] Live top tracks feed error, trying direct fallback:', err);
        }

        // Direct fallback: Fetch Apple Music RSS directly and search Tidal
        try {
            const appleRes = await fetch('https://itunes.apple.com/us/rss/topsongs/limit=15/json');
            if (appleRes.ok) {
                const appleData = await appleRes.json();
                const entries = (appleData.feed?.entry || []).slice(0, 10);
                const resolved = await Promise.all(
                    entries.map(async (e) => {
                        const rawTitle = e['im:name']?.label || '';
                        const rawArtist = e['im:artist']?.label || '';
                        const cleanTitle = rawTitle.replace(/\s*\(feat\.[^)]+\)/i, '').replace(/\s*-\s*Single$/i, '').trim();
                        const mainArtist = rawArtist.split(/,|&|feat\./i)[0].trim();
                        const q = `${cleanTitle} ${mainArtist}`;
                        try {
                            const res = await this.api.searchTracks(q, { limit: 1 });
                            const item = res?.items?.[0];
                            if (item) {
                                if (!item.artist && item.artists?.[0]) item.artist = item.artists[0];
                                return item;
                            }
                        } catch (_) {}
                        return null;
                    })
                );
                const valid = resolved.filter(Boolean);
                if (valid.length > 0) {
                    this._homeDataCache.songs = valid;
                    this._homeDataCache.songsTime = Date.now();
                    renderTracks(valid);
                    this._homeSongsLoaded = true;
                    try {
                        localStorage.setItem('tunes-top-songs', JSON.stringify(valid));
                    } catch (_) {}
                    return;
                }
            }
        } catch (e) {
            console.warn('[HomeSongs] Direct Apple Music RSS fallback failed:', e);
        }

        if (!songsHasReal && songsContainer.children.length === 0) {
            songsContainer.innerHTML = createPlaceholder('No song recommendations found.');
        }
    }

    async renderHomeAlbums(forceRefresh = false) {
        const albumsContainer = document.getElementById('home-recommended-albums');
        const section = albumsContainer?.closest('.home-section') || document.getElementById('home-albums-section');

        if (!homePageSettings.shouldShowRecommendedAlbums()) {
            if (section) section.style.display = 'none';
            return;
        }

        if (section) section.style.display = '';

        if (albumsContainer) {
            if (!forceRefresh && albumsContainer.children.length > 0 && !albumsContainer.querySelector('.skeleton')) return;

            const CACHE_TTL = 30 * 60 * 1000;
            if (forceRefresh && this._homeDataCache.albums && (Date.now() - this._homeDataCache.albumsTime < CACHE_TTL)) {
                const cached = this._homeDataCache.albums;
                albumsContainer.innerHTML = cached.map((a) => this.createAlbumCardHTML(a)).join('');
                cached.forEach((a) => {
                    const el = albumsContainer.querySelector(`[data-album-id="${a.id}"]`);
                    if (el) { trackDataStore.set(el, a); this.updateLikeState(el, 'album', a.id); }
                });
                return;
            }

            const albumsHasReal = albumsContainer.children.length > 0 && !albumsContainer.querySelector('.skeleton');
            if (!albumsHasReal && albumsContainer.children.length === 0) {
                albumsContainer.innerHTML = this.createSkeletonScrollCards(6, false);
            }

            try {
                const seeds = await this.getSeeds();
                
                if (seeds.length === 0) {
                    if (section) section.style.display = 'none';
                    return;
                }

                const albumIds = [];
                for (const t of seeds) {
                    const id = t.album?.id;
                    if (id && !albumIds.includes(id)) albumIds.push(id);
                    if (albumIds.length >= 4) break;
                }

                let allSimilar = [];
                let rendered = false;
                if (albumIds.length > 0) {
                    const results = await Promise.all(
                        albumIds.map(id => this.api.getSimilarAlbums(id).catch(() => []))
                    );
                    const seen = new Set(albumIds);
                    for (const list of results) {
                        for (const a of (list || [])) {
                            if (!seen.has(a.id)) { seen.add(a.id); allSimilar.push(a); }
                        }
                    }
                }

                if (allSimilar.length > 0) {
                    const filteredAlbums = await this.filterUserContent(allSimilar, 'album');
                    if (filteredAlbums.length > 0) {
                        const sliced = filteredAlbums.slice(0, 12);
                        this._homeDataCache.albums = sliced;
                        this._homeDataCache.albumsTime = Date.now();
                        albumsContainer.innerHTML = sliced
                            .map((a) => this.createAlbumCardHTML(a))
                            .join('');
                        sliced.forEach((a) => {
                            const el = albumsContainer.querySelector(`[data-album-id="${a.id}"]`);
                            if (el) {
                                trackDataStore.set(el, a);
                                this.updateLikeState(el, 'album', a.id);
                            }
                        });
                        rendered = true;
                    }
                }

                if (!rendered) {
                    try {
                        const popularSearches = ['pop', 'hip hop', 'rock', 'r&b', 'country'];
                        const searchPromises = popularSearches.map(term => this.api.searchAlbums(term, { limit: 20 }));
                        const results = await Promise.all(searchPromises);
                        const allAlbums = results.flatMap(r => r.items || []);
                        const uniqueAlbums = Array.from(new Map(allAlbums.map(a => [a.id, a])).values());
                        const topAlbums = uniqueAlbums.sort((a, b) => (b.popularity || 0) - (a.popularity || 0)).slice(0, 8);
                        if (topAlbums.length > 0) {
                            this._homeDataCache.albums = topAlbums;
                            this._homeDataCache.albumsTime = Date.now();
                            albumsContainer.innerHTML = topAlbums.map((a) => this.createAlbumCardHTML(a)).join('');
                            topAlbums.forEach((a) => {
                                const el = albumsContainer.querySelector(`[data-album-id="${a.id}"]`);
                                if (el) {
                                    trackDataStore.set(el, a);
                                    this.updateLikeState(el, 'album', a.id);
                                }
                            });
                        } else if (!albumsHasReal) {
                            if (section) section.style.display = 'none';
                        }
                    } catch (e) {
                        console.warn('Fallback popular albums also failed:', e);
                        if (!albumsHasReal) {
                            if (section) section.style.display = 'none';
                        }
                    }
                }
            } catch (e) {
                console.error(e);
                const canReplace = !forceRefresh || albumsContainer.children.length === 0 || !!albumsContainer.querySelector('.skeleton');
                if (canReplace) albumsContainer.innerHTML = createPlaceholder('Failed to load album recommendations.');
            }
        }
    }

    async renderHomeArtists(forceRefresh = false) {
        const container = document.getElementById('home-recommended-artists');
        const section = document.getElementById('home-artists-section');
        if (!container || !section) return;

        section.style.display = '';

        // 1. Instant render from cached snapshot if available
        if (!forceRefresh && !this._homeArtistsLoaded) {
            try {
                const cached = JSON.parse(localStorage.getItem('tunes-top-artists') || 'null');
                if (Array.isArray(cached) && cached.length > 0) {
                    container.innerHTML = cached.map(a => this.createBoxyArtistCardHTML(a)).join('');
                    cached.forEach(a => {
                        const el = container.querySelector(`[data-artist-id="${a.id}"]`);
                        if (el) { trackDataStore.set(el, a); this.updateLikeState(el, 'artist', a.id); }
                    });
                    this._homeArtistsLoaded = true;
                }
            } catch (_) {}
        }

        if (container.children.length === 0) {
            container.innerHTML = this.createBoxyArtistSkeletons(8);
        }

        try {
            let res;
            const endpoint = forceRefresh ? `/api/charts/top-artists?t=${Date.now()}` : '/api/charts/top-artists';
            try {
                res = await fetch(endpoint);
                if (!res.ok) throw new Error(`Proxy status ${res.status}`);
            } catch (err) {
                res = await fetch(apiUrl(endpoint));
            }

            if (res.ok) {
                const data = await res.json();
                const artists = data.artists;
                if (Array.isArray(artists) && artists.length > 0) {
                    this._homeDataCache.artists = artists;
                    this._homeDataCache.artistsTime = Date.now();
                    container.innerHTML = artists.map(a => this.createBoxyArtistCardHTML(a)).join('');
                    artists.forEach(a => {
                        const el = container.querySelector(`[data-artist-id="${a.id}"]`);
                        if (el) { trackDataStore.set(el, a); this.updateLikeState(el, 'artist', a.id); }
                    });
                    this._homeArtistsLoaded = true;
                    try {
                        localStorage.setItem('tunes-top-artists', JSON.stringify(artists));
                    } catch (_) {}
                    return;
                }
            }
        } catch (err) {
            console.warn('[HomeArtists] Live artists feed error:', err);
        }
    }

    async renderHomePlaylists(forceRefresh = false) {
        const container = document.getElementById('home-recommended-playlists');
        const section = container?.closest('.home-section') || document.getElementById('home-playlists-section');
        if (!container || !section) return;

        if (!homePageSettings.shouldShowRecommendedPlaylists()) {
            section.style.display = 'none';
            return;
        }

        section.style.display = '';
        container.innerHTML = CURATED_HOME_PLAYLISTS.map(p => this.createBoxyPlaylistCardHTML(p)).join('');
        CURATED_HOME_PLAYLISTS.forEach(p => {
            const el = container.querySelector(`[data-playlist-id="${p.uuid}"]`);
            if (el) {
                trackDataStore.set(el, p);
                this.updateLikeState(el, 'playlist', p.uuid);
            }
        });
    }


    async renderHomeTrending() {
        const trendingAlbumsSection = document.getElementById('home-trending-albums-section');
        const trendingAlbumsContainer = document.getElementById('home-trending-albums');
        const trendingTracksSection = document.getElementById('home-trending-tracks-section');
        const trendingTracksContainer = document.getElementById('home-trending-tracks');
        const trendingArtistsSection = document.getElementById('home-trending-artists-section');
        const trendingArtistsContainer = document.getElementById('home-trending-artists');

        if (!trendingAlbumsSection || !trendingTracksSection) return;

        const renderAlbumsFromCache = () => {
            if (!trendingAlbumsSection || !trendingAlbumsContainer || !this._lastTrendingAlbums?.length) return false;
            const albums = this._lastTrendingAlbums;
            trendingAlbumsSection.style.display = '';
            trendingAlbumsContainer.classList.toggle('few-items', albums.length <= 3);
            trendingAlbumsContainer.innerHTML = albums.map(a => this.createAlbumCardHTML(a)).join('');
            albums.forEach(a => {
                const el = trendingAlbumsContainer.querySelector(`[data-album-id="${a.id}"]`);
                if (el) { trackDataStore.set(el, a); this.updateLikeState(el, 'album', a.id); }
            });
            return true;
        };

        const renderTracksFromCache = () => {
            if (!trendingTracksSection || !trendingTracksContainer || !this._lastTrendingTracks?.length) return false;
            trendingTracksSection.style.display = '';
            this.renderListWithTracks(trendingTracksContainer, this._lastTrendingTracks, true);
            return true;
        };

        const renderArtistsFromCache = () => {
            if (!trendingArtistsSection || !trendingArtistsContainer || !this._lastTrendingArtists?.length) return false;
            const artists = this._lastTrendingArtists;
            trendingArtistsSection.style.display = '';
            trendingArtistsContainer.classList.toggle('few-items', artists.length <= 3);
            trendingArtistsContainer.innerHTML = artists.map(a => this.createArtistCardHTML(a)).join('');
            artists.forEach(a => {
                const el = trendingArtistsContainer.querySelector(`[data-artist-id="${a.id}"]`);
                if (el) { trackDataStore.set(el, a); this.updateLikeState(el, 'artist', a.id); }
            });
            return true;
        };

        try {
            const trending = await syncManager.getGlobalTrending(15);
            const trendingAlbumIds = (trending.albums || []).filter(a => a.count >= 1).slice(0, 12);
            const trendingTrackIds = (trending.tracks || []).filter(t => t.count >= 1).slice(0, 10);
            const trendingArtistNames = (trending.artists || []).filter(a => a.count >= 1).slice(0, 12);

            const albumsTask = (async () => {
                if (!trendingAlbumsContainer) {
                    if (trendingAlbumsSection) trendingAlbumsSection.style.display = 'none';
                    return;
                }
                let albums = [];
                if (trendingAlbumIds.length > 0) {
                    albums = (await Promise.all(
                        trendingAlbumIds.map(t => this.api.getAlbum(t.id).then(d => d?.album || null).catch(() => null))
                    )).filter(Boolean);
                }
                if (albums.length < 3) {
                    try {
                        const genres = ['pop', 'hip hop', 'r&b', 'rock', 'afrobeats'];
                        const results = await Promise.all(genres.map(g => this.api.searchAlbums(g, { limit: 10 }).catch(() => ({ items: [] }))));
                        const seen = new Set(albums.map(a => a.id));
                        for (const r of results) {
                            for (const a of (r.items || [])) {
                                if (!seen.has(a.id)) { seen.add(a.id); albums.push(a); }
                                if (albums.length >= 8) break;
                            }
                            if (albums.length >= 8) break;
                        }
                    } catch {}
                }
                if (albums.length > 0) {
                    trendingAlbumsSection.style.display = '';
                    this._lastTrendingAlbums = albums;
                    trendingAlbumsContainer.classList.toggle('few-items', albums.length <= 3);
                    trendingAlbumsContainer.innerHTML = albums.map(a => this.createAlbumCardHTML(a)).join('');
                    albums.forEach(a => {
                        const el = trendingAlbumsContainer.querySelector(`[data-album-id="${a.id}"]`);
                        if (el) { trackDataStore.set(el, a); this.updateLikeState(el, 'album', a.id); }
                    });
                } else {
                    if (!renderAlbumsFromCache()) trendingAlbumsSection.style.display = 'none';
                }
            })();

            const tracksTask = (async () => {
                if (!trendingTracksContainer) {
                    if (trendingTracksSection) trendingTracksSection.style.display = 'none';
                    return;
                }
                const fallback = (t) => t.id && t.title ? { id: t.id, title: t.title, artist: { name: t.artist || 'Unknown Artist' }, album: null, duration: 0 } : null;
                let tracks = [];
                if (trendingTrackIds.length > 0) {
                    tracks = (await Promise.all(
                        trendingTrackIds.map(t => this.api.getTrackMetadata(t.id).then(m => (m?.title ? m : fallback(t))).catch(() => fallback(t)))
                    )).filter(Boolean);
                }
                if (tracks.length < 3) {
                    try {
                        const genres = ['pop', 'hip hop', 'r&b', 'rock', 'afrobeats'];
                        const results = await Promise.all(genres.map(g => this.api.searchTracks(g, { limit: 10 }).catch(() => ({ items: [] }))));
                        const seen = new Set(tracks.map(t => t.id));
                        for (const r of results) {
                            for (const t of (r.items || [])) {
                                if (!seen.has(t.id)) { seen.add(t.id); tracks.push(t); }
                                if (tracks.length >= 10) break;
                            }
                            if (tracks.length >= 10) break;
                        }
                    } catch {}
                }
                if (tracks.length > 0) {
                    trendingTracksSection.style.display = '';
                    this._lastTrendingTracks = tracks;
                    this.renderListWithTracks(trendingTracksContainer, tracks, true);
                } else {
                    if (!renderTracksFromCache()) trendingTracksSection.style.display = 'none';
                }
            })();

            const artistsTask = (async () => {
                if (trendingArtistNames.length < 1 || !trendingArtistsContainer || !trendingArtistsSection) {
                    if (trendingArtistsSection) trendingArtistsSection.style.display = 'none';
                    return;
                }
                trendingArtistsSection.style.display = '';
                const artists = (await Promise.all(
                    trendingArtistNames.map(t =>
                        this.api.searchArtists(t.name).then(r => r?.items?.[0] || null).catch(() => null)
                    )
                )).filter(Boolean);
                if (artists.length > 0) {
                    this._lastTrendingArtists = artists;
                    trendingArtistsContainer.classList.toggle('few-items', artists.length <= 3);
                    trendingArtistsContainer.innerHTML = artists.map(a => this.createArtistCardHTML(a)).join('');
                    artists.forEach(a => {
                        const el = trendingArtistsContainer.querySelector(`[data-artist-id="${a.id}"]`);
                        if (el) { trackDataStore.set(el, a); this.updateLikeState(el, 'artist', a.id); }
                    });
                } else {
                    if (!renderArtistsFromCache()) trendingArtistsSection.style.display = 'none';
                }
            })();

            await Promise.all([albumsTask, tracksTask, artistsTask]);
        } catch (e) {
            console.error('Failed to load trending data:', e);
            if (!renderAlbumsFromCache() && trendingAlbumsSection) trendingAlbumsSection.style.display = 'none';
            if (!renderTracksFromCache() && trendingTracksSection) trendingTracksSection.style.display = 'none';
            if (!renderArtistsFromCache() && trendingArtistsSection) trendingArtistsSection.style.display = 'none';
        }
    }

    async filterUserContent(items, type) {
        if (!items || items.length === 0) return [];

        const favorites = await db.getFavorites(type);
        const favoriteIds = new Set(favorites.map((i) => i.id));

        const likedTracks = await db.getFavorites('track');
        const playlists = await db.getPlaylists(true);

        const userTracksMap = new Map();
        likedTracks.forEach((t) => userTracksMap.set(t.id, t));
        playlists.forEach((p) => {
            if (p.tracks) p.tracks.forEach((t) => userTracksMap.set(t.id, t));
        });

        if (type === 'track') {
            return items.filter((item) => !userTracksMap.has(item.id));
        }

        if (type === 'album') {
            const albumTrackCounts = new Map();
            for (const track of userTracksMap.values()) {
                if (track.album && track.album.id) {
                    const aid = track.album.id;
                    albumTrackCounts.set(aid, (albumTrackCounts.get(aid) || 0) + 1);
                }
            }

            return items.filter((item) => {
                if (favoriteIds.has(item.id)) return false;

                const userCount = albumTrackCounts.get(item.id) || 0;
                const total = item.numberOfTracks;

                if (total && total > 0) {
                    if (userCount / total > 0.5) return false;
                }

                return true;
            });
        }

        return items.filter((item) => !favoriteIds.has(item.id));
    }

    async renderSearchPage(query, isLiveTyping = false) {
        if (this._homeRefreshAbort) {
            this._homeRefreshAbort.abort();
            this._homeRefreshAbort = null;
        }

        const isAlreadyOnSearch = document.getElementById('page-search')?.classList.contains('active');
        if (!isAlreadyOnSearch) {
            this.showPage('search');
        }
        document.body.classList.add('on-explore-page');

        if (!isOnline()) {
            const allContainer = document.getElementById('search-all-container');
            const exploreLanding = document.getElementById('explore-landing');
            const searchTabs = document.querySelector('.search-tabs');
            const searchResultsTitle = document.getElementById('search-results-title');
            
            if (exploreLanding) exploreLanding.style.display = 'none';
            if (searchTabs) {
                searchTabs.style.display = 'none';
                searchTabs.classList.remove('visible');
            }
            if (searchResultsTitle) searchResultsTitle.style.display = 'none';
            
            if (allContainer) {
                allContainer.innerHTML = `
                    <div style="text-align:center;padding:3rem 1rem;color:rgba(255,255,255,0.5);">
                        <span class="material-symbols-rounded" style="font-size:2.5rem;display:block;margin-bottom:0.5rem;">wifi_off</span>
                        You're offline. Search & Explore require an internet connection.<br>
                        <span style="font-size:0.85rem;margin-top:0.5rem;display:inline-block;">Browse your downloads from the Library tab.</span>
                    </div>`;
            }
            return;
        }

        if (!document.getElementById('search-tracks-container')) return;

        const exploreLanding = document.getElementById('explore-landing');
        const searchResultsTitle = document.getElementById('search-results-title');
        const searchTabs = document.querySelector('.search-tabs');
        const tabContents = document.querySelectorAll('.search-tab-content');

        // If no query, show explore landing instead of search results
        if (!query) {
            if (exploreLanding) exploreLanding.style.display = '';
            if (searchResultsTitle) searchResultsTitle.style.display = 'none';
            if (searchTabs) {
                searchTabs.style.display = 'none';
                searchTabs.classList.remove('visible');
            }
            tabContents.forEach(el => { el.style.display = 'none'; el.classList.remove('active'); });
            const allContainer = document.getElementById('search-all-container');
            if (allContainer) allContainer.innerHTML = '';
            this._renderExploreLanding();
            return;
        }

        // Has query — hide explore landing, show search results
        if (exploreLanding) exploreLanding.style.display = 'none';
        if (searchResultsTitle) { searchResultsTitle.style.display = ''; searchResultsTitle.textContent = `Search Results for "${query}"`; }
        if (searchTabs) {
            searchTabs.style.display = 'flex';
            searchTabs.classList.add('visible');
        }
        // Reset all tabs, then activate "All" tab by default
        tabContents.forEach(el => { el.style.display = ''; el.classList.remove('active'); });
        const allTabContent = document.getElementById('search-tab-all');
        if (allTabContent) allTabContent.classList.add('active');
        document.querySelectorAll('.search-tab').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tab === 'all');
        });

        const tracksContainer = document.getElementById('search-tracks-container');
        const artistsContainer = document.getElementById('search-artists-container');
        const albumsContainer = document.getElementById('search-albums-container');
        const playlistsContainer = document.getElementById('search-playlists-container');

        // Only show skeletons on the FIRST search (containers empty).
        // During live typing, keep previous results visible while loading new ones.
        const hasExistingResults = tracksContainer.children.length > 0 &&
            !tracksContainer.querySelector('.skeleton');
        if (!hasExistingResults) {
            tracksContainer.innerHTML = this.createSkeletonTracks(8, true);
            artistsContainer.innerHTML = this.createSkeletonCards(6, true);
            albumsContainer.innerHTML = this.createSkeletonCards(6, false);
            playlistsContainer.innerHTML = this.createSkeletonCards(6, false);
        }

        if (this.searchAbortController) {
            this.searchAbortController.abort();
        }
        this.searchAbortController = new AbortController();
        const signal = this.searchAbortController.signal;

        try {
            const trackMap = new Map();
            const artistMap = new Map();
            const albumMap = new Map();
            let finalPlaylists = [];

            const _popScore = (item, type) => {
                return (type === 'playlist') ? (item.numberOfTracks || 0) : (item.popularity || 0);
            };

            const tracksPromise = this.api.searchTracks(query, { signal }).then(result => {
                if (signal.aborted) return;
                for (const t of result.items) trackMap.set(t.id, t);
                for (const t of result.items) {
                    if (t.artist && !artistMap.has(t.artist.id)) artistMap.set(t.artist.id, t.artist);
                    if (t.artists) t.artists.forEach(a => { if (a && !artistMap.has(a.id)) artistMap.set(a.id, a); });
                    if (t.album && !albumMap.has(t.album.id)) albumMap.set(t.album.id, t.album);
                }
                const sorted = Array.from(trackMap.values()).sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
                this._renderSearchTracks(tracksContainer, sorted);
                this._populateAllTab(query, _popScore, sorted, Array.from(albumMap.values()), Array.from(artistMap.values()), finalPlaylists, null);
                return result;
            });

            const artistsPromise = this.api.searchArtists(query, { signal }).then(result => {
                if (signal.aborted) return;
                for (const a of result.items) artistMap.set(a.id, a);
                const sorted = Array.from(artistMap.values()).sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
                this._renderSearchArtists(artistsContainer, sorted);
                return result;
            });

            const albumsPromise = this.api.searchAlbums(query, { signal }).then(result => {
                if (signal.aborted) return;
                for (const a of result.items) albumMap.set(a.id, a);
                const sorted = Array.from(albumMap.values()).sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
                this._renderSearchAlbums(albumsContainer, sorted);
                return result;
            });

            const playlistsPromise = this.api.searchPlaylists(query, { signal }).then(result => {
                if (signal.aborted) return;
                finalPlaylists = result.items.sort((a, b) => (b.numberOfTracks || 0) - (a.numberOfTracks || 0));
                this._renderSearchPlaylists(playlistsContainer, finalPlaylists);
                return result;
            });

            const [tracksResult, artistsResult, albumsResult, playlistsResult] = await Promise.all([
                tracksPromise, artistsPromise, albumsPromise, playlistsPromise
            ]);

            if (signal.aborted) return;

            const finalTracks = Array.from(trackMap.values()).sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
            const finalArtists = Array.from(artistMap.values()).sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
            const finalAlbums = Array.from(albumMap.values()).sort((a, b) => (b.popularity || 0) - (a.popularity || 0));

            this._renderSearchResults(tracksContainer, artistsContainer, albumsContainer, playlistsContainer,
                finalTracks, finalArtists, finalAlbums, finalPlaylists);

            requestAnimationFrame(() => {
                if (!signal.aborted) {
                    this._populateAllTab(query, _popScore, finalTracks, finalAlbums, finalArtists, finalPlaylists, null);
                }
            });

            clearTimeout(this._aiRefinementTimer);
        } catch (error) {
            if (error.name === 'AbortError') return;
            console.error('Search failed:', error);
            const errorMsg = createPlaceholder(`Error during search. ${error.message}`);
            tracksContainer.innerHTML = errorMsg;
            artistsContainer.innerHTML = errorMsg;
            albumsContainer.innerHTML = errorMsg;
            playlistsContainer.innerHTML = errorMsg;
        }
    }

    _renderSearchTracks(container, tracks) {
        if (!tracks.length) {
            container.innerHTML = createPlaceholder('No tracks found.');
            return;
        }
        this.renderListWithTracks(container, tracks, true);
    }

    _renderSearchArtists(container, artists) {
        if (!artists.length) {
            container.innerHTML = createPlaceholder('No artists found.');
            return;
        }
        container.innerHTML = artists.map(a => this.createArtistCardHTML(a)).join('');
        container.querySelectorAll('[data-artist-id]').forEach(el => {
            const artist = artists.find(a => String(a.id) === el.dataset.artistId);
            if (artist) { trackDataStore.set(el, artist); this.updateLikeState(el, 'artist', artist.id); }
        });
    }

    _renderSearchAlbums(container, albums) {
        if (!albums.length) {
            container.innerHTML = createPlaceholder('No albums found.');
            return;
        }
        container.innerHTML = albums.map(a => this.createAlbumCardHTML(a)).join('');
        container.querySelectorAll('[data-album-id]').forEach(el => {
            const album = albums.find(a => String(a.id) === el.dataset.albumId);
            if (album) { trackDataStore.set(el, album); this.updateLikeState(el, 'album', album.id); }
        });
    }

    _renderSearchPlaylists(container, playlists) {
        if (!playlists.length) {
            container.innerHTML = createPlaceholder('No playlists found.');
            return;
        }
        container.innerHTML = playlists.map(p => this.createPlaylistCardHTML(p, true)).join('');
        container.querySelectorAll('[data-playlist-id]').forEach(el => {
            const playlist = playlists.find(p => String(p.uuid) === el.dataset.playlistId);
            if (playlist) { trackDataStore.set(el, playlist); this.updateLikeState(el, 'playlist', playlist.uuid); }
        });
    }

    // Renders search results into the tab containers
    _renderSearchResults(tracksContainer, artistsContainer, albumsContainer, playlistsContainer,
        finalTracks, finalArtists, finalAlbums, finalPlaylists) {

        if (finalTracks.length) {
            this.renderListWithTracks(tracksContainer, finalTracks, true);
        } else {
            tracksContainer.innerHTML = createPlaceholder('No tracks found.');
        }

        artistsContainer.innerHTML = finalArtists.length
            ? finalArtists.map((artist) => this.createArtistCardHTML(artist)).join('')
            : createPlaceholder('No artists found.');
        if (finalArtists.length) {
            const artistEls = artistsContainer.querySelectorAll('[data-artist-id]');
            artistEls.forEach((el) => {
                const artist = finalArtists.find(a => String(a.id) === el.dataset.artistId);
                if (artist) { trackDataStore.set(el, artist); this.updateLikeState(el, 'artist', artist.id); }
            });
        }

        albumsContainer.innerHTML = finalAlbums.length
            ? finalAlbums.map((album) => this.createAlbumCardHTML(album)).join('')
            : createPlaceholder('No albums found.');
        if (finalAlbums.length) {
            const albumEls = albumsContainer.querySelectorAll('[data-album-id]');
            albumEls.forEach((el) => {
                const album = finalAlbums.find(a => String(a.id) === el.dataset.albumId);
                if (album) { trackDataStore.set(el, album); this.updateLikeState(el, 'album', album.id); }
            });
        }

        playlistsContainer.innerHTML = finalPlaylists.length
            ? finalPlaylists.map((playlist) => this.createPlaylistCardHTML(playlist, true)).join('')
            : createPlaceholder('No playlists found.');
        if (finalPlaylists.length) {
            const playlistEls = playlistsContainer.querySelectorAll('[data-playlist-id]');
            playlistEls.forEach((el) => {
                const playlist = finalPlaylists.find(p => String(p.uuid) === el.dataset.playlistId);
                if (playlist) { trackDataStore.set(el, playlist); this.updateLikeState(el, 'playlist', playlist.uuid); }
            });
        }
    }

    // AI refinement: runs AFTER initial results are shown, updates in-place if AI finds better results
    async _refineSearchWithAI(query, signal, tracksResult, artistsResult, albumsResult, playlistsResult,
        trackMap, artistMap, albumMap,
        tracksContainer, artistsContainer, albumsContainer, playlistsContainer, _popScore) {
        try {
            // Build candidates list for AI
            const candidates = [];
            tracksResult.items.slice(0, 5).forEach(t => {
                candidates.push({ name: t.title, artist: t.artist?.name || (t.artists?.[0]?.name), type: 'track', popularity: t.popularity || 0 });
            });
            albumsResult.items.slice(0, 3).forEach(a => {
                candidates.push({ name: a.title, artist: a.artist?.name, type: 'album', popularity: a.popularity || 0 });
            });
            artistsResult.items.slice(0, 3).forEach(a => {
                candidates.push({ name: a.name, artist: null, type: 'artist', popularity: a.popularity || 0 });
            });
            playlistsResult.items.slice(0, 2).forEach(p => {
                candidates.push({ name: p.title, artist: null, type: 'playlist', popularity: p.numberOfTracks || 0 });
            });

            const aiResult = await fetch(apiUrl('/api/ai-search'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ query, candidates }),
                signal,
            }).then(r => r.ok ? r.json() : null).catch(() => null);

            if (signal.aborted) return;

            const aiIntent = aiResult?.intent || null;
            if (!aiIntent || aiIntent.confidence < 50) return;

            // If AI identified a DIFFERENT query, do a secondary search
            const parts = [aiIntent.artist, aiIntent.title].filter(Boolean);
            const aiQuery = parts.join(' ').trim();

            if (aiQuery && aiQuery.toLowerCase() !== query.toLowerCase()) {
                try {
                    const [aiTracks, aiArtists, aiAlbums] = await Promise.all([
                        this.api.searchTracks(aiQuery, { signal }),
                        this.api.searchArtists(aiQuery, { signal }),
                        this.api.searchAlbums(aiQuery, { signal }),
                    ]);
                    for (const t of (aiTracks.items || [])) { if (!trackMap.has(t.id)) trackMap.set(t.id, t); }
                    for (const a of (aiArtists.items || [])) { if (!artistMap.has(a.id)) artistMap.set(a.id, a); }
                    for (const a of (aiAlbums.items || [])) { if (!albumMap.has(a.id)) albumMap.set(a.id, a); }
                    for (const t of (aiTracks.items || [])) {
                        if (t.artist && !artistMap.has(t.artist.id)) artistMap.set(t.artist.id, t.artist);
                        if (t.artists) t.artists.forEach(a => { if (a && !artistMap.has(a.id)) artistMap.set(a.id, a); });
                        if (t.album && !albumMap.has(t.album.id)) albumMap.set(t.album.id, t.album);
                    }
                } catch (e) { /* secondary search failed, continue */ }
            }

            if (signal.aborted) return;

            let finalTracks = Array.from(trackMap.values());
            let finalArtists = Array.from(artistMap.values());
            let finalAlbums = Array.from(albumMap.values());
            let finalPlaylists = playlistsResult.items;

            finalTracks.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
            finalArtists.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
            finalAlbums.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
            finalPlaylists.sort((a, b) => (b.numberOfTracks || 0) - (a.numberOfTracks || 0));

            // Boost AI's pick to the top
            if (aiIntent.confidence >= 70 && aiIntent.type === 'track' && aiIntent.artist && aiIntent.title) {
                const aiMatch = finalTracks.find(t =>
                    t.artist?.name?.toLowerCase().includes(aiIntent.artist.toLowerCase()) &&
                    t.title?.toLowerCase().includes(aiIntent.title.toLowerCase()));
                if (aiMatch) { finalTracks = finalTracks.filter(t => t.id !== aiMatch.id); finalTracks.unshift(aiMatch); }
            } else if (aiIntent.confidence >= 70 && aiIntent.type === 'album' && aiIntent.artist && aiIntent.title) {
                const aiMatch = finalAlbums.find(a =>
                    a.artist?.name?.toLowerCase().includes(aiIntent.artist.toLowerCase()) &&
                    a.title?.toLowerCase().includes(aiIntent.title.toLowerCase()));
                if (aiMatch) { finalAlbums = finalAlbums.filter(a => a.id !== aiMatch.id); finalAlbums.unshift(aiMatch); }
            } else if (aiIntent.confidence >= 70 && aiIntent.type === 'artist' && aiIntent.artist) {
                const aiMatch = finalArtists.find(a =>
                    a.name?.toLowerCase().includes(aiIntent.artist.toLowerCase()));
                if (aiMatch) { finalArtists = finalArtists.filter(a => a.id !== aiMatch.id); finalArtists.unshift(aiMatch); }
            }

            if (signal.aborted) return;

            // Update results in-place with AI-refined data
            this._renderSearchResults(tracksContainer, artistsContainer, albumsContainer, playlistsContainer,
                finalTracks, finalArtists, finalAlbums, finalPlaylists);

            requestAnimationFrame(() => {
                if (!signal.aborted) {
                    this._populateAllTab(query, _popScore, finalTracks, finalAlbums, finalArtists, finalPlaylists, aiIntent);
                }
            });
        } catch (error) {
            if (error.name === 'AbortError') return;
            console.warn('AI search refinement failed:', error);
        }
    }

    // ═══════════════════════════════════════════════════════════════
    //  ALL TAB: Top Result hero card + 4 songs baseline + shelves
    // ═══════════════════════════════════════════════════════════════
    _populateAllTab(query, _score, tracks, albums, artists, playlists, aiIntent) {
        const allContainer = document.getElementById('search-all-container');
        if (!allContainer) return;

        const qNorm = (query || '').toLowerCase().replace(/[^\w]/g, '').trim();
        const validArtists = artists.filter(a => {
            const aName = (a.name || '').toLowerCase().replace(/[^\w]/g, '').trim();
            return (a.popularity && a.popularity > 0) || (qNorm && aName.includes(qNorm));
        });
        const hasAnyResults = tracks.length > 0 || albums.length > 0 || validArtists.length > 0;

        if (!hasAnyResults) {
            allContainer.innerHTML = `
                <div class="search-empty-box">
                    <span class="material-symbols-rounded" style="font-size:2.5rem;color:rgba(220, 220, 197, 0.4);">search_off</span>
                    <div class="search-empty-title">No results found for "${escapeHtml(query)}"</div>
                    <div class="search-empty-desc">Check your spelling or try searching for a different song, artist, or album.</div>
                </div>`;

            const tracksContainer = document.getElementById('search-tracks-container');
            const artistsContainer = document.getElementById('search-artists-container');
            const albumsContainer = document.getElementById('search-albums-container');
            const playlistsContainer = document.getElementById('search-playlists-container');
            if (tracksContainer) tracksContainer.innerHTML = createPlaceholder('No tracks found.');
            if (artistsContainer) artistsContainer.innerHTML = createPlaceholder('No artists found.');
            if (albumsContainer) albumsContainer.innerHTML = createPlaceholder('No albums found.');
            if (playlistsContainer) playlistsContainer.innerHTML = createPlaceholder('No playlists found.');
            return;
        }

        // ── Determine top result ──
        let topResult = null;

        // Fallback: pick the most popular item across all categories
        if (!topResult) {
            const topCandidates = [
                ...validArtists.slice(0, 5).map(a => ({ type: 'artist', item: a, score: _score(a, 'artist') })),
                ...albums.slice(0, 5).map(a => ({ type: 'album', item: a, score: _score(a, 'album') })),
                ...tracks.slice(0, 5).map(t => ({ type: 'track', item: t, score: _score(t, 'track') })),
            ];

            topCandidates.sort((a, b) => b.score - a.score);
            topResult = topCandidates[0] || null;
        }

        let html = '';

        // Exclude IDs already used in top result
        const topTrackId = topResult?.type === 'track' ? topResult.item.id : null;
        const topAlbumId = topResult?.type === 'album' ? topResult.item.id : null;
        const topArtistId = topResult?.type === 'artist' ? topResult.item.id : null;

        // Top 4 Songs (baseline matched with Top Result)
        const topSongs = tracks
            .filter(t => !topTrackId || t.id !== topTrackId)
            .slice(0, 4);

        // Top Result Section (Full width, stacked on top)
        if (topResult) {
            const { type, item } = topResult;
            let imgSrc, title, subtitle, typeLabel;

            if (type === 'artist') {
                imgSrc = this.api.getArtistPictureUrl(item.picture, '320');
                title = escapeHtml(item.name);
                subtitle = '';
                typeLabel = 'artist';
            } else if (type === 'track') {
                imgSrc = item.album?.cover ? this.api.getCoverUrl(item.album.cover, '320') : '/assets/default.png';
                title = escapeHtml(getTrackTitle(item));
                subtitle = `${escapeHtml(getTrackArtists(item))} · Song`;
                typeLabel = 'song';
            } else if (type === 'album') {
                imgSrc = item.cover ? this.api.getCoverUrl(item.cover, '320') : '/assets/default.png';
                title = escapeHtml(item.title);
                subtitle = `${escapeHtml(item.artist?.name || '')} · Album`;
                typeLabel = 'album';
            }

            html += `
            <div class="search-top-result-section" style="margin-bottom: 2rem;">
                <h3 class="search-section-label">Top Result</h3>
                <div class="search-top-result" data-type="${type}" data-id="${item.id || item.uuid}">
                    <img src="${imgSrc || '/assets/default.png'}" alt="${title}" class="search-top-result-thumb" onerror="window.__imgErr(this)">
                    <div class="search-top-result-content">
                        <div class="search-top-result-text">
                            <div class="search-top-result-title" title="${title}">${title}</div>
                            ${subtitle ? `<div class="search-top-result-subtitle">${subtitle}</div>` : ''}
                        </div>
                        <div class="search-top-result-bottom">
                            <span class="search-mixed-type-label search-type-${typeLabel}">${typeLabel}</span>
                            <button class="top-result-play-btn" title="Play">
                                <span class="material-symbols-rounded">play_arrow</span>
                            </button>
                        </div>
                    </div>
                </div>
            </div>`;
        }

        // Songs Section (Clean vertical shelf)
        if (topSongs.length > 0) {
            html += `
            <div class="search-shelf-section search-songs-shelf" style="margin-bottom: 2rem;">
                <h3 class="search-section-label">Songs</h3>
                <div class="search-primary-songs">
                    ${topSongs.map((t, idx) => this.createBoxyTrackRowHTML(t, idx)).join('')}
                </div>
            </div>`;
        }

        // Zone 2: Albums Shelf
        const shelvedAlbums = albums
            .filter(a => !topAlbumId || a.id !== topAlbumId)
            .slice(0, 6);

        if (shelvedAlbums.length > 0) {
            html += `
            <div class="search-shelf-section">
                <h3 class="search-section-label">Albums</h3>
                <div class="search-shelf-grid">
                    ${shelvedAlbums.map(a => this.createAlbumCardHTML(a)).join('')}
                </div>
            </div>`;
        }

        // Zone 3: Artists Shelf
        const shelvedArtists = artists
            .filter(a => !topArtistId || a.id !== topArtistId)
            .slice(0, 6);

        if (shelvedArtists.length > 0) {
            html += `
            <div class="search-shelf-section">
                <h3 class="search-section-label">Artists</h3>
                <div class="search-shelf-grid">
                    ${shelvedArtists.map(a => this.createBoxyArtistCardHTML(a)).join('')}
                </div>
            </div>`;
        }

        allContainer.innerHTML = html;

        // ── Wire up click events ──
        const topResultEl = allContainer.querySelector('.search-top-result');
        if (topResultEl) {
            topResultEl.addEventListener('click', (e) => {
                const playBtn = e.target.closest('.top-result-play-btn');
                const t = topResultEl.dataset.type, id = topResultEl.dataset.id;
                if (playBtn) {
                    e.stopPropagation();
                    if (t === 'track') {
                        const track = tracks.find(tr => String(tr.id) === String(id));
                        if (track) this.player.playWithMix(track);
                    } else if (tracks.length) {
                        this.player.playWithMix(tracks[0]);
                    }
                    return;
                }
                if (t === 'artist') navigate(`/artist/${id}`);
                else if (t === 'album') navigate(`/album/${id}`);
                else if (t === 'track') {
                    const track = tracks.find(tr => String(tr.id) === String(id));
                    if (track) this.player.playWithMix(track);
                }
            });
        }

        // Wire top songs
        allContainer.querySelectorAll('.search-primary-songs .boxy-track-row').forEach((row, i) => {
            const track = topSongs[i];
            if (track) {
                trackDataStore.set(row, track);
                this.updateLikeState(row, 'track', track.id);
                row.addEventListener('click', (e) => {
                    if (e.target.closest('.boxy-track-menu')) return;
                    this.player.playWithMix(track);
                });
            }
        });

        // Wire shelf navigation
        allContainer.querySelectorAll('.search-shelf-section [data-href]').forEach(el => {
            el.addEventListener('click', () => {
                const href = el.dataset.href;
                if (href) navigate(href);
            });
        });
    }

    async renderAlbumPage(albumId) {
        this.showPage('album');

        const cacheKey = `album-${albumId}`;
        const cachedResult = await this._getPageDataFromCache(cacheKey);
        if (cachedResult) this._applyCacheReveal('album');

        if (!isOnline() && !cachedResult) {
            this._showOfflineFallback('album');
            return;
        }

        const imageEl = document.getElementById('album-detail-image');
        const titleEl = document.getElementById('album-detail-title');
        const metaEl = document.getElementById('album-detail-meta');
        const prodEl = document.getElementById('album-detail-producer');
        const tracklistContainer = document.getElementById('album-detail-tracklist');
        const playBtn = document.getElementById('play-album-btn');
        if (playBtn) playBtn.innerHTML = SVG_PLAY;
        const dlBtn = document.getElementById('download-album-btn');
        if (dlBtn) dlBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
        const mixBtn = document.getElementById('album-mix-btn');
        if (mixBtn) mixBtn.style.display = 'none';

        if (!cachedResult) {
            imageEl.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
            imageEl.removeAttribute('data-fallback');
            imageEl.removeAttribute('data-retried');
            imageEl.style.backgroundColor = 'var(--muted)';
            titleEl.innerHTML = '<div class="skeleton" style="height: 48px; width: 300px; max-width: 90%;"></div>';
            metaEl.innerHTML = '<div class="skeleton" style="height: 16px; width: 200px; max-width: 80%;"></div>';
            prodEl.innerHTML = '<div class="skeleton" style="height: 16px; width: 200px; max-width: 80%;"></div>';
            tracklistContainer.className = 'track-list boxy-track-list';
            tracklistContainer.innerHTML = this.createBoxyTrackSkeletons(10, false);
        }

        try {
            let album, tracks;
            if (cachedResult) {
                album = cachedResult.album;
                tracks = cachedResult.tracks;
            } else {
                const result = await this.api.getAlbum(albumId);
                album = result.album;
                tracks = result.tracks;
                this._savePageDataToCache(cacheKey, { album, tracks });
            }

            const coverUrl = this.api.getCoverUrl(album.cover, '640');
            imageEl.src = coverUrl;
            imageEl.removeAttribute('data-fallback');
            imageEl.removeAttribute('data-retried');
            imageEl.style.backgroundColor = '';

            // Set background and vibrant color
            this.setPageBackground(coverUrl);
            if (backgroundSettings.isEnabled() && album.cover) {
                this.extractAndApplyColor(this.api.getCoverUrl(album.cover, '80'));
            }

            const typeEl = document.getElementById('album-detail-type');
            if (typeEl) {
                const rawType = album.type || (tracks.length === 1 ? 'SINGLE' : (tracks.length <= 6 ? 'EP' : 'ALBUM'));
                typeEl.textContent = rawType.toUpperCase();
            }

            const explicitBadge = hasExplicitContent(album) ? this.createExplicitBadge() : '';
            titleEl.innerHTML = `${escapeHtml(album.title)} ${explicitBadge}`;

            this.adjustTitleFontSize(titleEl, album.title);

            const totalDuration = calculateTotalDuration(tracks);
            let dateDisplay = '';
            if (album.releaseDate) {
                const releaseDate = new Date(album.releaseDate);
                if (!isNaN(releaseDate.getTime())) {
                    const year = releaseDate.getFullYear();
                    dateDisplay =
                        window.innerWidth > 768
                            ? releaseDate.toLocaleDateString('en-US', {
                                  year: 'numeric',
                                  month: 'long',
                                  day: 'numeric',
                              })
                            : year;
                }
            }

            const firstCopyright = tracks.find((track) => track.copyright)?.copyright;

            metaEl.innerHTML =
                (dateDisplay ? `${dateDisplay} • ` : '') + `${tracks.length} track${tracks.length !== 1 ? 's' : ''} • ${formatDuration(totalDuration)}`;

            prodEl.innerHTML =
                `By <a href="/artist/${album.artist.id}">${album.artist.name}</a>` +
                (firstCopyright ? ` • ${firstCopyright}` : '');

            tracks.sort((a, b) => {
                const discA = a.volumeNumber ?? a.discNumber ?? 1;
                const discB = b.volumeNumber ?? b.discNumber ?? 1;
                if (discA !== discB) return discA - discB;
                return a.trackNumber - b.trackNumber;
            });

            tracklistContainer.className = 'track-list boxy-track-list';
            tracklistContainer.innerHTML = tracks
                .map((track, i) => this.createBoxyTrackRowHTML(track, i, false))
                .join('');

            tracklistContainer.querySelectorAll('.boxy-track-row').forEach((row, i) => {
                const track = tracks[i];
                if (track) {
                    trackDataStore.set(row, track);
                    this.updateLikeState(row, 'track', track.id);
                }
            });

            recentActivityManager.addAlbum(album);

            // Update header like button
            const albumLikeBtn = document.getElementById('like-album-btn');
            if (albumLikeBtn) {
                const isLiked = await db.isFavorite('album', album.id);
                albumLikeBtn.innerHTML = this.createHeartIcon(isLiked);
                albumLikeBtn.classList.toggle('active', isLiked);
            }

            document.title = `${album.title} - ${album.artist.name}`;

            // "More from Artist" and Related Sections
            const moreAlbumsSection = document.getElementById('album-section-more-albums');
            const moreAlbumsContainer = document.getElementById('album-detail-more-albums');
            const moreAlbumsTitle = document.getElementById('album-title-more-albums');

            const epsSection = document.getElementById('album-section-eps');
            const epsContainer = document.getElementById('album-detail-eps');
            const epsTitle = document.getElementById('album-title-eps');

            const similarArtistsSection = document.getElementById('album-section-similar-artists');
            const similarArtistsContainer = document.getElementById('album-detail-similar-artists');

            const similarAlbumsSection = document.getElementById('album-section-similar-albums');
            const similarAlbumsContainer = document.getElementById('album-detail-similar-albums');

            // Hide all initially
            [moreAlbumsSection, epsSection, similarArtistsSection, similarAlbumsSection].forEach((el) => {
                if (el) el.style.display = 'none';
            });

            try {
                const artistData = await this.api.getArtist(album.artist.id);

                // Add Mix/Radio Button to header
                const mixBtn = document.getElementById('album-mix-btn');
                if (mixBtn && artistData.mixes && artistData.mixes.ARTIST_MIX) {
                    mixBtn.style.display = 'flex';
                    mixBtn.onclick = () => navigate(`/mix/${artistData.mixes.ARTIST_MIX}`);
                }

                const renderSection = (items, container, section, titleEl, titleText) => {
                    if (!container || !section) return;

                    const filtered = (items || [])
                        .filter((a) => a.id != album.id)
                        .filter(
                            (a, index, self) => index === self.findIndex((t) => t.title === a.title) // Dedup by title
                        )
                        .slice(0, 12);

                    if (filtered.length === 0) return;

                    container.innerHTML = filtered.map((a) => this.createAlbumCardHTML(a)).join('');
                    if (titleEl && titleText) titleEl.textContent = titleText;
                    section.style.display = 'block';

                    filtered.forEach((a) => {
                        const el = container.querySelector(`[data-album-id="${a.id}"]`);
                        if (el) {
                            trackDataStore.set(el, a);
                            this.updateLikeState(el, 'album', a.id);
                        }
                    });
                };

                renderSection(
                    artistData.albums,
                    moreAlbumsContainer,
                    moreAlbumsSection,
                    moreAlbumsTitle,
                    `More albums from ${album.artist.name}`
                );
                renderSection(
                    artistData.eps,
                    epsContainer,
                    epsSection,
                    epsTitle,
                    `EPs and Singles from ${album.artist.name}`
                );

                // Similar Artists
                this.api
                    .getSimilarArtists(album.artist.id)
                    .then((similar) => {
                        if (similar && similar.length > 0 && similarArtistsContainer && similarArtistsSection) {
                            similarArtistsContainer.innerHTML = similar
                                .map((a) => this.createArtistCardHTML(a))
                                .join('');
                            similarArtistsSection.style.display = 'block';
                        }
                    })
                    .catch((e) => console.warn('Failed to load similar artists:', e));

                // Similar Albums
                this.api
                    .getSimilarAlbums(albumId)
                    .then((similar) => {
                        if (similar && similar.length > 0 && similarAlbumsContainer && similarAlbumsSection) {
                            similarAlbumsContainer.innerHTML = similar.map((a) => this.createAlbumCardHTML(a)).join('');
                            similarAlbumsSection.style.display = 'block';

                            similar.forEach((a) => {
                                const el = similarAlbumsContainer.querySelector(`[data-album-id="${a.id}"]`);
                                if (el) {
                                    trackDataStore.set(el, a);
                                    this.updateLikeState(el, 'album', a.id);
                                }
                            });
                        }
                    })
                    .catch((e) => console.warn('Failed to load similar albums:', e));
            } catch (err) {
                console.warn('Failed to load "More from artist":', err);
            }
        } catch (error) {
            console.error('Failed to load album:', error);
            tracklistContainer.innerHTML = createPlaceholder(`Could not load album details. ${error.message}`);
        }
    }

    async loadRecommendedSongsForPlaylist(tracks) {
        const recommendedSection = document.getElementById('playlist-section-recommended');
        const recommendedContainer = document.getElementById('playlist-detail-recommended');

        if (!recommendedSection || !recommendedContainer) {
            console.warn('Recommended songs section not found in DOM');
            return;
        }

        try {
            const recommendedTracks = await this.api.getRecommendedTracksForPlaylist(tracks, 20);

            if (recommendedTracks.length > 0) {
                this.renderListWithTracks(recommendedContainer, recommendedTracks, true);

                const trackItems = recommendedContainer.querySelectorAll('.track-item');
                trackItems.forEach((item) => {
                    const actionsDiv = item.querySelector('.track-item-actions');
                    if (actionsDiv) {
                        const addToPlaylistBtn = document.createElement('button');
                        addToPlaylistBtn.className = 'track-action-btn add-to-playlist-btn';
                        addToPlaylistBtn.title = 'Add to this playlist';
                        addToPlaylistBtn.innerHTML =
                            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>';
                        addToPlaylistBtn.onclick = async (e) => {
                            e.stopPropagation();
                            const trackData = trackDataStore.get(item);
                            if (trackData) {
                                try {
                                    const path = window.location.pathname;
                                    const playlistMatch = path.match(/\/userplaylist\/([^/]+)/);
                                    if (playlistMatch) {
                                        const playlistId = playlistMatch[1];
                                        await db.addTrackToPlaylist(playlistId, trackData);
                                        const updatedPlaylist = await db.getPlaylist(playlistId);
                                        syncManager.syncUserPlaylist(updatedPlaylist, 'update');

                                        const tracklistContainer = document.getElementById('playlist-detail-tracklist');
                                        if (tracklistContainer && updatedPlaylist.tracks) {
                                            tracklistContainer.className = 'track-list boxy-track-list';
                                            tracklistContainer.innerHTML = updatedPlaylist.tracks
                                                .map((tr, i) => this.createBoxyTrackRowHTML(tr, i, true))
                                                .join('');

                                            tracklistContainer.querySelectorAll('.boxy-track-row').forEach((row, i) => {
                                                const tr = updatedPlaylist.tracks[i];
                                                if (tr) {
                                                    trackDataStore.set(row, tr);
                                                    this.updateLikeState(row, 'track', tr.id);
                                                }
                                            });

                                            if (document.querySelector('.remove-from-playlist-btn')) {
                                                this.enableTrackReordering(
                                                    tracklistContainer,
                                                    updatedPlaylist.tracks,
                                                    playlistId,
                                                    syncManager
                                                );
                                            }

                                            // Update the playlist metadata
                                            const metaEl = document.getElementById('playlist-detail-meta');
                                            if (metaEl) {
                                                const totalDuration = calculateTotalDuration(updatedPlaylist.tracks);
                                                metaEl.textContent = `${updatedPlaylist.tracks.length} track${updatedPlaylist.tracks.length !== 1 ? 's' : ''} • ${formatDuration(totalDuration)}`;
                                            }
                                        }

                                        showNotification(`Added "${trackData.title}" to playlist`);
                                    }
                                } catch (error) {
                                    console.error('Failed to add track to playlist:', error);
                                    showNotification('Failed to add track to playlist');
                                }
                            }
                        };

                        const menuBtn = actionsDiv.querySelector('.track-menu-btn');
                        if (menuBtn) {
                            actionsDiv.insertBefore(addToPlaylistBtn, menuBtn);
                        } else {
                            actionsDiv.appendChild(addToPlaylistBtn);
                        }
                    }
                });

                recommendedSection.style.display = 'block';
            } else {
                recommendedSection.style.display = 'none';
            }
        } catch (error) {
            console.error('Failed to load recommended songs:', error);
            recommendedSection.style.display = 'none';
        }
    }

    async renderPlaylistPage(playlistId, source = null) {
        this.showPage('playlist');

        const cacheKey = `playlist-${playlistId}`;
        const isUUIDCheck = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(playlistId);
        const cachedResult = (source !== 'user' && !isUUIDCheck) ? await this._getPageDataFromCache(cacheKey) : null;
        if (cachedResult) this._applyCacheReveal('playlist');

        if (!isOnline() && !cachedResult) {
            this._showOfflineFallback('playlist');
            return;
        }

        // Reset search input for new playlist
        const searchInput = document.getElementById('track-list-search-input');
        if (searchInput) searchInput.value = '';

        const imageEl = document.getElementById('playlist-detail-image');
        const titleEl = document.getElementById('playlist-detail-title');
        const metaEl = document.getElementById('playlist-detail-meta');
        const descEl = document.getElementById('playlist-detail-description');
        const tracklistContainer = document.getElementById('playlist-detail-tracklist');
        const playBtn = document.getElementById('play-playlist-btn');
        if (playBtn) playBtn.innerHTML = SVG_PLAY;
        const dlBtn = document.getElementById('download-playlist-btn');
        if (dlBtn) dlBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';

        if (!cachedResult) {
            imageEl.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
            imageEl.removeAttribute('data-fallback');
            imageEl.removeAttribute('data-retried');
            imageEl.style.backgroundColor = 'var(--muted)';
            titleEl.innerHTML = '<div class="skeleton" style="height: 48px; width: 300px; max-width: 90%;"></div>';
            metaEl.innerHTML = '<div class="skeleton" style="height: 16px; width: 200px; max-width: 80%;"></div>';
            descEl.innerHTML = '<div class="skeleton" style="height: 16px; width: 100%;"></div>';
            tracklistContainer.className = 'track-list boxy-track-list';
            tracklistContainer.innerHTML = this.createBoxyTrackSkeletons(10, true);
        }

        try {

            let playlistData = null;
            let ownedPlaylist = null;
            let currentSort = 'custom';

            // Priority:
            // 0. If 'liked' or 'downloads', load directly from local DB/catalog.
            // 1. If source is 'user', check DB/Sync.
            // 2. If source is 'api', check API.
            // 3. If no source, check DB if UUID, then API.

            if (playlistId === 'liked') {
                const likedTracks = (await db.getFavorites('track')) || [];
                playlistData = {
                    id: 'liked',
                    name: 'Liked Songs',
                    title: 'Liked Songs',
                    description: 'Your collection of favorited songs',
                    tracks: likedTracks,
                    creator: 'You',
                    cover: '/assets/liked-songs.png',
                };
                ownedPlaylist = playlistData;
            } else if (playlistId === 'downloads') {
                navigate('/downloads');
                return;
            } else if (source === 'user' || (!source && isUUIDCheck)) {
                ownedPlaylist = await db.getPlaylist(playlistId);
                playlistData = ownedPlaylist;

                // If not in local DB, check if it's a public Pocketbase playlist
                if (!playlistData) {
                    try {
                        playlistData = await syncManager.getPublicPlaylist(playlistId);
                    } catch (e) {
                        console.warn('Failed to check public pocketbase playlists:', e);
                    }
                }
            }

            if (playlistData) {
                // ... (rest of the logic)

                // Render user or public Pocketbase playlist
                imageEl.src = playlistData.cover || '/assets/default.png';
                imageEl.removeAttribute('data-fallback');
                imageEl.removeAttribute('data-retried');
                imageEl.style.backgroundColor = '';

                titleEl.textContent = playlistData.name || playlistData.title;
                this.adjustTitleFontSize(titleEl, titleEl.textContent);

                const tracks = playlistData.tracks || [];
                const totalDuration = calculateTotalDuration(tracks);

                metaEl.textContent = `${tracks.length} track${tracks.length !== 1 ? 's' : ''} • ${formatDuration(totalDuration)}`;
                descEl.textContent = playlistData.description || '';

                const originalTracks = [...tracks];
                // Default sort: first available option (Playlist Order if no addedAt, else Date Added Newest)
                const hasAddedDate = tracks.some((t) => t.addedAt);
                currentSort = hasAddedDate ? 'added-newest' : 'custom';
                let currentTracks = sortTracks(originalTracks, currentSort);

                const renderTracks = () => {
                    // Re-fetch container each time because enableTrackReordering clones it
                    const container = document.getElementById('playlist-detail-tracklist');
                    container.className = 'track-list boxy-track-list';
                    container.innerHTML = currentTracks
                        .map((track, i) => this.createBoxyTrackRowHTML(track, i, true))
                        .join('');

                    container.querySelectorAll('.boxy-track-row').forEach((row, i) => {
                        const track = currentTracks[i];
                        if (track) {
                            trackDataStore.set(row, track);
                            this.updateLikeState(row, 'track', track.id);
                        }
                    });

                    // Add remove buttons and enable reordering ONLY IF OWNED
                    if (ownedPlaylist) {
                        const trackItems = container.querySelectorAll('.track-item');
                        trackItems.forEach((item, index) => {
                            const removeBtn = document.createElement('button');
                            removeBtn.className = 'track-action-btn remove-from-playlist-btn';
                            removeBtn.title = 'Remove from playlist';
                            removeBtn.innerHTML =
                                '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>';
                            removeBtn.dataset.trackId = currentTracks[index].id;

                            const menuBtn = item.querySelector('.track-menu-btn');
                            if (menuBtn) {
                                item.insertBefore(removeBtn, menuBtn);
                            } else {
                                item.appendChild(removeBtn);
                            }
                        });

                        if (currentSort === 'custom') {
                            container.classList.add('is-editable');
                            this.enableTrackReordering(container, currentTracks, playlistId, syncManager);
                        } else {
                            container.classList.remove('is-editable');
                        }
                    } else {
                        container.classList.remove('is-editable');
                    }
                };

                const applySort = (sortType) => {
                    currentSort = sortType;
                    currentTracks = sortTracks(originalTracks, sortType);
                    renderTracks();
                };

                renderTracks();

                // Update header like button - hide for user playlists
                const playlistLikeBtn = document.getElementById('like-playlist-btn');
                if (playlistLikeBtn) {
                    playlistLikeBtn.style.display = 'none';
                }

                // Load recommended songs thingy
                if (ownedPlaylist) {
                    this.loadRecommendedSongsForPlaylist(tracks);
                }

                // Render Actions (Sort, Shuffle, Edit, Delete, Share)
                this.updatePlaylistHeaderActions(
                    playlistData,
                    !!ownedPlaylist,
                    currentTracks,
                    false,
                    applySort,
                    () => currentSort
                );

                playBtn.onclick = () => {
                    this.player.setQueue(currentTracks, 0);
                    this.player.playTrackFromQueue();
                };

                const uniqueCovers = [];
                const seenCovers = new Set();
                const trackList = playlistData.tracks || [];
                for (const track of trackList) {
                    const cover = track.album?.cover;
                    if (cover && !seenCovers.has(cover)) {
                        seenCovers.add(cover);
                        uniqueCovers.push(cover);
                        if (uniqueCovers.length >= 4) break;
                    }
                }

                recentActivityManager.addPlaylist({
                    id: playlistData.id || playlistData.uuid,
                    name: playlistData.name || playlistData.title,
                    title: playlistData.title || playlistData.name,
                    uuid: playlistData.uuid || playlistData.id,
                    cover: playlistData.cover,
                    images: uniqueCovers,
                    numberOfTracks: playlistData.tracks ? playlistData.tracks.length : 0,
                    isUserPlaylist: true,
                });
                document.title = `${playlistData.name || playlistData.title} - Monochrome`;

                // Setup playlist search
                this.setupTracklistSearch();
            } else {
                // If source was explicitly 'user' and we didn't find it, fail.
                if (source === 'user') {
                    throw new Error('Playlist not found. If this is a custom playlist, make sure it is set to Public.');
                }

                // Render API playlist
                let apiResult;
                if (cachedResult) {
                    apiResult = cachedResult;
                } else {
                    apiResult = await this.api.getPlaylist(playlistId);
                    this._savePageDataToCache(cacheKey, apiResult);
                }

                const { playlist, tracks } = apiResult;

                const curated = CURATED_HOME_PLAYLISTS.find((p) => p.uuid === playlistId);
                const customCover = curated?.coverUrl;
                const customTitle = curated?.title || playlist.title;

                const imageId = playlist.squareImage || playlist.image;
                if (customCover) {
                    imageEl.src = customCover;
                    imageEl.removeAttribute('data-fallback');
                    imageEl.removeAttribute('data-retried');
                    imageEl.style.backgroundColor = '';
                    this.setPageBackground(customCover);
                    this.extractAndApplyColor(customCover);
                } else if (imageId) {
                    const coverUrl = this.api.getCoverUrl(imageId, '640');
                    imageEl.src = coverUrl;
                    imageEl.removeAttribute('data-fallback');
                    imageEl.removeAttribute('data-retried');
                    imageEl.style.backgroundColor = '';
                    this.setPageBackground(coverUrl);

                    this.extractAndApplyColor(this.api.getCoverUrl(imageId, '160'));
                } else {
                    imageEl.src = '/assets/default.png';
                    imageEl.removeAttribute('data-fallback');
                    imageEl.removeAttribute('data-retried');
                    imageEl.style.backgroundColor = '';
                    this.setPageBackground(null);
                    this.resetVibrantColor();
                }

                titleEl.textContent = customTitle;
                this.adjustTitleFontSize(titleEl, customTitle);

                const totalDuration = calculateTotalDuration(tracks);

                metaEl.textContent = `${playlist.numberOfTracks} track${playlist.numberOfTracks !== 1 ? 's' : ''} • ${formatDuration(totalDuration)}`;
                descEl.textContent = playlist.description || '';

                const originalTracks = [...tracks];
                let currentTracks = [...tracks];
                let currentSort = 'custom';

                const renderTracks = () => {
                    tracklistContainer.className = 'track-list boxy-track-list';
                    tracklistContainer.innerHTML = currentTracks
                        .map((track, i) => this.createBoxyTrackRowHTML(track, i, true))
                        .join('');

                    tracklistContainer.querySelectorAll('.boxy-track-row').forEach((row, i) => {
                        const track = currentTracks[i];
                        if (track) {
                            trackDataStore.set(row, track);
                            this.updateLikeState(row, 'track', track.id);
                        }
                    });
                };

                const applySort = (sortType) => {
                    currentSort = sortType;
                    currentTracks = sortTracks(originalTracks, sortType);
                    renderTracks();
                };

                renderTracks();

                playBtn.onclick = () => {
                    this.player.setQueue(currentTracks, 0);
                    this.player.playTrackFromQueue();
                };

                // Update header like button
                const playlistLikeBtn = document.getElementById('like-playlist-btn');
                if (playlistLikeBtn) {
                    const isLiked = await db.isFavorite('playlist', playlist.uuid);
                    playlistLikeBtn.innerHTML = this.createHeartIcon(isLiked);
                    playlistLikeBtn.classList.toggle('active', isLiked);
                    playlistLikeBtn.style.display = 'flex';
                }

                // Show/hide Delete button
                const deleteBtn = document.getElementById('delete-playlist-btn');
                if (deleteBtn) {
                    deleteBtn.style.display = 'none';
                }

                // Hide recommended songs section for tidal playlists
                const recommendedSection = document.getElementById('playlist-section-recommended');
                if (recommendedSection) {
                    recommendedSection.style.display = 'none';
                }

                // Render Actions (Shuffle + Sort + Share)
                this.updatePlaylistHeaderActions(playlist, false, currentTracks, false, applySort, () => currentSort);

                recentActivityManager.addPlaylist(playlist);
                document.title = playlist.title || 'Artist Mix';
            }

            // Setup playlist search
            this.setupTracklistSearch();
        } catch (error) {
            console.error('Failed to load playlist:', error);
            tracklistContainer.innerHTML = createPlaceholder(`Could not load playlist details. ${error.message}`);
        }
    }

    async renderFolderPage(folderId) {
        this.showPage('folder');
        const imageEl = document.getElementById('folder-detail-image');
        const titleEl = document.getElementById('folder-detail-title');
        const metaEl = document.getElementById('folder-detail-meta');
        const container = document.getElementById('folder-detail-container');

        imageEl.src = '';
        imageEl.style.backgroundColor = 'var(--muted)';
        titleEl.innerHTML = '<div class="skeleton" style="height: 48px; width: 300px; max-width: 90%;"></div>';
        container.innerHTML = this.createSkeletonCards(4, false);

        try {
            const folder = await db.getFolder(folderId);
            if (!folder) throw new Error('Folder not found');

            imageEl.src = folder.cover || 'assets/folder.png';
            imageEl.onerror = () => {
                imageEl.onerror = null;
                imageEl.src = 'assets/folder.png';
            };
            imageEl.style.backgroundColor = '';

            titleEl.textContent = folder.name;
            metaEl.textContent = `Created ${new Date(folder.createdAt).toLocaleDateString()}`;

            this.setPageBackground(null);
            this.resetVibrantColor();

            if (folder.playlists?.length > 0) {
                const playlistPromises = folder.playlists.map((id) => db.getPlaylist(id));
                const playlists = (await Promise.all(playlistPromises)).filter(Boolean);
                if (playlists.length > 0) {
                    container.innerHTML = playlists.map((p) => this.createUserPlaylistCardHTML(p)).join('');
                    playlists.forEach((playlist) => {
                        const el = container.querySelector(`[data-user-playlist-id="${playlist.id}"]`);
                        if (el) trackDataStore.set(el, playlist);
                    });
                } else {
                    container.innerHTML = createPlaceholder(
                        'This folder is empty. Some playlists may have been deleted.'
                    );
                }
            } else {
                container.innerHTML = createPlaceholder('This folder is empty. Drag a playlist here to add it.');
            }
        } catch (error) {
            console.error('Failed to load folder:', error);
            container.innerHTML = createPlaceholder('Folder not found.');
        }
    }

    async renderMixPage(mixId) {
        this.showPage('mix');

        const cacheKey = `mix-${mixId}`;
        const cachedResult = await this._getPageDataFromCache(cacheKey);
        if (cachedResult) this._applyCacheReveal('mix');

        if (!isOnline() && !cachedResult) {
            this._showOfflineFallback('mix');
            return;
        }

        const imageEl = document.getElementById('mix-detail-image');
        const titleEl = document.getElementById('mix-detail-title');
        const metaEl = document.getElementById('mix-detail-meta');
        const descEl = document.getElementById('mix-detail-description');
        const tracklistContainer = document.getElementById('mix-detail-tracklist');
        const playBtn = document.getElementById('play-mix-btn');
        if (playBtn) playBtn.innerHTML = SVG_PLAY;
        const dlBtn = document.getElementById('download-mix-btn');
        if (dlBtn) dlBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';

        if (!cachedResult) {
            imageEl.src = '';
            imageEl.style.backgroundColor = 'var(--muted)';
            titleEl.innerHTML = '<div class="skeleton" style="height: 48px; width: 300px; max-width: 90%;"></div>';
            metaEl.innerHTML = '<div class="skeleton" style="height: 16px; width: 200px; max-width: 80%;"></div>';
            descEl.innerHTML = '<div class="skeleton" style="height: 16px; width: 100%;"></div>';
            tracklistContainer.className = 'track-list boxy-track-list';
            tracklistContainer.innerHTML = this.createBoxyTrackSkeletons(10, true);
        }

        try {
            let mix, tracks;
            if (cachedResult) {
                mix = cachedResult.mix;
                tracks = cachedResult.tracks;
            } else {
                const result = await this.api.getMix(mixId);
                mix = result.mix;
                tracks = result.tracks;
                this._savePageDataToCache(cacheKey, { mix, tracks });
            }

            if (mix.cover) {
                imageEl.src = mix.cover;
                this.setPageBackground(mix.cover);
                this.extractAndApplyColor(mix.cover);
            } else {
                // Try to get cover from first track album
                if (tracks.length > 0 && tracks[0].album?.cover) {
                    imageEl.src = this.api.getCoverUrl(tracks[0].album.cover);
                    this.setPageBackground(imageEl.src);
                    this.extractAndApplyColor(this.api.getCoverUrl(tracks[0].album.cover, '160'));
                } else {
                    imageEl.src = '/assets/default.png';
                    this.setPageBackground(null);
                    this.resetVibrantColor();
                }
            }

            imageEl.style.backgroundColor = '';

            // Use title and subtitle from API directly
            const displayTitle = mix.title || 'Mix';
            titleEl.textContent = displayTitle;
            this.adjustTitleFontSize(titleEl, displayTitle);

            const totalDuration = calculateTotalDuration(tracks);
            metaEl.textContent = `${tracks.length} track${tracks.length !== 1 ? 's' : ''} • ${formatDuration(totalDuration)}`;
            descEl.innerHTML = `${mix.subTitle}`;

            tracklistContainer.className = 'track-list boxy-track-list';
            tracklistContainer.innerHTML = tracks
                .map((track, i) => this.createBoxyTrackRowHTML(track, i, true))
                .join('');

            tracklistContainer.querySelectorAll('.boxy-track-row').forEach((row, i) => {
                const track = tracks[i];
                if (track) {
                    trackDataStore.set(row, track);
                    this.updateLikeState(row, 'track', track.id);
                }
            });

            // Set play button action
            playBtn.onclick = () => {
                this.player.setQueue(tracks, 0);
                this.player.playTrackFromQueue();
            };

            recentActivityManager.addMix(mix);

            // Update header like button
            const mixLikeBtn = document.getElementById('like-mix-btn');
            if (mixLikeBtn) {
                mixLikeBtn.style.display = 'flex';
                const isLiked = await db.isFavorite('mix', mix.id);
                mixLikeBtn.innerHTML = this.createHeartIcon(isLiked);
                mixLikeBtn.classList.toggle('active', isLiked);
            }

            document.title = displayTitle;
        } catch (error) {
            console.error('Failed to load mix:', error);
            tracklistContainer.innerHTML = createPlaceholder(`Could not load mix details. ${error.message}`);
        }
    }

    async renderArtistPage(artistId) {
        this.showPage('artist');

        const cacheKey = `artist-v2-${artistId}`;
        const cachedResult = await this._getPageDataFromCache(cacheKey);
        if (cachedResult) this._applyCacheReveal('artist');

        if (!isOnline() && !cachedResult) {
            this._showOfflineFallback('artist');
            return;
        }

        const imageEl = document.getElementById('artist-detail-image');
        const nameEl = document.getElementById('artist-detail-name');
        const metaEl = document.getElementById('artist-detail-meta');
        const tracksContainer = document.getElementById('artist-detail-tracks');
        const albumsContainer = document.getElementById('artist-detail-albums');
        const epsContainer = document.getElementById('artist-detail-eps');
        const epsSection = document.getElementById('artist-section-eps');
        const similarContainer = document.getElementById('artist-detail-similar');
        const similarSection = document.getElementById('artist-section-similar');

        if (!cachedResult) {
            imageEl.src = '';
            imageEl.style.backgroundColor = 'var(--muted)';
            nameEl.innerHTML = '<div class="skeleton" style="height: 48px; width: 300px; max-width: 90%;"></div>';
            metaEl.innerHTML = '<div class="skeleton" style="height: 16px; width: 150px;"></div>';
            tracksContainer.innerHTML = this.createSkeletonTracks(5, true);
            albumsContainer.innerHTML = this.createSkeletonCards(6, false);
            if (epsContainer) epsContainer.innerHTML = this.createSkeletonCards(6, false);
            if (epsSection) epsSection.style.display = 'none';
            if (similarContainer) similarContainer.innerHTML = this.createSkeletonCards(6, true);
            if (similarSection) similarSection.style.display = 'block';
        }
        const loadUnreleasedSection = document.getElementById('artist-section-load-unreleased');
        if (loadUnreleasedSection) loadUnreleasedSection.style.display = 'none';

        try {
            let artist;
            if (cachedResult) {
                artist = cachedResult;
            } else {
                artist = await this.api.getArtist(artistId);
                this._savePageDataToCache(cacheKey, artist);
            }

            // Handle Artist Mix Button
            const mixBtn = document.getElementById('artist-mix-btn');
            if (mixBtn) {
                if (artist.mixes && artist.mixes.ARTIST_MIX) {
                    mixBtn.style.display = 'flex';
                    mixBtn.onclick = () => navigate(`/mix/${artist.mixes.ARTIST_MIX}`);
                } else {
                    mixBtn.style.display = 'none';
                }
            }

            // Similar Artists
            if (similarContainer && similarSection) {
                this.api
                    .getSimilarArtists(artistId)
                    .then((similar) => {
                        if (similar && similar.length > 0) {
                            similarContainer.innerHTML = similar.map((a) => this.createBoxyArtistCardHTML(a)).join('');
                            similarSection.style.display = 'block';

                            similar.forEach((a) => {
                                const el = similarContainer.querySelector(`[data-artist-id="${a.id}"]`);
                                if (el) {
                                    trackDataStore.set(el, a);
                                    this.updateLikeState(el, 'artist', a.id);
                                }
                            });
                        } else {
                            similarSection.style.display = 'none';
                        }
                    })
                    .catch(() => {
                        similarSection.style.display = 'none';
                    });
            }

            let artistPic = artist.pictureUrl || '';
            if (artistPic && (artistPic.includes('640x640') || artistPic.includes('750x750') || artistPic.includes('1280x1280'))) {
                artistPic = artistPic.replace(/640x640|750x750|1280x1280/, '320x320');
            }
            if (!artistPic && artist.picture) {
                artistPic = this.api.getArtistPictureUrl(artist.picture, '320');
            }
            if (!artistPic && (artist.selectedAlbumCoverFallback || artist.cover)) {
                artistPic = this.api.getCoverUrl(artist.selectedAlbumCoverFallback || artist.cover, '640');
            }
            if (!artistPic && artist.albums?.[0]?.cover) {
                artistPic = this.api.getCoverUrl(artist.albums[0].cover, '640');
            }
            imageEl.src = artistPic || '/assets/default.png';
            imageEl.style.backgroundColor = '';
            nameEl.textContent = artist.name;

            // Set background
            this.setPageBackground(imageEl.src);

            // Extract vibrant color using robust image extraction (160x160 for speed/accuracy balance)
            const artistPic160 = artist.picture ? this.api.getArtistPictureUrl(artist.picture, '160') : imageEl.src;
            this.extractAndApplyColor(artistPic160);

            this.adjustTitleFontSize(nameEl, artist.name);

            // Build clean meta: album count + track count
            const albumCount = (artist.albums?.length || 0) + (artist.eps?.length || 0);
            const trackCount = artist.tracks?.length || 0;
            const metaParts = [];
            if (albumCount) metaParts.push(`<span>${albumCount} release${albumCount !== 1 ? 's' : ''}</span>`);
            if (trackCount) metaParts.push(`<span>${trackCount} top track${trackCount !== 1 ? 's' : ''}</span>`);
            metaEl.innerHTML = metaParts.join('<span class="artist-meta-dot">·</span>');

            if (artist.tracks && artist.tracks.length > 0) {
                tracksContainer.classList.add('boxy-track-list');
                tracksContainer.innerHTML = artist.tracks.map((t, i) => this.createBoxyTrackRowHTML(t, i)).join('');
                tracksContainer.querySelectorAll('.boxy-track-row').forEach((row, i) => {
                    const track = artist.tracks[i];
                    if (track) {
                        trackDataStore.set(row, track);
                        this.updateLikeState(row, 'track', track.id);
                    }
                });
            } else {
                tracksContainer.innerHTML = createPlaceholder('No popular tracks found.');
            }

            // Update header like button
            const artistLikeBtn = document.getElementById('like-artist-btn');
            if (artistLikeBtn) {
                const isLiked = await db.isFavorite('artist', artist.id);
                artistLikeBtn.innerHTML = this.createHeartIcon(isLiked);
                artistLikeBtn.classList.toggle('active', isLiked);
            }

            // ── Render Albums and wire up sort dropdown ──
            let currentAlbums = [...artist.albums];
            let currentSort = 'popularity';

            const _sortAlbums = (list, sortBy) => {
                const sorted = [...list];
                switch (sortBy) {
                    case 'popularity': return sorted.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
                    case 'newest': return sorted.sort((a, b) => new Date(b.releaseDate || 0) - new Date(a.releaseDate || 0));
                    case 'oldest': return sorted.sort((a, b) => new Date(a.releaseDate || 0) - new Date(b.releaseDate || 0));
                    case 'a-z': return sorted.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
                    case 'z-a': return sorted.sort((a, b) => (b.title || '').localeCompare(a.title || ''));
                    default: return sorted;
                }
            };

            const _renderAlbumGrid = () => {
                const sorted = _sortAlbums(currentAlbums, currentSort);
                albumsContainer.innerHTML = sorted.length
                    ? sorted.map((album) => this.createAlbumCardHTML(album)).join('')
                : createPlaceholder('No albums found.');
                sorted.forEach((album) => {
                    const el = albumsContainer.querySelector(`[data-album-id="${album.id}"]`);
                    if (el) {
                        trackDataStore.set(el, album);
                        this.updateLikeState(el, 'album', album.id);
                    }
                });
            };

            _renderAlbumGrid();

            // Wire up sort dropdown
            const sortDropdown = document.getElementById('artist-albums-sort-dropdown');
            if (sortDropdown) {
                const sortTrigger = sortDropdown.querySelector('.sort-trigger');
                const sortMenu = sortDropdown.querySelector('.sort-menu');
                const sortLabel = sortDropdown.querySelector('.sort-label');
                const sortOptions = sortDropdown.querySelectorAll('.sort-option');

                if (sortTrigger) {
                    sortTrigger.addEventListener('click', (e) => {
                        e.stopPropagation();
                        sortDropdown.classList.toggle('open');
                    });
                }

                sortOptions.forEach(opt => {
                    opt.addEventListener('click', (e) => {
                        e.stopPropagation();
                        currentSort = opt.dataset.value;
                        sortOptions.forEach(o => o.classList.remove('active'));
                        opt.classList.add('active');
                        if (sortLabel) sortLabel.textContent = opt.textContent;
                        sortDropdown.classList.remove('open');
                        _renderAlbumGrid();
                    });
                });

                // Close dropdown when clicking outside
                const _closeDropdown = (e) => {
                    if (!sortDropdown.contains(e.target)) {
                        sortDropdown.classList.remove('open');
                    }
                };
                document.addEventListener('click', _closeDropdown);
            }

            // Render EPs and Singles
            if (epsContainer && epsSection) {
                if (artist.eps && artist.eps.length > 0) {
                    epsContainer.innerHTML = artist.eps.map((album) => this.createAlbumCardHTML(album)).join('');
                    epsSection.style.display = 'block';

                    artist.eps.forEach((album) => {
                        const el = epsContainer.querySelector(`[data-album-id="${album.id}"]`);
                        if (el) {
                            trackDataStore.set(el, album);
                            this.updateLikeState(el, 'album', album.id);
                        }
                    });
                } else {
                    epsSection.style.display = 'none';
                }
            }

            // Check for unreleased projects
            const unreleasedSection = document.getElementById('artist-section-unreleased');
            const unreleasedContainer = document.getElementById('artist-detail-unreleased');
            const loadUnreleasedBtn = document.getElementById('load-unreleased-btn');
            const loadUnreleasedSection = document.getElementById('artist-section-load-unreleased');
            if (unreleasedSection && unreleasedContainer && loadUnreleasedBtn && loadUnreleasedSection) {
                // Initially hide the unreleased section
                unreleasedSection.style.display = 'none';
                loadUnreleasedSection.style.display = 'none';



            }

            recentActivityManager.addArtist(artist);

            document.title = artist.name;
        } catch (error) {
            console.error('Failed to load artist:', error);
            tracksContainer.innerHTML = albumsContainer.innerHTML = createPlaceholder(
                `Could not load artist details. ${error.message}`
            );
        }
    }

    async renderRecentPage() {
        this.showPage('recent');
        const container = document.getElementById('recent-tracks-container');
        const clearBtn = document.getElementById('clear-history-btn');
        container.innerHTML = this.createSkeletonTracks(10, true);

        try {
            const history = await db.getHistory();

            // Show/hide clear button based on whether there's history
            if (clearBtn) {
                clearBtn.style.display = history.length > 0 ? 'flex' : 'none';
            }

            if (history.length === 0) {
                container.innerHTML = createPlaceholder("You haven't played any tracks yet.");
                return;
            }

            // Group by date
            const groups = {};
            const today = new Date().setHours(0, 0, 0, 0);
            const yesterday = new Date(today - 86400000).setHours(0, 0, 0, 0);

            history.forEach((item) => {
                const date = new Date(item.timestamp);
                const dayStart = new Date(date).setHours(0, 0, 0, 0);

                let label;
                if (dayStart === today) label = 'Today';
                else if (dayStart === yesterday) label = 'Yesterday';
                else
                    label = date.toLocaleDateString(undefined, {
                        weekday: 'long',
                        year: 'numeric',
                        month: 'long',
                        day: 'numeric',
                    });

                if (!groups[label]) groups[label] = [];
                groups[label].push(item);
            });

            container.innerHTML = '';

            for (const [label, tracks] of Object.entries(groups)) {
                const header = document.createElement('h3');
                header.className = 'track-list-header-group';
                header.textContent = label;
                header.style.margin = '1.5rem 0 0.5rem 0';
                header.style.fontSize = '1.1rem';
                header.style.fontWeight = '600';
                header.style.color = 'var(--foreground)';
                header.style.paddingLeft = '0.5rem';

                container.appendChild(header);

                // Use a temporary container to render tracks and then move them
                const tempContainer = document.createElement('div');
                this.renderListWithTracks(tempContainer, tracks, true);

                // Move children to main container
                while (tempContainer.firstChild) {
                    container.appendChild(tempContainer.firstChild);
                }
            }

            // Setup clear button handler
            if (clearBtn) {
                clearBtn.onclick = async () => {
                    if (await showConfirmDialog('Clear history?', 'All recently played tracks will be removed.')) {
                        try {
                            await db.clearHistory();
                            container.innerHTML = createPlaceholder("You haven't played any tracks yet.");
                            clearBtn.style.display = 'none';
                        } catch (err) {
                            console.error('Failed to clear history:', err);
                            showNotification('Failed to clear history.');
                        }
                    }
                };
            }
        } catch (error) {
            console.error('Failed to load history:', error);
            container.innerHTML = createPlaceholder('Failed to load history.');
            if (clearBtn) clearBtn.style.display = 'none';
        }
    }

    async renderUnreleasedPage() { this.showPage('home'); }
    async renderTrackerArtistPage() { this.showPage('home'); }
    async renderTrackerProjectPage() { this.showPage('home'); }
    async renderTrackerTrackPage() { this.showPage('home'); }

    updatePlaylistHeaderActions(playlist, isOwned, tracks, showShare = false, onSort = null, getCurrentSort = null) {
        const actionsDiv = document.getElementById('page-playlist').querySelector('.detail-header-actions');

        // Cleanup existing dynamic buttons
        [
            'shuffle-playlist-btn',
            'edit-playlist-btn',
            'delete-playlist-btn',
            'share-playlist-btn',
            'share-playlist-btn-header',
            'sort-playlist-btn',
        ].forEach((id) => {
            const btn = actionsDiv.querySelector(`#${id}`);
            if (btn) btn.remove();
        });

        // Get or create the dropdown inside the more-wrapper
        const dropdown = actionsDiv.querySelector('.detail-more-dropdown');
        if (!dropdown) return;

        // Clear dynamic items from dropdown (keep the static Download button)
        ['sort-playlist-btn', 'edit-playlist-btn', 'delete-playlist-btn', 'share-playlist-btn'].forEach((id) => {
            const el = dropdown.querySelector(`#${id}`);
            if (el) el.remove();
        });
        // Remove any old dividers
        dropdown.querySelectorAll('.dropdown-divider.dynamic').forEach((d) => d.remove());

        // Shuffle - visible as icon button next to Play and Like
        const shuffleBtn = document.createElement('button');
        shuffleBtn.id = 'shuffle-playlist-btn';
        shuffleBtn.className = 'btn-secondary';
        shuffleBtn.innerHTML =
            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 14 4 4-4 4"/><path d="m18 2 4 4-4 4"/><path d="M2 18h1.973a4 4 0 0 0 3.3-1.7l5.454-8.6a4 4 0 0 1 3.3-1.7H22"/><path d="M2 6h1.972a4 4 0 0 1 3.6 2.2"/><path d="M22 18h-6.041a4 4 0 0 1-3.3-1.8l-.359-.45"/></svg>';
        shuffleBtn.onclick = () => {
            const shuffledTracks = [...tracks].sort(() => Math.random() - 0.5);
            this.player.setQueue(shuffledTracks, 0);
            this.player.playTrackFromQueue();
        };

        // Insert shuffle before Like
        const likeBtn = actionsDiv.querySelector('#like-playlist-btn');
        if (likeBtn) {
            actionsDiv.insertBefore(shuffleBtn, likeBtn);
        } else {
            const moreWrapper = actionsDiv.querySelector('.detail-more-wrapper');
            if (moreWrapper) actionsDiv.insertBefore(shuffleBtn, moreWrapper);
            else actionsDiv.appendChild(shuffleBtn);
        }

        // Share button - visible in header for public playlists AND owned playlists
        if (playlist.isPublic === true || isOwned) {
            const shareBtn = document.createElement('button');
            shareBtn.id = 'share-playlist-btn-header';
            shareBtn.className = 'btn-secondary';
            shareBtn.innerHTML =
                '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>';
            shareBtn.title = 'Share Playlist';
            shareBtn.dataset.playlistId = playlist.id || playlist.uuid;
            shareBtn.dataset.playlistName = playlist.name || playlist.title || 'Playlist';
            
            // Insert share button before Like
            if (likeBtn) {
                actionsDiv.insertBefore(shareBtn, likeBtn);
            } else {
                const moreWrapper = actionsDiv.querySelector('.detail-more-wrapper');
                if (moreWrapper) actionsDiv.insertBefore(shareBtn, moreWrapper);
                else actionsDiv.appendChild(shareBtn);
            }
        }

        // Sort button → goes into dropdown
        if (onSort) {
            const sortBtn = document.createElement('button');
            sortBtn.id = 'sort-playlist-btn';
            sortBtn.innerHTML =
                '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M7 12h10"/><path d="M10 18h4"/></svg><span>Sort</span>';

            sortBtn.onclick = (e) => {
                e.stopPropagation();
                const menu = document.getElementById('sort-menu');

                const hasAddedDate = tracks.some((t) => t.addedAt);
                menu.querySelectorAll('.requires-added-date').forEach((opt) => {
                    opt.style.display = hasAddedDate ? '' : 'none';
                });
                menu.querySelectorAll('.requires-custom-order').forEach((opt) => {
                    opt.style.display = hasAddedDate ? 'none' : '';
                });

                const currentSortType = getCurrentSort ? getCurrentSort() : 'custom';
                menu.querySelectorAll('li').forEach((opt) => {
                    opt.classList.toggle('sort-active', opt.dataset.sort === currentSortType);
                });

                const rect = sortBtn.getBoundingClientRect();
                menu.style.top = `${rect.bottom + 5}px`;
                menu.style.left = `${rect.left}px`;
                menu.style.display = 'block';

                const closeMenu = () => {
                    menu.style.display = 'none';
                    document.removeEventListener('click', closeMenu);
                };

                const handleSort = (ev) => {
                    const li = ev.target.closest('li');
                    if (li && li.dataset.sort) {
                        onSort(li.dataset.sort);
                        closeMenu();
                    }
                };

                menu.onclick = handleSort;
                setTimeout(() => document.addEventListener('click', closeMenu), 0);
            };
            dropdown.appendChild(sortBtn);
        }

        // Edit/Delete (Owned Only) → goes into dropdown
        if (isOwned) {
            const divider = document.createElement('div');
            divider.className = 'dropdown-divider dynamic';
            dropdown.appendChild(divider);

            const editBtn = document.createElement('button');
            editBtn.id = 'edit-playlist-btn';
            editBtn.innerHTML =
                '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg><span>Edit</span>';
            dropdown.appendChild(editBtn);

            const deleteBtn = document.createElement('button');
            deleteBtn.id = 'delete-playlist-btn';
            deleteBtn.className = 'danger';
            deleteBtn.innerHTML =
                '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg><span>Delete</span>';
            dropdown.appendChild(deleteBtn);
        }

        // Share button removed from dropdown - now visible in header for public playlists
    }

    enableTrackReordering(container, tracks, playlistId, syncManager) {
        // Clone to remove old listeners
        const newContainer = container.cloneNode(true);
        if (container.parentNode) {
            container.parentNode.replaceChild(newContainer, container);
        }
        container = newContainer;

        let draggedElement = null;
        let draggedIndex = -1;
        let trackItems = Array.from(container.querySelectorAll('.track-item'));

        trackItems.forEach((item, index) => {
            // Re-bind data to cloned elements
            if (tracks[index]) {
                trackDataStore.set(item, tracks[index]);
            }
            item.draggable = true;
            item.dataset.index = index;
        });

        const dragStart = (e) => {
            draggedElement = e.target;
            draggedIndex = parseInt(e.target.dataset.index);
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', draggedIndex);
            draggedElement.classList.add('dragging');
        };

        const dragEnd = () => {
            if (draggedElement) {
                draggedElement.classList.remove('dragging');
                draggedElement = null;
            }
        };

        const dragOver = (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';

            if (!draggedElement) return;

            const afterElement = getDragAfterElement(container, e.clientY);
            if (afterElement === draggedElement) return;

            if (afterElement) {
                container.insertBefore(draggedElement, afterElement);
            } else {
                container.appendChild(draggedElement);
            }
        };

        const drop = async (e) => {
            e.preventDefault();

            if (!draggedElement) return;

            try {
                // Get new order from DOM
                const newTrackItems = Array.from(container.querySelectorAll('.track-item'));
                const newTracks = newTrackItems.map((item) => {
                    const originalIndex = parseInt(item.dataset.index);
                    return tracks[originalIndex];
                });

                newTrackItems.forEach((item, index) => {
                    item.dataset.index = index;
                });

                tracks.splice(0, tracks.length, ...newTracks);

                // Save to DB
                const updatedPlaylist = await db.updatePlaylistTracks(playlistId, newTracks);
                syncManager.syncUserPlaylist(updatedPlaylist, 'update');

                draggedElement = null;
                draggedIndex = -1;
            } catch (error) {
                console.error('Error updating playlist tracks:', error);
                if (draggedElement) {
                    draggedElement.classList.remove('dragging');
                    draggedElement = null;
                }
                draggedIndex = -1;
            }
        };

        container.addEventListener('dragstart', dragStart);
        container.addEventListener('dragend', dragEnd);
        container.addEventListener('dragover', dragOver);
        container.addEventListener('drop', drop);

        // Cache function to avoid recreating
        function getDragAfterElement(container, y) {
            const draggableElements = [...container.querySelectorAll('.track-item:not(.dragging)')];

            return draggableElements.reduce(
                (closest, child) => {
                    const box = child.getBoundingClientRect();
                    const offset = y - box.top - box.height / 2;
                    if (offset < 0 && offset > closest.offset) {
                        return { offset: offset, element: child };
                    } else {
                        return closest;
                    }
                },
                { offset: Number.NEGATIVE_INFINITY }
            ).element;
        }
    }

    getDragAfterElement(container, y) {
        const draggableElements = [...container.querySelectorAll('.track-item:not(.dragging)')];

        return draggableElements.reduce(
            (closest, child) => {
                const box = child.getBoundingClientRect();
                const offset = y - box.top - box.height / 2;
                if (offset < 0 && offset > closest.offset) {
                    return { offset: offset, element: child };
                } else {
                    return closest;
                }
            },
            { offset: Number.NEGATIVE_INFINITY }
        ).element;
    }

    renderApiSettings() {
        const container = document.getElementById('api-instance-list');
        Promise.all([this.api.settings.getInstances('api'), this.api.settings.getInstances('streaming')]).then(
            ([apiInstances, streamingInstances]) => {
                const cachedData = this.api.settings.getCachedSpeedTests();
                const speeds = cachedData?.speeds || {};

                const renderGroup = (instances, type) => {
                    if (!instances || instances.length === 0) return '';

                    const listHtml = instances
                        .map((url, index) => {
                            const cacheKey = type === 'streaming' ? `${url}#streaming` : url;
                            const speedInfo = speeds[cacheKey];
                            const speedText = speedInfo
                                ? speedInfo.speed === Infinity || typeof speedInfo.speed !== 'number'
                                    ? `<span style="color: var(--muted-foreground); font-size: 0.8rem;">Failed</span>`
                                    : `<span style="color: var(--muted-foreground); font-size: 0.8rem;">${speedInfo.speed.toFixed(0)}ms</span>`
                                : '';

                            return `
                        <li data-index="${index}" data-type="${type}">
                            <div style="flex: 1; min-width: 0;">
                                <div class="instance-url">${url}</div>
                                ${speedText}
                            </div>
                            <div class="controls">
                                <button class="move-up" title="Move Up" ${index === 0 ? 'disabled' : ''}>
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                        <path d="M12 19V5M5 12l7-7 7 7"/>
                                    </svg>
                                </button>
                                <button class="move-down" title="Move Down" ${index === instances.length - 1 ? 'disabled' : ''}>
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                        <path d="M12 5v14M19 12l-7 7-7-7"/>
                                    </svg>
                                </button>
                            </div>
                        </li>
                    `;
                        })
                        .join('');

                    return `
                    <li class="group-header" style="font-weight: bold; padding: 1rem 0 0.5rem; background: transparent; border: none; pointer-events: none;">
                        ${type === 'api' ? 'API Instances' : 'Streaming Instances'}
                    </li>
                    ${listHtml}
                `;
                };

                container.innerHTML = renderGroup(apiInstances, 'api') + renderGroup(streamingInstances, 'streaming');

                const stats = this.api.getCacheStats();
                const cacheInfo = document.getElementById('cache-info');
                if (cacheInfo) {
                    cacheInfo.textContent = `Cache: ${stats.memoryEntries}/${stats.maxSize} entries`;
                }
            }
        );
    }

    async renderTrackPage(trackId) {
        this.showPage('track');

        document.body.classList.add('sidebar-collapsed');
        const toggleBtn = document.getElementById('sidebar-toggle');
        if (toggleBtn) {
            toggleBtn.innerHTML =
                '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';
        }

        const imageEl = document.getElementById('track-detail-image');
        const titleEl = document.getElementById('track-detail-title');
        const artistEl = document.getElementById('track-detail-artist');
        const albumEl = document.getElementById('track-detail-album');
        const yearEl = document.getElementById('track-detail-year');
        const albumSection = document.getElementById('track-album-section');
        const albumTracksContainer = document.getElementById('track-detail-album-tracks');
        const similarSection = document.getElementById('track-similar-section');
        const similarTracksContainer = document.getElementById('track-detail-similar-tracks');

        const playBtn = document.getElementById('play-track-btn');
        const lyricsBtn = document.getElementById('track-lyrics-btn');
        const shareBtn = document.getElementById('share-track-btn');
        const likeBtn = document.getElementById('like-track-btn');
        const downloadBtn = document.getElementById('download-track-btn');

        imageEl.src = '';
        imageEl.style.backgroundColor = 'var(--muted)';
        titleEl.innerHTML = '<div class="skeleton" style="height: 48px; width: 300px; max-width: 90%;"></div>';
        artistEl.innerHTML = '<div class="skeleton" style="height: 16px; width: 100px;"></div>';
        albumEl.innerHTML = '';
        yearEl.innerHTML = '';
        albumTracksContainer.innerHTML = this.createSkeletonTracks(5, false);
        albumSection.style.display = 'none';
        similarSection.style.display = 'none';

        if (!trackId || trackId === 'undefined' || trackId === 'null') {
            titleEl.textContent = 'Invalid Track ID';
            artistEl.innerHTML = '';
            return;
        }

        try {
            const track = await this.api.getTrackMetadata(trackId);
            const displayTitle = getTrackTitle(track);
            const artistName = getTrackArtists(track);

            const coverUrl = this.api.getCoverUrl(track.album?.cover);
            imageEl.src = coverUrl;
            imageEl.style.backgroundColor = '';

            this.setPageBackground(coverUrl);
            if (backgroundSettings.isEnabled() && track.album?.cover) {
                this.extractAndApplyColor(this.api.getCoverUrl(track.album.cover, '80'));
            }

            const explicitBadge = hasExplicitContent(track) ? this.createExplicitBadge() : '';
            const qualityBadge = createQualityBadgeHTML(track);
            titleEl.innerHTML = `${escapeHtml(displayTitle)} ${explicitBadge} ${qualityBadge}`;
            this.adjustTitleFontSize(titleEl, displayTitle);

            let artistId = null;
            if (track.artist) {
                artistId = track.artist.id;
            } else if (track.artists && track.artists.length > 0) {
                artistId = track.artists[0].id;
            }

            if (artistId) {
                artistEl.innerHTML = `<a href="/artist/${artistId}">${escapeHtml(artistName)}</a>`;
            } else {
                artistEl.textContent = artistName;
            }

            if (track.album) {
                albumEl.innerHTML = `<a href="/album/${track.album.id}">${escapeHtml(track.album.title)}</a>`;
                if (track.album.releaseDate) {
                    const date = new Date(track.album.releaseDate);
                    yearEl.textContent = date.getFullYear();
                }

                if (track.copyright || track.album.copyright) {
                    yearEl.textContent += ` • ${track.copyright || track.album.copyright}`;
                }
            }

            playBtn.onclick = () => {
                this.player.setQueue([track]);
                this.player.playTrackFromQueue();
            };

            lyricsBtn.onclick = () => {
                if (this.player.currentTrack && this.player.currentTrack.id === track.id) {
                    document.getElementById('toggle-lyrics-btn').click();
                } else {
                    this.player.setQueue([track]);
                    this.player.playTrackFromQueue();
                    setTimeout(() => document.getElementById('toggle-lyrics-btn').click(), 500);
                }
            };

            shareBtn.onclick = () => {
                const url = `${window.location.origin}/track/${track.id}`;
                copyToClipboard(url).then(ok => showNotification(ok ? 'Link copied!' : 'Could not copy'));
            };

            this.updateLikeState(likeBtn, 'track', track.id);
            trackDataStore.set(likeBtn, track);

            downloadBtn.dataset.action = 'download';
            downloadBtn.classList.add('track-action-btn');
            trackDataStore.set(downloadBtn, track);

            if (track.album && track.album.id) {
                try {
                    const albumData = await this.api.getAlbum(track.album.id);
                    const tracks = albumData.tracks;
                    if (tracks.length > 1) {
                        albumSection.style.display = 'block';
                        const otherTracks = tracks.filter((t) => t.id != track.id);
                        this.renderListWithTracks(albumTracksContainer, otherTracks, false, false, true);
                    }
                } catch (err) {
                    console.warn('Failed to load album tracks:', err);
                }
            }

            this.api
                .getRecommendedTracksForPlaylist([track], 5)
                .then((similarTracks) => {
                    if (similarTracks.length > 0) {
                        this.renderListWithTracks(similarTracksContainer, similarTracks, true);
                        similarSection.style.display = 'block';
                    } else {
                        similarSection.style.display = 'none';
                    }
                })
                .catch(() => (similarSection.style.display = 'none'));

            document.title = `${displayTitle} - ${artistName}`;
        } catch (e) {
            console.error(e);
            titleEl.textContent = 'Error loading track';
            artistEl.textContent = e.message || 'Track not found or unavailable';
        }
    }

    renderSearchHistory() {
        this._renderExploreLanding();
    }

    removeFromSearchHistory(query) {
        let history = JSON.parse(localStorage.getItem('search-history') || '[]');
        history = history.filter((q) => q !== query);
        localStorage.setItem('search-history', JSON.stringify(history));
        this._renderExploreLanding();
    }

    addToSearchHistory(query) {
        if (!query || query.trim().length === 0) return;
        let history = JSON.parse(localStorage.getItem('search-history') || '[]');
        history = history.filter((q) => q !== query);
        history.unshift(query);
        history = history.slice(0, 10);
        localStorage.setItem('search-history', JSON.stringify(history));
    }

    // ===== Explore / Search Landing =====
    _renderExploreLanding() {
        const recentSection = document.getElementById('explore-recent-section');
        const recentList = document.getElementById('explore-recent-list');
        const emptyPrompt = document.getElementById('explore-empty-prompt');
        const clearBtn = document.getElementById('explore-clear-recent');
        const searchHistory = JSON.parse(localStorage.getItem('search-history') || '[]');

        if (recentSection && recentList) {
            if (searchHistory.length > 0) {
                recentSection.style.display = '';
                if (emptyPrompt) emptyPrompt.style.display = 'none';
                recentList.innerHTML = searchHistory.slice(0, 10).map(q =>
                    `<div class="explore-chip" data-query="${escapeHtml(q)}">
                        <span class="material-symbols-outlined explore-chip-icon">history</span>
                        <span class="explore-chip-query">${escapeHtml(q)}</span>
                        <button type="button" class="explore-chip-remove" data-remove="${escapeHtml(q)}" title="Remove" aria-label="Remove">&times;</button>
                    </div>`
                ).join('');

                recentList.querySelectorAll('.explore-chip').forEach(chip => {
                    chip.addEventListener('click', (e) => {
                        const removeBtn = e.target.closest('.explore-chip-remove');
                        if (removeBtn) {
                            e.stopPropagation();
                            this.removeFromSearchHistory(removeBtn.dataset.remove);
                            return;
                        }
                        const q = chip.dataset.query;
                        const searchInput = document.getElementById('search-input');
                        if (searchInput) searchInput.value = q;
                        navigate(`/search/${encodeURIComponent(q)}`);
                    });
                });

                if (clearBtn && !clearBtn._hasClickListener) {
                    clearBtn._hasClickListener = true;
                    clearBtn.addEventListener('click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        localStorage.removeItem('search-history');
                        this._renderExploreLanding();
                    });
                }
            } else {
                recentSection.style.display = 'none';
                if (emptyPrompt) emptyPrompt.style.display = 'block';
            }
        }

        const browseList = document.getElementById('explore-browse-list');
        if (browseList && !browseList.dataset.populated) {
            const genres = [
                { name: 'Hip-Hop', color: 'linear-gradient(135deg, #ba3200 0%, #4a1300 100%)', icon: 'mic' },
                { name: 'R&B / Soul', color: 'linear-gradient(135deg, #871434 0%, #3d0716 100%)', icon: 'favorite' },
                { name: 'Pop', color: 'linear-gradient(135deg, #1e3a8a 0%, #0c1836 100%)', icon: 'star' },
                { name: 'Rock', color: 'linear-gradient(135deg, #b91c1c 0%, #450a0a 100%)', icon: 'electric_bolt' },
                { name: 'Afrobeats', color: 'linear-gradient(135deg, #c2410c 0%, #431407 100%)', icon: 'graphic_eq' },
                { name: 'Electronic', color: 'linear-gradient(135deg, #047857 0%, #022c22 100%)', icon: 'waves' },
                { name: 'Latin', color: 'linear-gradient(135deg, #be185d 0%, #500724 100%)', icon: 'local_fire_department' },
                { name: 'Indie & Alt', color: 'linear-gradient(135deg, #4d7c0f 0%, #1a2e05 100%)', icon: 'album' },
                { name: 'Jazz', color: 'linear-gradient(135deg, #15803d 0%, #052e16 100%)', icon: 'piano' },
                { name: 'Classical', color: 'linear-gradient(135deg, #6b4e3d 0%, #2e2018 100%)', icon: 'music_note' },
                { name: 'Chill & Lo-Fi', color: 'linear-gradient(135deg, #0369a1 0%, #082f49 100%)', icon: 'nightlight' },
                { name: 'Workout', color: 'linear-gradient(135deg, #d97706 0%, #451a03 100%)', icon: 'fitness_center' },
            ];

            browseList.innerHTML = genres.map(g =>
                `<button class="genre-card" data-query="${escapeHtml(g.name)}" style="background: ${g.color};">
                    <span class="genre-card-title">${escapeHtml(g.name)}</span>
                    <span class="material-symbols-outlined genre-card-icon">${g.icon}</span>
                </button>`
            ).join('');
            browseList.querySelectorAll('.genre-card').forEach(card => {
                card.addEventListener('click', () => {
                    const q = card.dataset.query;
                    const searchInput = document.getElementById('search-input');
                    if (searchInput) searchInput.value = q;
                    navigate(`/search/${encodeURIComponent(q)}`);
                });
            });
            browseList.dataset.populated = '1';
        }

        // Trending on Tunes
        const trendingList = document.getElementById('explore-trending-list');
        const trendingSection = document.getElementById('explore-trending-section');
        if (trendingList) {
            trendingList.innerHTML = '<span style="opacity:0.4;font-size:0.82rem;font-family:\'Clash Grotesk\', sans-serif;">Loading trending...</span>';
            syncManager.getGlobalTrending(10).then(trending => {
                if (!trending || (!trending.tracks.length && !trending.artists.length)) {
                    if (trendingSection) trendingSection.style.display = 'none';
                    return;
                }
                if (trendingSection) trendingSection.style.display = '';
                const chips = [];
                trending.tracks.slice(0, 6).forEach(t => {
                    chips.push(`<button class="explore-chip" data-query="${escapeHtml(t.title)}">
                        <span class="material-symbols-outlined" style="font-size:0.85rem;color:#00e5ff;">music_note</span>
                        <span>${escapeHtml(t.title)}</span>
                    </button>`);
                });
                trending.artists.slice(0, 4).forEach(a => {
                    chips.push(`<button class="explore-chip" data-query="${escapeHtml(a.name)}">
                        <span class="material-symbols-outlined" style="font-size:0.85rem;color:#00e5ff;">person</span>
                        <span>${escapeHtml(a.name)}</span>
                    </button>`);
                });
                trendingList.innerHTML = chips.join('');
                trendingList.querySelectorAll('.explore-chip').forEach(chip => {
                    chip.addEventListener('click', () => {
                        const q = chip.dataset.query;
                        const searchInput = document.getElementById('search-input');
                        if (searchInput) searchInput.value = q;
                        navigate(`/search/${encodeURIComponent(q)}`);
                    });
                });
            }).catch(() => {
                if (trendingSection) trendingSection.style.display = 'none';
            });
        }
    }

    // ===== Account Page =====
    async renderAccountPage() {
        this.showPage('account');

        const user = authManager.user;
        const signInSection = document.getElementById('account-sign-in-section');
        const signedInSection = document.getElementById('account-signed-in-section');

        // Always wire quality & Sign In button regardless of signed-in state
        this._initQualityButtons();

        const openSignInBtn = document.getElementById('account-open-signin-btn');
        const authGate = document.getElementById('auth-gate');
        const closeGateBtn = document.getElementById('auth-gate-close-btn');
        if (openSignInBtn && authGate) {
            openSignInBtn.onclick = () => {
                authGate.style.display = 'flex';
            };
        }
        if (closeGateBtn && authGate) {
            closeGateBtn.onclick = () => {
                authGate.style.display = 'none';
            };
        }

        if (!user) {
            // Not signed in — show sign-in card, hide signed-in profile section
            if (signInSection) signInSection.style.display = 'block';
            if (signedInSection) signedInSection.style.display = 'none';
            return;
        }

        // User is signed in
        if (signInSection) signInSection.style.display = 'none';
        if (signedInSection) signedInSection.style.display = 'block';

        try {
            const data = await buildAccountPageData(user.uid);

            // Profile header
            const avatarEl = document.getElementById('account-avatar');
            const statusEl = document.getElementById('account-status');
            const emailEl = document.getElementById('account-email');

            if (avatarEl) {
                avatarEl.src = data.avatarUrl;
                avatarEl.style.display = 'block';
            }
            if (statusEl) statusEl.textContent = data.profile?.display_name || user.displayName || user.email;
            if (emailEl) emailEl.textContent = user.email;

            // Stats
            const stats = data.stats;
            if (stats) {
                const streakEl = document.getElementById('stat-streak');
                const tracksEl = document.getElementById('stat-tracks');
                const artistsEl = document.getElementById('stat-artists');
                const favEl = document.getElementById('stat-favorites');

                if (streakEl) streakEl.textContent = data.streak || 0;
                if (tracksEl) tracksEl.textContent = stats.uniqueTracks || 0;
                if (artistsEl) artistsEl.textContent = stats.uniqueArtists || 0;
                if (favEl) {
                    try {
                        const favCount = await db.favorites.count();
                        favEl.textContent = favCount || 0;
                    } catch { favEl.textContent = 0; }
                }
            }

            // Top Genres
            const genreBarsEl = document.getElementById('account-genres-bars');
            if (genreBarsEl && stats?.topGenres?.length > 0) {
                const maxCount = stats.topGenres[0].count;
                genreBarsEl.innerHTML = stats.topGenres.map(g => {
                    const pct = Math.max(8, Math.round((g.count / maxCount) * 100));
                    return `<div style="display:flex;align-items:center;gap:0.6rem;">
                        <span style="font-size:0.78rem;min-width:80px;color:#dcdcc5;">${escapeHtml(g.genre)}</span>
                        <div style="flex:1;height:6px;background:rgba(220,220,197,0.1);overflow:hidden;">
                            <div style="width:${pct}%;height:100%;background:#00e5ff;transition:width 0.5s;"></div>
                        </div>
                        <span style="font-family:'SF Mono',monospace;font-size:0.68rem;color:rgba(220,220,197,0.55);min-width:32px;text-align:right;">${g.pct}%</span>
                    </div>`;
                }).join('');
            }

            // Mood Ring — update blob colors based on mood
            const mood = data.mood;
            if (mood) {
                const moodLabel = document.getElementById('mood-label');
                if (moodLabel) moodLabel.textContent = mood.label;

                const blobs = [
                    { id: 'mood-blob-1', hueShift: 0 },
                    { id: 'mood-blob-2', hueShift: -60 },
                    { id: 'mood-blob-3', hueShift: 120 },
                    { id: 'mood-blob-4', hueShift: 60 },
                    { id: 'mood-blob-5', hueShift: -30 },
                    { id: 'mood-blob-6', hueShift: 80 },
                    { id: 'mood-blob-7', hueShift: -90 },
                ];
                blobs.forEach(b => {
                    const el = document.getElementById(b.id);
                    if (el) {
                        const h = (mood.h + b.hueShift + 360) % 360;
                        el.setAttribute('fill', `hsl(${h},${mood.s}%,${mood.l}%)`);
                    }
                });
            }

        } catch (e) {
            console.error('[Account] Failed to load account data:', e);
        }
    }

    _initQualityButtons() {
        const currentQuality = streamingQualitySettings.getQuality() || 'HIGH';
        document.querySelectorAll('#quality-options .quality-option').forEach(btn => {
            const q = btn.dataset.quality;
            const isActive = q === currentQuality;

            // Re-attach click handler (clone to remove stale listeners)
            const newBtn = btn.cloneNode(true);
            newBtn.classList.toggle('active', isActive);
            newBtn.addEventListener('click', () => {
                streamingQualitySettings.setQuality(q);
                this.player.setQuality(q);
                document.querySelectorAll('#quality-options .quality-option').forEach(b => {
                    b.classList.toggle('active', b.dataset.quality === q);
                });
            });
            btn.parentNode.replaceChild(newBtn, btn);
        });
    }

    // ===== Admin Page =====
    async renderAdminPage() {
        this.showPage('admin');

        const { supabase } = await import('./accounts/config.js');
        const { getAvatarUrl } = await import('./accounts/profile.js');
        if (!supabase) return;
        const { data: { session } } = await supabase.auth.getSession();
        const token = session?.access_token;
        if (!token) return;

        /** Authenticated fetch helper for admin API endpoints */
        const adminFetch = async (path, opts = {}) => {
            const res = await fetch(apiUrl(path), {
                ...opts,
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json',
                    ...(opts.headers || {}),
                },
            });
            if (!res.ok) {
                const error = await res.json().catch(() => ({ error: `HTTP ${res.status}: ${res.statusText}` }));
                throw new Error(error.error || error.message || `Request failed with status ${res.status}`);
            }
            return res.json();
        };

        // ── Tab switching ──
        const tabs = document.querySelectorAll('.admin-tab');
        tabs.forEach(tab => {
            tab.onclick = async () => {
                tabs.forEach(t => {
                    const isActive = t === tab;
                    t.classList.toggle('active', isActive);
                    t.style.opacity = isActive ? '1' : '0.6';
                    t.style.color = isActive ? 'var(--foreground)' : 'var(--muted-foreground)';
                    t.style.fontWeight = isActive ? '600' : '500';
                });
                document.querySelectorAll('.admin-tab-content').forEach(c => {
                    c.style.display = c.id === `admin-tab-${tab.dataset.adminTab}` ? '' : 'none';
                });
                
                // Load database tab content when clicked
                if (tab.dataset.adminTab === 'database') {
                    await this._renderAdminDatabaseTab(adminFetch);
                }
            };
        });

        // ── Overview Tab ──
        try {
            const [users, stats] = await Promise.all([
                adminFetch('/api/admin/users'),
                adminFetch('/api/admin/dashboard-stats').catch(e => { console.error('[Admin] dashboard-stats failed:', e); return null; }),
            ]);
            if (!Array.isArray(users)) throw new Error(users.error || 'Failed to load users');

            const totalUsers = users.length;
            const today = new Date().toISOString().slice(0, 10);
            const activeToday = stats?.active_today ?? users.filter(u => u.last_sign_in_at?.slice(0, 10) === today).length;
            const totalPlays = stats?.total_events ?? users.reduce((s, u) => s + (u.total_plays || 0), 0);
            const playsToday = stats?.plays_today ?? (activeToday > 0 ? '~' : '0');
            const playsWeek = stats?.plays_this_week ?? '--';
            const totalHours = stats?.total_minutes ? Math.round(stats.total_minutes / 60) : '--';

            document.getElementById('admin-total-users').textContent = totalUsers;
            document.getElementById('admin-active-today').textContent = activeToday;
            document.getElementById('admin-events-today').textContent = playsToday;
            document.getElementById('admin-events-total').textContent = typeof totalPlays === 'number' ? totalPlays.toLocaleString() : totalPlays;
            document.getElementById('admin-plays-week').textContent = typeof playsWeek === 'number' ? playsWeek.toLocaleString() : playsWeek;
            document.getElementById('admin-total-hours').textContent = typeof totalHours === 'number' ? totalHours.toLocaleString() : totalHours;

            // Trend indicators
            if (stats) {
                const dayTrend = stats.plays_yesterday > 0 ? Math.round(((stats.plays_today - stats.plays_yesterday) / stats.plays_yesterday) * 100) : 0;
                const trendEl = document.getElementById('admin-events-today-trend');
                if (trendEl && dayTrend !== 0) {
                    const arrow = dayTrend > 0 ? '\u2191' : '\u2193';
                    const color = dayTrend > 0 ? '#22c55e' : '#ef4444';
                    trendEl.innerHTML = `Plays Today <span style="color:${color};font-weight:600;">${arrow}${Math.abs(dayTrend)}%</span>`;
                }
                const weekTrend = stats.plays_prev_week > 0 ? Math.round(((stats.plays_this_week - stats.plays_prev_week) / stats.plays_prev_week) * 100) : 0;
                const weekTrendEl = document.getElementById('admin-plays-week-trend');
                if (weekTrendEl && weekTrend !== 0) {
                    const arrow = weekTrend > 0 ? '\u2191' : '\u2193';
                    const color = weekTrend > 0 ? '#22c55e' : '#ef4444';
                    weekTrendEl.innerHTML = `This Week <span style="color:${color};font-weight:600;">${arrow}${Math.abs(weekTrend)}%</span>`;
                }
            }

            // ── Daily Sparkline ──
            const sparkContainer = document.getElementById('admin-sparkline-bars');
            const dailyLabel = document.getElementById('admin-daily-activity-label');
            if (stats?.daily_plays_30d?.length) {
                const days = stats.daily_plays_30d.length;
                if (dailyLabel) dailyLabel.textContent = `Daily Activity (${days} days)`;
                const maxDaily = Math.max(...stats.daily_plays_30d.map(d => d.count), 1);
                sparkContainer.innerHTML = stats.daily_plays_30d.map(d => {
                    const pct = Math.max(3, Math.round((d.count / maxDaily) * 100));
                    return `<div title="${d.date}: ${d.count} plays" style="flex:1;height:${pct}%;background:linear-gradient(180deg,rgba(168,85,247,0.7),rgba(236,72,153,0.4));border-radius:2px;min-width:2px;transition:height 0.3s;"></div>`;
                }).join('');
            } else if (sparkContainer) {
                sparkContainer.innerHTML = '<p style="font-size:0.75rem;opacity:0.3;text-align:center;width:100%;padding:1rem 0;">No listening data yet</p>';
            }

            // ── Peak Hours Heatmap ──
            if (stats?.peak_hours) {
                const heatmap = document.getElementById('admin-heatmap');
                const maxH = Math.max(...stats.peak_hours, 1);
                const amPm = h => h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`;
                heatmap.innerHTML = stats.peak_hours.map((v, h) => {
                    const intensity = v / maxH;
                    const bg = intensity > 0.7 ? `rgba(168,85,247,${(0.3 + intensity * 0.6).toFixed(2)})` : intensity > 0.3 ? `rgba(168,85,247,${(0.1 + intensity * 0.4).toFixed(2)})` : `rgba(255,255,255,${(0.02 + intensity * 0.08).toFixed(2)})`;
                    return `<div title="${amPm(h)}: ${v} plays" style="aspect-ratio:1;border-radius:3px;background:${bg};display:flex;align-items:center;justify-content:center;font-size:0.5rem;opacity:${v > 0 ? 0.7 : 0.2};">${v > 0 ? v : ''}</div>`;
                }).join('');
            }

            // ── Genre Breakdown ──
            if (stats?.genre_breakdown?.length) {
                const genreBars = document.getElementById('admin-genre-bars');
                const maxG = stats.genre_breakdown[0]?.plays || 1;
                const gColors = ['#a855f7', '#ec4899', '#06b6d4', '#22c55e', '#f97316', '#eab308', '#6366f1', '#f43f5e'];
                genreBars.innerHTML = stats.genre_breakdown.map((g, i) => {
                    const pct = Math.round((g.plays / maxG) * 100);
                    return `<div style="display:flex;align-items:center;gap:0.5rem;">
                        <span style="flex-shrink:0;width:4.5rem;font-size:0.7rem;opacity:0.5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right;">${escapeHtml(g.genre)}</span>
                        <div style="flex:1;height:14px;background:rgba(255,255,255,0.04);border-radius:3px;overflow:hidden;">
                            <div style="height:100%;width:${pct}%;background:${gColors[i % gColors.length]};opacity:0.6;border-radius:3px;transition:width 0.4s;"></div>
                        </div>
                        <span style="flex-shrink:0;width:2rem;font-size:0.65rem;font-weight:600;opacity:0.5;">${g.plays}</span>
                    </div>`;
                }).join('');
            }

            // ── Trending labels ──
            const trendPeriod = stats?.trending_period === 'all_time' ? 'All Time' : 'Last 48h';
            const tArtistLabel = document.getElementById('admin-trending-artists-label');
            if (tArtistLabel) tArtistLabel.textContent = `🔥 Trending Artists (${trendPeriod})`;
            const tTrackLabel = document.getElementById('admin-trending-tracks-label');
            if (tTrackLabel) tTrackLabel.textContent = `🎵 Trending Tracks (${trendPeriod})`;

            // ── Trending Artists ──
            const tArtistList = document.getElementById('admin-trending-artists-list');
            if (stats?.trending_artists_48h?.length) {
                const maxA = stats.trending_artists_48h[0]?.plays || 1;
                tArtistList.innerHTML = stats.trending_artists_48h.map((a, i) => {
                    const pct = Math.round((a.plays / maxA) * 100);
                    return `<div style="display:flex;align-items:center;gap:0.5rem;font-size:0.78rem;">
                        <span style="opacity:0.2;font-size:0.65rem;width:1.1rem;text-align:right;flex-shrink:0;">${i + 1}</span>
                        <div style="flex:1;min-width:0;">
                            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:2px;">
                                <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(a.name)}</span>
                                <span style="opacity:0.35;font-size:0.68rem;flex-shrink:0;margin-left:0.4rem;">${a.plays}</span>
                            </div>
                            <div style="height:3px;background:rgba(255,255,255,0.04);border-radius:2px;overflow:hidden;">
                                <div style="height:100%;width:${pct}%;background:linear-gradient(90deg,#a855f7,#ec4899);border-radius:2px;"></div>
                            </div>
                        </div>
                    </div>`;
                }).join('');
            } else if (tArtistList) {
                tArtistList.innerHTML = '<p style="font-size:0.75rem;opacity:0.3;text-align:center;padding:0.5rem 0;">No artist data yet</p>';
            }

            // ── Trending Tracks (48h) ──
            const tTrackList = document.getElementById('admin-trending-tracks-list');
            if (stats?.trending_tracks_48h?.length) {
                const maxT = stats.trending_tracks_48h[0]?.plays || 1;
                tTrackList.innerHTML = stats.trending_tracks_48h.map((t, i) => {
                    const pct = Math.round((t.plays / maxT) * 100);
                    return `<div style="display:flex;align-items:center;gap:0.5rem;font-size:0.78rem;">
                        <span style="opacity:0.2;font-size:0.65rem;width:1.1rem;text-align:right;flex-shrink:0;">${i + 1}</span>
                        <div style="flex:1;min-width:0;">
                            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:2px;">
                                <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(t.title)} <span style="opacity:0.3;">\u2014 ${escapeHtml(t.artist)}</span></span>
                                <span style="opacity:0.35;font-size:0.68rem;flex-shrink:0;margin-left:0.4rem;">${t.plays}</span>
                            </div>
                            <div style="height:3px;background:rgba(255,255,255,0.04);border-radius:2px;overflow:hidden;">
                                <div style="height:100%;width:${pct}%;background:linear-gradient(90deg,#06b6d4,#22c55e);border-radius:2px;"></div>
                            </div>
                        </div>
                    </div>`;
                }).join('');
            } else if (tTrackList) {
                tTrackList.innerHTML = '<p style="font-size:0.75rem;opacity:0.3;text-align:center;padding:0.5rem 0;">No track data yet</p>';
            }

            // ── User List Panel ──
            const userListPanel = document.getElementById('admin-user-list-panel');
            const userList = document.getElementById('admin-user-list');
            const userDetailPanel = document.getElementById('admin-user-detail-panel');
            const userDetailContent = document.getElementById('admin-user-detail-content');
            const userSearch = document.getElementById('admin-user-search');

            document.getElementById('admin-card-users').onclick = () => {
                userDetailPanel.style.display = 'none';
                userListPanel.style.display = '';
                if (userSearch) userSearch.value = '';
                renderUserList(users);
            };
            document.getElementById('admin-user-list-close').onclick = () => { userListPanel.style.display = 'none'; };
            document.getElementById('admin-user-detail-back').onclick = () => {
                userDetailPanel.style.display = 'none';
                userListPanel.style.display = '';
            };

            if (userSearch) {
                userSearch.addEventListener('input', () => {
                    const q = userSearch.value.toLowerCase().trim();
                    const filtered = q ? users.filter(u =>
                        (u.display_name || '').toLowerCase().includes(q) ||
                        (u.email || '').toLowerCase().includes(q)
                    ) : users;
                    renderUserList(filtered);
                });
            }

            const renderUserList = (arr) => {
                userList.innerHTML = arr.map(u => `
                    <div class="admin-user-row" data-user-id="${u.user_id}" style="display:flex;align-items:center;gap:0.75rem;padding:0.55rem 0.5rem;border-radius:10px;cursor:pointer;transition:background 0.15s;">
                        <img src="${getAvatarUrl(u.avatar_seed)}" alt="" style="width:30px;height:30px;border-radius:50%;background:rgba(255,255,255,0.06);" />
                        <div style="flex:1;min-width:0;">
                            <p style="margin:0;font-size:0.8rem;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(u.display_name || u.email || 'Unknown')}</p>
                            <p style="margin:0;font-size:0.65rem;opacity:0.35;">${u.email ? escapeHtml(u.email) : ''}</p>
                        </div>
                        <div style="text-align:right;">
                            <p style="margin:0;font-size:0.75rem;font-weight:600;">${u.total_plays}</p>
                            <p style="margin:0;font-size:0.55rem;opacity:0.25;">${u.created_at ? new Date(u.created_at).toLocaleDateString() : ''}</p>
                        </div>
                    </div>
                `).join('');
                wireUserRows();
            };

            const wireUserRows = () => {
                userList.querySelectorAll('.admin-user-row').forEach(row => {
                    row.onmouseenter = () => { row.style.background = 'rgba(255,255,255,0.05)'; };
                    row.onmouseleave = () => { row.style.background = ''; };
                    row.onclick = () => showUserDetail(row.dataset.userId);
                });
            };

            const showUserDetail = async (userId) => {
                userListPanel.style.display = 'none';
                userDetailPanel.style.display = '';
                userDetailContent.innerHTML = '<p style="font-size:0.8rem;opacity:0.4;text-align:center;padding:2rem 0;">Loading user data...</p>';
                try {
                    const d = await adminFetch('/api/admin/user-summary', {
                        method: 'POST',
                        body: JSON.stringify({ user_id: userId }),
                    });

                    // Build genre distribution from user events
                    const userGenres = {};
                    if (d.top_genres?.length) {
                        d.top_genres.forEach(g => { userGenres[g.genre] = g.plays; });
                    } else if (d.top_tracks?.length) {
                        d.top_tracks.forEach(t => {
                            if (t.genre) userGenres[t.genre] = (userGenres[t.genre] || 0) + t.plays;
                        });
                    }
                    const genreArr = Object.entries(userGenres).sort((a, b) => b[1] - a[1]).slice(0, 6);
                    const genreColors = ['#a855f7', '#ec4899', '#06b6d4', '#22c55e', '#f97316', '#eab308'];
                    const genreTotal = genreArr.reduce((s, [, v]) => s + v, 0) || 1;

                    userDetailContent.innerHTML = `
                        <div style="display:flex;align-items:center;gap:1rem;margin-bottom:1.25rem;">
                            <img src="${getAvatarUrl(d.avatar_seed || d.user_id)}" alt="" style="width:48px;height:48px;border-radius:50%;background:rgba(255,255,255,0.06);" />
                            <div>
                                <p style="margin:0;font-size:1rem;font-weight:600;">${escapeHtml(d.display_name || d.email || 'Unknown')}</p>
                                <p style="margin:0;font-size:0.75rem;opacity:0.4;">${escapeHtml(d.email || '')}</p>
                            </div>
                        </div>
                        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:0.5rem;margin-bottom:1.25rem;">
                            <div style="text-align:center;background:rgba(255,255,255,0.04);border-radius:10px;padding:0.65rem 0.4rem;">
                                <p style="margin:0;font-size:1.3rem;font-weight:700;">${d.total_plays}</p>
                                <p style="margin:0;font-size:0.65rem;opacity:0.4;text-transform:uppercase;letter-spacing:0.04em;">Plays</p>
                            </div>
                            <div style="text-align:center;background:rgba(255,255,255,0.04);border-radius:10px;padding:0.65rem 0.4rem;">
                                <p style="margin:0;font-size:1.3rem;font-weight:700;">${d.unique_tracks}</p>
                                <p style="margin:0;font-size:0.65rem;opacity:0.4;text-transform:uppercase;letter-spacing:0.04em;">Tracks</p>
                            </div>
                            <div style="text-align:center;background:rgba(255,255,255,0.04);border-radius:10px;padding:0.65rem 0.4rem;">
                                <p style="margin:0;font-size:1.3rem;font-weight:700;">${d.unique_artists}</p>
                                <p style="margin:0;font-size:0.65rem;opacity:0.4;text-transform:uppercase;letter-spacing:0.04em;">Artists</p>
                            </div>
                        </div>

                        <!-- AI Personality Review -->
                        <div id="admin-user-ai-review" style="background:linear-gradient(135deg,rgba(168,85,247,0.08),rgba(236,72,153,0.06));border:1px solid rgba(168,85,247,0.15);border-radius:12px;padding:1rem;margin-bottom:1.25rem;">
                            <div style="display:flex;align-items:center;gap:0.4rem;margin-bottom:0.6rem;">
                                <span style="font-size:0.95rem;">\u2728</span>
                                <p style="font-size:0.65rem;text-transform:uppercase;letter-spacing:0.08em;opacity:0.5;margin:0;font-weight:600;">AI Listener Profile</p>
                            </div>
                            <p id="admin-ai-review-text" style="font-size:0.82rem;line-height:1.55;opacity:0.75;margin:0;">Generating personality review...</p>
                        </div>

                        <!-- Genre DNA Bar -->
                        ${genreArr.length ? `
                        <p style="font-size:0.65rem;text-transform:uppercase;letter-spacing:0.08em;opacity:0.35;margin:0 0 0.5rem;font-weight:600;">\uD83C\uDFA8 Genre DNA</p>
                        <div style="display:flex;height:8px;border-radius:4px;overflow:hidden;margin-bottom:0.5rem;gap:1px;">
                            ${genreArr.map(([, v], i) => `<div style="flex:${v};background:${genreColors[i]};opacity:0.7;"></div>`).join('')}
                        </div>
                        <div style="display:flex;flex-wrap:wrap;gap:0.4rem 0.8rem;margin-bottom:1.25rem;">
                            ${genreArr.map(([genre, plays], i) => `
                                <span style="font-size:0.68rem;display:flex;align-items:center;gap:0.25rem;">
                                    <span style="width:8px;height:8px;border-radius:2px;background:${genreColors[i]};opacity:0.7;display:inline-block;"></span>
                                    ${escapeHtml(genre)} <span style="opacity:0.3;">${Math.round((plays / genreTotal) * 100)}%</span>
                                </span>
                            `).join('')}
                        </div>` : ''}

                        <!-- Top Artists Visual -->
                        ${d.top_artists?.length ? `
                        <p style="font-size:0.65rem;text-transform:uppercase;letter-spacing:0.08em;opacity:0.35;margin:0 0 0.5rem;font-weight:600;">\uD83C\uDFA4 Most Played Artists</p>
                        <div style="display:flex;flex-direction:column;gap:0.35rem;margin-bottom:1.25rem;">
                            ${(() => {
                                const maxAP = d.top_artists[0]?.plays || 1;
                                return d.top_artists.slice(0, 5).map((a, i) => {
                                    const pct = Math.round((a.plays / maxAP) * 100);
                                    return `<div style="display:flex;align-items:center;gap:0.4rem;">
                                        <span style="opacity:0.2;font-size:0.6rem;width:0.8rem;text-align:right;">${i + 1}</span>
                                        <div style="flex:1;position:relative;height:22px;background:rgba(255,255,255,0.03);border-radius:4px;overflow:hidden;">
                                            <div style="height:100%;width:${pct}%;background:linear-gradient(90deg,rgba(168,85,247,0.4),rgba(236,72,153,0.25));border-radius:4px;"></div>
                                            <span style="position:absolute;left:0.5rem;top:50%;transform:translateY(-50%);font-size:0.72rem;font-weight:500;white-space:nowrap;">${escapeHtml(a.artist_name)}</span>
                                            <span style="position:absolute;right:0.5rem;top:50%;transform:translateY(-50%);font-size:0.65rem;opacity:0.4;">${a.plays}</span>
                                        </div>
                                    </div>`;
                                }).join('');
                            })()}
                        </div>` : ''}

                        <!-- Top Tracks Visual -->
                        ${d.top_tracks?.length ? `
                        <p style="font-size:0.65rem;text-transform:uppercase;letter-spacing:0.08em;opacity:0.35;margin:0 0 0.5rem;font-weight:600;">\uD83C\uDFB5 Most Played Tracks</p>
                        <div style="display:flex;flex-direction:column;gap:0.35rem;margin-bottom:1.25rem;">
                            ${(() => {
                                const maxTP = d.top_tracks[0]?.plays || 1;
                                return d.top_tracks.slice(0, 5).map((t, i) => {
                                    const pct = Math.round((t.plays / maxTP) * 100);
                                    return `<div style="display:flex;align-items:center;gap:0.4rem;">
                                        <span style="opacity:0.2;font-size:0.6rem;width:0.8rem;text-align:right;">${i + 1}</span>
                                        <div style="flex:1;position:relative;height:22px;background:rgba(255,255,255,0.03);border-radius:4px;overflow:hidden;">
                                            <div style="height:100%;width:${pct}%;background:linear-gradient(90deg,rgba(6,182,212,0.4),rgba(34,197,94,0.25));border-radius:4px;"></div>
                                            <span style="position:absolute;left:0.5rem;top:50%;transform:translateY(-50%);font-size:0.72rem;font-weight:500;white-space:nowrap;max-width:65%;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(t.track_title)}</span>
                                            <span style="position:absolute;right:0.5rem;top:50%;transform:translateY(-50%);font-size:0.65rem;opacity:0.4;">${t.plays}</span>
                                        </div>
                                    </div>`;
                                }).join('');
                            })()}
                        </div>` : ''}

                        <div style="display:flex;gap:1rem;font-size:0.7rem;opacity:0.3;flex-wrap:wrap;">
                            <span>Joined ${d.created_at ? new Date(d.created_at).toLocaleDateString() : '\u2014'}</span>
                            <span>Last seen ${d.last_sign_in_at ? new Date(d.last_sign_in_at).toLocaleDateString() : '\u2014'}</span>
                            ${d.first_listen ? `<span>First listen ${new Date(d.first_listen).toLocaleDateString()}</span>` : ''}
                        </div>`;

                    // Fire off AI review (async, non-blocking)
                    adminFetch('/api/admin/user-ai-review', {
                        method: 'POST',
                        body: JSON.stringify({
                            display_name: d.display_name || 'Unknown',
                            top_artists: d.top_artists,
                            top_tracks: d.top_tracks,
                            top_genres: genreArr.map(([genre, plays]) => ({ genre, plays })),
                            total_plays: d.total_plays,
                            unique_artists: d.unique_artists,
                            unique_tracks: d.unique_tracks,
                        }),
                    }).then(r => {
                        const el = document.getElementById('admin-ai-review-text');
                        if (el) el.textContent = r.review || r.error || 'Could not generate review.';
                    }).catch(() => {
                        const el = document.getElementById('admin-ai-review-text');
                        if (el) el.textContent = 'AI review unavailable.';
                    });

                    // Wire delete
                    document.getElementById('admin-user-delete-btn').onclick = async () => {
                        if (!confirm(`Delete user "${d.display_name || d.email}"? This cannot be undone.`)) return;
                        try {
                            const res = await adminFetch('/api/admin/delete-user', { method: 'POST', body: JSON.stringify({ user_id: userId }) });
                            if (res.success) {
                                showNotification('User deleted');
                                userDetailPanel.style.display = 'none';
                                this.renderAdminPage();
                            } else {
                                showNotification(res.error || 'Delete failed');
                            }
                        } catch (e) { showNotification('Error: ' + e.message); }
                    };
                } catch (err) {
                    userDetailContent.innerHTML = `<p style="color:#ef4444;font-size:0.8rem;text-align:center;padding:1rem 0;">Failed to load user: ${escapeHtml(err.message)}</p>`;
                }
            };

            // ── Top Users Bar Chart ──
            const topUsersBars = document.getElementById('admin-top-users-bars');
            if (topUsersBars) {
                const sorted = [...users].sort((a, b) => (b.total_plays || 0) - (a.total_plays || 0)).slice(0, 8);
                const maxU = sorted[0]?.total_plays || 1;
                topUsersBars.innerHTML = sorted.map(u => {
                    const pct = Math.round(((u.total_plays || 0) / maxU) * 100);
                    return `<div style="display:flex;align-items:center;gap:0.5rem;margin-bottom:0.35rem;">
                        <span style="flex-shrink:0;width:5rem;font-size:0.7rem;opacity:0.5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right;">${escapeHtml(u.display_name || u.email?.split('@')[0] || 'User')}</span>
                        <div style="flex:1;height:16px;background:rgba(255,255,255,0.04);border-radius:3px;overflow:hidden;">
                            <div style="height:100%;width:${pct}%;background:linear-gradient(90deg,rgba(168,85,247,0.5),rgba(236,72,153,0.4));border-radius:3px;transition:width 0.5s;"></div>
                        </div>
                        <span style="flex-shrink:0;width:2rem;font-size:0.68rem;font-weight:600;opacity:0.6;">${u.total_plays || 0}</span>
                    </div>`;
                }).join('');
            }

            // ── Signups Bar Chart ──
            const signupsBars = document.getElementById('admin-signups-bars');
            if (signupsBars) {
                const months = {};
                users.forEach(u => {
                    if (!u.created_at) return;
                    const m = u.created_at.slice(0, 7);
                    months[m] = (months[m] || 0) + 1;
                });
                const signupsData = Object.entries(months).sort().slice(-8).map(([m, c]) => ({
                    label: new Date(m + '-01').toLocaleDateString('en', { month: 'short', year: '2-digit' }),
                    value: c,
                }));
                const maxS = Math.max(...signupsData.map(d => d.value), 1);
                signupsBars.innerHTML = signupsData.map(d => {
                    const pct = Math.round((d.value / maxS) * 100);
                    return `<div style="display:flex;align-items:center;gap:0.5rem;margin-bottom:0.35rem;">
                        <span style="flex-shrink:0;width:4rem;font-size:0.7rem;opacity:0.5;text-align:right;">${escapeHtml(d.label)}</span>
                        <div style="flex:1;height:16px;background:rgba(255,255,255,0.04);border-radius:3px;overflow:hidden;">
                            <div style="height:100%;width:${pct}%;background:linear-gradient(90deg,rgba(6,182,212,0.5),rgba(34,197,94,0.4));border-radius:3px;transition:width 0.5s;"></div>
                        </div>
                        <span style="flex-shrink:0;width:1.5rem;font-size:0.68rem;font-weight:600;opacity:0.6;">${d.value}</span>
                    </div>`;
                }).join('');
            }

        } catch (err) {
            console.error('[admin] overview error:', err);
            document.getElementById('admin-total-users').textContent = '!';
        }

        // ── Messaging Tab ──
        const categoryLabels = { feature: 'New Feature', bugfix: 'Bug Fix', improvement: 'Improvement', security: 'Security' };
        const categoryColors = { feature: '#a855f7', bugfix: '#ef4444', improvement: '#22c55e', security: '#f97316' };

        // Load messaging stats
        const loadMsgStats = async () => {
            try {
                const s = await adminFetch('/api/admin/messaging-stats');
                if (s && !s.error) {
                    document.getElementById('msg-stat-updates').textContent = s.active_updates + '/' + s.total_updates;
                    document.getElementById('msg-stat-anns').textContent = s.active_announcements + '/' + s.total_announcements;
                    document.getElementById('msg-stat-impressions').textContent = s.total_impressions;
                    document.getElementById('msg-stat-ctr').textContent = s.overall_ctr + '%';
                }
            } catch (e) { console.warn('[msg-stats]', e); }
        };

        // Sub-tab switching within Messaging
        document.querySelectorAll('.msg-sub-tab').forEach(btn => {
            btn.onclick = () => {
                document.querySelectorAll('.msg-sub-tab').forEach(b => {
                    const active = b === btn;
                    b.classList.toggle('active', active);
                    b.style.background = active ? (b.dataset.msgTab === 'updates' ? 'rgba(168,85,247,0.15)' : 'rgba(59,130,246,0.15)') : 'rgba(255,255,255,0.04)';
                    b.style.borderColor = active ? (b.dataset.msgTab === 'updates' ? 'rgba(168,85,247,0.25)' : 'rgba(59,130,246,0.25)') : 'rgba(255,255,255,0.08)';
                    b.style.color = active ? (b.dataset.msgTab === 'updates' ? '#c084fc' : '#60a5fa') : 'var(--muted-foreground)';
                    b.style.fontWeight = active ? '600' : '500';
                });
                document.getElementById('msg-panel-updates').style.display = btn.dataset.msgTab === 'updates' ? '' : 'none';
                document.getElementById('msg-panel-announcements').style.display = btn.dataset.msgTab === 'announcements' ? '' : 'none';
            };
        });

        // ── Version Tag Input ──
        const _getVersionChips = () => {
            const chips = document.querySelectorAll('#admin-update-versions-container .version-chip');
            return Array.from(chips).map(c => c.dataset.version);
        };
        const _addVersionChip = (ver) => {
            ver = ver.trim();
            if (!ver || _getVersionChips().includes(ver)) return;
            const container = document.getElementById('admin-update-versions-container');
            const input = document.getElementById('admin-update-version-input');
            const chip = document.createElement('span');
            chip.className = 'version-chip';
            chip.dataset.version = ver;
            chip.innerHTML = `${ver}<button type="button">&times;</button>`;
            chip.querySelector('button').onclick = () => chip.remove();
            container.insertBefore(chip, input);
            input.value = '';
        };
        const _clearVersionChips = () => {
            document.querySelectorAll('#admin-update-versions-container .version-chip').forEach(c => c.remove());
        };
        const _setVersionChips = (arr) => {
            _clearVersionChips();
            if (Array.isArray(arr)) arr.forEach(v => _addVersionChip(v));
        };
        document.getElementById('admin-update-version-input').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                _addVersionChip(e.target.value);
            }
        });

        // ── Updates CRUD ──
        const loadUpdates = async () => {
            const list = document.getElementById('admin-updates-list');
            try {
                const updates = await adminFetch('/api/admin/updates');
                if (!Array.isArray(updates) || !updates.length) {
                    list.innerHTML = '<p style="font-size:0.8rem;opacity:0.4;text-align:center;padding:1rem 0;">No updates yet.</p>';
                    return;
                }
                list.innerHTML = updates.map(u => `
                    <div style="display:flex;align-items:flex-start;gap:0.65rem;padding:0.7rem;background:rgba(255,255,255,0.03);border-radius:10px;border-left:3px solid ${categoryColors[u.category] || '#a855f7'};">
                        <div style="flex:1;min-width:0;">
                            <div style="display:flex;align-items:center;gap:0.4rem;margin-bottom:0.15rem;">
                                <p style="margin:0;font-size:0.82rem;font-weight:600;">${escapeHtml(u.title)}</p>
                                <span style="font-size:0.55rem;padding:0.1rem 0.35rem;border-radius:4px;background:${u.is_active ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.12)'};color:${u.is_active ? '#22c55e' : '#ef4444'};font-weight:600;">${u.is_active ? 'LIVE' : 'OFF'}</span>
                                <span style="font-size:0.55rem;padding:0.1rem 0.35rem;border-radius:4px;background:rgba(255,255,255,0.06);color:var(--muted-foreground);font-weight:500;">${categoryLabels[u.category] || u.category}</span>
                            </div>
                            ${u.message ? `<p style="margin:0.2rem 0 0;font-size:0.75rem;opacity:0.5;line-height:1.35;">${escapeHtml(u.message)}</p>` : ''}
                            <div style="display:flex;align-items:center;gap:0.6rem;margin-top:0.3rem;flex-wrap:wrap;">
                                <span style="font-size:0.6rem;opacity:0.2;">${new Date(u.created_at).toLocaleDateString()}</span>
                                <span style="font-size:0.6rem;opacity:0.35;color:#a78bfa;">👁 ${u.impressions || 0}</span>
                                <span style="font-size:0.6rem;opacity:0.35;color:#60a5fa;">🖱 ${u.clicks || 0}</span>
                                <span style="font-size:0.6rem;opacity:0.35;color:#22c55e;">${u.ctr || 0}% CTR</span>
                                ${(u.target_versions && u.target_versions.length) ? u.target_versions.map(v => `<span style="font-size:0.55rem;padding:0.1rem 0.35rem;border-radius:4px;background:rgba(168,85,247,0.12);color:#c084fc;font-weight:600;">v${escapeHtml(v)}</span>`).join('') : '<span style="font-size:0.55rem;opacity:0.25;">all versions</span>'}
                            </div>
                        </div>
                        <div style="display:flex;gap:0.25rem;flex-shrink:0;">
                            <button class="admin-edit-update-btn" data-id="${u.id}" data-json='${JSON.stringify(u).replace(/'/g, '&#39;')}' style="background:rgba(168,85,247,0.1);border:1px solid rgba(168,85,247,0.2);color:#c084fc;cursor:pointer;font-size:0.65rem;padding:0.25rem 0.5rem;border-radius:6px;">Edit</button>
                            <button class="admin-delete-update-btn" data-id="${u.id}" style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);color:#ef4444;cursor:pointer;font-size:0.65rem;padding:0.25rem 0.5rem;border-radius:6px;">Del</button>
                        </div>
                    </div>`).join('');
                list.querySelectorAll('.admin-delete-update-btn').forEach(btn => {
                    btn.onclick = async () => {
                        if (!confirm('Delete this update?')) return;
                        await adminFetch('/api/admin/updates/delete', { method: 'POST', body: JSON.stringify({ id: btn.dataset.id }) });
                        showNotification('Update deleted');
                        loadUpdates(); loadMsgStats();
                    };
                });
                list.querySelectorAll('.admin-edit-update-btn').forEach(btn => {
                    btn.onclick = () => {
                        const u = JSON.parse(btn.dataset.json);
                        document.getElementById('admin-update-edit-id').value = u.id;
                        document.getElementById('admin-update-title').value = u.title || '';
                        document.getElementById('admin-update-message').value = u.message || '';
                        document.getElementById('admin-update-link').value = u.link || '';
                        document.getElementById('admin-update-category').value = u.category || 'feature';
                        _setVersionChips(u.target_versions || []);
                        document.getElementById('admin-update-form-title').textContent = 'Edit Update';
                        document.getElementById('admin-update-cancel-edit').style.display = '';
                        document.getElementById('admin-update-submit').textContent = 'Save Changes';
                    };
                });
            } catch (e) {
                list.innerHTML = `<p style="color:#ef4444;font-size:0.8rem;">Error: ${escapeHtml(e.message)}</p>`;
            }
        };

        // Cancel edit mode for updates
        document.getElementById('admin-update-cancel-edit').onclick = () => {
            document.getElementById('admin-update-edit-id').value = '';
            document.getElementById('admin-update-title').value = '';
            document.getElementById('admin-update-message').value = '';
            document.getElementById('admin-update-link').value = '';
            document.getElementById('admin-update-category').value = 'feature';
            _clearVersionChips();
            document.getElementById('admin-update-form-title').textContent = 'New Update';
            document.getElementById('admin-update-cancel-edit').style.display = 'none';
            document.getElementById('admin-update-submit').textContent = 'Publish';
        };

        // Update preview
        document.getElementById('admin-update-preview-btn').onclick = () => {
            const prev = document.getElementById('admin-update-preview');
            const title = document.getElementById('admin-update-title').value.trim();
            const msg = document.getElementById('admin-update-message').value.trim();
            if (!title) { showNotification('Enter a title first'); return; }
            document.getElementById('admin-update-preview-text').textContent = title + (msg ? ' — ' + msg : '');
            prev.style.display = prev.style.display === 'none' ? '' : 'none';
        };

        // Submit update (create or edit)
        document.getElementById('admin-update-submit').onclick = async () => {
            const editId = document.getElementById('admin-update-edit-id').value;
            const title = document.getElementById('admin-update-title').value.trim();
            const message = document.getElementById('admin-update-message').value.trim();
            const link = document.getElementById('admin-update-link').value.trim();
            const category = document.getElementById('admin-update-category').value;
            const target_versions = _getVersionChips();
            if (!title) { showNotification('Title is required'); return; }
            try {
                const endpoint = editId ? '/api/admin/updates/edit' : '/api/admin/updates';
                const payload = editId
                    ? { id: editId, title, message, link, category, target_versions }
                    : { title, message, link, category, target_versions };
                const res = await adminFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });
                if (res.error) throw new Error(res.error);
                showNotification(editId ? 'Update saved!' : 'Update posted!');
                document.getElementById('admin-update-cancel-edit').click();
                loadUpdates(); loadMsgStats();
            } catch (e) { showNotification('Failed: ' + e.message); }
        };

        await loadUpdates();

        // ── Announcements CRUD ──
        // Type selector
        document.querySelectorAll('.ann-type-btn').forEach(btn => {
            btn.onclick = () => {
                document.querySelectorAll('.ann-type-btn').forEach(b => {
                    const active = b === btn;
                    b.classList.toggle('active', active);
                    b.style.background = active ? 'rgba(59,130,246,0.15)' : 'rgba(255,255,255,0.04)';
                    b.style.borderColor = active ? 'rgba(59,130,246,0.3)' : 'rgba(255,255,255,0.08)';
                    b.style.color = active ? '#60a5fa' : 'var(--muted-foreground)';
                    b.style.fontWeight = active ? '600' : '500';
                });
                document.getElementById('admin-ann-type-val').value = btn.dataset.type;
            };
        });

        // Gradient preset selector
        document.querySelectorAll('.grad-preset').forEach(p => {
            p.onclick = () => {
                document.querySelectorAll('.grad-preset').forEach(g => { g.style.borderColor = 'transparent'; g.classList.remove('active'); });
                p.style.borderColor = '#c084fc';
                p.classList.add('active');
                document.getElementById('admin-ann-grad-start').value = p.dataset.start;
                document.getElementById('admin-ann-grad-end').value = p.dataset.end;
                document.getElementById('admin-ann-grad-preview').style.background = `linear-gradient(135deg,${p.dataset.start},${p.dataset.end})`;
            };
        });
        // Custom gradient hex inputs
        ['admin-ann-grad-start', 'admin-ann-grad-end'].forEach(id => {
            document.getElementById(id).oninput = () => {
                const s = document.getElementById('admin-ann-grad-start').value;
                const e = document.getElementById('admin-ann-grad-end').value;
                document.getElementById('admin-ann-grad-preview').style.background = `linear-gradient(135deg,${s},${e})`;
                document.querySelectorAll('.grad-preset').forEach(g => { g.style.borderColor = 'transparent'; g.classList.remove('active'); });
            };
        });

        // Add CTA row
        document.getElementById('admin-ann-add-cta').onclick = () => {
            const container = document.getElementById('admin-ann-ctas');
            if (container.querySelectorAll('.cta-row').length >= 3) { showNotification('Max 3 CTA buttons'); return; }
            const row = document.createElement('div');
            row.className = 'cta-row';
            row.style.cssText = 'display:flex;gap:0.35rem;';
            row.innerHTML = `<input type="text" placeholder="Button text" class="cta-text" style="flex:1;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:0.4rem 0.6rem;color:var(--foreground);font-size:0.75rem;font-family:inherit;outline:none;" /><input type="url" placeholder="URL" class="cta-url" style="flex:1.5;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:0.4rem 0.6rem;color:var(--foreground);font-size:0.75rem;font-family:inherit;outline:none;" /><button style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);color:#ef4444;cursor:pointer;font-size:0.7rem;padding:0.25rem 0.4rem;border-radius:6px;" onclick="this.parentElement.remove()">×</button>`;
            container.appendChild(row);
        };

        // Announcement preview
        document.getElementById('admin-ann-preview-btn').onclick = () => {
            const prev = document.getElementById('admin-ann-preview');
            const title = document.getElementById('admin-ann-title').value.trim();
            if (!title) { showNotification('Enter a title first'); return; }
            const gs = document.getElementById('admin-ann-grad-start').value;
            const ge = document.getElementById('admin-ann-grad-end').value;
            prev.style.background = `linear-gradient(135deg,${gs},${ge})`;
            prev.style.boxShadow = `0 0 30px ${gs}33`;
            document.getElementById('admin-ann-preview-tag').textContent = document.getElementById('admin-ann-tag').value;
            document.getElementById('admin-ann-preview-title').textContent = title;
            document.getElementById('admin-ann-preview-body').textContent = document.getElementById('admin-ann-body').value.trim();
            // CTA buttons
            const ctaContainer = document.getElementById('admin-ann-preview-ctas');
            ctaContainer.innerHTML = '';
            document.querySelectorAll('#admin-ann-ctas .cta-row').forEach(row => {
                const text = row.querySelector('.cta-text').value.trim();
                if (text) {
                    ctaContainer.innerHTML += `<span style="font-size:0.68rem;font-weight:600;padding:0.3rem 0.65rem;border-radius:6px;background:rgba(0,0,0,0.2);color:#fff;cursor:pointer;">${escapeHtml(text)}</span>`;
                }
            });
            prev.style.display = prev.style.display === 'none' ? '' : 'none';
        };

        const loadAnnouncements = async () => {
            const list = document.getElementById('admin-announcements-list');
            try {
                const anns = await adminFetch('/api/admin/announcements');
                if (!Array.isArray(anns) || !anns.length) {
                    list.innerHTML = '<p style="font-size:0.8rem;opacity:0.4;text-align:center;padding:1rem 0;">No announcements yet.</p>';
                    return;
                }
                list.innerHTML = anns.map(a => {
                    const isActive = a.is_active && (!a.ends_at || new Date(a.ends_at) > new Date());
                    const gs = a.gradient_start || '#a855f7';
                    const ge = a.gradient_end || '#ec4899';
                    // Extract first line/sentence for preview (clean one-liner)
                    let bodyPreview = '';
                    if (a.body) {
                        const firstLine = a.body.split('\n')[0].trim();
                        const firstSentence = firstLine.split(/[.!?]/)[0].trim();
                        bodyPreview = firstSentence || firstLine;
                        // Limit to 60 chars for clean preview
                        if (bodyPreview.length > 60) {
                            bodyPreview = bodyPreview.slice(0, 57) + '...';
                        }
                    }
                    return `
                    <div style="display:flex;align-items:flex-start;gap:0.65rem;padding:0.7rem;background:rgba(255,255,255,0.03);border-radius:10px;border-left:3px solid ${gs};">
                        <div style="width:32px;height:32px;border-radius:8px;background:linear-gradient(135deg,${gs},${ge});flex-shrink:0;"></div>
                        <div style="flex:1;min-width:0;">
                            <div style="display:flex;align-items:center;gap:0.35rem;margin-bottom:0.1rem;flex-wrap:wrap;">
                                <span style="font-size:0.5rem;padding:0.1rem 0.3rem;border-radius:3px;background:rgba(255,255,255,0.08);color:var(--muted-foreground);font-weight:600;letter-spacing:0.04em;">${escapeHtml(a.tag || 'NEW')}</span>
                                <span style="font-size:0.5rem;padding:0.1rem 0.3rem;border-radius:3px;background:rgba(255,255,255,0.05);color:var(--muted-foreground);font-weight:500;text-transform:capitalize;">${escapeHtml(a.type || 'announcement')}</span>
                                <span style="font-size:0.55rem;padding:0.1rem 0.3rem;border-radius:4px;background:${isActive ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.12)'};color:${isActive ? '#22c55e' : '#ef4444'};font-weight:600;">${isActive ? 'LIVE' : 'ENDED'}</span>
                            </div>
                            <p style="margin:0;font-size:0.82rem;font-weight:600;">${escapeHtml(a.title)}</p>
                            ${bodyPreview ? `<p style="margin:0.15rem 0 0;font-size:0.7rem;opacity:0.5;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(bodyPreview)}</p>` : ''}
                            <div style="display:flex;align-items:center;gap:0.5rem;margin-top:0.25rem;flex-wrap:wrap;">
                                <span style="font-size:0.58rem;opacity:0.2;">${new Date(a.created_at).toLocaleDateString()}</span>
                                <span style="font-size:0.58rem;opacity:0.2;">${a.frequency === 'always' ? '∞' : a.frequency?.replace('once_per_', '1/')}</span>
                                <span style="font-size:0.58rem;opacity:0.35;color:#a78bfa;">👁 ${a.impressions || 0}</span>
                                <span style="font-size:0.58rem;opacity:0.35;color:#60a5fa;">🖱 ${a.clicks || 0}</span>
                                <span style="font-size:0.58rem;opacity:0.35;color:#22c55e;">${a.ctr || 0}%</span>
                            </div>
                        </div>
                        <div style="display:flex;gap:0.25rem;flex-shrink:0;flex-direction:column;">
                            <button class="admin-edit-ann-btn" data-id="${a.id}" data-json='${JSON.stringify(a).replace(/'/g, '&#39;')}' style="background:rgba(59,130,246,0.1);border:1px solid rgba(59,130,246,0.2);color:#60a5fa;cursor:pointer;font-size:0.65rem;padding:0.25rem 0.5rem;border-radius:6px;">Edit</button>
                            <button class="admin-toggle-ann-btn" data-id="${a.id}" data-active="${a.is_active}" style="background:${a.is_active ? 'rgba(239,68,68,0.1)' : 'rgba(34,197,94,0.1)'};border:1px solid ${a.is_active ? 'rgba(239,68,68,0.2)' : 'rgba(34,197,94,0.2)'};color:${a.is_active ? '#ef4444' : '#22c55e'};cursor:pointer;font-size:0.65rem;padding:0.25rem 0.5rem;border-radius:6px;">${a.is_active ? 'Pause' : 'Resume'}</button>
                            <button class="admin-delete-ann-btn" data-id="${a.id}" style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);color:#ef4444;cursor:pointer;font-size:0.65rem;padding:0.25rem 0.5rem;border-radius:6px;">Del</button>
                        </div>
                    </div>`;
                }).join('');
                list.querySelectorAll('.admin-delete-ann-btn').forEach(btn => {
                    btn.onclick = async () => {
                        if (!confirm('Delete this announcement?')) return;
                        await adminFetch('/api/admin/announcements/delete', { method: 'POST', body: JSON.stringify({ id: btn.dataset.id }) });
                        showNotification('Announcement deleted');
                        loadAnnouncements(); loadMsgStats();
                    };
                });
                list.querySelectorAll('.admin-toggle-ann-btn').forEach(btn => {
                    btn.onclick = async () => {
                        const id = btn.dataset.id;
                        const currentActive = btn.dataset.active === 'true';
                        const newActive = !currentActive;
                        try {
                            await adminFetch('/api/admin/announcements/edit', { 
                                method: 'POST', 
                                body: JSON.stringify({ id, is_active: newActive }) 
                            });
                            showNotification(newActive ? 'Announcement resumed' : 'Announcement paused');
                            loadAnnouncements(); loadMsgStats();
                        } catch (e) {
                            showNotification('Failed to toggle: ' + e.message);
                        }
                    };
                });
                list.querySelectorAll('.admin-edit-ann-btn').forEach(btn => {
                    btn.onclick = () => {
                        const a = JSON.parse(btn.dataset.json);
                        document.getElementById('admin-ann-edit-id').value = a.id;
                        document.getElementById('admin-ann-title').value = a.title || '';
                        document.getElementById('admin-ann-body').value = a.body || '';
                        document.getElementById('admin-ann-link').value = a.link || '';
                        document.getElementById('admin-ann-image').value = a.image_url || '';
                        document.getElementById('admin-ann-tag').value = a.tag || 'NEW';
                        document.getElementById('admin-ann-grad-start').value = a.gradient_start || '#a855f7';
                        document.getElementById('admin-ann-grad-end').value = a.gradient_end || '#ec4899';
                        document.getElementById('admin-ann-grad-preview').style.background = `linear-gradient(135deg,${a.gradient_start || '#a855f7'},${a.gradient_end || '#ec4899'})`;
                        document.getElementById('admin-ann-frequency').value = a.frequency || 'always';
                        if (a.ends_at) document.getElementById('admin-ann-end').value = new Date(a.ends_at).toISOString().slice(0, 16);
                        document.getElementById('admin-ann-type-val').value = a.type || 'announcement';
                        // Set type buttons
                        document.querySelectorAll('.ann-type-btn').forEach(b => {
                            const active = b.dataset.type === (a.type || 'announcement');
                            b.classList.toggle('active', active);
                            b.style.background = active ? 'rgba(59,130,246,0.15)' : 'rgba(255,255,255,0.04)';
                            b.style.borderColor = active ? 'rgba(59,130,246,0.3)' : 'rgba(255,255,255,0.08)';
                            b.style.color = active ? '#60a5fa' : 'var(--muted-foreground)';
                        });
                        // Set CTAs
                        const ctaContainer = document.getElementById('admin-ann-ctas');
                        ctaContainer.innerHTML = '';
                        const ctas = Array.isArray(a.cta_buttons) ? a.cta_buttons : [];
                        if (!ctas.length) ctas.push({ text: '', url: '' });
                        ctas.forEach((c, i) => {
                            ctaContainer.innerHTML += `<div style="display:flex;gap:0.35rem;" class="cta-row"><input type="text" placeholder="Button text" class="cta-text" value="${escapeHtml(c.text || '')}" style="flex:1;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:0.4rem 0.6rem;color:var(--foreground);font-size:0.75rem;font-family:inherit;outline:none;" /><input type="url" placeholder="URL" class="cta-url" value="${escapeHtml(c.url || '')}" style="flex:1.5;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:0.4rem 0.6rem;color:var(--foreground);font-size:0.75rem;font-family:inherit;outline:none;" />${i > 0 ? '<button style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);color:#ef4444;cursor:pointer;font-size:0.7rem;padding:0.25rem 0.4rem;border-radius:6px;" onclick="this.parentElement.remove()">×</button>' : ''}</div>`;
                        });
                        document.getElementById('admin-ann-form-title').textContent = 'Edit Announcement';
                        document.getElementById('admin-ann-cancel-edit').style.display = '';
                        document.getElementById('admin-ann-submit').textContent = 'Save Changes';
                    };
                });
            } catch (e) {
                list.innerHTML = `<p style="color:#ef4444;font-size:0.8rem;">Error: ${escapeHtml(e.message)}</p>`;
            }
        };

        // Cancel edit mode for announcements
        document.getElementById('admin-ann-cancel-edit').onclick = () => {
            document.getElementById('admin-ann-edit-id').value = '';
            document.getElementById('admin-ann-title').value = '';
            document.getElementById('admin-ann-body').value = '';
            document.getElementById('admin-ann-link').value = '';
            document.getElementById('admin-ann-image').value = '';
            document.getElementById('admin-ann-tag').value = 'NEW';
            document.getElementById('admin-ann-grad-start').value = '#a855f7';
            document.getElementById('admin-ann-grad-end').value = '#ec4899';
            document.getElementById('admin-ann-grad-preview').style.background = 'linear-gradient(135deg,#a855f7,#ec4899)';
            document.getElementById('admin-ann-frequency').value = 'always';
            document.getElementById('admin-ann-end').value = '';
            document.getElementById('admin-ann-type-val').value = 'announcement';
            document.querySelectorAll('.ann-type-btn').forEach((b, i) => {
                b.classList.toggle('active', i === 0);
                b.style.background = i === 0 ? 'rgba(59,130,246,0.15)' : 'rgba(255,255,255,0.04)';
                b.style.borderColor = i === 0 ? 'rgba(59,130,246,0.3)' : 'rgba(255,255,255,0.08)';
                b.style.color = i === 0 ? '#60a5fa' : 'var(--muted-foreground)';
            });
            // Reset CTAs
            document.getElementById('admin-ann-ctas').innerHTML = '<div style="display:flex;gap:0.35rem;" class="cta-row"><input type="text" placeholder="Button text" class="cta-text" style="flex:1;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:0.4rem 0.6rem;color:var(--foreground);font-size:0.75rem;font-family:inherit;outline:none;" /><input type="url" placeholder="URL" class="cta-url" style="flex:1.5;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:0.4rem 0.6rem;color:var(--foreground);font-size:0.75rem;font-family:inherit;outline:none;" /></div>';
            document.getElementById('admin-ann-form-title').textContent = 'New Announcement';
            document.getElementById('admin-ann-cancel-edit').style.display = 'none';
            document.getElementById('admin-ann-submit').textContent = 'Publish';
            document.querySelectorAll('.grad-preset').forEach((g, i) => { g.style.borderColor = i === 0 ? '#c084fc' : 'transparent'; g.classList.toggle('active', i === 0); });
        };

        // Submit announcement (create or edit)
        document.getElementById('admin-ann-submit').onclick = async () => {
            const editId = document.getElementById('admin-ann-edit-id').value;
            const title = document.getElementById('admin-ann-title').value.trim();
            const body = document.getElementById('admin-ann-body').value.trim();
            const link = document.getElementById('admin-ann-link').value.trim();
            const image_url = document.getElementById('admin-ann-image').value.trim();
            const type = document.getElementById('admin-ann-type-val').value;
            const tag = document.getElementById('admin-ann-tag').value;
            const gradient_start = document.getElementById('admin-ann-grad-start').value.trim();
            const gradient_end = document.getElementById('admin-ann-grad-end').value.trim();
            const frequency = document.getElementById('admin-ann-frequency').value;
            const ends_at_val = document.getElementById('admin-ann-end').value;
            const ends_at = ends_at_val ? new Date(ends_at_val).toISOString() : null;
            // Collect CTAs
            const cta_buttons = [];
            document.querySelectorAll('#admin-ann-ctas .cta-row').forEach(row => {
                const text = row.querySelector('.cta-text').value.trim();
                const url = row.querySelector('.cta-url').value.trim();
                if (text) cta_buttons.push({ text, url });
            });
            if (!title) { showNotification('Title is required'); return; }
            try {
                const endpoint = editId ? '/api/admin/announcements/edit' : '/api/admin/announcements';
                const payload = { title, body, link, image_url, type, tag, gradient_start, gradient_end, cta_buttons, frequency, ends_at };
                if (editId) payload.id = editId;
                const res = await adminFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });
                if (res.error) throw new Error(res.error);
                showNotification(editId ? 'Announcement saved!' : 'Announcement posted!');
                document.getElementById('admin-ann-cancel-edit').click();
                loadAnnouncements(); loadMsgStats();
            } catch (e) { showNotification('Failed: ' + e.message); }
        };

        await loadAnnouncements();
        await loadMsgStats();
    }

    /** Render a simple HTML bar chart replacing a canvas element */
    _renderAdminBarChart(canvasId, title, data) {
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;
        const container = canvas.parentElement;
        canvas.style.display = 'none';

        // Remove any previously rendered chart
        container.querySelector('.admin-html-chart')?.remove();

        if (!data || !data.length) {
            const empty = document.createElement('p');
            empty.className = 'admin-html-chart';
            empty.style.cssText = 'font-size:0.78rem;opacity:0.3;text-align:center;padding:1.5rem 0;';
            empty.textContent = 'No data yet';
            container.appendChild(empty);
            return;
        }

        // Update the title label
        const titleEl = container.querySelector('p');
        if (titleEl && title) titleEl.textContent = title;

        const maxVal = Math.max(...data.map(d => d.value), 1);
        const chart = document.createElement('div');
        chart.className = 'admin-html-chart';
        chart.style.cssText = 'display:flex;flex-direction:column;gap:0.4rem;';
        data.forEach(d => {
            const pct = Math.round((d.value / maxVal) * 100);
            chart.innerHTML += `
                <div style="display:flex;align-items:center;gap:0.5rem;">
                    <span style="flex-shrink:0;width:5.5rem;font-size:0.72rem;opacity:0.55;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right;">${escapeHtml(String(d.label))}</span>
                    <div style="flex:1;height:18px;background:rgba(255,255,255,0.04);border-radius:4px;overflow:hidden;">
                        <div style="height:100%;width:${pct}%;background:linear-gradient(90deg,rgba(168,85,247,0.5),rgba(236,72,153,0.4));border-radius:4px;transition:width 0.5s;min-width:${d.value > 0 ? '2px' : '0'};"></div>
                    </div>
                    <span style="flex-shrink:0;width:2.5rem;font-size:0.72rem;font-weight:600;opacity:0.7;">${d.value}</span>
                </div>`;
        });
        container.appendChild(chart);
    }

    // ===== Database Control Tab =====
    async _renderAdminDatabaseTab(adminFetch) {
        // Load database stats
        const loadDbStats = async () => {
            try {
                const stats = await adminFetch('/api/admin/db-stats');
                if (stats && !stats.error) {
                    // Database size
                    const dbSizeMB = stats.database_size_mb || 0;
                    const dbSizePercent = Math.min(stats.database_size_percent || 0, 100);
                    document.getElementById('admin-db-size-text').textContent = `${dbSizeMB.toFixed(1)} MB`;
                    document.getElementById('admin-db-size-percent').textContent = `${dbSizePercent.toFixed(1)}%`;
                    
                    // Update progress bar with color coding
                    const dbBar = document.getElementById('admin-db-size-bar');
                    dbBar.style.width = `${dbSizePercent}%`;
                    if (dbSizePercent >= 90) {
                        dbBar.style.background = '#ef4444';
                    } else if (dbSizePercent >= 70) {
                        dbBar.style.background = '#eab308';
                    } else {
                        dbBar.style.background = '#22c55e';
                    }

                    // Listening events count
                    const eventsCount = stats.listening_events || 0;
                    const eventsPercent = Math.min(stats.listening_events_percent || 0, 100);
                    document.getElementById('admin-events-count-text').textContent = eventsCount.toLocaleString();
                    document.getElementById('admin-events-percent').textContent = `${eventsPercent.toFixed(1)}%`;
                    
                    // Update progress bar with color coding
                    const eventsBar = document.getElementById('admin-events-bar');
                    eventsBar.style.width = `${eventsPercent}%`;
                    if (eventsPercent >= 90) {
                        eventsBar.style.background = '#ef4444';
                    } else if (eventsPercent >= 70) {
                        eventsBar.style.background = '#eab308';
                    } else {
                        eventsBar.style.background = '#22c55e';
                    }

                    // Last archive info
                    if (stats.last_archive_at) {
                        const lastArchive = new Date(stats.last_archive_at);
                        document.getElementById('admin-last-archive-date').textContent = lastArchive.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
                    } else {
                        document.getElementById('admin-last-archive-date').textContent = 'Never';
                    }
                    document.getElementById('admin-last-archive-rows').textContent = `${(stats.total_archived_rows || 0).toLocaleString()} rows archived`;

                    // Next archive countdown (7 days from last archive or now)
                    const lastArchiveDate = stats.last_archive_at ? new Date(stats.last_archive_at) : new Date();
                    const nextArchiveDate = new Date(lastArchiveDate);
                    nextArchiveDate.setDate(nextArchiveDate.getDate() + 7);
                    const now = new Date();
                    const diffMs = nextArchiveDate - now;
                    if (diffMs > 0) {
                        const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
                        const hours = Math.floor((diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
                        document.getElementById('admin-next-archive-countdown').textContent = `${days}d ${hours}h`;
                    } else {
                        document.getElementById('admin-next-archive-countdown').textContent = 'Due now';
                    }

                    // Show warning if shouldArchive flag is set
                    if (stats.shouldArchive) {
                        const warning = document.createElement('div');
                        warning.style.cssText = 'background:rgba(239,68,68,0.15);border:1px solid rgba(239,68,68,0.3);border-radius:12px;padding:1rem;margin-bottom:1rem;';
                        warning.innerHTML = `
                            <div style="display:flex;align-items:center;gap:0.5rem;margin-bottom:0.5rem;">
                                <span style="font-size:1.2rem;">⚠️</span>
                                <p style="font-size:0.85rem;font-weight:600;margin:0;color:#ef4444;">Critical: Usage exceeds 90%</p>
                            </div>
                            <p style="font-size:0.75rem;opacity:0.7;margin:0 0 0.75rem;">Your database is approaching free tier limits. Archive now to free up space.</p>
                            <button id="admin-archive-critical-btn" style="background:#ef4444;border:none;color:#fff;font-size:0.72rem;font-weight:600;padding:0.5rem 1rem;border-radius:8px;cursor:pointer;font-family:inherit;">Archive Now</button>
                        `;
                        const dbControlTab = document.getElementById('admin-tab-database');
                        const firstChild = dbControlTab.firstElementChild;
                        if (firstChild && !dbControlTab.querySelector('#admin-critical-warning')) {
                            warning.id = 'admin-critical-warning';
                            dbControlTab.insertBefore(warning, firstChild);
                        }
                    }
                }
            } catch (e) {
                console.warn('[db-stats]', e);
            }
        };

        // Load Telegram status
        const loadTelegramStatus = async () => {
            const statusEl = document.getElementById('admin-tg-status-indicator');
            const statusText = document.getElementById('admin-tg-status-text');
            statusEl.style.background = 'rgba(255,255,255,0.2)';
            statusText.textContent = 'Checking...';
            statusText.style.opacity = '0.6';

            try {
                const result = await adminFetch('/api/admin/telegram/test', { method: 'POST' });
                if (result && result.ok) {
                    statusEl.style.background = '#22c55e';
                    statusText.textContent = `Connected (${result.bot_name || 'Bot'})`;
                    statusText.style.opacity = '1';
                } else {
                    statusEl.style.background = '#ef4444';
                    statusText.textContent = result?.error || 'Connection failed';
                    statusText.style.opacity = '0.8';
                }
            } catch (e) {
                statusEl.style.background = '#ef4444';
                statusText.textContent = 'Error checking status';
                statusText.style.opacity = '0.8';
            }
        };

        // Load archive history
        const loadArchiveHistory = async () => {
            try {
                const history = await adminFetch('/api/admin/archive/history');
                const container = document.getElementById('admin-archive-history');
                if (!Array.isArray(history) || history.length === 0) {
                    container.innerHTML = '<p style="font-size:0.8rem;opacity:0.4;text-align:center;padding:1rem 0;">No archives yet</p>';
                    return;
                }

                container.innerHTML = history.map(arch => {
                    const date = new Date(arch.created_at);
                    const statusColor = arch.status === 'completed' ? '#22c55e' : arch.status === 'failed' ? '#ef4444' : '#eab308';
                    return `
                        <div style="background:rgba(255,255,255,0.03);border-radius:10px;padding:0.75rem;border-left:3px solid ${statusColor};">
                            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.4rem;">
                                <span style="font-size:0.7rem;font-weight:600;opacity:0.8;">${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                                <span style="font-size:0.65rem;padding:0.2rem 0.5rem;border-radius:4px;background:rgba(255,255,255,0.1);text-transform:uppercase;font-weight:600;opacity:0.7;">${arch.status}</span>
                            </div>
                            <div style="display:flex;gap:1rem;font-size:0.7rem;opacity:0.6;">
                                <span>${arch.row_count?.toLocaleString() || 0} rows</span>
                                <span>${arch.file_size_kb || 0} KB</span>
                            </div>
                        </div>
                    `;
                }).join('');
            } catch (e) {
                console.warn('[archive-history]', e);
            }
        };

        // Wire up buttons
        document.getElementById('admin-tg-test-btn').onclick = () => loadTelegramStatus();
        
        const triggerArchive = async () => {
            const btn = document.getElementById('admin-archive-trigger-btn');
            const originalText = btn.textContent;
            btn.disabled = true;
            btn.textContent = 'Archiving...';
            btn.style.opacity = '0.6';

            try {
                const result = await adminFetch('/api/admin/archive/trigger', { method: 'POST' });
                if (result && result.success) {
                    btn.textContent = `Archived ${result.rows} rows, purged ${result.purged || 0}!`;
                    setTimeout(() => {
                        btn.textContent = originalText;
                        btn.disabled = false;
                        btn.style.opacity = '1';
                        loadDbStats();
                        loadArchiveHistory();
                    }, 2000);
                } else {
                    btn.textContent = result?.error || 'Archive failed';
                    setTimeout(() => {
                        btn.textContent = originalText;
                        btn.disabled = false;
                        btn.style.opacity = '1';
                    }, 3000);
                }
            } catch (e) {
                btn.textContent = 'Error';
                setTimeout(() => {
                    btn.textContent = originalText;
                    btn.disabled = false;
                    btn.style.opacity = '1';
                }, 2000);
            }
        };

        document.getElementById('admin-archive-trigger-btn').onclick = triggerArchive;
        
        // Wire up critical warning button if it exists
        setTimeout(() => {
            const criticalBtn = document.getElementById('admin-archive-critical-btn');
            if (criticalBtn) {
                criticalBtn.onclick = triggerArchive;
            }
        }, 100);

        // Load all data
        await Promise.all([loadDbStats(), loadTelegramStatus(), loadArchiveHistory()]);
    }

}

