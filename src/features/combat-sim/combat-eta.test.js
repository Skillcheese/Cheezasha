import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ runSimulation: vi.fn(), applyLoadout: vi.fn() }));

vi.mock('../../core/config.js', () => ({ default: { getSettingValue: (_key, fallback) => fallback } }));
vi.mock('./combat-sim-runner.js', () => ({ runSimulation: mocks.runSimulation }));
vi.mock('./combat-sim-adapter.js', () => ({
    buildGameDataPayload: () => ({}),
    buildPlayerDTO: () => ({ hrid: 'player1' }),
    getCommunityBuffs: () => ({}),
    applyLoadoutSnapshotToDTO: mocks.applyLoadout,
}));

import combatEtaEstimator from './combat-eta.js';
import loadoutSnapshot from '../combat/loadout-snapshot.js';

const action = { id: 1, actionHrid: '/actions/combat/fly', difficultyTier: 0, characterLoadoutID: 7 };

describe('combat ETA', () => {
    beforeEach(() => {
        combatEtaEstimator.reset();
        vi.clearAllMocks();
        mocks.runSimulation.mockResolvedValue({ encounters: 25000, simulatedTime: 100 * 3600 * 1e9 });
        loadoutSnapshot.snapshots = { 7: { name: 'Mage' } };
    });

    it('simulates a task once, for 100 hours', async () => {
        expect(combatEtaEstimator.peek(action)).toBeNull();
        expect(await combatEtaEstimator.getKillsPerHour(action)).toBe(250);
        expect(combatEtaEstimator.peek({ ...action, currentCount: 50 })).toBe(250);
        expect(mocks.runSimulation).toHaveBeenCalledTimes(1);
        expect(mocks.runSimulation.mock.calls[0][0].hours).toBe(100);
    });

    it('uses the loadout the task was queued with', async () => {
        await combatEtaEstimator.getKillsPerHour(action);
        expect(mocks.applyLoadout).toHaveBeenCalledWith({ hrid: 'player1' }, 'Mage', {});
    });

    it('simulates again for a new task', async () => {
        await combatEtaEstimator.getKillsPerHour(action);
        await combatEtaEstimator.getKillsPerHour({ ...action, id: 2 });
        expect(mocks.runSimulation).toHaveBeenCalledTimes(2);
    });

    it('drops an estimate made before the loadouts were loaded', async () => {
        const { snapshots } = loadoutSnapshot;
        loadoutSnapshot.snapshots = {};
        await combatEtaEstimator.getKillsPerHour(action);
        expect(mocks.applyLoadout).not.toHaveBeenCalled();

        loadoutSnapshot.snapshots = snapshots;
        await combatEtaEstimator.getKillsPerHour(action);
        expect(mocks.applyLoadout).toHaveBeenCalledTimes(1);
    });
});
