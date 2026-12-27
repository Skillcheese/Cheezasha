import { beforeEach, describe, expect, test, vi } from 'vitest';

const executeAll = vi.fn();
vi.mock('./worker-pool.js', () => ({
    default: class {
        async initialize() {}
        async execute() {}
        getStats() {
            return { poolSize: 2 };
        }
        executeAll(tasks) {
            return executeAll(tasks);
        }
    },
}));

const { calculateItemValueBatch, clearItemValueCache } = await import('./networth-worker-manager.js');

const gameData = {
    itemDetailMap: {
        '/items/sword': {
            itemLevel: 10,
            enhancementCosts: [{ itemHrid: '/items/essence', count: 2 }],
            protectionItemHrids: ['/items/guard'],
        },
        '/items/essence': { sellPrice: 3 },
    },
    actionDetailMap: {
        '/actions/sword': {
            outputItems: [{ itemHrid: '/items/sword', count: 1 }],
            inputItems: [{ itemHrid: '/items/bar', count: 4 }],
            upgradeItemHrid: '/items/dagger',
        },
        '/actions/bar': {
            outputItems: [{ itemHrid: '/items/bar', count: 1 }],
            inputItems: [{ itemHrid: '/items/ore', count: 2 }],
        },
        '/actions/unrelated': { outputItems: [{ itemHrid: '/items/hat', count: 1 }] },
    },
};
const prices = {
    '/items/sword:0': 100,
    '/items/sword:0_ask': 100,
    '/items/sword:0_bid': 90,
    '/items/ore:0': 1,
    '/items/hat:0': 7,
};
const options = {
    useHighEnhancementCost: true,
    minLevel: 13,
    enhancementParams: { enhancingLevel: 100, toolBonus: 5, guzzlingBonus: 1, speedBonus: 1 },
};
const sword = (enhancementLevel, count) => ({ itemHrid: '/items/sword', enhancementLevel, count });
const sentItems = () => executeAll.mock.calls.flatMap(([tasks]) => tasks.flatMap((task) => task.params.items));

describe('calculateItemValueBatch', () => {
    beforeEach(async () => {
        await clearItemValueCache();
        executeAll.mockReset();
        // Fake worker: value = level * 1000 (per unit, honoring count like the real one)
        executeAll.mockImplementation(async (tasks) =>
            tasks.map(({ params }) =>
                params.items.map(({ itemIndex, item }) => ({
                    itemIndex,
                    value: item.enhancementLevel * 1000 * item.count,
                }))
            )
        );
    });

    test('sends only misses and applies the count outside the cache', async () => {
        const run = (items) => calculateItemValueBatch(items, prices, options, gameData);

        expect(await run([sword(14, 1), sword(15, 2), sword(14, 3)])).toEqual([14000, 30000, 42000]);
        expect(sentItems()).toHaveLength(2);

        expect(await run([sword(14, 5), sword(16, 1), sword(15)])).toEqual([70000, 16000, 15000]);
        expect(sentItems()).toHaveLength(3);

        await run([sword(14, 1)]);
        expect(executeAll).toHaveBeenCalledTimes(2);
    });

    test('sends only the prices and recipes the item depends on', async () => {
        await calculateItemValueBatch([sword(14, 1)], prices, options, gameData);
        const [data] = sentItems();
        expect(Object.keys(data.priceMap)).not.toContain('/items/hat:0');
        expect(data.priceMap['/items/ore:0']).toBe(1);
        expect(Object.keys(data.actionDetailMap).sort()).toEqual(['/items/bar', '/items/sword']);
        expect(data.itemDetails.allItemDetails['/items/essence'].sellPrice).toBe(3);
    });

    test.each([
        ['a material gaining a price', { ...prices, '/items/essence:0_ask': null }, options, gameData],
        ['a nested recipe input price', { ...prices, '/items/ore:0': 2 }, options, gameData],
        ['a protection item price', { ...prices, '/items/guard:0_bid': 2 }, options, gameData],
        ['a mirror price', { ...prices, '/items/philosophers_mirror:0': 2 }, options, gameData],
        ['the price at the own level', { ...prices, '/items/sword:14': 5 }, options, gameData],
        ['the minimum level', prices, { ...options, minLevel: 14 }, gameData],
        ['high enhancement mode', prices, { ...options, useHighEnhancementCost: false }, gameData],
        [
            'the enhancing level',
            prices,
            { ...options, enhancementParams: { ...options.enhancementParams, enhancingLevel: 101 } },
            gameData,
        ],
        ['new game data', prices, options, { ...gameData, actionDetailMap: { ...gameData.actionDetailMap } }],
    ])('recalculates after a change to %s', async (_name, newPrices, newOptions, newGameData) => {
        await calculateItemValueBatch([sword(14, 1)], prices, options, gameData);
        await calculateItemValueBatch([sword(14, 1)], newPrices, newOptions, newGameData);
        expect(executeAll).toHaveBeenCalledTimes(2);
    });

    test('ignores unrelated price changes', async () => {
        await calculateItemValueBatch([sword(14, 1)], prices, options, gameData);
        await calculateItemValueBatch([sword(14, 1)], { ...prices, '/items/hat:0': 8 }, options, gameData);
        expect(executeAll).toHaveBeenCalledTimes(1);
    });

    test('does not cache failures', async () => {
        executeAll.mockRejectedValueOnce(new Error('worker died'));
        await expect(calculateItemValueBatch([sword(14, 1)], prices, options, gameData)).rejects.toThrow();
        expect(await calculateItemValueBatch([sword(14, 1)], prices, options, gameData)).toEqual([14000]);
    });
});
