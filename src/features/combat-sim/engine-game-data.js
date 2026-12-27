/**
 * Engine Game Data
 *
 * Game data has to be cloned into every sim worker from the main thread, which blocks the page. The
 * engine only reads a small part of it, so workers get a reduced copy.
 */

// Game data payload -> reduced payload, so workers can recognise data they already have
const engineGameDataCache = new WeakMap();

/**
 * Get the part of the game data that the combat engine reads.
 * @param {Object} gameData - Payload from buildGameDataPayload()
 * @returns {Object|null} Reduced payload, the same object for the same input
 */
export function getEngineGameData(gameData) {
    if (!gameData) return null;

    let engineData = engineGameDataCache.get(gameData);
    if (engineData) return engineData;

    const itemDetailMap = {};
    for (const [hrid, item] of Object.entries(gameData.itemDetailMap || {})) {
        if (!item.equipmentDetail && !item.consumableDetail) continue;
        itemDetailMap[hrid] = {
            categoryHrid: item.categoryHrid,
            equipmentDetail: item.equipmentDetail,
            consumableDetail: item.consumableDetail,
        };
    }

    const actionDetailMap = {};
    for (const [hrid, action] of Object.entries(gameData.actionDetailMap || {})) {
        if (!action.combatZoneInfo) continue;
        actionDetailMap[hrid] = { buffs: action.buffs, combatZoneInfo: action.combatZoneInfo };
    }

    engineData = {
        itemDetailMap,
        actionDetailMap,
        abilityDetailMap: gameData.abilityDetailMap,
        combatMonsterDetailMap: gameData.combatMonsterDetailMap,
        combatStyleDetailMap: gameData.combatStyleDetailMap,
        combatTriggerDependencyDetailMap: gameData.combatTriggerDependencyDetailMap,
        enhancementLevelTotalBonusMultiplierTable: gameData.enhancementLevelTotalBonusMultiplierTable,
        houseRoomDetailMap: gameData.houseRoomDetailMap,
        labyrinthCrateDetailMap: gameData.labyrinthCrateDetailMap,
        talismanModifierDetailMap: gameData.talismanModifierDetailMap,
    };
    engineGameDataCache.set(gameData, engineData);
    return engineData;
}
