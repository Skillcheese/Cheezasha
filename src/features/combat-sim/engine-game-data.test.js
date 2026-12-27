import { describe, expect, it } from 'vitest';

import { getEngineGameData } from './engine-game-data.js';

const gameData = {
    itemDetailMap: {
        '/items/sword': { name: 'Sword', categoryHrid: '/c/equipment', equipmentDetail: { type: 'x' } },
        '/items/cake': { name: 'Cake', categoryHrid: '/c/food', consumableDetail: { hitpointRestore: 1 } },
        '/items/log': { name: 'Log', categoryHrid: '/c/resource' },
    },
    actionDetailMap: {
        '/actions/combat/fly': { name: 'Fly', buffs: null, combatZoneInfo: { isDungeon: false } },
        '/actions/milking/cow': { name: 'Cow', buffs: null },
    },
    openableLootDropMap: {},
    combatMonsterDetailMap: { '/monsters/fly': {} },
};

describe('getEngineGameData', () => {
    it('keeps only what the engine reads', () => {
        const result = getEngineGameData(gameData);
        expect(Object.keys(result.itemDetailMap)).toEqual(['/items/sword', '/items/cake']);
        expect(Object.keys(result.actionDetailMap)).toEqual(['/actions/combat/fly']);
        expect(result.combatMonsterDetailMap).toBe(gameData.combatMonsterDetailMap);
        expect(result).not.toHaveProperty('openableLootDropMap');
    });

    it('returns the same object for the same game data', () => {
        expect(getEngineGameData(gameData)).toBe(getEngineGameData(gameData));
        expect(getEngineGameData(null)).toBeNull();
    });
});
