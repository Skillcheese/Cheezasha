import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ calculateNetworth: vi.fn(), listeners: {} }));

vi.mock('../../core/config.js', () => ({
    default: { isFeatureEnabled: () => false, getSetting: () => false, onSettingChange() {}, offSettingChange() {} },
}));
vi.mock('../../core/connection-state.js', () => ({ default: { isConnected: () => true, on() {}, off() {} } }));
vi.mock('../../core/data-manager.js', () => ({
    default: {
        on: (event, handler) => (mocks.listeners[event] = handler),
        off: (event) => delete mocks.listeners[event],
    },
}));
vi.mock('../../api/marketplace.js', () => ({ default: { on() {}, off() {} } }));
vi.mock('./networth-calculator.js', () => ({ calculateNetworth: mocks.calculateNetworth }));
vi.mock('./networth-display.js', () => {
    const display = { setNetworthFeature() {}, initialize() {}, update() {}, disable() {} };
    return { networthHeaderDisplay: display, networthInventoryDisplay: display };
});
vi.mock('./networth-cache.js', () => ({ default: { clear() {} } }));
vi.mock('./networth-history.js', () => ({ default: { initialize() {}, disable() {} } }));
vi.mock('./networth-history-chart.js', () => ({ default: { setNetworthFeature() {}, closeModal() {} } }));
vi.mock('./networth-exclusions.js', () => ({ initExclusions: async () => {} }));
vi.mock('./networth-exclusion-popup.js', () => ({ default: { refresh() {}, close() {} } }));

import networthFeature from './index.js';

describe('networth recalculation', () => {
    const { calculateNetworth, listeners } = mocks;

    /** Change the inventory once per second */
    const play = async (seconds) => {
        for (let i = 0; i < seconds; i++) {
            listeners.items_updated();
            await vi.advanceTimersByTimeAsync(1000);
        }
    };

    beforeEach(async () => {
        vi.useFakeTimers();
        const page = new EventTarget();
        page.hidden = false;
        vi.stubGlobal('document', page);
        calculateNetworth.mockResolvedValue({ totalNetworth: 1 });
        await networthFeature.initialize();
        calculateNetworth.mockClear();
    });

    afterEach(() => {
        networthFeature.disable();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('runs every 15 seconds during constant inventory changes', async () => {
        await play(61);
        expect(calculateNetworth).toHaveBeenCalledTimes(4);
    });

    it('runs soon after a change that follows a quiet period', async () => {
        await vi.advanceTimersByTimeAsync(60000);
        listeners.items_updated();
        await vi.advanceTimersByTimeAsync(500);
        expect(calculateNetworth).toHaveBeenCalledTimes(1);
    });

    it('waits while the tab is hidden and runs once when it is shown', async () => {
        document.hidden = true;
        await play(60);
        expect(calculateNetworth).not.toHaveBeenCalled();

        document.hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
        expect(calculateNetworth).toHaveBeenCalledTimes(1);
    });

    it('recalculates in a hidden tab when an up to date value is needed', async () => {
        document.hidden = true;
        await networthFeature.refreshIfHeldBack();
        expect(calculateNetworth).not.toHaveBeenCalled();
        await play(20);
        await networthFeature.refreshIfHeldBack();
        expect(calculateNetworth).toHaveBeenCalledTimes(1);
    });
});
