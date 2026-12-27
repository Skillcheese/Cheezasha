import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest';

const createMocks = (isConnected) => {
    vi.doMock('../core/connection-state.js', () => ({
        default: {
            isConnected: vi.fn(() => isConnected),
        },
    }));

    const getJSON = vi.fn();
    vi.doMock('../core/storage.js', () => ({
        default: {
            getJSON,
            setJSON: vi.fn(),
        },
    }));

    vi.doMock('../features/market/network-alert.js', () => ({
        default: {
            hide: vi.fn(),
            show: vi.fn(),
        },
    }));

    return { getJSON };
};

describe('MarketAPI fetch', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.stubGlobal('fetch', vi.fn());
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test('returns cached data when disconnected', async () => {
        // Arrange
        const cachedPayload = {
            marketData: { items: [] },
            timestamp: 123,
        };
        const { getJSON } = createMocks(false);
        getJSON.mockResolvedValue(cachedPayload);

        const { default: marketAPI } = await import('./marketplace.js');

        // Act
        const result = await marketAPI.fetch(true);

        // Assert
        expect(result).toEqual(cachedPayload.marketData);
        expect(getJSON).toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
    });

    test('returns null when disconnected without cache', async () => {
        // Arrange
        const { getJSON } = createMocks(false);
        getJSON.mockResolvedValue(null);

        const { default: marketAPI } = await import('./marketplace.js');

        // Act
        const result = await marketAPI.fetch(true);

        // Assert
        expect(result).toBeNull();
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe('MarketAPI in-memory cache', () => {
    const payload = { marketData: { '/items/cheese': { 0: { a: 10, b: 9 } } }, timestamp: 1000 };
    let stored;
    let storage;
    let marketAPI;
    let listener;

    beforeEach(async () => {
        vi.resetModules();
        vi.useFakeTimers({ now: 1_000_000_000 });
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({ ok: true, json: async () => payload }))
        );
        stored = {};
        storage = {
            get: vi.fn(async (key, _store, fallback) => stored[key] ?? fallback),
            getJSON: vi.fn(async (key, _store, fallback) => stored[key] ?? fallback),
            set: vi.fn(async (key, value) => {
                stored[key] = value;
                return true;
            }),
            setJSON: vi.fn(async (key, value) => {
                stored[key] = value;
                return true;
            }),
        };
        vi.doMock('../core/connection-state.js', () => ({ default: { isConnected: () => true } }));
        vi.doMock('../core/storage.js', () => ({ default: storage }));
        vi.doMock('../features/market/network-alert.js', () => ({ default: { hide: vi.fn(), show: vi.fn() } }));

        ({ default: marketAPI } = await import('./marketplace.js'));
        listener = vi.fn();
        marketAPI.on(listener);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    test('first load from storage notifies, repeat calls neither read storage nor notify', async () => {
        stored.Cheezasha_marketAPI_json = payload;
        stored.Cheezasha_marketAPI_timestamp = Date.now() - 60_000;

        expect(await marketAPI.fetch()).toEqual(payload.marketData);
        expect(listener).toHaveBeenCalledTimes(1);

        storage.get.mockClear();
        storage.getJSON.mockClear();
        expect(await marketAPI.fetch()).toEqual(payload.marketData);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(storage.get).not.toHaveBeenCalled();
        expect(storage.getJSON).not.toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
    });

    test('expires based on when the data was cached, not when it was loaded', async () => {
        stored.Cheezasha_marketAPI_json = payload;
        stored.Cheezasha_marketAPI_timestamp = Date.now() - 14 * 60_000;
        await marketAPI.fetch();

        vi.advanceTimersByTime(2 * 60_000);
        await marketAPI.fetch();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledTimes(2);
    });

    test('forced fetch always goes to the API and refreshes the in-memory cache', async () => {
        await marketAPI.fetch(true);
        await marketAPI.fetch(true);
        expect(fetch).toHaveBeenCalledTimes(2);
        await marketAPI.fetch();
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    test('updatePrices applies all prices but saves and notifies once', () => {
        marketAPI.updatePrices([
            { itemHrid: '/items/sword', enhancementLevel: 0, ask: 5, bid: null },
            { itemHrid: '/items/sword', enhancementLevel: 3, ask: null, bid: 7 },
        ]);
        expect(marketAPI.getPrice('/items/sword', 0)).toEqual({ ask: 5, bid: null });
        expect(marketAPI.getPrice('/items/sword', 3)).toEqual({ ask: null, bid: 7 });
        expect(storage.setJSON).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledTimes(1);

        marketAPI.updatePrices([]);
        expect(listener).toHaveBeenCalledTimes(1);
    });
});
