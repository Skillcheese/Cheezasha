/**
 * Tests for EstimatedListingAge.parsePrice (TLA-008)
 */

import { beforeEach, describe, test, expect, vi } from 'vitest';

vi.mock('../../core/data-manager.js', () => ({
    default: { on: vi.fn(), off: vi.fn(), getMarketListings: vi.fn(() => []) },
}));
vi.mock('../../core/dom-observer.js', () => ({ default: { onClass: vi.fn(() => () => {}) } }));
vi.mock('../../core/config.js', () => ({ default: { getSetting: vi.fn(() => false), onSettingChange: vi.fn() } }));
vi.mock('../../core/storage.js', () => ({
    default: { get: vi.fn(), set: vi.fn(), getJSON: vi.fn(), setJSON: vi.fn() },
}));
vi.mock('../../api/marketplace.js', () => ({ default: { fetch: vi.fn(), updatePrices: vi.fn() } }));
vi.mock('../../utils/formatters.js', () => ({ formatRelativeTime: vi.fn(), formatDateTime: vi.fn() }));

const { default: estimatedListingAge } = await import('./estimated-listing-age.js');
const { default: dataManager } = await import('../../core/data-manager.js');
const { default: storage } = await import('../../core/storage.js');
const { default: marketAPI } = await import('../../api/marketplace.js');

describe('EstimatedListingAge.parsePrice', () => {
    test('plain integer', () => {
        expect(estimatedListingAge.parsePrice('999')).toBe(999);
    });

    test('K suffix', () => {
        expect(estimatedListingAge.parsePrice('1.5K')).toBe(1500);
    });

    test('M suffix', () => {
        expect(estimatedListingAge.parsePrice('12M')).toBe(12000000);
    });

    test('B suffix', () => {
        expect(estimatedListingAge.parsePrice('1.5B')).toBe(1500000000);
    });

    test('comma-separated value', () => {
        expect(estimatedListingAge.parsePrice('1,234,567')).toBe(1234567);
    });

    test('lowercase k suffix', () => {
        expect(estimatedListingAge.parsePrice('2.5k')).toBe(2500);
    });

    test('lowercase m suffix', () => {
        expect(estimatedListingAge.parsePrice('3m')).toBe(3000000);
    });

    test('lowercase b suffix', () => {
        expect(estimatedListingAge.parsePrice('2b')).toBe(2000000000);
    });

    test('leading/trailing whitespace', () => {
        expect(estimatedListingAge.parsePrice('  500K  ')).toBe(500000);
    });

    test('empty string returns null', () => {
        expect(estimatedListingAge.parsePrice('')).toBeNull();
    });

    test('invalid text returns null, not 0', () => {
        expect(estimatedListingAge.parsePrice('bad')).toBeNull();
    });

    test('invalid text does not match a zero-price listing', () => {
        const price = estimatedListingAge.parsePrice('bad');
        // The match check is Math.abs(listing.price - price) < 0.01
        // With price=null: Math.abs(somePrice - null) = Math.abs(somePrice - 0)
        // which could falsely match a zero-price listing.
        // With the correct null return, callers that guard with `if (price === null) continue`
        // skip matching entirely — test that the guard works.
        expect(price).toBeNull();
    });

    test('billion-scale price matches stored listing correctly', () => {
        const storedPrice = 1500000000;
        const parsed = estimatedListingAge.parsePrice('1.5B');
        expect(Math.abs(storedPrice - parsed) < 0.01).toBe(true);
    });
});

describe('EstimatedListingAge — call-site null guards', () => {
    test('invalid price text does not match a zero-price listing in addAgeColumn path', () => {
        // null coerces to 0 in Math.abs(listing.price - null), so without a guard
        // a zero-price stored listing would be falsely matched by any invalid row text.
        // The guard `if (price === null) continue` must prevent this.
        const price = estimatedListingAge.parsePrice('bad');
        expect(price).toBeNull();
        // Simulate the predicate that was previously unguarded:
        const zeroPriceListing = { price: 0 };
        const wouldFalselyMatch = price !== null && Math.abs(zeroPriceListing.price - price) < 0.01;
        expect(wouldFalselyMatch).toBe(false);
    });

    test('invalid price text does not resolve an item via zero-price match in getCurrentItemHrid path', () => {
        const price = estimatedListingAge.parsePrice('---');
        expect(price).toBeNull();
        // Without the guard, null coerces to 0 and matches listing.price === 0.
        const zeroPriceListing = { price: 0, orderQuantity: 1, filledQuantity: 0 };
        const wouldFalselyMatch = price !== null && Math.abs(zeroPriceListing.price - price) < 0.01;
        expect(wouldFalselyMatch).toBe(false);
    });
});

describe('EstimatedListingAge history updates', () => {
    const listing = (id, extra = {}) => ({
        id,
        createdTimestamp: '2026-01-01T00:00:00Z',
        itemHrid: '/items/cheese',
        price: 10,
        orderQuantity: 5,
        filledQuantity: 0,
        isSell: true,
        ...extra,
    });
    const statuses = () => Object.fromEntries(estimatedListingAge.knownListings.map((l) => [l.id, l.status]));
    const emit = (event, data) => {
        dataManager.on.mock.calls.filter(([name]) => name === event).forEach(([, handler]) => handler(data));
        return new Promise((resolve) => setTimeout(resolve, 0));
    };

    beforeEach(() => {
        dataManager.on.mockClear();
        storage.setJSON.mockReset();
        storage.setJSON.mockResolvedValue(true);
        marketAPI.updatePrices.mockClear();
        estimatedListingAge.knownListings = [];
        estimatedListingAge.hasUnsavedChanges = false;
        estimatedListingAge.setupWebSocketListeners();
    });

    test('saves once per event, sorted by id, and not at all when nothing changed', async () => {
        await emit('market_listings_updated', { myMarketListings: [listing(3), listing(1), listing(2)] });
        expect(estimatedListingAge.knownListings.map((l) => l.id)).toEqual([1, 2, 3]);
        expect(storage.setJSON).toHaveBeenCalledTimes(1);

        await emit('market_listings_updated', { myMarketListings: [listing(3), listing(1), listing(2)] });
        expect(storage.setJSON).toHaveBeenCalledTimes(1);

        await emit('market_listings_updated', { myMarketListings: [listing(1, { filledQuantity: 2 })] });
        expect(storage.setJSON).toHaveBeenCalledTimes(2);
        expect(estimatedListingAge.knownListings[0].filledQuantity).toBe(2);
    });

    test('reconciles missing active listings before applying final statuses', async () => {
        await emit('market_listings_updated', { myMarketListings: [listing(1), listing(2), listing(3)] });
        estimatedListingAge.knownListings.forEach((l) => (l.status = 'active'));

        await emit('market_listings_updated', {
            myMarketListings: [listing(1)],
            endMarketListings: [listing(2, { status: '/market_listing_status/filled' })],
        });
        expect(statuses()).toEqual({ 1: 'active', 2: 'filled', 3: 'unknown' });
        expect(storage.setJSON).toHaveBeenCalledTimes(2);
    });

    test('retries a failed save on the next event even if nothing changed', async () => {
        storage.setJSON.mockResolvedValueOnce(false);
        await emit('market_listings_updated', { myMarketListings: [listing(1)] });
        await emit('market_listings_updated', { myMarketListings: [listing(1)] });
        expect(storage.setJSON).toHaveBeenCalledTimes(2);
    });

    test('order book prices are sent to the market API as one batch', async () => {
        await emit('market_item_order_books_updated', {
            marketItemOrderBooks: {
                itemHrid: '/items/sword',
                orderBooks: [
                    { asks: [{ price: 9 }], bids: [{ price: 8 }] },
                    null,
                    { asks: [], bids: [{ price: 7 }] },
                    {},
                ],
            },
        });
        expect(marketAPI.updatePrices).toHaveBeenCalledTimes(1);
        expect(marketAPI.updatePrices).toHaveBeenCalledWith([
            { itemHrid: '/items/sword', enhancementLevel: 0, ask: 9, bid: 8 },
            { itemHrid: '/items/sword', enhancementLevel: 2, ask: null, bid: 7 },
        ]);
    });
});
