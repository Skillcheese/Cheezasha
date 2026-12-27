/**
 * Action Countdown
 * Replaces the static time text on the action progress bar with a live countdown.
 * Syncs to the game's progress bar fill via scaleX transform.
 */

import config from '../../core/config.js';
import domObserver from '../../core/dom-observer.js';
import dataManager from '../../core/data-manager.js';

class ActionCountdown {
    constructor() {
        this.initialized = false;
        this.rafId = null;
        this.textEl = null;
        this.fillBar = null;
        this.totalTime = null;
        this.unregisterObserver = null;
        this.actionCompletedHandler = null;
        this.lastCompletedAt = null;
        this.settingChangeHandler = null;
    }

    initialize() {
        if (this.initialized) return;

        if (!this.settingChangeHandler) {
            this.settingChangeHandler = (enabled) => {
                if (enabled) {
                    this.initialized = false;
                    this.initialize();
                } else {
                    this.disable();
                }
            };
            config.onSettingChange('actionPanel_liveCountdown', this.settingChangeHandler);
        }

        if (!config.getSetting('actionPanel_liveCountdown')) return;

        this.actionCompletedHandler = () => this._onActionCompleted();
        dataManager.on('action_completed', this.actionCompletedHandler);

        this.unregisterObserver = domObserver.onClass(
            'ActionCountdown',
            'ProgressBar_text',
            (el) => {
                this._onProgressBarText(el);
            },
            { debounce: true }
        );

        const existing = document.querySelector('[class*="ProgressBar_text"]');
        if (existing) {
            this._onProgressBarText(existing);
        }

        this.initialized = true;
    }

    _onProgressBarText(textEl) {
        this.textEl = textEl;
        this.fillBar = null;
        this._parseTotalTime();
        this._startLoop();
    }

    _parseTotalTime() {
        if (!this.textEl) return;
        const span = this.textEl.querySelector('span');
        if (!span) return;
        const val = parseFloat(span.textContent);
        if (!isNaN(val) && val > 0) {
            this.totalTime = val;
        }
    }

    _onActionCompleted() {
        this.lastCompletedAt = Date.now();
        setTimeout(() => {
            if (!this._isPaused()) this._parseTotalTime();
        }, 50);
    }

    /**
     * Check whether the countdown is on hold because the tab is hidden. Nothing is lost by that:
     * the first visible tick reads the time and duration from the fill bar again.
     * Without a fill bar the text itself is the source of the total time, so it has to stay live.
     * @returns {boolean}
     */
    _isPaused() {
        return document.hidden && !!this.fillBar?.isConnected;
    }

    /**
     * Find the animated inner bar element.
     * DOM: progressBar > innerBarContainer > innerBar (scaleX animated)
     */
    _findFillBar() {
        if (!this.textEl) return null;
        const parent = this.textEl.parentElement;
        if (!parent) return null;

        for (const child of parent.children) {
            if (child === this.textEl) continue;
            if (child.children.length > 0) {
                for (const grandchild of child.children) {
                    if (grandchild.className?.includes('innerBar')) {
                        return grandchild;
                    }
                }
            }
        }
        return null;
    }

    _startLoop() {
        if (this.rafId) return;
        this._tick();
    }

    _stopLoop() {
        if (this.rafId) {
            clearTimeout(this.rafId);
            this.rafId = null;
        }
    }

    _tick() {
        this.rafId = setTimeout(() => this._tick(), 200);

        if (!this.textEl || !this.textEl.isConnected || !this.totalTime || this._isPaused()) return;

        const span = this.textEl.querySelector('span');
        if (!span) return;

        if (!this.fillBar || !this.fillBar.isConnected) {
            this.fillBar = this._findFillBar();
        }

        let remaining;
        if (this.fillBar) {
            const transform = getComputedStyle(this.fillBar).transform;
            if (transform && transform !== 'none') {
                const match = transform.match(/matrix\(([^)]+)\)/);
                if (match) {
                    const scaleX = parseFloat(match[1]);
                    const progressBar = this.fillBar.parentElement?.parentElement;
                    const duration = progressBar
                        ? parseFloat(getComputedStyle(progressBar).getPropertyValue('--duration'))
                        : this.totalTime;
                    if (duration > 0) {
                        this.totalTime = duration;
                        remaining = duration * (1 - scaleX);
                    }
                }
            }
        }

        if (remaining === undefined && this.lastCompletedAt) {
            const elapsed = (Date.now() - this.lastCompletedAt) / 1000;
            remaining = Math.max(0, this.totalTime - elapsed);
        }

        if (remaining !== undefined) {
            remaining = Math.max(0, remaining);
            const text = remaining.toFixed(1) + 's / ' + this.totalTime.toFixed(1) + 's';
            if (span.textContent !== text) {
                span.textContent = text;
            }
        }
    }

    disable() {
        this._stopLoop();
        if (this.textEl && this.totalTime) {
            const span = this.textEl.querySelector('span');
            if (span) {
                span.textContent = this.totalTime.toFixed(1) + 's';
            }
        }
        if (this.actionCompletedHandler) {
            dataManager.off('action_completed', this.actionCompletedHandler);
            this.actionCompletedHandler = null;
        }
        if (this.unregisterObserver) {
            this.unregisterObserver();
            this.unregisterObserver = null;
        }
        this.textEl = null;
        this.fillBar = null;
        this.totalTime = null;
        this.lastCompletedAt = null;
        this.initialized = false;
    }
}

const actionCountdown = new ActionCountdown();

export default actionCountdown;
