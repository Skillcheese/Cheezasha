import { describe, expect, test } from 'vitest';
import { buildEquipmentBuffsForSkill } from './skilling-sim-helpers.js';

const itemDetailMap = {
    '/items/test_brush': { equipmentDetail: { noncombatStats: { milkingChallengeSuccess: 0.14 } } },
    '/items/test_hat': {
        equipmentDetail: { noncombatStats: { skillingChallengeSuccess: 0.02, skillingChallengeDoubleProgress: 0.05 } },
    },
};
const equipment = {
    '/equipment_types/milking_tool': { hrid: '/items/test_brush', enhancementLevel: 10 },
    '/equipment_types/head': { hrid: '/items/test_hat', enhancementLevel: 0 },
};
const boost = (buffs, typeHrid) => buffs.find((buff) => buff.typeHrid === typeHrid)?.flatBoost;

describe('buildEquipmentBuffsForSkill', () => {
    test('includes challenge success and double progress from gear', () => {
        const buffs = buildEquipmentBuffsForSkill(equipment, '/action_types/milking', itemDetailMap);
        expect(boost(buffs, '/buff_types/success_rate')).toBeCloseTo(0.14 * 1.29 + 0.02);
        expect(boost(buffs, '/buff_types/labyrinth_double_progress')).toBeCloseTo(0.05);
    });

    test('ignores challenge success that belongs to another skill', () => {
        const buffs = buildEquipmentBuffsForSkill(equipment, '/action_types/brewing', itemDetailMap);
        expect(boost(buffs, '/buff_types/success_rate')).toBeCloseTo(0.02);
    });
});
