import { beforeEach, describe, expect, test, vi } from 'vitest';

const { storage } = vi.hoisted(() => ({ storage: { getJSON: vi.fn(), setJSON: vi.fn() } }));

vi.mock('../../core/storage.js', () => ({ default: storage }));
vi.mock('../../core/websocket.js', () => ({ default: { on: vi.fn(), off: vi.fn() } }));
vi.mock('../../core/data-manager.js', () => ({ default: { getCurrentCharacterId: () => 1 } }));

const { default: collector } = await import('./combat-stats-data-collector.js');

const battle = (battleId, partyCoffee) => ({
    battleId,
    combatStartTime: new Date(Date.now() - 60_000).toISOString(),
    players: [
        { character: { id: 1, name: 'Me' }, combatConsumables: [{ itemHrid: '/items/donut', count: 50 }] },
        { character: { id: 2, name: 'Pal' }, combatConsumables: [{ itemHrid: '/items/coffee', count: partyCoffee }] },
    ],
});

describe('onNewBattle', () => {
    beforeEach(() => {
        storage.setJSON.mockReset();
        // A debounced write that has not reached the database yet
        storage.setJSON.mockReturnValue(new Promise(() => {}));
    });

    test('finishes without waiting for storage and saves the final state once', () => {
        collector.onNewBattle(battle(1, 10));
        storage.setJSON.mockClear();
        collector.onNewBattle(battle(2, 8));

        expect(collector.getLatestData().battleId).toBe(2);
        expect(collector.getLatestData().players[1].consumables[0].actualConsumed).toBe(2);

        const saved = Object.fromEntries(storage.setJSON.mock.calls.map(([key, value]) => [key, value]));
        expect(storage.setJSON).toHaveBeenCalledTimes(4);
        expect(saved.latestCombatRun).toBe(collector.getLatestData());
        expect(saved.consumableTracker.inventoryAmount).toEqual({ '/items/donut': 50 });
        expect(saved.partyConsumableTrackers.Pal.actualConsumed).toEqual({ '/items/coffee': 2 });
        expect(saved.partyConsumableSnapshots).toEqual({ Pal: { '/items/coffee': 8 } });
    });
});
