/**
 * Action Output Maps
 * Lazy "which action produces this item" lookups, so callers don't scan the whole
 * actionDetailMap per item. Maps are rebuilt when the actionDetailMap object changes.
 */

const primaryOutputMaps = new WeakMap(); // actionDetailMap -> Map<itemHrid, action>
const anyOutputMaps = new WeakMap(); // actionDetailMap -> Map<itemHrid, {action, outputCount}>

/**
 * Get actions keyed by their first output item (outputItems[0]). The first matching action wins.
 * @param {Object} actionDetailMap - Action detail map from game data
 * @returns {Map<string, Object>} Map of item HRID to action
 */
export function getPrimaryOutputActions(actionDetailMap) {
    if (!actionDetailMap) return new Map();

    let map = primaryOutputMaps.get(actionDetailMap);
    if (!map) {
        map = new Map();
        for (const action of Object.values(actionDetailMap)) {
            const itemHrid = action.outputItems?.[0]?.itemHrid;
            if (itemHrid && !map.has(itemHrid)) {
                map.set(itemHrid, action);
            }
        }
        primaryOutputMaps.set(actionDetailMap, map);
    }
    return map;
}

/**
 * Get actions keyed by any of their output items, with that output's count.
 * The first matching action (and output within it) wins.
 * @param {Object} actionDetailMap - Action detail map from game data
 * @returns {Map<string, {action: Object, outputCount: number}>} Map of item HRID to action and output count
 */
export function getAnyOutputActions(actionDetailMap) {
    if (!actionDetailMap) return new Map();

    let map = anyOutputMaps.get(actionDetailMap);
    if (!map) {
        map = new Map();
        for (const action of Object.values(actionDetailMap)) {
            for (const output of action.outputItems || []) {
                if (!map.has(output.itemHrid)) {
                    map.set(output.itemHrid, { action, outputCount: output.count || 1 });
                }
            }
        }
        anyOutputMaps.set(actionDetailMap, map);
    }
    return map;
}
