import { beforeEach, describe, expect, it, vi } from 'vitest';

const prices = new Map();
const { mockDataManager, mockRunLabyrinth } = vi.hoisted(() => ({
    mockDataManager: {
        characterSkills: [],
        characterData: { characterAbilities: [] },
        getInitClientData: vi.fn(),
    },
    mockRunLabyrinth: vi.fn(),
}));

vi.mock('../../core/data-manager.js', () => ({ default: mockDataManager }));
vi.mock('../../api/marketplace.js', () => ({
    default: { getPrice: (hrid) => prices.get(hrid) ?? null },
}));
vi.mock('./combat-sim-adapter.js', () => ({ buildGameDataPayload: vi.fn(), calculateSimRevenue: vi.fn() }));
vi.mock('./combat-sim-runner.js', () => ({
    runSimulation: vi.fn(),
    runLabyrinthSimulation: mockRunLabyrinth,
    getMaxBatchWorkers: () => 1,
}));
vi.mock('../combat/labyrinth-clear-rate.js', () => ({ default: {} }));
vi.mock('../../utils/profit-helpers.js', () => ({ resolveItemPrice: vi.fn() }));
vi.mock('../../utils/market-data.js', () => ({ getItemPrices: vi.fn() }));
vi.mock('../../utils/enhancement-config.js', () => ({ getEnhancingParams: vi.fn(), getAutoDetectedParams: vi.fn() }));
vi.mock('../enhancement/tooltip-enhancement.js', () => ({
    getCheapestProtectionPrice: vi.fn(),
    getProductionCost: vi.fn(),
}));
vi.mock('./skilling-sim-helpers.js', () => ({ buildOverridesForSkill: vi.fn() }));

const { generateCandidates, optimizeLabyrinthAbilities } = await import('./upgrade-advisor.js');

const magicAbility = (hrid, name) => ({
    hrid,
    name,
    isSpecialAbility: false,
    cooldownDuration: 10,
    abilityEffects: [{ effectType: '/ability_effect_types/damage', combatStyleHrid: '/combat_styles/magic' }],
});
const book = { abilityBookDetail: { levelRequirements: [{ skillHrid: '/skills/magic', level: 10 }] } };

const gameData = {
    levelExperienceTable: Array.from({ length: 201 }, (_, level) => level * 500),
    actionDetailMap: { '/actions/combat/fly': {} },
    abilityDetailMap: {
        '/abilities/priced': magicAbility('/abilities/priced', 'Priced'),
        '/abilities/unpriced': magicAbility('/abilities/unpriced', 'Unpriced'),
        // Monster-only: no matching book in itemDetailMap
        '/abilities/meteor_shower': magicAbility('/abilities/meteor_shower', 'Meteor Shower'),
    },
    itemDetailMap: {
        '/items/staff': { equipmentDetail: { combatStats: { magicDamage: 1 } } },
        '/items/priced': book,
        '/items/unpriced': book,
    },
};

const playerDTO = {
    magicLevel: 100,
    intelligenceLevel: 1, // only normal slot 1 is unlocked
    equipment: { '/equipment_types/main_hand': { hrid: '/items/staff', enhancementLevel: 0 } },
    abilities: [null, null, null, null, null],
};

/** Budget of 10,000 at 100 coins/book affords level 99 (99 books + 1 to learn). */
const BUDGET = 10_000;

const getSwaps = () =>
    Object.fromEntries(
        generateCandidates(playerDTO, gameData, 'ability_swap', 0, 'increment', false, BUDGET).map((c) => [
            c.upgradeHrid,
            c.upgradeLevel,
        ])
    );

/** Run the lab optimizer and collect the level of every ability it ever simulated. */
const getSimulatedLevels = async () => {
    await optimizeLabyrinthAbilities({
        playerDTOs: [playerDTO],
        playerIndex: 0,
        gameData,
        monsterHrid: '/monsters/fly',
        roomLevel: 100,
        crates: [],
        hours: 1,
        budget: BUDGET * 2, // split over the special slot and one normal slot
    });
    const levels = {};
    for (const [{ playerDTOs }] of mockRunLabyrinth.mock.calls) {
        for (const ability of playerDTOs[0].abilities) {
            if (ability) levels[ability.hrid] = ability.level;
        }
    }
    return levels;
};

beforeEach(() => {
    prices.clear();
    prices.set('/items/priced', { ask: 100, bid: 100 });
    mockDataManager.characterData.characterAbilities = [];
    mockDataManager.getInitClientData.mockReturnValue(gameData);
    mockRunLabyrinth.mockReset();
    mockRunLabyrinth.mockResolvedValue({ labyAttemptCount: 10, encounters: 5 });
});

describe.each([
    ['ability swap', async () => getSwaps()],
    ['labyrinth ability optimizer', getSimulatedLevels],
])('%s candidates', (_name, getLevels) => {
    it('skips monster-only abilities and unlearned abilities with no book price', async () => {
        expect(await getLevels()).toEqual({ '/abilities/priced': 99 });
    });

    it('keeps a learned ability with no book price at its learned level', async () => {
        mockDataManager.characterData.characterAbilities = [{ abilityHrid: '/abilities/unpriced', level: 40 }];
        prices.set('/items/unpriced', { ask: null, bid: null });

        expect(await getLevels()).toEqual({ '/abilities/priced': 99, '/abilities/unpriced': 40 });
    });
});
