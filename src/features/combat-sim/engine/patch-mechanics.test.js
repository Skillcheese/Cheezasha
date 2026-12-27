import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import CombatSimulator from './combat-simulator.js';
import CombatUtilities from './combat-utilities.js';
import { setGameData } from './game-data.js';
import Labyrinth from './labyrinth.js';
import Monster from './monster.js';
import Player from './player.js';
import Trigger from './trigger.js';
import Zone from './zone.js';

const TARGET_ALIVE = {
    dependencyHrid: '/combat_trigger_dependencies/targeted_enemy',
    conditionHrid: '/combat_trigger_conditions/current_hp',
    comparatorHrid: '/combat_trigger_comparators/greater_than_equal',
    value: 1,
};

function makeEffect(overrides) {
    return {
        targetType: 'enemy',
        effectType: '/ability_effect_types/damage',
        combatStyleHrid: '/combat_styles/smash',
        damageType: '/damage_types/physical',
        baseDamageFlat: 0,
        baseDamageFlatLevelBonus: 0,
        baseDamageRatio: 0,
        baseDamageRatioLevelBonus: 0,
        bonusAccuracyRatio: 0,
        bonusAccuracyRatioLevelBonus: 0,
        damageOverTimeRatio: 0,
        damageOverTimeDuration: 0,
        armorDamageRatio: 0,
        armorDamageRatioLevelBonus: 0,
        overallResistanceDamageRatio: 0,
        overallResistanceDamageRatioLevelBonus: 0,
        hpDrainRatio: 0,
        pierceChance: 0,
        blindChance: 0,
        blindDuration: 0,
        silenceChance: 0,
        silenceDuration: 0,
        stunChance: 0,
        stunDuration: 0,
        spendHpRatio: 0,
        buffs: null,
        ...overrides,
    };
}

function makeBuff(uniqueHrid, typeHrid, overrides) {
    return {
        uniqueHrid,
        typeHrid,
        ratioBoost: 0,
        ratioBoostLevelBonus: 0,
        flatBoost: 0,
        flatBoostLevelBonus: 0,
        duration: 10e9,
        ...overrides,
    };
}

function makeAbility(hrid, overrides) {
    return {
        hrid,
        isSpecialAbility: false,
        isCharged: false,
        manaCost: 0,
        cooldownDuration: 12e9,
        castDuration: 0.3e9,
        defaultCombatTriggers: [TARGET_ALIVE],
        ...overrides,
    };
}

function makeMonster(level, combatStats, extra = {}) {
    return {
        enrageTime: 600e9,
        experience: 1,
        rareDropTable: [],
        abilities: [],
        ...extra,
        combatDetails: {
            staminaLevel: level,
            intelligenceLevel: level,
            attackLevel: level,
            meleeLevel: level,
            defenseLevel: level,
            rangedLevel: level,
            magicLevel: level,
            combatStats: {
                combatStyleHrids: ['/combat_styles/stab'],
                damageType: '/damage_types/physical',
                attackInterval: 3e9,
                maxHitpointsRatio: 0,
                maxManapointsRatio: 0,
                ...combatStats,
            },
        },
    };
}

function makeWeapon(combatStats) {
    return {
        equipmentDetail: {
            combatStats: {
                combatStyleHrids: ['/combat_styles/smash'],
                damageType: '/damage_types/physical',
                attackInterval: 3e9,
                primaryTraining: '/skills/melee',
                ...combatStats,
            },
            combatEnhancementBonuses: {},
        },
    };
}

const modifier = (keys, gradeValues, groupHrid = '/talisman_modifier_groups/offense') => ({
    keys,
    gradeValues,
    groupHrid,
    targetHrid: '/talisman_modifier_targets/combat_stat',
});

const shieldBashBuffs = ['armor', 'water_resistance', 'nature_resistance', 'fire_resistance'].map((type) =>
    makeBuff(`/buff_uniques/shield_bash_${type}`, `/buff_types/${type}`, { flatBoost: 0.2, isPerDamageDealt: true })
);

const gameData = {
    enhancementLevelTotalBonusMultiplierTable: [0, 1],
    combatTriggerDependencyDetailMap: {
        '/combat_trigger_dependencies/targeted_enemy': { isSingleTarget: true },
        '/combat_trigger_dependencies/self': { isSingleTarget: true },
    },
    actionDetailMap: { '/actions/combat/test': { buffs: [], combatZoneInfo: { isDungeon: false, fightInfo: {} } } },
    itemDetailMap: {
        '/items/flail': makeWeapon({ mayhem: 0.8 }),
        '/items/plain': makeWeapon({}),
        '/items/crossbow': makeWeapon({ pierce: 0.5 }),
        '/items/sword': makeWeapon({ parry: 1 }),
        '/items/belt': {
            equipmentDetail: {
                combatStats: { talismanSlots: 2, talismanPower: 0.1 },
                combatEnhancementBonuses: { talismanPower: 0.1 },
            },
        },
    },
    abilityDetailMap: {
        '/abilities/shield_bash': makeAbility('/abilities/shield_bash', {
            abilityEffects: [
                makeEffect({ baseDamageFlat: 10, baseDamageRatio: 0.3, overallResistanceDamageRatio: 1 }),
                makeEffect({ targetType: 'self', effectType: '/ability_effect_types/buff', buffs: shieldBashBuffs }),
            ],
        }),
        '/abilities/provoke': makeAbility('/abilities/provoke', {
            abilityEffects: [
                makeEffect({
                    targetType: 'self',
                    effectType: '/ability_effect_types/buff',
                    buffs: [
                        makeBuff('/buff_uniques/provoke_expose', '/buff_types/expose', {
                            ratioBoost: 0.04,
                            ratioBoostCap: 0.5,
                            duration: 65e9,
                        }),
                    ],
                }),
            ],
        }),
        '/abilities/dragonbreath': makeAbility('/abilities/dragonbreath', {
            isCharged: true,
            cooldownDuration: 20e9,
            castDuration: 5e9,
            abilityEffects: [
                makeEffect({
                    combatStyleHrid: '/combat_styles/dragonbreath',
                    damageType: '/damage_types/dragonbreath',
                    baseDamageRatio: 4,
                }),
            ],
        }),
        '/abilities/nova': makeAbility('/abilities/nova', {
            abilityEffects: [makeEffect({ targetType: 'allEnemies', baseDamageFlat: 50 })],
        }),
        '/abilities/promote': makeAbility('/abilities/promote', {
            abilityEffects: [makeEffect({ targetType: 'self', effectType: '/ability_effect_types/promote' })],
        }),
        '/abilities/stun': makeAbility('/abilities/stun', {
            abilityEffects: [makeEffect({ baseDamageRatio: 1, stunChance: 1, stunDuration: 3e9 })],
        }),
    },
    combatMonsterDetailMap: {
        '/monsters/dummy': makeMonster(100, {}),
        '/monsters/enchanted_pawn': makeMonster(
            100,
            {},
            { abilities: [{ abilityHrid: '/abilities/promote', level: 1, minDifficultyTier: 0 }] }
        ),
        '/monsters/enchanted_rook': makeMonster(150, {}),
        '/monsters/enchanted_knight': makeMonster(150, {}),
        '/monsters/enchanted_bishop': makeMonster(150, {}),
        '/monsters/mimic': makeMonster(
            100,
            {
                attackInterval: 1.5e9,
                stabAccuracy: 1,
                maxHitpointsRatio: 3,
                smashEvasion: 7,
                armor: 80,
                waterResistance: 300,
                natureResistance: 300,
                fireResistance: 300,
            },
            { isBoss: true }
        ),
        '/monsters/dragon': makeMonster(
            300,
            { armor: 60 },
            { isBoss: true, abilities: [{ abilityHrid: '/abilities/dragonbreath', level: 20, minDifficultyTier: 0 }] }
        ),
    },
    talismanModifierDetailMap: {
        '/talisman_modifiers/melee_damage': modifier(['StabDamage', 'SlashDamage', 'SmashDamage'], [0.03, 0.05]),
        '/talisman_modifiers/damage_taken': modifier(['DamageTaken'], [-0.01, -0.02]),
        '/talisman_modifiers/fortify': modifier(['Fortify'], [0.01, 0.02], '/talisman_modifier_groups/special'),
        '/talisman_modifiers/cooking_speed': {
            ...modifier(['CookingSpeed'], [0.02]),
            targetHrid: '/talisman_modifier_targets/noncombat_stat',
        },
    },
};

function makePlayer({ weapon = '/items/plain', abilities = [], talismans, belt, level = 100 } = {}) {
    const equipment = { '/equipment_types/main_hand': { hrid: weapon, enhancementLevel: 0 } };
    if (belt) equipment['/equipment_types/belt'] = { hrid: '/items/belt', enhancementLevel: belt.level };
    return Player.createFromDTO({
        staminaLevel: level,
        intelligenceLevel: level,
        attackLevel: level,
        meleeLevel: level,
        defenseLevel: level,
        rangedLevel: level,
        magicLevel: level,
        hrid: 'player1',
        equipment,
        food: [],
        drinks: [],
        abilities: abilities.map((hrid) => ({ hrid, level: 1 })),
        houseRooms: {},
        talismans,
    });
}

function makeFight(player, monsterHrid = '/monsters/dummy') {
    const monster = new Monster(monsterHrid);
    player.zoneBuffs = [];
    player.extraBuffs = [];
    player.reset(0);
    monster.reset(0);
    const sim = new CombatSimulator([player], new Zone('/actions/combat/test', 0));
    sim.reset();
    sim.enemies = [monster];
    return { sim, monster };
}

/** Attack a full-HP target. */
function attackDamage(source, target, isLastTarget = false, abilityEffect = null) {
    target.combatDetails.currentHitpoints = target.combatDetails.maxHitpoints;
    return CombatUtilities.processAttack(source, target, abilityEffect, isLastTarget);
}

beforeEach(() => setGameData(gameData));
afterEach(() => vi.restoreAllMocks());

describe('last enemy bonuses', () => {
    it('gives mayhem weapons 5% more damage only against the last enemy', () => {
        const player = makePlayer({ weapon: '/items/flail' });
        const { monster } = makeFight(player);
        vi.spyOn(CombatUtilities, 'randomInt').mockReturnValue(1000);
        vi.spyOn(Math, 'random').mockReturnValue(0.1);
        const normal = attackDamage(player, monster).damageDone;
        const last = attackDamage(player, monster, true).damageDone;
        expect(last / normal).toBeCloseTo(1.05, 2);
    });

    it('gives pierce weapons 10% armor penetration against the last enemy', () => {
        const player = makePlayer({ weapon: '/items/crossbow' });
        const { monster } = makeFight(player);
        vi.spyOn(CombatUtilities, 'randomInt').mockReturnValue(1000);
        vi.spyOn(Math, 'random').mockReturnValue(0.1);
        // 100 Defense = 20 armor
        expect(attackDamage(player, monster).damageDone).toBe(Math.ceil((100 / 120) * 1000));
        expect(attackDamage(player, monster, true).damageDone).toBe(Math.ceil((100 / (100 + 20 / 1.1)) * 1000));
    });
});

describe('thorns and retaliation', () => {
    it.each([
        ['physicalThorns', 'thornDamageDone'],
        ['retaliation', 'retaliationDamageDone'],
    ])('scales %s with amplify and critical damage', (stat, resultKey) => {
        const player = makePlayer();
        const { monster } = makeFight(player);
        const stats = player.combatDetails.combatStats;
        stats[stat] = 1;
        vi.spyOn(Math, 'random').mockReturnValue(0.1);
        vi.spyOn(CombatUtilities, 'randomInt').mockImplementation((_min, max) => max);

        const base = attackDamage(monster, player)[resultKey];
        stats.physicalAmplify = 0.5;
        expect(attackDamage(monster, player)[resultKey] / base).toBeCloseTo(1.5, 1);
        stats.criticalRate = 1;
        stats.criticalDamage = 1;
        expect(attackDamage(monster, player)[resultKey] / base).toBeCloseTo(3, 1);
    });
});

describe('abilities', () => {
    it('Shield Bash adds Overall Resistance damage and buffs armor by 20% of damage dealt', () => {
        const player = makePlayer({ abilities: ['/abilities/shield_bash'] });
        const { sim, monster } = makeFight(player);
        const armorBefore = player.combatDetails.totalArmor;
        const spy = vi.spyOn(CombatUtilities, 'randomInt').mockReturnValue(100);
        vi.spyOn(Math, 'random').mockReturnValue(0.1);

        sim.tryUseAbility(player, player.abilities[0]);

        // Minimum damage: 1 + 10 flat + 20 Overall Resistance
        expect(spy.mock.calls[0][0]).toBeCloseTo(31);
        const dealt = monster.combatDetails.maxHitpoints - monster.combatDetails.currentHitpoints;
        expect(dealt).toBeGreaterThan(0);
        expect(player.combatDetails.totalArmor).toBeCloseTo(armorBefore + 0.2 * dealt);
        expect(player.combatDetails.totalFireResistance).toBeCloseTo(armorBefore + 0.2 * dealt);
    });

    it('hits every living enemy with an area ability', () => {
        const player = makePlayer({ abilities: ['/abilities/nova'] });
        const { sim } = makeFight(player);
        sim.enemies = [0, 1, 2, 3].map(() => new Monster('/monsters/dummy'));
        sim.enemies.forEach((enemy) => enemy.reset(0));
        sim.enemies[1].combatDetails.currentHitpoints = 0;
        sim.enemies.forEach((enemy) => sim.simResult.updateTimeSpentAlive(enemy.hrid, true, 0));
        const before = sim.enemies.map((enemy) => enemy.combatDetails.currentHitpoints);
        vi.spyOn(Math, 'random').mockReturnValue(0.1);

        sim.processAbilityDamageEffect(player, player.abilities[0], player.abilities[0].abilityEffects[0]);

        const wasHit = sim.enemies.map((enemy, i) => enemy.combatDetails.currentHitpoints < before[i]);
        expect(wasHit).toEqual([true, false, true, true]);
    });

    it('replaces a promoted pawn in the fight', () => {
        const { sim, monster: pawn } = makeFight(makePlayer(), '/monsters/enchanted_pawn');
        const other = new Monster('/monsters/dummy');
        other.reset(0);
        sim.enemies = [other, pawn];
        sim.enemies.forEach((enemy) => sim.simResult.updateTimeSpentAlive(enemy.hrid, true, 0));
        sim.simulationTime = 20e9;

        sim.tryUseAbility(pawn, pawn.abilities[0]);

        const [first, promoted] = sim.enemies;
        expect(sim.enemies).toHaveLength(2);
        expect(first).toBe(other);
        expect(promoted.hrid).toMatch(/enchanted_(rook|knight|bishop)/);
        expect(promoted.combatDetails.currentHitpoints).toBe(promoted.combatDetails.maxHitpoints);
        expect(promoted.combatDetails.maxHitpoints).toBeGreaterThan(0);
        const aliveNames = sim.simResult.timeSpentAlive.filter((entry) => entry.alive).map((entry) => entry.name);
        expect(aliveNames).toEqual(['/monsters/dummy', promoted.hrid]);
        expect(sim.eventQueue.getByTypeAndSource('autoAttack', promoted)).toBeTruthy();
    });

    it('Shield Bash gives no buff on a miss', () => {
        const player = makePlayer({ abilities: ['/abilities/shield_bash'] });
        const { sim } = makeFight(player);
        const armorBefore = player.combatDetails.totalArmor;
        vi.spyOn(Math, 'random').mockReturnValue(0.999);
        sim.tryUseAbility(player, player.abilities[0]);
        expect(player.combatDetails.totalArmor).toBe(armorBefore);
    });

    it('Provoke lowers attacker resistances by 4% per 100 Overall Resistance, up to the cap', () => {
        const player = makePlayer({ abilities: ['/abilities/provoke'] });
        const { sim, monster } = makeFight(player);
        sim.tryUseAbility(player, player.abilities[0]);

        player.combatDetails.totalArmor = 100;
        player.combatDetails.totalWaterResistance = 100;
        player.combatDetails.totalNatureResistance = 100;
        player.combatDetails.totalFireResistance = 100;
        sim._processOnAttacked(monster, player);
        expect(monster.combatDetails.totalArmor).toBeCloseTo(20 * 0.96);

        player.combatDetails.totalArmor = 5000;
        sim._processOnAttacked(monster, player);
        expect(monster.combatDetails.totalArmor).toBeCloseTo(10);

        monster.removeExpiredBuffs(6e9);
        expect(monster.combatDetails.totalArmor).toBeCloseTo(20);
    });

    it('parrying heals the lowest HP ally for 100', () => {
        const player = makePlayer({ weapon: '/items/sword' });
        const { sim, monster } = makeFight(player);
        player.combatDetails.currentHitpoints = 500;
        sim.processAutoAttackEvent({ source: monster });
        expect(player.combatDetails.currentHitpoints).toBe(600);
    });
});

describe('Dragonbreath', () => {
    it('is reduced by Overall Resistance and Dragonbreath Resistance', () => {
        const player = makePlayer();
        const { monster } = makeFight(player, '/monsters/dragon');
        const effect = monster.abilities[0].abilityEffects[0];
        vi.spyOn(CombatUtilities, 'randomInt').mockReturnValue(600);
        vi.spyOn(Math, 'random').mockReturnValue(0.1);

        expect(attackDamage(monster, player, false, effect).damageDone).toBe(500);
        player.addBuff(
            makeBuff('/buff_uniques/dragon_scale_coffee', '/buff_types/dragonbreath_resistance', { flatBoost: 400 }),
            0
        );
        expect(attackDamage(monster, player, false, effect).damageDone).toBe(Math.ceil((100 / 520) * 600));
    });

    it('shows as charging until a stun interrupts it', () => {
        const player = makePlayer({ abilities: ['/abilities/stun'] });
        const { sim, monster } = makeFight(player, '/monsters/dragon');
        const charging = new Trigger(
            '/combat_trigger_dependencies/targeted_enemy',
            '/combat_trigger_conditions/charging_status',
            '/combat_trigger_comparators/is_active'
        );
        expect(charging.isActive(player, monster, [player], [monster], 0)).toBe(false);

        monster.abilities[0].lastUsed = Number.MIN_SAFE_INTEGER;
        sim.addNextAttackEvent(monster);
        expect(charging.isActive(player, monster, [player], [monster], 0)).toBe(true);

        vi.spyOn(Math, 'random').mockReturnValue(0.001);
        sim.tryUseAbility(player, player.abilities[0]);
        expect(monster.isStunned).toBe(true);
        expect(charging.isActive(player, monster, [player], [monster], 0)).toBe(false);
        expect(sim.eventQueue.getByTypeAndSource('abilityCastEndEvent', monster)).toBeFalsy();
    });

    it('supports the boss status trigger', () => {
        const player = makePlayer();
        const { monster } = makeFight(player, '/monsters/dragon');
        const boss = new Trigger(
            '/combat_trigger_dependencies/targeted_enemy',
            '/combat_trigger_conditions/boss_status',
            '/combat_trigger_comparators/is_active'
        );
        expect(boss.isActive(player, monster, [player], [monster], 0)).toBe(true);
    });
});

describe('talismans', () => {
    const talismans = [
        {
            slotIndex: 1,
            modifiers: [
                { hrid: '/talisman_modifiers/melee_damage', grade: 1 },
                { hrid: '/talisman_modifiers/fortify', grade: 1 },
                { hrid: '/talisman_modifiers/cooking_speed', grade: 1 },
            ],
        },
        {
            slotIndex: 2,
            modifiers: [
                { hrid: '/talisman_modifiers/melee_damage', grade: 2 },
                { hrid: '/talisman_modifiers/fortify', grade: 2 },
                { hrid: '/talisman_modifiers/damage_taken', grade: 2 },
            ],
        },
        { slotIndex: 3, modifiers: [{ hrid: '/talisman_modifiers/melee_damage', grade: 2 }] },
    ];

    it('adds stats up with Talisman Power, keeping only the best unique modifier and available slots', () => {
        const player = makePlayer({ talismans, belt: { level: 1 } });
        makeFight(player);
        const stats = player.combatDetails.combatStats;
        expect(stats.smashDamage).toBeCloseTo(0.08 * 1.2);
        expect(stats.fortify).toBeCloseTo(0.02 * 1.2);
        expect(stats.damageTaken).toBeCloseTo(-0.02 * 1.2);
        expect(player.talismanStats.cookingSpeed).toBeUndefined();
    });

    it('does nothing without a belt', () => {
        expect(makePlayer({ talismans }).talismanStats).toEqual({});
    });

    it('stacks Fortify up to 3 times and drops it after 5s', () => {
        const player = makePlayer({ talismans, belt: { level: 0 } });
        const { sim, monster } = makeFight(player);
        for (let i = 0; i < 5; i++) sim._processOnAttacked(monster, player);
        expect(player.combatDetails.totalArmor).toBeCloseTo(20 * (1 + 3 * 0.022));
        player.removeExpiredBuffs(5e9);
        expect(player.combatDetails.totalArmor).toBeCloseTo(20);
    });

    it('stores Overkill damage for the next hit', () => {
        const player = makePlayer();
        const { monster } = makeFight(player);
        player.combatDetails.combatStats.overkill = 0.5;
        vi.spyOn(CombatUtilities, 'randomInt').mockReturnValue(120);
        vi.spyOn(Math, 'random').mockReturnValue(0.1);
        monster.combatDetails.currentHitpoints = 40;
        CombatUtilities.processAttack(player, monster);
        expect(player.overkillDamage).toBe(30);
        expect(attackDamage(player, monster).damageDone).toBe(130);
        expect(player.overkillDamage).toBe(0);
    });

    it('applies Finisher below half HP, Smite by max HP, Shatter on crits and Echo at half strength', () => {
        const player = makePlayer({ abilities: ['/abilities/stun'] });
        const { sim, monster } = makeFight(player);
        const stats = player.combatDetails.combatStats;
        const roll = vi.spyOn(CombatUtilities, 'randomInt').mockReturnValue(120);
        vi.spyOn(Math, 'random').mockReturnValue(0.1);

        stats.finisher = 0.5;
        expect(attackDamage(player, monster).damageDone).toBe(100);
        monster.combatDetails.currentHitpoints = 0.4 * monster.combatDetails.maxHitpoints;
        expect(CombatUtilities.processAttack(player, monster).damageDone).toBe(150);
        stats.finisher = 0;

        stats.smite = 1;
        const smiteShare = monster.combatDetails.maxHitpoints / 10000;
        expect(attackDamage(player, monster).damageDone).toBe(Math.ceil(100 * (1 + smiteShare)));
        stats.smite = 0;

        stats.shatter = 1;
        expect(attackDamage(player, monster).damageDone).toBe(100);
        stats.criticalRate = 1;
        expect(attackDamage(player, monster).damageDone).toBe(Math.ceil((100 / 110) * 120));
        stats.criticalRate = 0;

        player.talismanStats = { echo: 1 };
        player.updateCombatDetails();
        roll.mockClear();
        sim.tryUseAbility(player, player.abilities[0]);
        expect(roll).toHaveBeenCalledTimes(2);
        expect(roll.mock.calls[1][1]).toBeCloseTo(roll.mock.calls[0][1] / 2, 0);
    });

    it('raises the minimum auto-attack roll with Consistency', () => {
        const player = makePlayer();
        const { monster } = makeFight(player);
        player.combatDetails.combatStats.consistency = 0.5;
        const roll = vi.spyOn(CombatUtilities, 'randomInt');
        attackDamage(player, monster);
        expect(roll.mock.calls[0][0]).toBeCloseTo(roll.mock.calls[0][1] / 2);
    });
});

describe('full labyrinth simulation', () => {
    const run = (options, monsterHrid, roomLevel) => {
        const player = makePlayer(options);
        player.zoneBuffs = [];
        player.extraBuffs = [];
        const lab = new Labyrinth(monsterHrid, roomLevel);
        const sim = new CombatSimulator([player], new Zone('/actions/combat/test', 0), null, lab);
        return sim.simulate(1800e9);
    };

    it.each(['/monsters/mimic', '/monsters/dragon'])('runs against %s without invalid damage', (monsterHrid) => {
        const result = run(
            {
                weapon: '/items/sword',
                abilities: ['/abilities/shield_bash', '/abilities/provoke', '/abilities/stun'],
                belt: { level: 0 },
                talismans: [{ slotIndex: 1, modifiers: [{ hrid: '/talisman_modifiers/fortify', grade: 2 }] }],
                level: 150,
            },
            monsterHrid,
            100
        );
        expect(result.labyAttemptCount).toBeGreaterThan(0);
        expect(JSON.stringify(result.totalDamageDealt)).not.toMatch(/NaN|null/);
        expect(JSON.stringify(result.attacks)).not.toMatch(/NaN|null/);
    });

    it('lets dragons land Dragonbreath', () => {
        const result = run({ level: 150 }, '/monsters/dragon', 100);
        expect(JSON.stringify(result.attacks)).toContain('/abilities/dragonbreath');
    });
});

describe('stat recalculation', () => {
    const snapshot = (unit) => JSON.parse(JSON.stringify(unit.combatDetails));

    it.each(['player', 'monster'])('gives the same %s stats however often it runs', (kind) => {
        const player = makePlayer({ weapon: '/items/sword' });
        const { monster } = makeFight(player, '/monsters/mimic');
        const unit = kind === 'player' ? player : monster;
        unit.addBuff(makeBuff('/buff_uniques/a', '/buff_types/attack_speed', { ratioBoost: 0.1 }), 0);
        unit.addBuff(makeBuff('/buff_uniques/b', '/buff_types/life_steal', { flatBoost: 0.1 }), 0);
        const before = snapshot(unit);
        unit.updateCombatDetails();
        unit.updateCombatDetails();
        expect(snapshot(unit)).toEqual(before);
    });

    it('restores the original stats once a buff expires', () => {
        const player = makePlayer();
        makeFight(player);
        const before = snapshot(player);
        player.addBuff(makeBuff('/buff_uniques/a', '/buff_types/critical_rate', { flatBoost: 0.1 }), 0);
        player.removeExpiredBuffs(5e9);
        expect(player.combatDetails.combatStats.criticalRate).toBeCloseTo(0.1);
        player.removeExpiredBuffs(10e9);
        expect(snapshot(player)).toEqual(before);
    });

    it('extends a buff that is refreshed at the same strength', () => {
        const player = makePlayer();
        const { sim } = makeFight(player);
        const base = player.combatDetails.totalArmor;
        sim._applyResistanceRatioBuff(player, 'fortify', 0.1, 5e9);
        sim.simulationTime = 4e9;
        sim._applyResistanceRatioBuff(player, 'fortify', 0.1, 5e9);
        player.removeExpiredBuffs(5e9);
        expect(player.combatDetails.totalArmor).toBeCloseTo(base * 1.1);
        player.removeExpiredBuffs(9e9);
        expect(player.combatDetails.totalArmor).toBeCloseTo(base);
    });
});
