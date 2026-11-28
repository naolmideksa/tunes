// js/fullscreen-background.js — Fluid animated WebGL background using @kawarp/core
import { Kawarp } from '@kawarp/core';

class FullscreenBackground {
    constructor(canvasId = 'visualizer-canvas', coverImgId = 'fullscreen-cover-image') {
        this.canvasId = canvasId;
        this.coverImgId = coverImgId;
        this.kawarp = null;
        this.canvas = null;
        this.isInitialized = false;
        this.isRunning = false;
        this.currentCoverUrl = null;
        this._resizeHandler = () => this.resize();
        this._visibilityHandler = () => this._handleVisibility();
    }

    init() {
        if (this.isInitialized && this.kawarp) return true;
        try {
            const canvas = document.getElementById(this.canvasId);
            if (!canvas) return false;
            this.canvas = canvas;
            this.kawarp = new Kawarp(canvas, {
                warpIntensity: 1.0,
                blurPasses: 8,
                animationSpeed: 1.0,
                transitionDuration: 1000,
                saturation: 1.5,
                dithering: 0.008,
                scale: 1.25
            });
            this.isInitialized = true;
            window.addEventListener('resize', this._resizeHandler, { passive: true });
            document.addEventListener('visibilitychange', this._visibilityHandler);
            return true;
        } catch (err) {
            console.warn(`[FullscreenBackground:${this.canvasId}] Failed to initialize Kawarp:`, err);
            return false;
        }
    }

    async loadCover(coverUrl) {
        if (!coverUrl) return;
        if (!this.isInitialized) {
            this.init();
        }
        if (!this.kawarp) return;
        if (this.currentCoverUrl === coverUrl) return;
        this.currentCoverUrl = coverUrl;

        try {
            const coverImg = document.getElementById(this.coverImgId);
            if (coverImg && coverImg.complete && coverImg.naturalWidth > 0 && coverImg.src === coverUrl) {
                try {
                    this.kawarp.loadImageElement(coverImg);
                    return;
                } catch {
                    // Fall back to CORS-safe URL loading
                }
            }

            let targetUrl = coverUrl;
            if (!targetUrl.startsWith('data:') && !targetUrl.startsWith('blob:')) {
                const sep = targetUrl.includes('?') ? '&' : '?';
                targetUrl = `${targetUrl}${sep}kawarp=1`;
            }
            try {
                await this.kawarp.loadImage(targetUrl);
            } catch {
                const proxied = window.__imgProxy?.(coverUrl);
                if (proxied && proxied !== coverUrl) {
                    await this.kawarp.loadImage(proxied);
                }
            }
        } catch (err) {
            console.warn(`[FullscreenBackground:${this.canvasId}] Failed to load cover into Kawarp:`, err);
        }
    }

    start(coverUrl) {
        if (!this.isInitialized) {
            this.init();
        }
        if (coverUrl) {
            this.loadCover(coverUrl);
        }
        if (this.kawarp && !this.isRunning) {
            try {
                this.kawarp.start();
                this.isRunning = true;
            } catch (err) {
                console.warn('[FullscreenBackground] Failed to start Kawarp:', err);
            }
        }
    }

    stop() {
        if (this.kawarp && this.isRunning) {
            try {
                this.kawarp.stop();
            } catch {}
            this.isRunning = false;
        }
    }

    resize() {
        if (this.kawarp) {
            try {
                this.kawarp.resize();
            } catch {}
        }
    }

    _handleVisibility() {
        if (document.visibilityState === 'hidden') {
            if (this.isRunning && this.kawarp) {
                try { this.kawarp.stop(); } catch {}
            }
        } else if (document.visibilityState === 'visible') {
            if (this.isRunning && this.kawarp) {
                try { this.kawarp.start(); } catch {}
            }
        }
    }

    destroy() {
        this.stop();
        if (this.kawarp) {
            try {
                this.kawarp.dispose();
            } catch {}
            this.kawarp = null;
        }
        window.removeEventListener('resize', this._resizeHandler);
        document.removeEventListener('visibilitychange', this._visibilityHandler);
        this.isInitialized = false;
        this.currentCoverUrl = null;
        this.canvas = null;
    }
}

export const fullscreenBackground = new FullscreenBackground('visualizer-canvas', 'fullscreen-cover-image');
export const lyricsBackground = new FullscreenBackground('lyrics-visualizer-canvas', 'lyrics-fs-cover-img');
