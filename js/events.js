//js/events.js
import {
    SVG_PLAY,
    SVG_PAUSE,
    SVG_VOLUME,
    SVG_MUTE,
    REPEAT_MODE,
    trackDataStore,
    formatTime,
    SVG_BIN,
    getTrackArtists,
    copyToClipboard,
    openExternalUrl,
    hapticLight,
    hapticMedium,
} from './utils.js';
import { crossfadeSettings, equalizerSettings, visualizerSettings, downloadQualitySettings } from './storage.js';
import { showNotification, downloadTrackWithMetadata, downloadAlbumAsZip, downloadPlaylistAsZip } from './downloads.js';
import { updateTabTitle, navigate } from './router.js';
import { db } from './db.js';
import { syncManager } from './accounts/supabaseSync.js';
import { audioContextManager } from './audio-context.js';

export function initializePlayerEvents(player, audioPlayer, scrobbler, ui) {
    const playPauseBtn = document.querySelector('.now-playing-bar .play-pause-btn');
    const nextBtn = document.getElementById('next-btn');
    const prevBtn = document.getElementById('prev-btn');
    const shuffleBtn = document.getElementById('shuffle-btn');
    const repeatBtn = document.getElementById('repeat-btn');

    // History tracking
    let historyLoggedTrackId = null;

    audioPlayer.addEventListener('loadstart', () => {
        historyLoggedTrackId = null;
        _listeningEventLoggedId = null;
    });

    window.addEventListener('playback-gave-up', (e) => {
        const trackTitle = e.detail?.trackTitle || 'Track';
        console.warn(`[Playback] Gave up on "${trackTitle}"`);
    });

    // Sync UI with player state on load
    if (player.shuffleActive) {
        shuffleBtn.classList.add('active');
    }

    if (player.repeatMode && player.repeatMode !== REPEAT_MODE.OFF) {
        repeatBtn.classList.add('active');
        if (player.repeatMode === REPEAT_MODE.ONE) {
            repeatBtn.classList.add('repeat-one');
        }
        repeatBtn.title = player.repeatMode === REPEAT_MODE.ALL ? 'Repeat Queue' : 'Repeat One';
    } else {
        repeatBtn.title = 'Repeat';
    }

    audioPlayer.addEventListener('play', () => {
        // Reset error retry counter – track is playing successfully
        player._errorRetryCount = 0;
        player._playRetryCount = 0;

        // Only attach Web Audio EQ/Analyser graph when EQ or visualizer is actually enabled;
        // skipping createMediaElementSource keeps native playback hardware-buffered & glitch-free.
        if (equalizerSettings.isEnabled() || visualizerSettings.isEnabled()) {
            if (!audioContextManager.isReady()) {
                audioContextManager.init(audioPlayer);
            }
            audioContextManager.resume();
        }

        if (player.currentTrack) {
            // Scrobble
            if (scrobbler.isAuthenticated()) {
                scrobbler.updateNowPlaying(player.currentTrack);
            }

        }

        playPauseBtn.innerHTML = SVG_PAUSE;
        player.updateMediaSessionPlaybackState();
        player.updateMediaSessionPositionState();
        updateTabTitle(player);

        // If a crossfade was in progress, start fading in the new track
        if (player._isCrossfading) {
            player.startCrossfadeIn();
        }
    });

    audioPlayer.addEventListener('playing', () => {
        player.updateMediaSessionPlaybackState();
        player.updateMediaSessionPositionState();
    });

    audioPlayer.addEventListener('pause', () => {
        playPauseBtn.innerHTML = SVG_PLAY;
        player.updateMediaSessionPlaybackState();
        player.updateMediaSessionPositionState();
        player.cancelCrossfade(); // Cancel any crossfade if paused manually
    });

    audioPlayer.addEventListener('ended', () => {
        player.playNext();
    });

    let _lastHistoryCheck = 0;
    let _listeningEventLoggedId = null;
    const _progressFill = document.getElementById('progress-fill');
    const _currentTimeEl = document.getElementById('current-time');
    let _lastTimeText = '';
    const _syncProgressBar = () => {
        const { currentTime, duration } = audioPlayer;
        const isLive = player.currentTrack?.isRadio || !isFinite(duration);
        if (isLive) {
            _progressFill.style.width = '100%';
            _currentTimeEl.textContent = 'LIVE';
            const totalDurationEl = document.getElementById('total-duration');
            if (totalDurationEl) totalDurationEl.textContent = 'ON AIR';
            return;
        }
        if (!duration) return;
        _progressFill.style.width = `${(currentTime / duration) * 100}%`;
        const timeText = formatTime(currentTime);
        if (timeText !== _lastTimeText) {
            _currentTimeEl.textContent = timeText;
            _lastTimeText = timeText;
        }
    };
    audioPlayer.addEventListener('seeked', _syncProgressBar);
    audioPlayer.addEventListener('playing', _syncProgressBar);
    audioPlayer.addEventListener('timeupdate', () => {
        _syncProgressBar();

        const { currentTime, duration } = audioPlayer;

        if (crossfadeSettings.getEnabled() && !player._isCrossfading && player.repeatMode !== REPEAT_MODE.ONE) {
            const cfDuration = crossfadeSettings.getDuration();
            const remaining = duration - currentTime;
            if (cfDuration > 0 && remaining <= cfDuration && remaining > 0.5) {
                player.startCrossfadeOut(remaining);
            }
        }

        const now = Date.now();
        if (now - _lastHistoryCheck < 2000) return;
        _lastHistoryCheck = now;

        if (currentTime >= 10 && player.currentTrack && player.currentTrack.id !== historyLoggedTrackId) {
            const trackToLog = player.currentTrack;
            db.addToHistory(trackToLog).then(historyEntry => {
                historyLoggedTrackId = trackToLog.id;
                syncManager.syncHistoryItem(historyEntry);
                window.dispatchEvent(new CustomEvent('history-changed'));
                if (window.location.hash === '#recent') ui.renderRecentPage();
            }).catch(err => {
                console.error('[History] FAILED to save track:', trackToLog.title, err);
            });
        }
        if (currentTime >= 60 && player.currentTrack && player.currentTrack.id !== _listeningEventLoggedId) {
            _listeningEventLoggedId = player.currentTrack.id;
            syncManager.logListeningEvent(player.currentTrack);
        }
    });

    audioPlayer.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(player._pendingSeekTime) && player._pendingSeekTime > 0 && Number.isFinite(audioPlayer.duration) && audioPlayer.duration > 0) {
            const target = Math.min(player._pendingSeekTime, audioPlayer.duration);
            player._pendingSeekTime = null;
            try { audioPlayer.currentTime = target; } catch {}
        }
        const totalDurationEl = document.getElementById('total-duration');
        if (totalDurationEl) {
            if (player.currentTrack?.isRadio || !isFinite(audioPlayer.duration)) {
                totalDurationEl.textContent = 'ON AIR';
            } else {
                totalDurationEl.textContent = formatTime(audioPlayer.duration);
            }
        }
        player.updateMediaSessionPositionState();
    });

    let _stallTimer = null;
    const clearStallTimer = () => {
        if (_stallTimer) {
            clearTimeout(_stallTimer);
            _stallTimer = null;
        }
    };

    const isWithinSeekGrace = () =>
        audioPlayer.seeking || (Date.now() - (player._lastSeekAt || 0) < 3500);

    const recoverMidStream = async (reason) => {
        clearStallTimer();
        if (!player.currentTrack || player._isLoadingTrack || player.isFallbackRetry) return;
        const track = player.currentTrack;
        if (track.isLocal || track.isTracker || track.isRadio) return;

        // If error fired immediately during a seek abort, let a brief seek settle first
        if (reason === 'error' && isWithinSeekGrace()) {
            await new Promise((r) => setTimeout(r, 250));
            if (audioPlayer.readyState >= 2 && !audioPlayer.error) return;
        }

        player.isFallbackRetry = true;
        const resumeTime = Number.isFinite(player._pendingSeekTime)
            ? player._pendingSeekTime
            : (audioPlayer.currentTime || 0);
        const wasPaused = audioPlayer.paused;

        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                if (track.id) {
                    player.api.clearStreamCache(track.id);
                    player.preloadCache.delete(track.id);
                }
                const newStreamUrl = await player.api.getStreamUrl(track, 'LOSSLESS', {
                    preferDirect: attempt === 1,
                    skipCache: true,
                });
                if (newStreamUrl && !newStreamUrl.startsWith('blob:')) {
                    if (player.dashInitialized) {
                        player.dashPlayer.reset();
                        player.dashInitialized = false;
                    }
                    player._pendingSeekTime = resumeTime > 0 ? resumeTime : null;
                    audioPlayer.src = newStreamUrl;
                    audioPlayer.load();
                    await player._waitForCanPlay(15000);
                    if (resumeTime > 0 && Number.isFinite(audioPlayer.duration) && audioPlayer.duration > 0) {
                        player._pendingSeekTime = null;
                        try { audioPlayer.currentTime = Math.min(resumeTime, audioPlayer.duration); } catch {}
                    }
                    if (!wasPaused) {
                        await audioPlayer.play();
                    }
                    setTimeout(() => { player.isFallbackRetry = false; }, 1500);
                    return;
                }
            } catch (fallbackError) {
                console.warn(`Mid-stream ${reason} recovery attempt ${attempt + 1} failed:`, fallbackError);
            }
        }

        player.isFallbackRetry = false;
        // Never skip to the next track when a user seek / stall fails cleanly
    };

    const scheduleStallRecovery = () => {
        if (_stallTimer || audioPlayer.paused || audioPlayer.ended || player._isLoadingTrack) return;
        if (isWithinSeekGrace()) return;
        _stallTimer = setTimeout(() => {
            _stallTimer = null;
            if (!audioPlayer.paused && !audioPlayer.ended && !player._isLoadingTrack && !isWithinSeekGrace() && audioPlayer.readyState < 3) {
                recoverMidStream('stall');
            }
        }, 12000);
    };

    audioPlayer.addEventListener('seeking', clearStallTimer);
    audioPlayer.addEventListener('seeked', () => {
        clearStallTimer();
        if (!audioPlayer.paused && audioPlayer.readyState < 3) {
            scheduleStallRecovery();
        }
    });
    audioPlayer.addEventListener('waiting', scheduleStallRecovery);
    audioPlayer.addEventListener('stalled', scheduleStallRecovery);
    audioPlayer.addEventListener('playing', clearStallTimer);
    audioPlayer.addEventListener('timeupdate', clearStallTimer);
    audioPlayer.addEventListener('pause', clearStallTimer);
    audioPlayer.addEventListener('ended', clearStallTimer);

    audioPlayer.addEventListener('error', async (e) => {
        console.error('Audio playback error:', e);
        playPauseBtn.innerHTML = SVG_PLAY;
        player.cancelCrossfade();
        clearStallTimer();

        if (!player.currentTrack) return;
        if (player._isLoadingTrack) {
            // playTrackFromQueue() is already catching and retrying
            return;
        }

        await recoverMidStream('error');
    });

    playPauseBtn.addEventListener('click', () => { hapticMedium(); player.handlePlayPause(); });
    nextBtn.addEventListener('click', () => { hapticLight(); player.playNext(); });
    prevBtn.addEventListener('click', () => { hapticLight(); player.playPrev(); });

    shuffleBtn.addEventListener('click', () => {
        hapticLight();
        player.toggleShuffle();
        shuffleBtn.classList.toggle('active', player.shuffleActive);
        if (window.renderQueueFunction) window.renderQueueFunction();
    });

    repeatBtn.addEventListener('click', () => {
        hapticLight();
        const mode = player.toggleRepeat();
        repeatBtn.classList.toggle('active', mode !== REPEAT_MODE.OFF);
        repeatBtn.classList.toggle('repeat-one', mode === REPEAT_MODE.ONE);
        repeatBtn.title =
            mode === REPEAT_MODE.OFF ? 'Repeat' : mode === REPEAT_MODE.ALL ? 'Repeat Queue' : 'Repeat One';
    });


    // Volume controls
    const volumeBar = document.getElementById('volume-bar');
    const volumeFill = document.getElementById('volume-fill');
    const volumeBtn = document.getElementById('volume-btn');

    const updateWaveform = () => {};

    const updateVolumeUI = () => {
        const { muted } = audioPlayer;
        const volume = player.userVolume;
        volumeBtn.innerHTML = muted || volume === 0 ? SVG_MUTE : SVG_VOLUME;
        const effectiveVolume = muted ? 0 : volume * 100;
        volumeFill.style.setProperty('--volume-level', `${effectiveVolume}%`);
        volumeFill.style.width = `${effectiveVolume}%`;
    };

    volumeBtn.addEventListener('click', () => {
        audioPlayer.muted = !audioPlayer.muted;
        localStorage.setItem('muted', audioPlayer.muted);
    });

    audioPlayer.addEventListener('volumechange', updateVolumeUI);

    // Initialize volume and mute from localStorage
    const savedVolume = parseFloat(localStorage.getItem('volume') || '0.7');
    const savedMuted = localStorage.getItem('muted') === 'true';

    player.setVolume(savedVolume);
    audioPlayer.muted = savedMuted;

    volumeFill.style.width = `${savedVolume * 100}%`;
    volumeBar.style.setProperty('--volume-level', `${savedVolume * 100}%`);
    updateVolumeUI();

    initializeSmoothSliders(audioPlayer, player);
}

function initializeSmoothSliders(audioPlayer, player) {
    const progressBar = document.getElementById('progress-bar');
    const progressFill = document.getElementById('progress-fill');
    const currentTimeEl = document.getElementById('current-time');
    const volumeBar = document.getElementById('volume-bar');
    const volumeFill = document.getElementById('volume-fill');
    const volumeBtn = document.getElementById('volume-btn');

    let isSeeking = false;
    let isAdjustingVolume = false;
    let lastSeekPosition = 0;
    let lastDragCommitAt = 0;

    const getSeekDuration = () =>
        (Number.isFinite(audioPlayer.duration) && audioPlayer.duration > 0)
            ? audioPlayer.duration
            : (player.currentTrack?.duration || 0);

    const seek = (bar, event, setter) => {
        const rect = bar.getBoundingClientRect();
        if (!rect.width) return;
        const position = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
        setter(position);
    };

    const updateSeekUI = (position) => {
        const duration = getSeekDuration();
        if (duration > 0) {
            progressFill.style.width = `${position * 100}%`;
            if (currentTimeEl) {
                currentTimeEl.textContent = formatTime(position * duration);
            }
        }
    };

    // Progress bar with smooth dragging (do NOT pause audio on mousedown/touchstart)
    progressBar.addEventListener('mousedown', (e) => {
        isSeeking = true;
        seek(progressBar, e, (position) => {
            lastSeekPosition = position;
            updateSeekUI(position);
        });
    });

    // Touch events for mobile
    progressBar.addEventListener('touchstart', (e) => {
        e.preventDefault();
        isSeeking = true;

        const touch = e.touches[0];
        const rect = progressBar.getBoundingClientRect();
        if (!rect.width) return;
        const position = Math.max(0, Math.min(1, (touch.clientX - rect.left) / rect.width));

        lastSeekPosition = position;
        updateSeekUI(position);
    }, { passive: false });

    document.addEventListener('mousemove', (e) => {
        if (isSeeking) {
            seek(progressBar, e, (position) => {
                lastSeekPosition = position;
                updateSeekUI(position);
            });
        }

        if (isAdjustingVolume) {
            seek(volumeBar, e, (position) => {
                if (audioPlayer.muted) {
                    audioPlayer.muted = false;
                    localStorage.setItem('muted', false);
                }
                player.setVolume(position);
                volumeFill.style.width = `${position * 100}%`;
                volumeBar.style.setProperty('--volume-level', `${position * 100}%`);
            });
        }
    });

    document.addEventListener('touchmove', (e) => {
        if (isSeeking) {
            const touch = e.touches[0];
            const rect = progressBar.getBoundingClientRect();
            if (!rect.width) return;
            const position = Math.max(0, Math.min(1, (touch.clientX - rect.left) / rect.width));

            lastSeekPosition = position;
            updateSeekUI(position);
        }

        if (isAdjustingVolume) {
            const touch = e.touches[0];
            const rect = volumeBar.getBoundingClientRect();
            const position = Math.max(0, Math.min(1, (touch.clientX - rect.left) / rect.width));
            if (audioPlayer.muted) {
                audioPlayer.muted = false;
                localStorage.setItem('muted', false);
            }
            player.setVolume(position);
            volumeFill.style.width = `${position * 100}%`;
            volumeBar.style.setProperty('--volume-level', `${position * 100}%`);
        }
    });

    const commitProgressSeek = () => {
        if (!isSeeking) return;
        const duration = getSeekDuration();
        if (duration > 0) {
            lastDragCommitAt = Date.now();
            player.seekToTime(lastSeekPosition * duration);
        }
        isSeeking = false;
    };

    document.addEventListener('mouseup', () => {
        commitProgressSeek();
        if (isAdjustingVolume) {
            isAdjustingVolume = false;
        }
    });

    document.addEventListener('touchend', () => {
        commitProgressSeek();
        if (isAdjustingVolume) {
            isAdjustingVolume = false;
        }
    });

    progressBar.addEventListener('click', (e) => {
        if (!isSeeking && Date.now() - lastDragCommitAt > 300) {
            seek(progressBar, e, (position) => {
                const duration = getSeekDuration();
                if (duration > 0) {
                    updateSeekUI(position);
                    player.seekToTime(position * duration);
                }
            });
        }
    });

    volumeBar.addEventListener('mousedown', (e) => {
        isAdjustingVolume = true;
        seek(volumeBar, e, (position) => {
            if (audioPlayer.muted) {
                audioPlayer.muted = false;
                localStorage.setItem('muted', false);
            }
            player.setVolume(position);
            volumeFill.style.width = `${position * 100}%`;
            volumeBar.style.setProperty('--volume-level', `${position * 100}%`);
        });
    });

    volumeBar.addEventListener('touchstart', (e) => {
        e.preventDefault();
        isAdjustingVolume = true;
        const touch = e.touches[0];
        const rect = volumeBar.getBoundingClientRect();
        const position = Math.max(0, Math.min(1, (touch.clientX - rect.left) / rect.width));
        if (audioPlayer.muted) {
            audioPlayer.muted = false;
            localStorage.setItem('muted', false);
        }
        player.setVolume(position);
        volumeFill.style.width = `${position * 100}%`;
        volumeBar.style.setProperty('--volume-level', `${position * 100}%`);
    });

    volumeBar.addEventListener('click', (e) => {
        if (!isAdjustingVolume) {
            seek(volumeBar, e, (position) => {
                if (audioPlayer.muted) {
                    audioPlayer.muted = false;
                    localStorage.setItem('muted', false);
                }
                player.setVolume(position);
                volumeFill.style.width = `${position * 100}%`;
                volumeBar.style.setProperty('--volume-level', `${position * 100}%`);
            });
        }
    });
    volumeBar.addEventListener(
        'wheel',
        (e) => {
            e.preventDefault();
            const delta = e.deltaY > 0 ? -0.05 : 0.05;
            const newVolume = Math.max(0, Math.min(1, player.userVolume + delta));

            if (delta > 0 && audioPlayer.muted) {
                audioPlayer.muted = false;
                localStorage.setItem('muted', false);
            }

            player.setVolume(newVolume);
            volumeFill.style.width = `${newVolume * 100}%`;
            volumeBar.style.setProperty('--volume-level', `${newVolume * 100}%`);
        },
        { passive: false }
    );

    volumeBtn?.addEventListener(
        'wheel',
        (e) => {
            e.preventDefault();
            const delta = e.deltaY > 0 ? -0.05 : 0.05;
            const newVolume = Math.max(0, Math.min(1, player.userVolume + delta));

            if (delta > 0 && audioPlayer.muted) {
                audioPlayer.muted = false;
                localStorage.setItem('muted', false);
            }

            player.setVolume(newVolume);
            volumeFill.style.width = `${newVolume * 100}%`;
            volumeBar.style.setProperty('--volume-level', `${newVolume * 100}%`);
        },
        { passive: false }
    );
}

// Standalone function to show add to playlist modal
export async function showAddToPlaylistModal(track) {
    const modal = document.getElementById('playlist-select-modal');
    const list = document.getElementById('playlist-select-list');
    const cancelBtn = document.getElementById('playlist-select-cancel');
    const overlay = modal.querySelector('.modal-overlay');

    const renderModal = async () => {
        const playlists = await db.getPlaylists(true);

        const trackId = track.id;
        const playlistsWithTrack = new Set();

        for (const playlist of playlists) {
            if (playlist.tracks && playlist.tracks.some((t) => t.id == trackId)) {
                playlistsWithTrack.add(playlist.id);
            }
        }

        list.innerHTML =
            `
            <div class="modal-option create-new-option" style="border-bottom: 1px solid var(--border); margin-bottom: 0.5rem;">
                <span style="font-weight: 600; color: var(--primary);">+ Create New Playlist</span>
            </div>
        ` +
            playlists
                .map((p) => {
                    const alreadyContains = playlistsWithTrack.has(p.id);
                    return `
                <div class="modal-option ${alreadyContains ? 'already-contains' : ''}" data-id="${p.id}">
                    <span>${p.name}</span>
                    ${
                        alreadyContains
                            ? `<button class="remove-from-playlist-btn-modal" title="Remove from playlist" style="background: transparent; border: none; color: inherit; cursor: pointer; padding: 4px; display: flex; align-items: center;">${SVG_BIN}</button>`
                            : ''
                    }
                </div>
            `;
                })
                .join('');
        return true;
    };

    if (!(await renderModal())) return;

    const closeModal = () => {
        modal.classList.remove('active');
        cleanup();
    };

    const handleOptionClick = async (e) => {
        const removeBtn = e.target.closest('.remove-from-playlist-btn-modal');
        const option = e.target.closest('.modal-option');

        if (!option) return;

        if (option.classList.contains('create-new-option')) {
            closeModal();
            const createModal = document.getElementById('playlist-modal');
            document.getElementById('playlist-modal-title').textContent = 'Create Playlist';
            document.getElementById('playlist-name-input').value = '';
            document.getElementById('playlist-cover-input').value = '';
            const descInput = document.getElementById('playlist-description-input');
            if (descInput) descInput.value = '';
            createModal.dataset.editingId = '';
            document.getElementById('csv-import-section').style.display = 'none';

            // Pass track
            createModal._pendingTracks = [track];

            createModal.classList.add('active');
            document.getElementById('playlist-name-input').focus();
            return;
        }

        const playlistId = option.dataset.id;

        if (removeBtn) {
            e.stopPropagation();
            await db.removeTrackFromPlaylist(playlistId, track.id);
            const updatedPlaylist = await db.getPlaylist(playlistId);
            syncManager.syncUserPlaylist(updatedPlaylist, 'update');
            showNotification(`Removed from playlist: ${option.querySelector('span').textContent}`);
            await renderModal();
        } else {
            if (option.classList.contains('already-contains')) return;

            await db.addTrackToPlaylist(playlistId, track);
            const updatedPlaylist = await db.getPlaylist(playlistId);
            syncManager.syncUserPlaylist(updatedPlaylist, 'update');
            showNotification(`Added to playlist: ${option.querySelector('span').textContent}`);
            closeModal();
        }
    };

    const cleanup = () => {
        cancelBtn.removeEventListener('click', closeModal);
        overlay.removeEventListener('click', closeModal);
        list.removeEventListener('click', handleOptionClick);
    };

    cancelBtn.addEventListener('click', closeModal);
    overlay.addEventListener('click', closeModal);
    list.addEventListener('click', handleOptionClick);

    modal.classList.add('active');
}

export async function handleTrackAction(
    action,
    item,
    player,
    api,
    lyricsManager,
    type = 'track',
    ui = null,
    scrobbler = null
) {
    if (!item) return;

    // Actions not allowed for unavailable tracks
    const forbiddenForUnavailable = ['add-to-queue', 'play-next', 'track-mix', 'download'];
    if (item.isUnavailable && forbiddenForUnavailable.includes(action)) {
        showNotification('This track is unavailable.');
        return;
    }

    if (action === 'track-mix' && type === 'track') {
        if (item.mixes && item.mixes.TRACK_MIX) {
            navigate(`/mix/${item.mixes.TRACK_MIX}`);
        }
        return;
    }

    // Collection Actions (Album, Playlist, Mix)
    const isCollection = ['album', 'playlist', 'user-playlist', 'mix'].includes(type);
    const collectionActions = ['play-card', 'shuffle-play-card', 'add-to-queue', 'play-next', 'download', 'start-mix'];

    if (isCollection && collectionActions.includes(action)) {
        try {
            let tracks = [];
            let collectionItem = item;

            if (type === 'album') {
                const data = await api.getAlbum(item.id);
                tracks = data.tracks;
                collectionItem = data.album || item;
            } else if (type === 'playlist') {
                const data = await api.getPlaylist(item.uuid);
                tracks = data.tracks;
                collectionItem = data.playlist || item;
            } else if (type === 'user-playlist') {
                let playlist = await db.getPlaylist(item.id);
                if (!playlist) {
                    try {
                        playlist = await syncManager.getPublicPlaylist(item.id);
                    } catch {
                        /* ignore */
                    }
                }
                tracks = playlist ? playlist.tracks : item.tracks || [];
                collectionItem = playlist || item;
            } else if (type === 'mix') {
                const data = await api.getMix(item.id);
                tracks = data.tracks;
                collectionItem = data.mix || item;
            }

            if (tracks.length === 0 && action !== 'start-mix') {
                showNotification(`No tracks found in this ${type}`);
                return;
            }

            if (action === 'download') {
                if (type === 'album') {
                    await downloadAlbumAsZip(
                        collectionItem,
                        tracks,
                        api,
                        downloadQualitySettings.getQuality(),
                        lyricsManager
                    );
                } else {
                    await downloadPlaylistAsZip(
                        collectionItem,
                        tracks,
                        api,
                        downloadQualitySettings.getQuality(),
                        lyricsManager
                    );
                }
                return;
            }

            if (action === 'add-to-queue') {
                player.addToQueue(tracks);
                if (window.renderQueueFunction) window.renderQueueFunction();
                showNotification(`Added ${tracks.length} tracks to queue`);
                return;
            }

            if (action === 'play-next') {
                player.addNextToQueue(tracks);
                if (window.renderQueueFunction) window.renderQueueFunction();
                showNotification(`Playing next: ${tracks.length} tracks`);
                return;
            }

            if (action === 'start-mix') {
                if (type === 'album' && collectionItem.artist?.id) {
                    const artistData = await api.getArtist(collectionItem.artist.id);
                    if (artistData.mixes?.ARTIST_MIX) {
                        navigate(`/mix/${artistData.mixes.ARTIST_MIX}`);
                        return;
                    }
                }
                // Fallback to item's own page or first track's mix
                if (tracks.length > 0 && tracks[0].mixes?.TRACK_MIX) {
                    navigate(`/mix/${tracks[0].mixes.TRACK_MIX}`);
                } else {
                    navigate(`/${type.replace('user-', '')}/${item.id || item.uuid}`);
                }
                return;
            }

            // play-card and shuffle-play-card
            if (action === 'shuffle-play-card') {
                player.shuffleActive = true;
                const tracksToShuffle = [...tracks];
                tracksToShuffle.sort(() => Math.random() - 0.5);
                player.setQueue(tracksToShuffle, 0);
                const shuffleBtn = document.getElementById('shuffle-btn');
                if (shuffleBtn) shuffleBtn.classList.add('active');
            } else {
                player.setQueue(tracks, 0);
                const shuffleBtn = document.getElementById('shuffle-btn');
                if (shuffleBtn) shuffleBtn.classList.remove('active');
            }
            player.playAtIndex(0);
            const name = type === 'user-playlist' ? collectionItem.name : collectionItem.title;
            showNotification(`Playing ${type.replace('user-', '')}: ${name}`);
        } catch (error) {
            console.error('Failed to handle collection action:', error);
            showNotification(`Failed to process ${type} action`);
        }
        return;
    }

    // Individual Track Actions
    if (action === 'add-to-queue') {
        player.addToQueue(item);
        if (window.renderQueueFunction) window.renderQueueFunction();
        showNotification(`Added to queue: ${item.title}`);
    } else if (action === 'play-next') {
        player.addNextToQueue(item);
        if (window.renderQueueFunction) window.renderQueueFunction();
        showNotification(`Playing next: ${item.title}`);
    } else if (action === 'play-card') {
        player.setQueue([item], 0);
        player.playAtIndex(0);
        showNotification(`Playing track: ${item.title}`);
    } else if (action === 'start-mix') {
        if (item.mixes?.TRACK_MIX) {
            navigate(`/mix/${item.mixes.TRACK_MIX}`);
        } else {
            showNotification('No mix available for this track');
        }
    } else if (action === 'download') {
        await downloadTrackWithMetadata(item, downloadQualitySettings.getQuality(), api, lyricsManager);
    } else if (action === 'toggle-like') {
        hapticMedium();
        const added = await db.toggleFavorite(type, item);
        syncManager.syncLibraryItem(type, item, added);

        // Update all instances of this item's like button on the page
        const id = type === 'playlist' ? item.uuid : item.id;
        const selector =
            type === 'track'
                ? `[data-track-id="${id}"] .like-btn`
                : `.card[data-${type}-id="${id}"] .like-btn, .card[data-playlist-id="${id}"] .like-btn`;

        // Also check header buttons
        const headerBtn = document.getElementById(`like-${type}-btn`);

        const elementsToUpdate = [...document.querySelectorAll(selector)];
        if (headerBtn) elementsToUpdate.push(headerBtn);

        const nowPlayingLikeBtn = document.getElementById('now-playing-like-btn');
        if (nowPlayingLikeBtn && type === 'track' && player?.currentTrack?.id === item.id) {
            elementsToUpdate.push(nowPlayingLikeBtn);
        }

        const fsLikeBtn = document.getElementById('fs-like-btn');
        if (fsLikeBtn && type === 'track' && player?.currentTrack?.id === item.id) {
            elementsToUpdate.push(fsLikeBtn);
        }

        elementsToUpdate.forEach((btn) => {
            const heartIcon = btn.querySelector('svg');
            if (heartIcon) {
                heartIcon.classList.toggle('filled', added);
                if (heartIcon.hasAttribute('fill')) {
                    heartIcon.setAttribute('fill', added ? 'currentColor' : 'none');
                }
            }
            btn.classList.toggle('active', added);
            btn.title = added ? 'Remove from Favorites' : 'Add to Favorites';
        });

        // Handle Library Page Update
        if (window.location.hash === '#library') {
            const itemSelector =
                type === 'track'
                    ? `.track-item[data-track-id="${id}"]`
                    : `.card[data-${type}-id="${id}"], .card[data-playlist-id="${id}"]`;

            const itemEl = document.querySelector(itemSelector);

            if (!added && itemEl) {
                // Remove item
                const container = itemEl.parentElement;
                itemEl.remove();
                if (container && container.children.length === 0) {
                    const msg = type === 'track' ? 'No liked tracks yet.' : `No liked ${type}s yet.`;
                    container.innerHTML = `<div class="placeholder-text">${msg}</div>`;
                }
            } else if (added && !itemEl && ui && type === 'track') {
                // Add item (specifically for tracks currently)
                const tracksContainer = document.getElementById('library-tracks-container');
                if (tracksContainer) {
                    // Remove placeholder if it exists
                    const placeholder = tracksContainer.querySelector('.placeholder-text');
                    if (placeholder) placeholder.remove();

                    // Create track element
                    const index = tracksContainer.children.length;
                    const trackHTML = ui.createTrackItemHTML(item, index, true, false);

                    const tempDiv = document.createElement('div');
                    tempDiv.innerHTML = trackHTML;
                    const newEl = tempDiv.firstElementChild;

                    if (newEl) {
                        tracksContainer.appendChild(newEl);
                        trackDataStore.set(newEl, item);
                        ui.updateLikeState(newEl, 'track', item.id);
                    }
                }
            }
        }
    } else if (action === 'add-to-playlist') {
        const modal = document.getElementById('playlist-select-modal');
        const list = document.getElementById('playlist-select-list');
        const cancelBtn = document.getElementById('playlist-select-cancel');
        const overlay = modal.querySelector('.modal-overlay');

        const renderModal = async () => {
            const playlists = await db.getPlaylists(true);
            // Removed empty check to allow creating new playlist

            const trackId = item.id;
            const playlistsWithTrack = new Set();

            for (const playlist of playlists) {
                if (playlist.tracks && playlist.tracks.some((track) => track.id == trackId)) {
                    playlistsWithTrack.add(playlist.id);
                }
            }

            list.innerHTML =
                `
                <div class="modal-option create-new-option" style="border-bottom: 1px solid var(--border); margin-bottom: 0.5rem;">
                    <span style="font-weight: 600; color: var(--primary);">+ Create New Playlist</span>
                </div>
            ` +
                playlists
                    .map((p) => {
                        const alreadyContains = playlistsWithTrack.has(p.id);
                        return `
                    <div class="modal-option ${alreadyContains ? 'already-contains' : ''}" data-id="${p.id}">
                        <span>${p.name}</span>
                        ${
                            alreadyContains
                                ? `<button class="remove-from-playlist-btn-modal" title="Remove from playlist" style="background: transparent; border: none; color: inherit; cursor: pointer; padding: 4px; display: flex; align-items: center;">${SVG_BIN}</button>`
                                : ''
                        }
                    </div>
                `;
                    })
                    .join('');
            return true;
        };

        if (!(await renderModal())) return;

        const closeModal = () => {
            modal.classList.remove('active');
            cleanup();
        };

        const handleOptionClick = async (e) => {
            const removeBtn = e.target.closest('.remove-from-playlist-btn-modal');
            const option = e.target.closest('.modal-option');

            if (!option) return;

            if (option.classList.contains('create-new-option')) {
                closeModal();
                const createModal = document.getElementById('playlist-modal');
                document.getElementById('playlist-modal-title').textContent = 'Create Playlist';
                document.getElementById('playlist-name-input').value = '';
                document.getElementById('playlist-cover-input').value = '';
                const descInput2 = document.getElementById('playlist-description-input');
                if (descInput2) descInput2.value = '';
                createModal.dataset.editingId = '';
                document.getElementById('csv-import-section').style.display = 'none';

                // Pass track
                createModal._pendingTracks = [item];

                createModal.classList.add('active');
                document.getElementById('playlist-name-input').focus();
                return;
            }

            const playlistId = option.dataset.id;

            if (removeBtn) {
                e.stopPropagation();
                await db.removeTrackFromPlaylist(playlistId, item.id);
                const updatedPlaylist = await db.getPlaylist(playlistId);
                syncManager.syncUserPlaylist(updatedPlaylist, 'update');
                showNotification(`Removed from playlist: ${option.querySelector('span').textContent}`);
                await renderModal();
            } else {
                if (option.classList.contains('already-contains')) return;

                await db.addTrackToPlaylist(playlistId, item);
                const updatedPlaylist = await db.getPlaylist(playlistId);
                syncManager.syncUserPlaylist(updatedPlaylist, 'update');
                showNotification(`Added to playlist: ${option.querySelector('span').textContent}`);
                closeModal();
            }
        };

        const cleanup = () => {
            cancelBtn.removeEventListener('click', closeModal);
            overlay.removeEventListener('click', closeModal);
            list.removeEventListener('click', handleOptionClick);
        };

        cancelBtn.addEventListener('click', closeModal);
        overlay.addEventListener('click', closeModal);
        list.addEventListener('click', handleOptionClick);

        modal.classList.add('active');
    } else if (action === 'go-to-artist') {
        const artistId = item.artist?.id || item.artists?.[0]?.id;
        if (artistId) {
            navigate(`/artist/${artistId}`);
        }
    } else if (action === 'go-to-album') {
        if (item.album?.id) {
            navigate(`/album/${item.album.id}`);
        }
    } else if (action === 'copy-link' || action === 'share') {
        const trackTitle = item.title || 'this track';
        const artistName = getTrackArtists(item) || '';
        const shareText = `Listening to ${trackTitle} by ${artistName} on Tunes`;

        if (navigator.share) {
            try {
                await navigator.share({ title: trackTitle, text: shareText });
            } catch (e) {
                if (e.name !== 'AbortError') {
                    console.warn('Share failed:', e);
                }
            }
        } else {
            const contextMenu = document.getElementById('context-menu');
            const storedHref = contextMenu?._contextHref;
            const url = storedHref
                ? `${window.location.origin}${storedHref}`
                : `${window.location.origin}/track/${item.id || item.uuid}`;
            copyToClipboard(url).then(ok => showNotification(ok ? 'Link copied!' : 'Could not copy'));
        }
    } else if (action === 'track-info') {
        // Show detailed track info modal
        const isTracker = item.isTracker;
        let infoHTML = '';

        if (isTracker && item.trackerInfo) {
            // Detailed unreleased/tracker track info
            const releaseDate = item.trackerInfo.releaseDate || item.streamStartDate;
            const dateDisplay = releaseDate ? new Date(releaseDate).toLocaleDateString() : 'Unknown';
            const addedDate = item.trackerInfo.addedDate
                ? new Date(item.trackerInfo.addedDate).toLocaleDateString()
                : 'Unknown';

            infoHTML = `
                <div style="padding: 1.5rem; max-width: 500px; max-height: 80vh; overflow-y: auto;">
                    <h3 style="margin-bottom: 1rem; font-size: 1.3rem; font-weight: 600;">${item.title}</h3>
                    <div style="color: var(--muted-foreground); font-size: 0.9rem; line-height: 1.8;">
                        <div style="margin-bottom: 1rem; padding: 0.75rem; background: var(--accent); border-radius: 8px;">
                            <p style="color: var(--primary); font-weight: 500;">Unreleased Track</p>
                        </div>
                        
                        <div style="display: grid; gap: 0.5rem;">
                            ${item.artists ? `<p><strong style="color: var(--foreground);">Artist:</strong> ${Array.isArray(item.artists) ? item.artists.map((a) => a.name || a).join(', ') : item.artists}</p>` : ''}
                            ${item.trackerInfo.artist ? `<p><strong style="color: var(--foreground);">Tracked Artist:</strong> ${item.trackerInfo.artist}</p>` : ''}
                            ${item.trackerInfo.project ? `<p><strong style="color: var(--foreground);">Project:</strong> ${item.trackerInfo.project}</p>` : ''}
                            ${item.trackerInfo.era ? `<p><strong style="color: var(--foreground);">Era:</strong> ${item.trackerInfo.era}</p>` : ''}
                            ${item.trackerInfo.timeline ? `<p><strong style="color: var(--foreground);">Timeline:</strong> ${item.trackerInfo.timeline}</p>` : ''}
                            ${item.trackerInfo.category ? `<p><strong style="color: var(--foreground);">Category:</strong> ${item.trackerInfo.category}</p>` : ''}
                            ${item.trackerInfo.trackNumber ? `<p><strong style="color: var(--foreground);">Track Number:</strong> ${item.trackerInfo.trackNumber}</p>` : ''}
                            <p><strong style="color: var(--foreground);">Duration:</strong> ${formatTime(item.duration)}</p>
                            ${releaseDate !== 'Unknown' ? `<p><strong style="color: var(--foreground);">Release Date:</strong> ${dateDisplay}</p>` : ''}
                            ${item.trackerInfo.addedDate ? `<p><strong style="color: var(--foreground);">Added to Tracker:</strong> ${addedDate}</p>` : ''}
                            ${item.trackerInfo.leakedDate ? `<p><strong style="color: var(--foreground);">Leak Date:</strong> ${new Date(item.trackerInfo.leakedDate).toLocaleDateString()}</p>` : ''}
                            ${item.trackerInfo.recordingDate ? `<p><strong style="color: var(--foreground);">Recording Date:</strong> ${new Date(item.trackerInfo.recordingDate).toLocaleDateString()}</p>` : ''}
                        </div>
                        
                        ${
                            item.trackerInfo.description
                                ? `
                            <div style="margin-top: 1rem; padding: 0.75rem; background: var(--accent); border-radius: 8px;">
                                <p style="color: var(--foreground); font-weight: 500; margin-bottom: 0.5rem;">Description</p>
                                <p style="font-size: 0.85rem; line-height: 1.6;">${item.trackerInfo.description}</p>
                            </div>
                        `
                                : ''
                        }
                        
                        ${
                            item.trackerInfo.notes
                                ? `
                            <div style="margin-top: 1rem; padding: 0.75rem; background: var(--accent); border-radius: 8px;">
                                <p style="color: var(--foreground); font-weight: 500; margin-bottom: 0.5rem;">Notes</p>
                                <p style="font-size: 0.85rem; line-height: 1.6;">${item.trackerInfo.notes}</p>
                            </div>
                        `
                                : ''
                        }
                        
                        ${
                            item.trackerInfo.sourceUrl
                                ? `
                            <div style="margin-top: 1rem;">
                                <p style="margin-bottom: 0.5rem;"><strong style="color: var(--foreground);">Source URL:</strong></p>
                                <a href="${item.trackerInfo.sourceUrl}" target="_blank" style="color: var(--primary); word-break: break-all; font-size: 0.85rem; display: block; padding: 0.5rem; background: var(--accent); border-radius: 6px; text-decoration: none;">
                                    ${item.trackerInfo.sourceUrl}
                                </a>
                            </div>
                        `
                                : ''
                        }
                        
                    </div>
                    <button onclick="this.closest('.modal-overlay').remove()" class="btn-primary" style="margin-top: 1.5rem; width: 100%;">Close</button>
                </div>
            `;
        } else {
            // Detailed normal track info
            const releaseDate = item.album?.releaseDate || item.streamStartDate;
            const dateDisplay = releaseDate ? new Date(releaseDate).toLocaleDateString() : 'Unknown';

            infoHTML = `
                <div style="padding: 1.5rem; max-width: 500px; max-height: 80vh; overflow-y: auto;">
                    <h3 style="margin-bottom: 1rem; font-size: 1.3rem; font-weight: 600;">${item.title}</h3>
                    <div style="color: var(--muted-foreground); font-size: 0.9rem; line-height: 1.8;">
                        <div style="display: grid; gap: 0.5rem;">
                            <p><strong style="color: var(--foreground);">Artist:</strong> ${getTrackArtists(item)}</p>
                            <p><strong style="color: var(--foreground);">Album:</strong> ${item.album?.title || 'Unknown'}</p>
                            ${item.album?.artist?.name ? `<p><strong style="color: var(--foreground);">Album Artist:</strong> ${item.album.artist.name}</p>` : ''}
                            <p><strong style="color: var(--foreground);">Release Date:</strong> ${dateDisplay}</p>
                            <p><strong style="color: var(--foreground);">Duration:</strong> ${formatTime(item.duration)}</p>
                            ${item.trackNumber ? `<p><strong style="color: var(--foreground);">Track Number:</strong> ${item.trackNumber}</p>` : ''}
                            ${item.discNumber ? `<p><strong style="color: var(--foreground);">Disc Number:</strong> ${item.discNumber}</p>` : ''}
                            ${item.version ? `<p><strong style="color: var(--foreground);">Version:</strong> ${item.version}</p>` : ''}
                            ${item.explicit ? `<p><strong style="color: var(--foreground);">Explicit:</strong> Yes</p>` : ''}
                        </div>
                        
                        ${
                            item.credits && item.credits.length > 0
                                ? `
                            <div style="margin-top: 1rem; padding: 0.75rem; background: var(--accent); border-radius: 8px;">
                                <p style="color: var(--foreground); font-weight: 500; margin-bottom: 0.5rem;">Credits</p>
                                <div style="font-size: 0.85rem; line-height: 1.6;">
                                    ${item.credits.map((c) => `<p>${c.type}: ${c.name}</p>`).join('')}
                                </div>
                            </div>
                        `
                                : ''
                        }
                        
                        ${
                            item.composers && item.composers.length > 0
                                ? `
                            <p style="margin-top: 0.5rem;"><strong style="color: var(--foreground);">Composers:</strong> ${item.composers.map((c) => c.name).join(', ')}</p>
                        `
                                : ''
                        }
                        
                        ${
                            item.lyrics?.text
                                ? `
                            <div style="margin-top: 1rem; padding: 0.75rem; background: var(--accent); border-radius: 8px;">
                                <p style="color: var(--foreground); font-weight: 500; margin-bottom: 0.5rem;">Has Lyrics</p>
                            </div>
                        `
                                : ''
                        }
                        
                    </div>
                    <button onclick="this.closest('.modal-overlay').remove()" class="btn-primary" style="margin-top: 1.5rem; width: 100%;">Close</button>
                </div>
            `;
        }

        // Create and show modal
        const modal = document.createElement('div');
        modal.className = 'modal-overlay';
        modal.style.cssText =
            'position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.8); display: flex; align-items: center; justify-content: center; z-index: 10000;';
        modal.innerHTML = infoHTML;
        modal.onclick = (e) => {
            if (e.target === modal) modal.remove();
        };
        document.body.appendChild(modal);
    } else if (action === 'open-original-url') {
        // Open the original source URL for the track
        let url = null;

        if (item.isTracker && item.trackerInfo && item.trackerInfo.sourceUrl) {
            url = item.trackerInfo.sourceUrl;
        } else if (item.remoteUrl) {
            url = item.remoteUrl;
        }

        if (url) {
            openExternalUrl(url);
        } else {
            showNotification('No original URL available for this track.');
        }
    }
}

async function updateContextMenuLikeState(contextMenu, contextTrack) {
    if (!contextMenu || !contextTrack) return;

    const type = contextMenu._contextType || 'track';
    const itemId = contextTrack.id || contextTrack.uuid;

    const trackMixItem = contextMenu.querySelector('li[data-action="track-mix"]');
    if (trackMixItem) {
        const hasMix = contextTrack.mixes && contextTrack.mixes.TRACK_MIX;
        trackMixItem.style.display = hasMix ? 'block' : 'none';
    }

    const openOriginalUrlItem = contextMenu.querySelector('li[data-action="open-original-url"]');
    if (openOriginalUrlItem) {
        const isUnreleased = contextTrack.isTracker || (contextTrack.trackerInfo && contextTrack.trackerInfo.sourceUrl);
        openOriginalUrlItem.style.display = isUnreleased ? 'block' : 'none';
    }

    let isLiked = false;
    try {
        const { db } = await import('./db.js');
        const favType = type === 'user-playlist' ? 'playlist' : type;
        if (itemId) isLiked = await db.isFavorite(favType, itemId);
    } catch {}

    // Filter items based on type and preserve accurate Like/Unlike labels
    contextMenu.querySelectorAll('li[data-action]').forEach((item) => {
        const filter = item.dataset.typeFilter;
        if (filter) {
            const types = filter.split(',');
            item.style.display = types.includes(type) ? 'block' : 'none';
        } else {
            item.style.display = 'block';
        }

        if (item.dataset.action === 'toggle-like') {
            if (isLiked) {
                item.textContent = type === 'album'
                    ? 'Remove album from library'
                    : (type === 'playlist' || type === 'user-playlist')
                        ? 'Remove playlist from library'
                        : 'Unlike';
            } else {
                const labelKey = `label${type.charAt(0).toUpperCase() + type.slice(1).replace('User-playlist', 'Playlist')}`;
                item.textContent = item.dataset[labelKey] || item.dataset.labelTrack || 'Like';
            }
        }
    });
}

export function initializeTrackInteractions(player, api, mainContent, contextMenu, lyricsManager, ui, scrobbler) {
    let contextTrack = null;

    mainContent.addEventListener('click', async (e) => {
        const actionBtn = e.target.closest('.track-action-btn, .like-btn, .play-btn');
        if (actionBtn && actionBtn.dataset.action) {
            e.preventDefault(); // Prevent card navigation
            e.stopPropagation();
            const itemElement = actionBtn.closest('.track-item, .card');
            const action = actionBtn.dataset.action;
            const type = actionBtn.dataset.type || 'track';

            let item = itemElement ? trackDataStore.get(itemElement) : trackDataStore.get(actionBtn);

            // If no item from element (e.g. header buttons), try to get from hash
            if (!item && action === 'toggle-like') {
                const id = window.location.pathname.split('/')[2];
                if (id) {
                    try {
                        if (type === 'album') {
                            const data = await api.getAlbum(id);
                            item = data.album;
                        } else if (type === 'artist') {
                            item = await api.getArtist(id);
                        } else if (type === 'playlist') {
                            const data = await api.getPlaylist(id);
                            item = data.playlist;
                        } else if (type === 'mix') {
                            const data = await api.getMix(id);
                            item = data.mix;
                        } else if (type === 'track') {
                            item = await api.getTrackMetadata(id);
                        }
                    } catch (err) {
                        console.error(err);
                    }
                }
            }

            if (!item && actionBtn.dataset.id) {
                item = { id: actionBtn.dataset.id, uuid: actionBtn.dataset.id, title: itemElement?.querySelector('.card-title, .hero-title')?.textContent || 'Item' };
            }

            if (item) {
                await handleTrackAction(action, item, player, api, lyricsManager, type, ui, scrobbler);
            }
            return;
        }

        const cardMenuBtn = e.target.closest('.card-menu-btn');
        if (cardMenuBtn) {
            e.stopPropagation();
            const card = cardMenuBtn.closest('.card');
            const type = cardMenuBtn.dataset.type;
            const id = cardMenuBtn.dataset.id;

            let item = card ? trackDataStore.get(card) : null;

            if (!item) {
                // Fallback: create a shell item
                item = { id, uuid: id, title: card.querySelector('.card-title')?.textContent || 'Item' };
            }

            contextTrack = item;
            contextMenu._contextTrack = item;
            contextMenu._contextType = type;

            await updateContextMenuLikeState(contextMenu, item);
            const rect = cardMenuBtn.getBoundingClientRect();
            positionMenu(contextMenu, rect.left, rect.bottom + 5, rect);
            return;
        }

        const menuBtn = e.target.closest('.track-menu-btn');
        if (menuBtn) {
            e.stopPropagation();
            const trackItem = menuBtn.closest('.track-item');
            if (trackItem && !trackItem.dataset.queueIndex) {
                const clickedTrack = trackDataStore.get(trackItem);

                if (clickedTrack && clickedTrack.isLocal) return;

                if (
                    contextMenu.style.display === 'block' &&
                    contextTrack &&
                    clickedTrack &&
                    contextTrack.id === clickedTrack.id
                ) {
                    contextMenu.style.display = 'none';
                    return;
                }

                contextTrack = clickedTrack;
                if (contextTrack) {
                    contextMenu._contextTrack = contextTrack;
                    contextMenu._contextType = 'track';
                    await updateContextMenuLikeState(contextMenu, contextTrack);
                    const rect = menuBtn.getBoundingClientRect();
                    positionMenu(contextMenu, rect.left, rect.bottom + 5, rect);
                }
            }
            return;
        }

        const trackItem = e.target.closest('.track-item');
        if (trackItem && trackItem.classList.contains('unavailable')) {
            return;
        }
        if (trackItem && !trackItem.dataset.queueIndex && !e.target.closest('.remove-from-playlist-btn')) {
            const parentList = trackItem.closest('.track-list');
            const isSearchContext = parentList?.closest('#search-tracks-container, #search-all-container, #home-trending-tracks');
            const allTrackElements = Array.from(parentList.querySelectorAll('.track-item'));
            const trackList = allTrackElements.map((el) => trackDataStore.get(el)).filter(Boolean);

            if (trackList.length > 0) {
                const clickedTrackId = trackItem.dataset.trackId;
                const clickedTrack = trackList.find((t) => t.id == clickedTrackId);

                document.getElementById('shuffle-btn').classList.remove('active');

                if (isSearchContext && clickedTrack) {
                    player.playWithMix(clickedTrack);
                } else {
                    const startIndex = trackList.findIndex((t) => t.id == clickedTrackId);
                    player.setQueue(trackList, startIndex);
                    player.playTrackFromQueue();
                }
            }
        }

        const card = e.target.closest('.card');
        if (card) {
            if (e.target.closest('.edit-playlist-btn') || e.target.closest('.delete-playlist-btn')) {
                return;
            }

            // Handle clicking a boxy song card
            if (card.dataset.trackId) {
                const parent = card.closest('#home-recommended-songs');
                const allSongCards = parent ? Array.from(parent.querySelectorAll('.card[data-track-id]')) : [];
                const allTracks = allSongCards.map(c => trackDataStore.get(c)).filter(Boolean);
                const track = trackDataStore.get(card);
                if (track) {
                    if (allTracks.length > 1) {
                        const idx = allTracks.findIndex(t => t.id == track.id);
                        player.setQueue(allTracks, idx >= 0 ? idx : 0);
                        player.playTrackFromQueue();
                    } else {
                        player.playWithMix(track);
                    }
                    return;
                }
            }

            const href = card.dataset.href;
            if (href) {
                if (e.target.closest('a')) return;
                e.preventDefault();

                navigate(href);
            }
        }
    });

    document.addEventListener('click', (e) => {
        if (e.target.closest('.brand-header-logo')) {
            e.preventDefault();
            navigate('/');
            const mainContent = document.querySelector('.main-content');
            if (mainContent) mainContent.scrollTop = 0;
        }
    });

    // Player bar 3-dot menu: open shared context menu for current track
    const playerMoreBtn = document.querySelector('.player-more-wrapper .detail-more-btn');
    if (playerMoreBtn) {
        playerMoreBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            e.preventDefault();

            if (!player.currentTrack) return;

            // Close any custom dropdown that might open
            document.querySelectorAll('.detail-more-dropdown.open').forEach((d) => d.classList.remove('open'));

            contextTrack = player.currentTrack;
            contextMenu._contextTrack = contextTrack;
            contextMenu._contextType = 'track';

            await updateContextMenuLikeState(contextMenu, contextTrack);

            // Position above the button (player bar is at the bottom)
            const rect = playerMoreBtn.getBoundingClientRect();
            positionMenu(contextMenu, rect.left, rect.top - 10, rect);
        });
    }

    mainContent.addEventListener('contextmenu', async (e) => {
        const trackItem = e.target.closest('.track-item, .queue-track-item');
        const card = e.target.closest('.card');

        if (trackItem) {
            e.preventDefault();
            if (trackItem.classList.contains('queue-track-item')) {
                const queueIndex = parseInt(trackItem.dataset.queueIndex);
                contextTrack = player.getCurrentQueue()[queueIndex];
            } else {
                contextTrack = trackDataStore.get(trackItem);
            }

            if (contextTrack) {
                if (contextTrack.isLocal) return;

                const unavailableActions = ['play-next', 'add-to-queue', 'download', 'track-mix'];
                contextMenu.querySelectorAll('[data-action]').forEach((btn) => {
                    if (unavailableActions.includes(btn.dataset.action)) {
                        btn.style.display = contextTrack.isUnavailable ? 'none' : 'block';
                    }
                });

                contextMenu._contextTrack = contextTrack;
                contextMenu._contextType = 'track';
                await updateContextMenuLikeState(contextMenu, contextTrack);
                positionMenu(contextMenu, e.pageX, e.pageY);
            }
        } else if (card) {
            e.preventDefault();
            const type = card.dataset.albumId
                ? 'album'
                : card.dataset.playlistId
                  ? 'playlist'
                  : card.dataset.mixId
                    ? 'mix'
                    : card.dataset.href
                      ? card.dataset.href.split('/')[1]
                      : 'item';
            const id = card.dataset.albumId || card.dataset.playlistId || card.dataset.mixId;

            const item = trackDataStore.get(card) || {
                id,
                uuid: id,
                title: card.querySelector('.card-title')?.textContent,
            };
            contextTrack = item;
            contextMenu._contextTrack = item;
            contextMenu._contextType = type.replace('userplaylist', 'user-playlist');
            contextMenu._contextHref = card.dataset.href;

            await updateContextMenuLikeState(contextMenu, item);
            positionMenu(contextMenu, e.pageX, e.pageY);
        }
    });

    document.addEventListener('click', () => {
        contextMenu.style.display = 'none';
    });

    contextMenu.addEventListener('click', async (e) => {
        e.stopPropagation();
        const target = e.target.closest('[data-action]');
        if (!target) return;

        const action = target.dataset.action;
        const track = contextMenu._contextTrack || contextTrack;
        const type = contextMenu._contextType || 'track';
        contextMenu.style.display = 'none';
        contextMenu.style.visibility = '';
        contextMenu._contextType = null;
        if (action && track) {
            await handleTrackAction(action, track, player, api, lyricsManager, type, ui, scrobbler);
        }
    });

    // Now playing bar interactions – clicking anywhere on the bar (except buttons/sliders/artist-links) opens fullscreen
    const nowPlayingBar = document.querySelector('.now-playing-bar');
    if (nowPlayingBar) {
        nowPlayingBar.addEventListener('click', (e) => {
            // If clicking directly on the cover, let it handle its own click
            if (e.target.closest('.cover')) {
                // The cover has its own click handler, just ensure it's not blocked
                return;
            }
            // Skip if click is on interactive elements
            if (e.target.closest('button, input, .progress-bar, .volume-bar, .artist-link, .player-controls .buttons')) return;
            // Otherwise, trigger the cover click
            document.querySelector('.now-playing-bar .cover')?.click();
        });
    }

    document.querySelector('.now-playing-bar .artist').addEventListener('click', (e) => {
        const link = e.target.closest('.artist-link');
        if (link) {
            e.stopPropagation();
            const artistId = link.dataset.artistId;
            const trackerSheetId = link.dataset.trackerSheetId;
            if (trackerSheetId) {
                // Navigate to tracker artist page
                navigate(`/unreleased/${trackerSheetId}`);
            } else if (artistId) {
                navigate(`/artist/${artistId}`);
            }
            return;
        }

        // Fallback for non-link clicks (e.g. separators) or single artist legacy
        const track = player.currentTrack;
        if (track) {
            // Check if this is a tracker track
            const isTracker = track.isTracker || (track.id && String(track.id).startsWith('tracker-'));
            if (isTracker && track.trackerInfo?.sheetId) {
                navigate(`/unreleased/${track.trackerInfo.sheetId}`);
            } else if (track.artist?.id) {
                navigate(`/artist/${track.artist.id}`);
            }
        }
    });

    // ── Swipe gestures on now-playing bar (up=fullscreen, left=next, right=prev) ──
    if (nowPlayingBar) {
        let _npTouchStartX = 0, _npTouchStartY = 0, _npTouchStartTime = 0;
        const SWIPE_THRESHOLD = 50;
        const SWIPE_VELOCITY = 0.3;
        const VERTICAL_THRESHOLD = 60;

        nowPlayingBar.addEventListener('touchstart', (e) => {
            if (e.target.closest('button, input, .progress-bar, .volume-bar')) return;
            const t = e.touches[0];
            _npTouchStartX = t.clientX;
            _npTouchStartY = t.clientY;
            _npTouchStartTime = Date.now();
        }, { passive: true });

        nowPlayingBar.addEventListener('touchend', (e) => {
            if (e.target.closest('button, input, .progress-bar, .volume-bar')) return;
            const t = e.changedTouches[0];
            const dx = t.clientX - _npTouchStartX;
            const dy = _npTouchStartY - t.clientY;
            const dt = Date.now() - _npTouchStartTime;
            const vx = Math.abs(dx) / dt;
            const vy = Math.abs(dy) / dt;

            if (dy > VERTICAL_THRESHOLD && vy > SWIPE_VELOCITY && Math.abs(dy) > Math.abs(dx)) {
                if (player.currentTrack) {
                    document.querySelector('.now-playing-bar .cover')?.click();
                }
            } else if (Math.abs(dx) > SWIPE_THRESHOLD && vx > SWIPE_VELOCITY && Math.abs(dx) > Math.abs(dy)) {
                if (dx < 0) {
                    player.playNext();
                } else {
                    player.playPrev();
                }
            }
        }, { passive: true });
    }

    const nowPlayingLikeBtn = document.getElementById('now-playing-like-btn');
    if (nowPlayingLikeBtn) {
        nowPlayingLikeBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (player.currentTrack) {
                await handleTrackAction(
                    'toggle-like',
                    player.currentTrack,
                    player,
                    api,
                    lyricsManager,
                    'track',
                    ui,
                    scrobbler
                );
            }
        });
    }

    const nowPlayingMixBtn = document.getElementById('now-playing-mix-btn');
    if (nowPlayingMixBtn) {
        nowPlayingMixBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (player.currentTrack) {
                await handleTrackAction(
                    'track-mix',
                    player.currentTrack,
                    player,
                    api,
                    lyricsManager,
                    'track',
                    ui,
                    scrobbler
                );
            }
        });
    }

    const nowPlayingAddPlaylistBtn = document.getElementById('now-playing-add-playlist-btn');
    if (nowPlayingAddPlaylistBtn) {
        nowPlayingAddPlaylistBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (player.currentTrack) {
                await handleTrackAction(
                    'add-to-playlist',
                    player.currentTrack,
                    player,
                    api,
                    lyricsManager,
                    'track',
                    ui,
                    scrobbler
                );
            }
        });
    }

    // Mobile add playlist button functionality
    const mobileAddPlaylistBtn = document.getElementById('mobile-add-playlist-btn');

    if (mobileAddPlaylistBtn) {
        mobileAddPlaylistBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (player.currentTrack) {
                await handleTrackAction(
                    'add-to-playlist',
                    player.currentTrack,
                    player,
                    api,
                    lyricsManager,
                    'track',
                    ui,
                    scrobbler
                );
            }
        });
    }
}


function positionMenu(menu, x, y, anchorRect = null) {
    // Temporarily show to measure dimensions
    menu.style.visibility = 'hidden';
    menu.style.display = 'block';

    const menuWidth = menu.offsetWidth;
    const menuHeight = menu.offsetHeight;
    const chassisRect = document.querySelector('.app-container')?.getBoundingClientRect();
    const minLeft = chassisRect ? chassisRect.left + 8 : 8;
    const maxRight = chassisRect ? chassisRect.right - 8 : window.innerWidth - 10;
    const minTop = chassisRect ? chassisRect.top + 8 : 8;
    const maxBottom = chassisRect ? chassisRect.bottom - 8 : window.innerHeight - 10;

    let left = x;
    let top = y;

    if (anchorRect) {
        if (left + menuWidth > maxRight) {
            left = anchorRect.right - menuWidth;
        }
        if (left < minLeft) left = minLeft;
        if (left + menuWidth > maxRight) left = Math.max(minLeft, maxRight - menuWidth);

        if (top + menuHeight > maxBottom) {
            top = anchorRect.top - menuHeight - 5;
        }
        if (top < minTop) top = minTop;
    } else {
        if (left + menuWidth > maxRight) {
            left = Math.max(minLeft, maxRight - menuWidth);
        }
        if (left < minLeft) left = minLeft;
        if (top + menuHeight > maxBottom) {
            top = Math.max(minTop, y - menuHeight);
        }
        if (top < minTop) top = minTop;
    }

    menu.style.top = `${top}px`;
    menu.style.left = `${left}px`;
    menu.style.visibility = 'visible';
}