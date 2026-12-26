/**
 * Labyrinth Success Utility
 * Success rate formula for labyrinth skilling and enhancing rooms.
 */

const BASE_SKILLING_SUCCESS = 0.7;
const MIN_SKILLING_SUCCESS = 0.05;
const LEVEL_BONUS_ABOVE = 0.005;
const LEVEL_PENALTY_BELOW = 0.01;

/**
 * Calculate the success chance of one attempt in a labyrinth skilling room.
 * Game formula: MAX(5%, 0.70 * (1 + LevelBonus + ChallengeSuccess + Buffs))
 * @param {number} effectiveLevel - Skill level including level buffs
 * @param {number} roomLevel - Labyrinth room level
 * @param {number} successBonus - Sum of Challenge Success and success rate buffs (decimal)
 * @returns {number} Success chance (0.05-1)
 */
export function calculateLabyrinthSuccessChance(effectiveLevel, roomLevel, successBonus) {
    const levelDelta = effectiveLevel - roomLevel;
    const levelBonus = levelDelta * (levelDelta >= 0 ? LEVEL_BONUS_ABOVE : LEVEL_PENALTY_BELOW);
    return Math.min(1, Math.max(MIN_SKILLING_SUCCESS, BASE_SKILLING_SUCCESS * (1 + levelBonus + successBonus)));
}
