/**
 * Game Data Lookup Utilities
 *
 * Centralized functions for resolving display names to HRIDs.
 * Handles the ★ ↔ (R) refined item display name difference between
 * test server and live server.
 */

import dataManager from '../core/data-manager.js';

/**
 * Generate alternate display names to handle ★ ↔ (R) refined item naming.
 * @param {string} name - Original display name
 * @returns {string[]} Array of alternate names to try (may be empty)
 */
function getRefinedNameVariants(name) {
    const variants = [];
    if (name.includes('★')) {
        variants.push(name.replace(/\s*★/, ' (R)'));
    }
    if (name.includes('(R)')) {
        variants.push(name.replace(/\s*\(R\)/, ' ★'));
    }
    return variants;
}

// Detail map (static game data) → Map of display name → HRID. Keyed on the map's identity, so new
// game data gets a new index.
const nameIndexes = new WeakMap();

/**
 * Get the display name → HRID index of a detail map. The first entry wins for duplicate names.
 * @param {Object} detailMap - actionDetailMap or itemDetailMap
 * @returns {Map<string, string>}
 */
function getNameIndex(detailMap) {
    let index = nameIndexes.get(detailMap);
    if (!index) {
        index = new Map();
        for (const [hrid, detail] of Object.entries(detailMap)) {
            if (!index.has(detail.name)) {
                index.set(detail.name, hrid);
            }
        }
        nameIndexes.set(detailMap, index);
    }
    return index;
}

/**
 * Find an HRID from a display name: exact match first, then ★ ↔ (R) variants for refined items.
 * @param {Object} detailMap - actionDetailMap or itemDetailMap
 * @param {string} name - Display name
 * @returns {string|null}
 */
function findHridByName(detailMap, name) {
    const index = getNameIndex(detailMap);
    if (index.has(name)) {
        return index.get(name);
    }

    for (const variant of getRefinedNameVariants(name)) {
        if (index.has(variant)) {
            return index.get(variant);
        }
    }

    return null;
}

/**
 * Find an action HRID from its display name.
 * Tries exact match first, then ★ ↔ (R) variants for refined items.
 * @param {string} actionName - Display name of the action
 * @returns {string|null} Action HRID or null if not found
 */
export function getActionHridFromName(actionName) {
    const gameData = dataManager.getInitClientData();
    if (!gameData?.actionDetailMap) {
        return null;
    }

    return findHridByName(gameData.actionDetailMap, actionName);
}

/**
 * Find an item HRID from its display name.
 * Tries exact match first, then ★ ↔ (R) variants for refined items.
 * @param {string} itemName - Display name of the item
 * @returns {string|null} Item HRID or null if not found
 */
export function getItemHridFromName(itemName) {
    const gameData = dataManager.getInitClientData();
    if (!gameData?.itemDetailMap) {
        return null;
    }

    return findHridByName(gameData.itemDetailMap, itemName);
}

/**
 * Find the React fibers of DOM elements with a single walk from the React root.
 * (The game's elements no longer carry `__reactFiber$` keys, so the tree has to be searched.)
 * Iterative, child before sibling: long sibling lists would otherwise nest just as deep.
 * @param {Iterable<Element>} elements - Elements to look up
 * @returns {Map<Element, Object>} Element → fiber, without the elements that were not found
 */
export function findFibersForElements(elements) {
    const targets = new Set(elements);
    const found = new Map();

    const rootEl = document.getElementById('root');
    const rootFiber = rootEl?._reactRootContainer?.current || rootEl?._reactRootContainer?._internalRoot?.current;
    if (!rootFiber || targets.size === 0) return found;

    const stack = [rootFiber];
    while (stack.length > 0) {
        const fiber = stack.pop();
        if (targets.has(fiber.stateNode) && !found.has(fiber.stateNode)) {
            found.set(fiber.stateNode, fiber);
            if (found.size === targets.size) break;
        }
        if (fiber.sibling) stack.push(fiber.sibling);
        if (fiber.child) stack.push(fiber.child);
    }

    return found;
}

/**
 * Get the coin cost of an item from the in-game shop.
 * Returns 0 if the item is not available in the shop or not purchasable with coins.
 * @param {string} itemHrid - Item HRID
 * @returns {number} Coin cost, or 0 if not available in shop
 */
export function getShopCoinCost(itemHrid) {
    const gameData = dataManager.getInitClientData();
    if (!gameData?.shopItemDetailMap) return 0;

    for (const shopItem of Object.values(gameData.shopItemDetailMap)) {
        if (shopItem.itemHrid === itemHrid) {
            if (shopItem.costs && shopItem.costs.length > 0) {
                const coinCost = shopItem.costs.find((cost) => cost.itemHrid === '/items/coin');
                if (coinCost) {
                    return coinCost.count;
                }
            }
        }
    }

    return 0;
}
