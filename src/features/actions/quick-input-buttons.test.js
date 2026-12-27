import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getSnapshotForSkill: vi.fn(),
    getSnapshotDrinksForSkill: vi.fn(),
    equipped: new Map(),
    inventory: [],
}));

vi.mock('../../core/data-manager.js', () => ({
    default: {
        on: vi.fn(),
        off: vi.fn(),
        characterData: {},
        getEquipment: () => mocks.equipped,
        getInventory: () => mocks.inventory,
        getActionDrinkSlots: () => [],
        getSkills: () => [{ skillHrid: '/skills/brewing', level: 1 }],
        getHouseRooms: () => new Map(),
        getHouseRoomLevel: () => 0,
        getPersonalBuffFlatBoost: () => 0,
        getAchievementBuffFlatBoost: () => 0,
        getCommunityBuffLevel: () => 0,
        getInitClientData: () => ({}),
        isTaskAction: () => false,
    },
}));
vi.mock('../../core/storage.js', () => ({ default: {} }));
vi.mock('../../core/config.js', () => ({ default: { getSetting: () => true, onSettingChange: vi.fn() } }));
vi.mock('../../core/dom-observer.js', () => ({ default: {} }));
vi.mock('../combat/scroll-simulator.js', () => ({ default: {} }));
vi.mock('../combat/loadout-snapshot.js', () => ({
    default: {
        getSnapshotForSkill: mocks.getSnapshotForSkill,
        getSnapshotDrinksForSkill: mocks.getSnapshotDrinksForSkill,
    },
}));

import quickInputButtons from './quick-input-buttons.js';

const BODY = '/item_locations/body';
const brewing = {
    hrid: '/actions/brewing/test_tea',
    type: '/action_types/brewing',
    baseTimeCost: 20e9,
    levelRequirement: { level: 1 },
    inputItems: [{ itemHrid: '/items/leaf', count: 10 }],
};
const gameData = {
    itemDetailMap: {
        '/items/sword_armor': { equipmentDetail: { noncombatStats: {} } },
        '/items/brewer_top': {
            equipmentDetail: { noncombatStats: { brewingSpeed: 1, brewingEfficiency: 0.1 } },
        },
        '/items/artisan_tea': {
            consumableDetail: { buffs: [{ typeHrid: '/buff_types/artisan', flatBoost: 0.1 }] },
        },
    },
};

describe('quick input buttons gear selection', () => {
    beforeEach(() => {
        mocks.equipped = new Map([[BODY, { itemHrid: '/items/sword_armor', enhancementLevel: 0 }]]);
        mocks.inventory = [
            { itemHrid: '/items/leaf', count: 90 },
            { itemHrid: '/items/artisan_tea', count: 5 },
        ];
        mocks.getSnapshotForSkill.mockReset().mockReturnValue(null);
        mocks.getSnapshotDrinksForSkill.mockReset().mockReturnValue(null);
    });

    test('uses the saved brewing loadout while combat gear is equipped', () => {
        mocks.getSnapshotForSkill.mockReturnValue(
            new Map([[BODY, { itemHrid: '/items/brewer_top', enhancementLevel: 0 }]])
        );

        const metrics = quickInputButtons.calculateActionMetrics(brewing, gameData);

        expect(mocks.getSnapshotForSkill).toHaveBeenCalledWith('/action_types/brewing');
        expect(metrics.actionTime).toBeCloseTo(10);
        expect(metrics.efficiencyBreakdown.equipmentEfficiency).toBeCloseTo(10);
    });

    test('falls back to equipped gear without a saved loadout', () => {
        const metrics = quickInputButtons.calculateActionMetrics(brewing, gameData);

        expect(metrics.actionTime).toBeCloseTo(20);
        expect(metrics.efficiencyBreakdown.equipmentEfficiency).toBe(0);
    });

    test('Max uses the saved loadout Artisan Tea', () => {
        expect(quickInputButtons.calculateMaxValue(null, brewing, gameData)).toBe(9);

        mocks.getSnapshotDrinksForSkill.mockReturnValue([{ itemHrid: '/items/artisan_tea' }]);
        expect(quickInputButtons.calculateMaxValue(null, brewing, gameData)).toBe(10);
    });
});
