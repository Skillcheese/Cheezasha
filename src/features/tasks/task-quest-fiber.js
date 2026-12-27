/**
 * Task Quest Lookup
 * Reads the quest behind task cards from the React fiber tree.
 */

import { findFibersForElements } from '../../utils/game-lookups.js';

/**
 * Find the nearest quest among a fiber's ancestors.
 * @param {Object|undefined} startFiber
 * @returns {Object|null}
 */
function findQuestInAncestors(startFiber) {
    let fiber = startFiber?.return;
    while (fiber) {
        if (fiber.memoizedProps?.characterQuest) {
            return fiber.memoizedProps.characterQuest;
        }
        fiber = fiber.return;
    }
    return null;
}

/**
 * Get the quests of several task cards with a single walk over the fiber tree.
 * @param {Iterable<HTMLElement>} taskCards
 * @returns {Map<HTMLElement, Object|null>} Card → quest object with actionHrid/monsterHrid
 */
export function getQuestsForCards(taskCards) {
    // Try multiple anchor elements per card: Go button, any button, the name, the card itself
    const anchorsByCard = new Map();
    for (const card of taskCards) {
        const anchors = [
            card.querySelector('button.Button_success__6d6kU'),
            card.querySelector('button'),
            card.querySelector('[class*="RandomTask_name"]'),
            card,
        ];
        anchorsByCard.set(
            card,
            anchors.filter((anchor) => anchor)
        );
    }

    const fibers = findFibersForElements([...anchorsByCard.values()].flat());

    const quests = new Map();
    for (const [card, anchors] of anchorsByCard) {
        let quest = null;
        for (const anchor of anchors) {
            quest = findQuestInAncestors(fibers.get(anchor));
            if (quest) break;
        }
        quests.set(card, quest);
    }
    return quests;
}
