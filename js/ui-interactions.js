//js/ui-interactions.js
import {
    formatTime,
    getTrackTitle,
    getTrackArtists,
    escapeHtml,
    hasExplicitContent,
    trackDataStore,
    hapticLight,
    hapticMedium,
} from './utils.js';
import { sidePanelManager } from './side-panel.js';
import { isLyricsOpen, closeLyricsFullscreen } from './lyrics.js';
import { downloadQualitySettings } from './storage.js';
import { showNotification } from './downloads.js';

export function initializeUIInteractions(player, api, ui) {
    const sidebar = document.querySelector('.sidebar');
    const sidebarOverlay = document.getElementById('sidebar-overlay');
    const hamburgerBtn = document.getElementById('hamburger-btn');
    const queueBtn = document.getElementById('queue-btn');
    // Library page drag-and-drop is now handled inside folder sub-views only
    // (the main library uses library-row items, not card-grid drag targets)

    let draggedQueueIndex = null;

    // Sidebar mobile
    if (hamburgerBtn) {
        hamburgerBtn.addEventListener('click', () => {
            sidebar.classList.add('is-open');
            sidebarOverlay.classList.add('is-visible');
            const backBtn = document.getElementById('mobile-back-btn');
            if (backBtn) backBtn.style.display = 'none';
        });
    }

    const closeSidebar = () => {
        sidebar.classList.remove('is-open');
        sidebarOverlay.classList.remove('is-visible');
        const backBtn = document.getElementById('mobile-back-btn');
        if (backBtn) backBtn.style.display = '';
    };

    sidebarOverlay.addEventListener('click', closeSidebar);

    // Mobile back button - handles modals, fullscreen, side panel, and history
    const mobileBackBtn = document.getElementById('mobile-back-btn');
    if (mobileBackBtn) {
        mobileBackBtn.addEventListener('click', () => {
            const dlAlbumOverlay = document.getElementById('dl-album-detail-overlay');
            if (dlAlbumOverlay && dlAlbumOverlay.style.display !== 'none') {
                dlAlbumOverlay.style.display = 'none';
                return;
            }
            const dlArtistOverlay = document.getElementById('dl-artist-detail-overlay');
            if (dlArtistOverlay && dlArtistOverlay.style.display !== 'none') {
                dlArtistOverlay.style.display = 'none';
                return;
            }

            // Close playlist modal if open
            const playlistModal = document.getElementById('playlist-modal');
            if (playlistModal && playlistModal.classList.contains('active')) {
                playlistModal.classList.remove('active');
                return;
            }
            
            // Close folder modal if open
            const folderModal = document.getElementById('folder-modal');
            if (folderModal && folderModal.classList.contains('active')) {
                folderModal.classList.remove('active');
                return;
            }
            
            // Close any other active modals
            const activeModal = document.querySelector('.modal.active');
            if (activeModal) {
                activeModal.classList.remove('active');
                return;
            }
            
            // Close side panel if open
            const sidePanel = document.getElementById('side-panel');
            if (sidePanel && sidePanel.classList.contains('active')) {
                sidePanelManager.close();
                return;
            }
            
            // Close lyrics overlay if open
            if (isLyricsOpen()) {
                closeLyricsFullscreen();
                return;
            }

            // Close fullscreen if open
            const fullscreenOverlay = document.getElementById('fullscreen-cover-overlay');
            if (fullscreenOverlay && fullscreenOverlay.style.display !== 'none') {
                if (window.location.hash === '#fullscreen') {
                    window.history.back();
                } else {
                    ui.closeFullscreenCover();
                }
                return;
            }
            
            // Otherwise go back in history
            window.history.back();
        });
    }

    sidebar.addEventListener('click', (e) => {
        if (e.target.closest('a')) {
            closeSidebar();
        }
    });

    // Equal Lucide icons for Queue actions (16x16, identical 1.8 stroke weight)
    const QUEUE_ICON_HEART =
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="heart-icon"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';
    const QUEUE_ICON_HEART_FILLED =
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="heart-icon filled"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';
    const QUEUE_ICON_DELETE =
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>';

    // Queue panel grabber drag & tap-to-close
    const queueGrabber = document.getElementById('close-side-panel-grabber');
    const sidePanelEl = document.getElementById('side-panel');
    if (queueGrabber && sidePanelEl) {
        let dragStartY = 0;
        let dragDist = 0;
        let isDragging = false;
        let activePointerId = null;

        queueGrabber.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 && e.pointerType === 'mouse') return;
            e.stopPropagation();
            isDragging = true;
            activePointerId = e.pointerId;
            dragStartY = e.clientY;
            dragDist = 0;
            queueGrabber.setPointerCapture?.(e.pointerId);
            sidePanelEl.style.transition = 'none';
        });

        queueGrabber.addEventListener('pointermove', (e) => {
            if (!isDragging || e.pointerId !== activePointerId) return;
            e.stopPropagation();
            dragDist = Math.max(0, e.clientY - dragStartY);
            if (dragDist > 0) {
                const pct = Math.min(dragDist / 320, 1);
                sidePanelEl.style.transform = `translateY(${dragDist}px)`;
                sidePanelEl.style.opacity = String(1 - pct * 0.45);
            }
        });

        const endQueueGrab = (e) => {
            if (!isDragging || e.pointerId !== activePointerId) return;
            e.stopPropagation();
            isDragging = false;
            activePointerId = null;
            if (dragDist >= 60 || dragDist < 8) {
                sidePanelManager.close();
            } else {
                sidePanelEl.style.transition = 'transform 0.18s ease-out, opacity 0.18s ease-out';
                sidePanelEl.style.transform = '';
                sidePanelEl.style.opacity = '';
            }
            dragDist = 0;
        };

        queueGrabber.addEventListener('pointerup', endQueueGrab);
        queueGrabber.addEventListener('pointercancel', endQueueGrab);
    }

    // Queue panel
    const renderQueueControls = (container) => {
        container.innerHTML = '';
    };

    const renderQueueContent = (container) => {
        const currentQueue = player.getCurrentQueue();

        if (currentQueue.length === 0) {
            container.innerHTML = '<div class="placeholder-text">Queue is empty.</div>';
            return;
        }

        const rowsHtml = currentQueue
            .map((track, index) => {
                const isPlaying = index === player.currentQueueIndex;
                const trackTitle = getTrackTitle(track);
                const trackArtists = getTrackArtists(track, { fallback: 'Unknown' });
                const coverId = track.album?.cover || track.cover || '';
                const coverUrl = coverId ? api.getCoverUrl(coverId, '160') : '/assets/default.png';
                const explicitBadge = hasExplicitContent(track) ? '<span class="explicit-badge" title="Explicit">E</span>' : '';
                const durationHTML = track.duration ? `<div class="boxy-track-duration">${formatTime(track.duration)}</div>` : '';

                return `
                <div class="track-item boxy-track-row queue-track-item ${isPlaying ? 'playing' : ''}" data-queue-index="${index}" data-track-id="${track.id}" draggable="true">
                    <span class="boxy-track-rank drag-handle" title="Drag to reorder">${String(index + 1).padStart(2, '0')}</span>
                    <div class="boxy-track-thumb-wrap">
                        <img src="${coverUrl}" alt="" class="boxy-track-thumb" loading="lazy" onerror="window.__imgErr(this)">
                        <div class="boxy-track-play-hover">
                            <span class="material-symbols-rounded">play_arrow</span>
                        </div>
                    </div>
                    <div class="boxy-track-info">
                        <div class="boxy-track-title" title="${escapeHtml(trackTitle)}">
                            <span>${escapeHtml(trackTitle)}</span>${explicitBadge}
                        </div>
                        <div class="boxy-track-artist" title="${escapeHtml(trackArtists)}">${escapeHtml(trackArtists)}</div>
                    </div>
                    ${durationHTML}
                    <div class="queue-item-actions">
                        <button class="queue-action-btn queue-like-btn" data-action="toggle-like" type="button" title="Add to Liked" aria-label="Add to Liked">
                            ${QUEUE_ICON_HEART}
                        </button>
                        <button class="queue-action-btn queue-remove-btn" data-track-index="${index}" type="button" title="Remove from queue" aria-label="Remove from queue">
                            ${QUEUE_ICON_DELETE}
                        </button>
                    </div>
                </div>
            `;
            })
            .join('');

        container.innerHTML = `
            <div class="search-shelf-section search-songs-shelf queue-songs-shelf">
                <div class="search-primary-songs">
                    ${rowsHtml}
                </div>
            </div>
        `;

        container.querySelectorAll('.queue-track-item').forEach(async (item) => {
            const index = parseInt(item.dataset.queueIndex);
            const track = player.getCurrentQueue()[index];

            // Update like button state
            const likeBtn = item.querySelector('.queue-like-btn');
            if (likeBtn && track) {
                const { db } = await import('./db.js');
                const isLiked = await db.isFavorite('track', track.id);
                likeBtn.classList.toggle('active', isLiked);
                likeBtn.innerHTML = isLiked ? QUEUE_ICON_HEART_FILLED : QUEUE_ICON_HEART;
            }

            item.addEventListener('click', async (e) => {
                const removeBtn = e.target.closest('.queue-remove-btn');
                if (removeBtn) {
                    e.stopPropagation();
                    player.removeFromQueue(index);
                    refreshQueuePanel();
                    return;
                }

                const likeBtn = e.target.closest('.queue-like-btn');
                if (likeBtn && likeBtn.dataset.action === 'toggle-like') {
                    e.stopPropagation();
                    const track = player.getCurrentQueue()[index];
                    if (track) {
                        const { db } = await import('./db.js'); // Already imported
                        const { syncManager } = await import('./accounts/supabaseSync.js');
                        const { showNotification } = await import('./downloads.js');

                        const added = await db.toggleFavorite('track', track);
                        syncManager.syncLibraryItem('track', track, added);

                        // Update button state
                        likeBtn.classList.toggle('active', added);
                        likeBtn.innerHTML = added ? QUEUE_ICON_HEART_FILLED : QUEUE_ICON_HEART;

                        showNotification(
                            added ? `Added to Liked: ${track.title}` : `Removed from Liked: ${track.title}`
                        );
                    }
                    return;
                }

                player.playAtIndex(index);
                refreshQueuePanel();
            });

            item.addEventListener('contextmenu', async (e) => {
                e.preventDefault();
                const contextMenu = document.getElementById('context-menu');
                if (contextMenu) {
                    const track = player.getCurrentQueue()[index];
                    if (track) {
                        const { db } = await import('./db.js');
                        const isLiked = await db.isFavorite('track', track.id);
                        const likeItem = contextMenu.querySelector('li[data-action="toggle-like"]');
                        if (likeItem) {
                            likeItem.textContent = isLiked ? 'Unlike' : 'Like';
                        }

                        const trackMixItem = contextMenu.querySelector('li[data-action="track-mix"]');
                        if (trackMixItem) {
                            const hasMix = track.mixes && track.mixes.TRACK_MIX;
                            trackMixItem.style.display = hasMix ? 'block' : 'none';
                        }

                        const menuWidth = 150;
                        const menuHeight = 200;

                        let left = e.clientX;
                        let top = e.clientY;

                        if (left + menuWidth > window.innerWidth) {
                            left = window.innerWidth - menuWidth - 10;
                        }
                        if (top + menuHeight > window.innerHeight) {
                            top = e.clientY - menuHeight - 10;
                        }

                        contextMenu.style.left = `${left}px`;
                        contextMenu.style.top = `${top}px`;
                        contextMenu.style.display = 'block';

                        contextMenu._contextTrack = track;
                    }
                }
            });

            item.addEventListener('dragstart', () => {
                draggedQueueIndex = index;
                item.style.opacity = '0.5';
            });

            item.addEventListener('dragend', () => {
                item.style.opacity = '1';
            });

            item.addEventListener('dragover', (e) => {
                e.preventDefault();
            });

            item.addEventListener('drop', (e) => {
                e.preventDefault();
                if (draggedQueueIndex !== null && draggedQueueIndex !== index) {
                    player.moveInQueue(draggedQueueIndex, index);
                    refreshQueuePanel();
                }
            });

            // Touch-based drag reorder for mobile
            const handle = item.querySelector('.drag-handle');
            if (handle) {
                let _touchDragging = false;
                let _touchStartY = 0;
                let _touchCurrentOverIndex = null;

                handle.addEventListener('touchstart', (e) => {
                    _touchDragging = true;
                    _touchStartY = e.touches[0].clientY;
                    item.style.opacity = '0.5';
                    item.style.zIndex = '100';
                    draggedQueueIndex = index;
                    e.preventDefault();
                }, { passive: false });

                handle.addEventListener('touchmove', (e) => {
                    if (!_touchDragging) return;
                    e.preventDefault();
                    const touchY = e.touches[0].clientY;
                    const allItems = container.querySelectorAll('.queue-track-item');
                    let overIndex = null;
                    allItems.forEach((el, i) => {
                        const rect = el.getBoundingClientRect();
                        if (touchY >= rect.top && touchY <= rect.bottom) {
                            overIndex = i;
                        }
                    });
                    if (overIndex !== null && overIndex !== _touchCurrentOverIndex) {
                        allItems.forEach(el => el.style.borderTop = '');
                        if (overIndex !== index) {
                            allItems[overIndex].style.borderTop = '2px solid var(--highlight)';
                        }
                        _touchCurrentOverIndex = overIndex;
                    }
                }, { passive: false });

                handle.addEventListener('touchend', () => {
                    if (!_touchDragging) return;
                    _touchDragging = false;
                    item.style.opacity = '1';
                    item.style.zIndex = '';
                    container.querySelectorAll('.queue-track-item').forEach(el => el.style.borderTop = '');
                    if (_touchCurrentOverIndex !== null && _touchCurrentOverIndex !== index) {
                        player.moveInQueue(index, _touchCurrentOverIndex);
                        refreshQueuePanel();
                    }
                    _touchCurrentOverIndex = null;
                    draggedQueueIndex = null;
                });
            }
        });
    };

    const refreshQueuePanel = () => {
        sidePanelManager.refresh('queue', renderQueueControls, renderQueueContent);
    };

    const openQueuePanel = () => {
        sidePanelManager.open('queue', 'Queue', renderQueueControls, renderQueueContent);
        requestAnimationFrame(() => {
            const playing = sidePanelManager.contentElement?.querySelector('.queue-track-item.playing');
            if (playing) playing.scrollIntoView({ block: 'center', behavior: 'instant' });
        });
    };

    queueBtn.addEventListener('click', openQueuePanel);

    // Expose renderQueue for external updates (e.g. shuffle, add to queue)
    window.renderQueueFunction = () => {
        if (sidePanelManager.isActive('queue')) {
            refreshQueuePanel();
        }

        const overlay = document.getElementById('fullscreen-cover-overlay');
        if (overlay && getComputedStyle(overlay).display !== 'none') {
            ui.updateFullscreenMetadata(player.currentTrack, player.getNextTrack());
        }
    };

    const folderPage = document.getElementById('page-folder');
    if (folderPage) {
        folderPage.addEventListener('dragover', (e) => {
            if (e.dataTransfer.types.includes('text/playlist-id')) {
                e.preventDefault();
                folderPage.classList.add('drag-over-folder-page');
            }
        });
        folderPage.addEventListener('dragleave', () => {
            folderPage.classList.remove('drag-over-folder-page');
        });
        folderPage.addEventListener('drop', async (e) => {
            e.preventDefault();
            folderPage.classList.remove('drag-over-folder-page');
            const playlistId = e.dataTransfer.getData('text/playlist-id');
            const folderId = window.location.pathname.split('/')[2];
            if (playlistId && folderId) {
                const { db } = await import('./db.js');
                const { syncManager } = await import('./accounts/supabaseSync.js');
                const { showNotification } = await import('./downloads.js');
                try {
                    const updatedFolder = await db.addPlaylistToFolder(folderId, playlistId);
                    syncManager.syncUserFolder(updatedFolder, 'update');
                    window.dispatchEvent(new HashChangeEvent('hashchange'));
                    showNotification('Playlist added to folder');
                } catch (error) {
                    console.error('Failed to add playlist to folder:', error);
                    showNotification('Failed to add playlist to folder', 'error');
                }
            }
        });
    }

    // Search tabs (library no longer uses these – it has its own toolbar)
    document.querySelectorAll('.search-tab').forEach((tab) => {
        tab.addEventListener('click', () => {
            const page = tab.closest('.page');
            if (!page) return;

            page.querySelectorAll('.search-tab').forEach((t) => t.classList.remove('active'));
            page.querySelectorAll('.search-tab-content').forEach((c) => c.classList.remove('active'));

            tab.classList.add('active');

            const contentId = `search-tab-${tab.dataset.tab}`;
            const contentEl = document.getElementById(contentId);
            contentEl?.classList.add('active');

        });
    });

    // Settings tabs
    document.querySelectorAll('.settings-tab').forEach((tab) => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.settings-tab').forEach((t) => t.classList.remove('active'));
            document.querySelectorAll('.settings-tab-content').forEach((c) => c.classList.remove('active'));

            tab.classList.add('active');

            const contentId = `settings-tab-${tab.dataset.tab}`;
            document.getElementById(contentId)?.classList.add('active');
        });
    });

    // Three-dot more menu toggle for detail pages, player bar, and fullscreen
    document.addEventListener('click', (e) => {
        const moreBtn = e.target.closest('.detail-more-btn');
        if (moreBtn) {
            e.stopPropagation();
            const wrapper = moreBtn.closest('.detail-more-wrapper');
            const dropdown = wrapper.querySelector('.detail-more-dropdown');

            // Close all other open dropdowns first
            document.querySelectorAll('.detail-more-dropdown.open').forEach((d) => {
                if (d !== dropdown) d.classList.remove('open');
            });

            dropdown.classList.toggle('open');
            return;
        }

        // Close dropdown when clicking an item inside it
        const dropdownItem = e.target.closest('.detail-more-dropdown button');
        if (dropdownItem) {
            const dropdown = dropdownItem.closest('.detail-more-dropdown');
            if (dropdown) dropdown.classList.remove('open');
        }

        // Close all open dropdowns when clicking outside
        document.querySelectorAll('.detail-more-dropdown.open').forEach((d) => {
            d.classList.remove('open');
        });
    });

    // Tooltip for truncated text
    let tooltipEl = document.getElementById('custom-tooltip');
    if (!tooltipEl) {
        tooltipEl = document.createElement('div');
        tooltipEl.id = 'custom-tooltip';
        document.body.appendChild(tooltipEl);
    }

    const updateTooltipPosition = (e) => {
        const x = e.clientX + 15;
        const y = e.clientY + 15;

        // Prevent going off-screen
        const rect = tooltipEl.getBoundingClientRect();
        const winWidth = window.innerWidth;
        const winHeight = window.innerHeight;

        let finalX = x;
        let finalY = y;

        if (x + rect.width > winWidth) {
            finalX = e.clientX - rect.width - 10;
        }

        if (y + rect.height > winHeight) {
            finalY = e.clientY - rect.height - 10;
        }

        tooltipEl.style.transform = `translate(${finalX}px, ${finalY}px)`;
        // Reset top/left to 0 since we use transform
        tooltipEl.style.top = '0';
        tooltipEl.style.left = '0';
    };

    document.body.addEventListener('mouseover', (e) => {
        const selector =
            '.card-title, .card-subtitle, .track-item-details .title, .track-item-details .artist, .now-playing-bar .title, .now-playing-bar .artist, .now-playing-bar .album';
        const target = e.target.closest(selector);

        if (target) {
            // Remove native title if present to avoid double tooltip
            if (target.hasAttribute('title')) {
                target.removeAttribute('title');
            }

            if (target.scrollWidth > target.clientWidth) {
                tooltipEl.innerHTML = target.innerHTML.trim();
                tooltipEl.classList.add('visible');
                updateTooltipPosition(e);

                const moveHandler = (moveEvent) => {
                    updateTooltipPosition(moveEvent);
                };

                const outHandler = () => {
                    tooltipEl.classList.remove('visible');
                    target.removeEventListener('mousemove', moveHandler);
                    target.removeEventListener('mouseleave', outHandler);
                };

                target.addEventListener('mousemove', moveHandler);
                target.addEventListener('mouseleave', outHandler);
            }
        }
    });

    // Tap active nav tab to scroll to top
    document.querySelectorAll('.bottom-nav a, #sidebar-nav a').forEach(link => {
        link.addEventListener('click', (e) => {
            const href = link.getAttribute('href');
            const isActive = window.location.hash === href || window.location.pathname === href;
            if (isActive) {
                e.preventDefault();
                const mainContent = document.getElementById('main-content');
                if (mainContent) {
                    mainContent.scrollTo({ top: 0, behavior: 'smooth' });
                }
            }
        });
    });

    // Swipe down to dismiss fullscreen player
    (function initFullscreenSwipeDismiss() {
        const overlay = document.getElementById('fullscreen-cover-overlay');
        if (!overlay) return;
        let startY = 0, startX = 0, dragging = false, dist = 0;
        const THRESHOLD = 100;

        overlay.addEventListener('touchstart', (e) => {
            const t = e.target;
            if (t.closest('#fs-progress-bar') || t.closest('#fs-volume-bar') || t.closest('.fullscreen-buttons')) return;
            startY = e.touches[0].clientY;
            startX = e.touches[0].clientX;
            dragging = true;
            dist = 0;
        }, { passive: true });

        overlay.addEventListener('touchmove', (e) => {
            if (!dragging) return;
            const dy = e.touches[0].clientY - startY;
            const dx = Math.abs(e.touches[0].clientX - startX);
            if (dx > 40 && dist === 0) { dragging = false; return; }
            dist = Math.max(0, dy);
            if (dist > 0) {
                const pct = Math.min(dist / 300, 1);
                overlay.style.transform = `translateY(${dist}px)`;
                overlay.style.opacity = String(1 - pct * 0.5);
            }
        }, { passive: true });

        overlay.addEventListener('touchend', () => {
            if (!dragging) return;
            dragging = false;
            if (dist >= THRESHOLD) {
                overlay.style.transition = 'transform 0.2s ease-out, opacity 0.2s ease-out';
                overlay.style.transform = 'translateY(100%)';
                overlay.style.opacity = '0';
                overlay.addEventListener('transitionend', function onEnd() {
                    overlay.removeEventListener('transitionend', onEnd);
                    overlay.style.transition = '';
                    overlay.style.transform = '';
                    overlay.style.opacity = '';
                    ui.closeFullscreenCover();
                }, { once: true });
            } else {
                overlay.style.transition = 'transform 0.15s ease-out, opacity 0.15s ease-out';
                overlay.style.transform = '';
                overlay.style.opacity = '';
                overlay.addEventListener('transitionend', function onEnd() {
                    overlay.removeEventListener('transitionend', onEnd);
                    overlay.style.transition = '';
                }, { once: true });
            }
            dist = 0;
        }, { passive: true });
    })();

    // Swipe left/right to toggle cover and lyrics in fullscreen
    (function initFullscreenSwipeLyrics() {
        const overlay = document.getElementById('fullscreen-cover-overlay');
        if (!overlay) return;
        let startX = 0, startY = 0, active = false;
        const THRESHOLD = 60;

        overlay.addEventListener('touchstart', (e) => {
            const t = e.target;
            if (t.closest('#fs-progress-bar') || t.closest('#fs-volume-bar') || t.closest('.fullscreen-buttons')) return;
            startX = e.touches[0].clientX;
            startY = e.touches[0].clientY;
            active = true;
        }, { passive: true });

        overlay.addEventListener('touchend', (e) => {
            if (!active) return;
            active = false;
            const dx = e.changedTouches[0].clientX - startX;
            const dy = Math.abs(e.changedTouches[0].clientY - startY);
            if (dy > Math.abs(dx)) return;
            if (Math.abs(dx) < THRESHOLD) return;
            const lyricsBtn = document.getElementById('toggle-fullscreen-lyrics-btn');
            if (!lyricsBtn) return;
            const lyricsOverlay = document.getElementById('lyrics-fullscreen-overlay');
            const isLyricsVisible = lyricsOverlay && lyricsOverlay.style.display !== 'none';
            if (dx < 0 && !isLyricsVisible) lyricsBtn.click();
            else if (dx > 0 && isLyricsVisible) lyricsBtn.click();
        }, { passive: true });
    })();

    // Long-press on track items for context menu
    (function initLongPressContextMenu() {
        let timer = null, sx = 0, sy = 0;
        const HOLD_MS = 500, MOVE_THRESHOLD = 10;

        document.addEventListener('touchstart', (e) => {
            const row = e.target.closest('.track-list-item, .dl-track-item, .search-result-item');
            if (!row) return;
            sx = e.touches[0].clientX;
            sy = e.touches[0].clientY;
            timer = setTimeout(() => {
                timer = null;
                e.preventDefault?.();
                const rect = row.getBoundingClientRect();
                const menuBtn = row.querySelector('.more-btn, .three-dot-btn, [data-track-id]');
                if (menuBtn) {
                    const evt = new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 });
                    menuBtn.dispatchEvent(evt);
                } else {
                    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }));
                }
            }, HOLD_MS);
        }, { passive: false });

        document.addEventListener('touchmove', (e) => {
            if (!timer) return;
            if (Math.abs(e.touches[0].clientX - sx) > MOVE_THRESHOLD || Math.abs(e.touches[0].clientY - sy) > MOVE_THRESHOLD) {
                clearTimeout(timer);
                timer = null;
            }
        }, { passive: true });

        document.addEventListener('touchend', () => {
            if (timer) { clearTimeout(timer); timer = null; }
        }, { passive: true });

        document.addEventListener('touchcancel', () => {
            if (timer) { clearTimeout(timer); timer = null; }
        }, { passive: true });
    })();

    // Swipe-right on track items to quickly add to queue
    (function initSwipeToQueue() {
        let row = null, startX = 0, startY = 0, swiping = false;
        const SWIPE_THRESHOLD = 70, VERTICAL_MAX = 35;

        document.addEventListener('touchstart', (e) => {
            const el = e.target.closest('.track-item, .dl-track-item, .search-result-item');
            if (!el || el.closest('.queue-track-item')) return;
            row = el;
            startX = e.touches[0].clientX;
            startY = e.touches[0].clientY;
            swiping = false;
        }, { passive: true });

        document.addEventListener('touchmove', (e) => {
            if (!row) return;
            const dx = e.touches[0].clientX - startX;
            const dy = Math.abs(e.touches[0].clientY - startY);
            if (dy > VERTICAL_MAX) { row.style.transform = ''; row = null; return; }
            if (dx > 20) {
                swiping = true;
                const clamped = Math.min(dx, 100);
                row.style.transform = `translateX(${clamped}px)`;
                row.style.transition = 'none';
            }
        }, { passive: true });

        document.addEventListener('touchend', () => {
            if (!row) return;
            const el = row;
            const wasSwiping = swiping;
            row = null;
            swiping = false;

            if (!wasSwiping) return;

            const currentTransform = el.style.transform;
            const match = currentTransform.match(/translateX\((\d+)/);
            const dx = match ? parseInt(match[1]) : 0;

            if (dx >= SWIPE_THRESHOLD) {
                const track = trackDataStore.get(el);
                if (track && !track.isUnavailable && !track.isLocal) {
                    hapticMedium();
                    player.addToQueue(track);
                    if (window.renderQueueFunction) window.renderQueueFunction();
                    showNotification(`Added to queue: ${track.title || 'Track'}`);
                    el.style.transition = 'transform 0.15s ease, background 0.15s ease';
                    el.style.background = 'rgba(74, 222, 128, 0.1)';
                    el.style.transform = 'translateX(0)';
                    setTimeout(() => { el.style.background = ''; el.style.transition = ''; }, 400);
                } else {
                    el.style.transition = 'transform 0.2s ease';
                    el.style.transform = 'translateX(0)';
                    setTimeout(() => { el.style.transition = ''; }, 250);
                }
            } else {
                el.style.transition = 'transform 0.2s ease';
                el.style.transform = 'translateX(0)';
                setTimeout(() => { el.style.transition = ''; }, 250);
            }
        }, { passive: true });

        document.addEventListener('touchcancel', () => {
            if (row) {
                row.style.transform = '';
                row.style.transition = '';
                row = null;
                swiping = false;
            }
        }, { passive: true });
    })();

}
