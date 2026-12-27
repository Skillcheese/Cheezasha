/**
 * Action Stats Layout
 * Renders the stat lines below skill action tiles (max-produceable and gathering-stats) and keeps
 * them sized to the tile. Unchanged stats don't touch the DOM. The rest is measured and written in
 * batches across all tiles, because alternating between the two forces a page layout per tile.
 */

import { formatKMB } from '../../utils/formatters.js';

const BASE_FONT_SIZE = 11;
const MIN_FONT_SIZE = 5;
const MIN_SCALE_X = 0.6;
const HORIZONTAL_PADDING = 16;
const FIT_RETRIES = 4;
const FIT_RETRY_DELAY_MS = 60;

// Shared offscreen canvas for text-width measurement. Canvas measureText() computes width
// without touching page layout, unlike getBoundingClientRect().
let measureCtx = null;
function measureTextWidth(text, fontSize, fontFamily, fontWeight) {
    if (!measureCtx) {
        measureCtx = document.createElement('canvas').getContext('2d');
    }
    measureCtx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
    return measureCtx.measureText(text).width;
}

/**
 * Find the largest font size (and horizontal squeeze, if the smallest is still too wide) that fits.
 * @param {number} availableWidth - px
 * @param {(fontSize: number) => number} measure - Text width at a font size
 * @returns {{fontSize: number, scaleX: number}}
 */
export function fitText(availableWidth, measure) {
    let fontSize = BASE_FONT_SIZE;
    let textWidth = measure(fontSize);
    while (textWidth > availableWidth && fontSize > MIN_FONT_SIZE) {
        fontSize -= 1;
        textWidth = measure(fontSize);
    }
    const scaleX = textWidth > availableWidth ? Math.max(MIN_SCALE_X, availableWidth / textWidth) : 1;
    return { fontSize, scaleX };
}

/**
 * Build the HTML of the stat lines.
 * @param {Array<{stat?: string, color: string, text: string}>} lines
 * @returns {string}
 */
export function buildStatLinesHtml(lines) {
    return lines
        .map(({ stat, color, text }) => {
            const statAttribute = stat ? `data-stat="${stat}" ` : '';
            return `<div class="mwi-action-stat-line" style="white-space: nowrap;"><span ${statAttribute}style="color: ${color};">${text}</span></div>`;
        })
        .join('');
}

/**
 * Add the best-action emojis and the gold-neutral XP rate to a tile's stat lines.
 * @param {Array<{stat?: string, color: string, text: string}>} lines
 * @param {Object} indicators
 * @param {boolean} indicators.isBestProfit
 * @param {boolean} indicators.isBestExp
 * @param {boolean} indicators.isBestOverall
 * @param {number|null|undefined} indicators.effectiveXp - Gold-neutral XP/hr, if known
 * @returns {Array<{stat?: string, color: string, text: string}>}
 */
export function addIndicators(lines, { isBestProfit, isBestExp, isBestOverall, effectiveXp }) {
    return lines.map((line) => {
        switch (line.stat) {
            case 'profit':
                return isBestProfit ? { ...line, text: `${line.text} 💰` } : line;
            case 'exp':
                return isBestExp ? { ...line, text: `${line.text} 🧠` } : line;
            case 'overall': {
                const text = effectiveXp != null ? `Eff. XP/hr: ${formatKMB(effectiveXp)}` : line.text;
                return { ...line, text: isBestOverall ? `${text} 🏆` : text };
            }
            default:
                return line;
        }
    });
}

/**
 * Explain how the gold-neutral XP rate of a losing action was calculated.
 * @param {Object} data - Tile data with profitPerHour, expPerHour and effectiveXpPerHour
 * @param {number|null} recoveryProfit - Profit/hr of the action that recovers the loss
 * @param {string|null} recoveryActionName
 * @returns {string} Tooltip text, empty if the action makes no loss
 */
export function getOverallTitle(data, recoveryProfit, recoveryActionName) {
    const effXp = data.effectiveXpPerHour;
    if (!(data.profitPerHour < 0 && recoveryProfit > 0 && effXp != null)) return '';

    const loss = Math.abs(data.profitPerHour);
    const ratio = loss / recoveryProfit;
    return (
        `Gold-neutral XP rate\n` +
        `This action: ${formatKMB(data.expPerHour)} XP/hr, -${formatKMB(loss)}/hr\n` +
        `Recovery: ${recoveryActionName} (+${formatKMB(recoveryProfit)}/hr)\n` +
        `Ratio: ${ratio.toFixed(2)}hr recovery per 1hr action\n` +
        `Diluted: ${formatKMB(data.expPerHour)} / ${(1 + ratio).toFixed(2)} = ${formatKMB(effXp)}`
    );
}

function setStyle(element, property, value) {
    if (element.style[property] !== value) {
        element.style[property] = value;
    }
}

function getTileWidth(actionPanel, displayElement) {
    return actionPanel.getBoundingClientRect().width || displayElement.getBoundingClientRect().width;
}

export class ActionStatsLayout {
    constructor() {
        this.rendered = new WeakMap(); // displayElement → { key, width } of what it currently shows
        this.fitQueue = new Map(); // displayElement → { actionPanel, retries }
        this.syncQueue = new Map(); // displayElement → { actionPanel, frames }
        this.fitFrame = null;
        this.syncFrame = null;
        this.resizeObserver = null;
    }

    /**
     * Show stat lines in a display element. Does nothing if it already shows exactly these.
     * @param {HTMLElement} actionPanel - Action tile
     * @param {HTMLElement} displayElement - Stats container inside the tile
     * @param {Array<{stat?: string, color: string, text: string}>} lines
     * @param {string} [overallTitle=''] - Tooltip of the line with stat "overall"
     */
    render(actionPanel, displayElement, lines, overallTitle = '') {
        const html = buildStatLinesHtml(lines);
        const key = `${html}\n${overallTitle}`;
        const isChanged = this.rendered.get(displayElement)?.key !== key;

        setStyle(displayElement, 'display', html ? 'block' : 'none');
        if (!isChanged) return;

        displayElement.innerHTML = html;
        this.rendered.set(displayElement, { key, width: null });
        if (!html) {
            this.scheduleSync(actionPanel, displayElement);
            return;
        }

        const overallSpan = displayElement.querySelector('[data-stat="overall"]');
        if (overallSpan) {
            overallSpan.title = overallTitle;
        }

        // Hidden until the lines are sized, to not flash oversized text
        displayElement.style.visibility = 'hidden';
        this.scheduleFit(actionPanel, displayElement);
    }

    /**
     * Follow size changes of a display element.
     * @param {HTMLElement} displayElement
     */
    observe(displayElement) {
        if (!this.resizeObserver) {
            this.resizeObserver = new ResizeObserver((entries) => {
                for (const entry of entries) {
                    this._onResize(entry.target);
                }
            });
        }
        this.resizeObserver.observe(displayElement);
    }

    /**
     * Schedule the tile's bottom margin to be matched to the height of its stats.
     * @param {HTMLElement} actionPanel
     * @param {HTMLElement} displayElement
     */
    scheduleSync(actionPanel, displayElement) {
        // Repeated in the frame after the next one, when late layout changes have settled
        this.syncQueue.set(displayElement, { actionPanel, frames: 2 });
        if (this.syncFrame === null) {
            this.syncFrame = requestAnimationFrame(() => this._runSync());
        }
    }

    /**
     * Schedule the stat lines to be fitted to the tile width.
     * @param {HTMLElement} actionPanel
     * @param {HTMLElement} displayElement
     * @param {number} [retries] - How often to try again while the tile has no width
     */
    scheduleFit(actionPanel, displayElement, retries = FIT_RETRIES) {
        this.fitQueue.set(displayElement, { actionPanel, retries });
        if (this.fitFrame === null) {
            this.fitFrame = requestAnimationFrame(() => this._runFit());
        }
    }

    /**
     * Stop observing and drop all scheduled work.
     */
    reset() {
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        if (this.fitFrame !== null) cancelAnimationFrame(this.fitFrame);
        if (this.syncFrame !== null) cancelAnimationFrame(this.syncFrame);
        this.fitFrame = null;
        this.syncFrame = null;
        this.fitQueue.clear();
        this.syncQueue.clear();
    }

    _onResize(displayElement) {
        const actionPanel = displayElement.parentElement;
        if (!actionPanel) return;

        // Fit again if the width changed since (e.g. the tile was hidden or the window resized)
        const state = this.rendered.get(displayElement);
        if (state && state.width !== null) {
            const width = getTileWidth(actionPanel, displayElement);
            if (width && width !== state.width) {
                this.scheduleFit(actionPanel, displayElement);
            }
        }
        this.scheduleSync(actionPanel, displayElement);
    }

    _runFit() {
        this.fitFrame = null;
        const entries = [...this.fitQueue];
        this.fitQueue.clear();

        // Read everything first
        const fits = [];
        for (const [displayElement, { actionPanel, retries }] of entries) {
            const width = getTileWidth(actionPanel, displayElement);
            const availableWidth = Math.max(0, width - HORIZONTAL_PADDING);
            const lines = [];

            if (availableWidth) {
                for (const line of displayElement.querySelectorAll('.mwi-action-stat-line')) {
                    const span = line.querySelector('span');
                    if (!span) continue;
                    const { fontFamily, fontWeight } = getComputedStyle(span);
                    const text = span.textContent;
                    const measure = (fontSize) => measureTextWidth(text, fontSize, fontFamily, fontWeight);
                    lines.push({ span, ...fitText(availableWidth, measure) });
                }
            }
            fits.push({ actionPanel, displayElement, retries, width, availableWidth, lines });
        }

        // Then write
        for (const { actionPanel, displayElement, retries, width, availableWidth, lines } of fits) {
            // A hidden tile is fitted by the resize observer once it is shown
            if (!availableWidth && retries > 0 && actionPanel.style.display !== 'none') {
                setTimeout(() => {
                    // Skip if it was rendered again (and queued) meanwhile
                    if (!this.fitQueue.has(displayElement)) {
                        this.scheduleFit(actionPanel, displayElement, retries - 1);
                    }
                }, FIT_RETRY_DELAY_MS);
                continue;
            }

            for (const { span, fontSize, scaleX } of lines) {
                span.style.setProperty('display', 'inline-block');
                span.style.setProperty('transform-origin', 'left center');
                span.style.setProperty('transform', `scaleX(${scaleX})`);
                span.style.setProperty('font-size', `${fontSize}px`, 'important');
            }

            const state = this.rendered.get(displayElement);
            if (state) state.width = width;

            // Reveal now that sizing is complete (or can't be done).
            displayElement.style.visibility = '';
            this.syncQueue.set(displayElement, { actionPanel, frames: 3 });
        }

        // Match the margins in this same frame, so tiles don't overlap for one
        if (this.syncQueue.size > 0) {
            if (this.syncFrame !== null) cancelAnimationFrame(this.syncFrame);
            this._runSync();
        }
    }

    _runSync() {
        this.syncFrame = null;

        const measured = [];
        for (const [displayElement, entry] of this.syncQueue) {
            const { actionPanel } = entry;
            entry.frames -= 1;
            if (entry.frames <= 0) this.syncQueue.delete(displayElement);
            if (!actionPanel.isConnected || !displayElement.isConnected) continue;

            const isHidden = displayElement.style.display === 'none';
            const height = isHidden
                ? 0
                : Math.ceil(displayElement.getBoundingClientRect().height || displayElement.offsetHeight || 0);
            measured.push({ actionPanel, isHidden, height });
        }

        for (const { actionPanel, isHidden, height } of measured) {
            setStyle(actionPanel, 'alignSelf', 'flex-start');
            setStyle(actionPanel, 'overflow', 'visible');
            if (actionPanel.style.position !== 'relative' && actionPanel.style.position !== 'absolute') {
                actionPanel.style.position = 'relative';
            }

            if (isHidden) {
                setStyle(actionPanel, 'marginBottom', '');
            } else if (height > 0) {
                setStyle(actionPanel, 'marginBottom', `${height}px`);
            }
        }

        if (this.syncQueue.size > 0) {
            this.syncFrame = requestAnimationFrame(() => this._runSync());
        }
    }
}
