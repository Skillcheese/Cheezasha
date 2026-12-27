import { beforeEach, describe, expect, test, vi } from 'vitest';

const { runSim } = vi.hoisted(() => ({ runSim: vi.fn() }));

vi.mock('../../core/config.js', () => ({
    default: { getSetting: () => true, getSettingValue: (key, fallback) => fallback },
}));
vi.mock('../../core/dom-observer.js', () => ({ default: {} }));
vi.mock('../../core/data-manager.js', () => ({
    default: { characterData: { characterSetting: {} }, getInitClientData: () => ({}) },
}));
vi.mock('../../core/websocket.js', () => ({ default: {} }));
vi.mock('../combat-sim/combat-sim-adapter.js', () => ({
    buildPlayerDTO: () => ({}),
    buildGameDataPayload: () => ({}),
    applyLoadoutSnapshotToDTO: () => {},
}));
vi.mock('../combat-sim/combat-sim-runner.js', () => ({ runLabyrinthSimulation: runSim }));
vi.mock('./loadout-snapshot.js', () => ({ default: { snapshots: {} } }));

const { default: clearRate } = await import('./labyrinth-clear-rate.js');

const SIM_RESULT = { labyAttemptCount: 10, encounters: 8, simulatedTime: 600e9 };
const combatRoom = (monster, recommendedLevel) => ({
    roomType: '/labyrinth_room_types/combat',
    monsterHrid: `/monsters/${monster}`,
    recommendedLevel,
});

let cells;

/** Show a one-row maze grid with the given rooms */
function showGrid(rooms) {
    cells = rooms.map((_, x) => ({
        getAttribute: (name) => (name === 'data-room-x' ? String(x) : '0'),
    }));
    const grid = { querySelectorAll: () => cells };
    vi.stubGlobal('document', {
        querySelector: () => grid,
        querySelectorAll: () => [],
        getElementById: () => null,
    });
    clearRate.roomData = [rooms];
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('labyrinth grid combat sims', () => {
    beforeEach(() => {
        runSim.mockReset().mockResolvedValue(SIM_RESULT);
        clearRate.clearCombatResults();
        clearRate.simQueue = [];
        clearRate.paintGridCell = vi.fn();
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    test('simulates each room setup once and paints every matching cell', async () => {
        showGrid([combatRoom('fly', 100), combatRoom('rat', 100), combatRoom('fly', 100), combatRoom('fly', 120)]);
        clearRate.injectRoomGridHighlights();
        clearRate.injectRoomGridHighlights();
        await settle();

        expect(runSim).toHaveBeenCalledTimes(3);
        const painted = clearRate.paintGridCell.mock.calls.filter(([, chance]) => chance !== null);
        expect(new Set(painted.map(([cell]) => cell))).toEqual(new Set(cells));
        expect(painted.every(([, chance]) => chance === 0.8)).toBe(true);
    });

    test('a failed sim is not retried until its inputs change', async () => {
        runSim.mockRejectedValue(new Error('worker crashed'));
        showGrid([combatRoom('fly', 100)]);
        clearRate.injectRoomGridHighlights();
        await settle();
        clearRate.injectRoomGridHighlights();
        await settle();
        expect(runSim).toHaveBeenCalledTimes(1);

        runSim.mockResolvedValue(SIM_RESULT);
        clearRate.clearCombatResults();
        clearRate.injectRoomGridHighlights();
        await settle();
        expect(runSim).toHaveBeenCalledTimes(2);
        expect(clearRate.paintGridCell.mock.lastCall[1]).toBe(0.8);
    });

    test('a cancelled sim is run again', async () => {
        runSim.mockRejectedValueOnce(new Error('Cancelled'));
        showGrid([combatRoom('fly', 100)]);
        clearRate.injectRoomGridHighlights();
        await settle();

        expect(runSim).toHaveBeenCalledTimes(2);
        expect(clearRate.paintGridCell.mock.lastCall[1]).toBe(0.8);
    });
});
