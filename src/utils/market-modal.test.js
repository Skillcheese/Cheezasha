import { describe, expect, test } from 'vitest';
import { getInstantSellPrice } from './market-modal.js';

describe('getInstantSellPrice', () => {
    const bids = [
        { price: 9000, quantity: 680 },
        { price: 8970, quantity: 500 },
        { price: 8910, quantity: 19924 },
    ];

    test('uses the best bid when it covers the quantity', () => {
        expect(getInstantSellPrice(bids, 298)).toBe(9000);
        expect(getInstantSellPrice(bids, 680)).toBe(9000);
    });

    test('goes down to the bid that completes the quantity', () => {
        expect(getInstantSellPrice(bids, 681)).toBe(8970);
        expect(getInstantSellPrice(bids, 2000)).toBe(8910);
    });

    test('uses the lowest bid when the bids cannot cover the quantity', () => {
        expect(getInstantSellPrice(bids, 1000000)).toBe(8910);
    });

    test('returns null without bids', () => {
        expect(getInstantSellPrice([], 1)).toBeNull();
        expect(getInstantSellPrice(undefined, 1)).toBeNull();
    });
});
