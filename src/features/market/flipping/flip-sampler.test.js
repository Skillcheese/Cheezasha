import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const db = new Map();
const storage = {
    get: vi.fn(async (key, _store, fallback = null) => structuredClone(db.get(key)) ?? fallback),
    getJSON: vi.fn(async (key, _store, fallback = null) => structuredClone(db.get(key)) ?? fallback),
    set: vi.fn(),
    delete: vi.fn(async (key) => db.delete(key)),
    getAllKeys: vi.fn(async () => [...db.keys()]),
};
const marketAPI = {
    marketData: null,
    lastFetchTimestamp: null,
    listeners: [],
    on: (callback) => marketAPI.listeners.push(callback),
    off: (callback) => (marketAPI.listeners = marketAPI.listeners.filter((l) => l !== callback)),
    isLoaded: () => marketAPI.marketData !== null,
    fetch: vi.fn(),
};
vi.mock('../../../core/storage.js', () => ({ default: storage }));
vi.mock('../../../core/config.js', () => ({ default: { getSetting: () => true } }));
vi.mock('../../../api/marketplace.js', () => ({ default: marketAPI }));

const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const LEGACY_KEY = 'flipPriceHistory';
const snapKeys = () => [...db.keys()].filter((key) => key.startsWith('snap:'));

let sampler;

/** Publish new market data at the given time and wait until the snapshot is stored */
async function publish(time, marketData) {
    vi.setSystemTime(time);
    marketAPI.marketData = marketData;
    marketAPI.lastFetchTimestamp = time;
    marketAPI.listeners.forEach((callback) => callback());
    await sampler.storageQueue;
}

describe('FlipSampler', () => {
    beforeEach(async () => {
        vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval'] });
        vi.resetModules();
        db.clear();
        storage.set.mockReset();
        storage.set.mockImplementation(async (key, value) => {
            db.set(key, structuredClone(value));
            return true;
        });
        marketAPI.marketData = null;
        marketAPI.lastFetchTimestamp = null;
        marketAPI.listeners = [];
        ({ default: sampler } = await import('./flip-sampler.js'));
    });

    afterEach(() => {
        sampler.disable();
        vi.useRealTimers();
    });

    test('each sample writes only its own record and keeps null prices', async () => {
        await sampler.initialize();
        await publish(NOW, { '/items/a': { 0: { a: 5, b: -1 }, 3: { a: -1, b: -1 } } });
        await publish(NOW + HOUR, { '/items/a': { 0: { a: 6, b: 4 } } });

        expect(storage.set.mock.calls.map(([key]) => key)).toEqual([`snap:${NOW}`, `snap:${NOW + HOUR}`]);
        expect(sampler.getAllHistory()).toEqual({});

        await sampler.loadHistory();
        expect(sampler.getAllHistory()).toEqual({
            '/items/a:0': [
                { t: NOW, a: 5, b: null },
                { t: NOW + HOUR, a: 6, b: 4 },
            ],
        });
    });

    test('loaded history follows new snapshots and is freed on release', async () => {
        await sampler.initialize();
        await publish(NOW, { '/items/a': { 0: { a: 1, b: 1 } } });
        await sampler.loadHistory();
        await publish(NOW + 1, { '/items/a': { 0: { a: 2, b: 2 } } });
        expect(sampler.getHistory('/items/a').map((s) => s.a)).toEqual([1, 2]);

        sampler.releaseHistory();
        expect(sampler.isHistoryLoaded()).toBe(false);
        expect(sampler.getHistory('/items/a')).toEqual([]);
    });

    test('releasing during a load does not leave the history in memory', async () => {
        await sampler.initialize();
        await publish(NOW, { '/items/a': { 0: { a: 1, b: 1 } } });
        const load = sampler.loadHistory();
        sampler.releaseHistory();
        await load;
        expect(sampler.isHistoryLoaded()).toBe(false);
    });

    test('limits samples per item, thins old records and expires after 14 days', async () => {
        await sampler.initialize();
        const quarter = HOUR / 4;
        for (let i = 0; i < 360; i++) {
            const data = { '/items/common': { 0: { a: i, b: i } } };
            if (i === 2) data['/items/rare'] = { 0: { a: 99, b: 98 } };
            await publish(NOW + i * quarter, data);
        }

        // Thinned once: only the rare item is left of the oldest records
        expect(snapKeys().length).toBeLessThan(360);
        expect(db.get(`snap:${NOW + 2 * quarter}`).prices).toEqual({ '/items/rare:0': [99, 98] });

        await sampler.loadHistory();
        const common = sampler.getHistory('/items/common');
        expect(common).toHaveLength(300);
        expect(common[0].a).toBe(60);
        expect(common.at(-1).a).toBe(359);
        expect(sampler.getHistory('/items/rare')).toEqual([{ t: NOW + 2 * quarter, a: 99, b: 98 }]);

        await publish(NOW + 40 * 24 * HOUR, { '/items/common': { 0: { a: 1, b: 1 } } });
        expect(snapKeys()).toEqual([`snap:${NOW + 40 * 24 * HOUR}`]);
        expect(sampler.getAllHistory()).toEqual({ '/items/common:0': [{ t: NOW + 40 * 24 * HOUR, a: 1, b: 1 }] });
    });

    test('keeps a snapshot whose write failed and stores it with the next one', async () => {
        await sampler.initialize();
        storage.set.mockResolvedValueOnce(false);
        await publish(NOW, { '/items/a': { 0: { a: 1, b: 1 } } });
        expect(snapKeys()).toEqual([]);
        await publish(NOW + 1, { '/items/a': { 0: { a: 2, b: 2 } } });
        expect(snapKeys()).toEqual([`snap:${NOW}`, `snap:${NOW + 1}`]);
    });

    describe('migration of the old single-record history', () => {
        const legacy = {
            '/items/a:0': [
                { t: NOW - 2 * HOUR, a: 1, b: null },
                { t: NOW - HOUR, a: 2, b: 3 },
            ],
            '/items/b:5': [{ t: NOW - HOUR, a: null, b: 7 }],
        };

        test('gives the same history and then removes the old record', async () => {
            db.set(LEGACY_KEY, legacy);
            await sampler.initialize();
            await sampler.loadHistory();
            expect(sampler.getAllHistory()).toEqual(legacy);
            expect([...db.keys()].sort()).toEqual([`snap:${NOW - 2 * HOUR}`, `snap:${NOW - HOUR}`]);
        });

        test('keeps the old record if a write fails, still shows it, and finishes next time', async () => {
            db.set(LEGACY_KEY, legacy);
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            storage.set.mockImplementationOnce(async (key, value) => {
                db.set(key, structuredClone(value));
                return true;
            });
            storage.set.mockResolvedValueOnce(false);

            await sampler.initialize();
            await sampler.loadHistory();
            expect(db.has(LEGACY_KEY)).toBe(true);
            expect(sampler.getAllHistory()).toEqual(legacy);

            sampler.disable();
            await sampler.initialize();
            await sampler.loadHistory();
            expect(db.has(LEGACY_KEY)).toBe(false);
            expect(sampler.getAllHistory()).toEqual(legacy);
            warn.mockRestore();
        });

        test('keeps the old record if a write reported success but was never committed', async () => {
            db.set(LEGACY_KEY, legacy);
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            storage.set.mockResolvedValueOnce(true);
            await sampler.initialize();
            await sampler.storageQueue;
            expect(db.has(LEGACY_KEY)).toBe(true);
            warn.mockRestore();
        });
    });
});
