import { getGameData } from './game-data.js';

const COMBAT_STAT_TARGET = '/talisman_modifier_targets/combat_stat';
const SPECIAL_GROUP = '/talisman_modifier_groups/special';

/**
 * Sum the combat stats granted by equipped talismans.
 * Talismans beyond the belt's slot count give nothing, and Talisman Power raises every modifier.
 * The same modifier on several talismans adds up, except unique (special) modifiers, where only
 * the highest grade is effective.
 * @param {Array<{slotIndex: number, modifiers: Array<{hrid: string, grade: number}>}>|null} talismans
 * @param {import('./equipment.js').default|null} belt - Equipped belt
 * @returns {Object<string, number>} Combat stat name -> bonus
 */
export function getTalismanCombatStats(talismans, belt) {
    const stats = {};
    const modifierDetailMap = getGameData().talismanModifierDetailMap;
    if (!talismans?.length || !belt || !modifierDetailMap) return stats;

    const slotCount = belt.getCombatStat('talismanSlots');
    const powerMultiplier = 1 + belt.getCombatStat('talismanPower');

    for (const talisman of talismans) {
        if (!(talisman?.slotIndex >= 1 && talisman.slotIndex <= slotCount)) continue;

        for (const modifier of talisman.modifiers || []) {
            const detail = modifierDetailMap[modifier.hrid];
            const gradeValue = detail?.gradeValues?.[modifier.grade - 1];
            if (!gradeValue || detail.targetHrid !== COMBAT_STAT_TARGET) continue;

            const value = gradeValue * powerMultiplier;
            for (const key of detail.keys || []) {
                // Game data uses PascalCase keys ("AbilityDamage"), combat stats use camelCase
                const stat = key.charAt(0).toLowerCase() + key.slice(1);
                const current = stats[stat] || 0;
                stats[stat] = detail.groupHrid === SPECIAL_GROUP ? Math.max(current, value) : current + value;
            }
        }
    }

    return stats;
}
