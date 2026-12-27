import CombatUtilities from './combat-utilities.js';
import AutoAttackEvent from './events/auto-attack-event.js';
import DamageOverTimeEvent from './events/damage-over-time-event.js';
import CheckBuffExpirationEvent from './events/check-buff-expiration-event.js';
import CombatStartEvent from './events/combat-start-event.js';
import ConsumableTickEvent from './events/consumable-tick-event.js';
import CooldownReadyEvent from './events/cooldown-ready-event.js';
import EnemyRespawnEvent from './events/enemy-respawn-event.js';
import EventQueue from './events/event-queue.js';
import PlayerRespawnEvent from './events/player-respawn-event.js';
import RegenTickEvent from './events/regen-tick-event.js';
import StunExpirationEvent from './events/stun-expiration-event.js';
import BlindExpirationEvent from './events/blind-expiration-event.js';
import SilenceExpirationEvent from './events/silence-expiration-event.js';
import CurseExpirationEvent from './events/curse-expiration-event.js';
import WeakenExpirationEvent from './events/weaken-expiration-event.js';
import FuryExpirationEvent from './events/fury-expiration-event.js';
import EnrageTickEvent from './events/enrage-tick-event.js';
import SimResult from './sim-result.js';
import AbilityCastEndEvent from './events/ability-cast-end-event.js';
import AwaitCooldownEvent from './events/await-cooldown-event.js';
import Monster from './monster.js';
import Ability from './ability.js';

const ONE_SECOND = 1e9;
const HOT_TICK_INTERVAL = 5 * ONE_SECOND;
const DOT_TICK_INTERVAL = 3 * ONE_SECOND;
const REGEN_TICK_INTERVAL = 10 * ONE_SECOND;
const ENEMY_RESPAWN_INTERVAL = 3 * ONE_SECOND;
const PLAYER_RESPAWN_INTERVAL = 150 * ONE_SECOND;
const RESTART_INTERVAL = 3 * ONE_SECOND;
const ENRAGE_TICK_INTERVAL = 60 * ONE_SECOND;
const PARRY_HEAL_HITPOINTS = 100;
const EXPOSE_DURATION = 6 * ONE_SECOND;
const FORTIFY_DURATION = 5 * ONE_SECOND;
const FORTIFY_MAX_STACKS = 3;
const ECHO_DAMAGE_RATIO = 0.5;
const ARMOR_AND_RESISTANCE_TYPES = ['armor', 'water_resistance', 'nature_resistance', 'fire_resistance'];

class CombatSimulator {
    /**
     * @param {Array} players
     * @param {Object} zone
     * @param {Function} [onProgress] - Optional progress callback receiving { zone, difficultyTier, progress }
     * @param {Labyrinth} [labyrinth] - Optional labyrinth encounter manager (replaces zone encounter logic)
     */
    constructor(players, zone, onProgress, labyrinth, infiniteMana) {
        this.players = players;
        this.zone = zone;
        this.labyrinth = labyrinth || null;
        this.onProgress = onProgress;
        this.infiniteMana = infiniteMana || false;
        this.eventQueue = new EventQueue();
        this.simResult = new SimResult(zone, players.length);
        this.allPlayersDead = false;

        this.wipeLogs = {
            buffer: new Array(200),
            index: 0,
            count: 0,
            maxSize: 200,
        };

        // Reusable buff objects, keyed per-unit, to avoid re-allocating buff literals on every hit.
        this._buffPools = new WeakMap();

        // Reusable scratch arrays to avoid re-allocating target lists in hot paths.
        this._scratchParry = [];
        this._scratchAliveA = [];
        this._scratchAliveB = [];
        this._scratchAliveC = [];

        // Damage dealt by the ability being cast, for buffs that scale with it (Shield Bash)
        this._castDamageDealt = 0;
    }

    /**
     * Apply armor and all three resistances as one ratio buff.
     * @param {Object} unit
     * @param {string} key - Unique buff name prefix
     * @param {number} ratioBoost
     * @param {number} duration
     */
    _applyResistanceRatioBuff(unit, key, ratioBoost, duration) {
        const buffs = this._getResistanceBuffs(unit, key);
        const isRefresh =
            !unit.statsDirty &&
            buffs[0].ratioBoost === ratioBoost &&
            buffs.every((buff) => unit.combatBuffs.get(buff.uniqueHrid) === buff);
        for (const buff of buffs) {
            buff.ratioBoost = ratioBoost;
            buff.duration = duration;
            buff.startTime = this.simulationTime;
        }
        // Refreshing an identical buff only moves its expiry, so stats can stay as they are
        if (!isRefresh) {
            unit.addBuffs(buffs, this.simulationTime);
        }
        this.eventQueue.addEvent(new CheckBuffExpirationEvent(this.simulationTime + duration, unit));
    }

    _getResistanceBuffs(unit, key) {
        const pool = this._getPooledBuff(unit, key);
        if (!pool.resistanceBuffs) {
            pool.resistanceBuffs = ARMOR_AND_RESISTANCE_TYPES.map((type) => ({
                uniqueHrid: `/buff_uniques/${key}_${type}`,
                typeHrid: `/buff_types/${type}`,
                ratioBoost: 0,
                flatBoost: 0,
            }));
        }
        return pool.resistanceBuffs;
    }

    /**
     * Effects that trigger on being attacked, hit or miss: Provoke's expose and Fortify.
     * @param {Object} attacker
     * @param {Object} defender
     */
    _processOnAttacked(attacker, defender) {
        const expose = defender.exposeBuff;
        if (expose && attacker.combatDetails.currentHitpoints > 0) {
            const reduction = (expose.ratioBoost * Math.max(0, defender.getOverallResistance())) / 100;
            this._applyResistanceRatioBuff(
                attacker,
                'exposed',
                -Math.min(reduction, expose.ratioBoostCap || Infinity),
                EXPOSE_DURATION
            );
        }

        const fortify = defender.combatDetails.combatStats.fortify;
        if (fortify > 0 && defender.combatDetails.currentHitpoints > 0) {
            const activeStacks = defender.fortifyExpireTime > this.simulationTime ? defender.fortifyStacks : 0;
            defender.fortifyStacks = Math.min(activeStacks + 1, FORTIFY_MAX_STACKS);
            defender.fortifyExpireTime = this.simulationTime + FORTIFY_DURATION;
            this._applyResistanceRatioBuff(defender, 'fortify', fortify * defender.fortifyStacks, FORTIFY_DURATION);
        }
    }

    /**
     * Parrying heals the ally with the lowest HP percentage.
     * @param {Object} parryUnit
     */
    _processParryHeal(parryUnit) {
        const healTarget = this._findLowestHpAlly(parryUnit);
        if (healTarget) {
            const hitpointsAdded = healTarget.addHitpoints(PARRY_HEAL_HITPOINTS);
            this.simResult.addHitpointsGained(healTarget, 'parry', hitpointsAdded);
        }
    }

    _findLowestHpAlly(source) {
        const allies = source.isPlayer ? this.players : this.enemies;
        let lowest = null;
        let lowestRatio = Infinity;
        for (const unit of allies || []) {
            if (!unit || unit.combatDetails.currentHitpoints <= 0) continue;
            const ratio = unit.combatDetails.currentHitpoints / unit.combatDetails.maxHitpoints;
            if (ratio < lowestRatio) {
                lowest = unit;
                lowestRatio = ratio;
            }
        }
        return lowest;
    }

    /**
     * Echo: repeat a cast's damage or healing at half strength, without its other effects.
     * @param {Object} source
     * @param {Ability} ability
     */
    _processEcho(source, ability) {
        for (const effect of ability.abilityEffects) {
            const isDamage = effect.effectType === '/ability_effect_types/damage';
            if (!isDamage && effect.effectType !== '/ability_effect_types/heal') continue;
            if (source.combatDetails.currentHitpoints <= 0) return;

            const echoEffect = {
                ...effect,
                damageFlat: effect.damageFlat * ECHO_DAMAGE_RATIO,
                damageRatio: effect.damageRatio * ECHO_DAMAGE_RATIO,
                armorDamageRatio: effect.armorDamageRatio * ECHO_DAMAGE_RATIO,
                overallResistanceDamageRatio: effect.overallResistanceDamageRatio * ECHO_DAMAGE_RATIO,
                blindChance: 0,
                silenceChance: 0,
                stunChance: 0,
                buffs: null,
            };
            if (isDamage) {
                this.processAbilityDamageEffect(source, ability, echoEffect);
            } else {
                this.processAbilityHealEffect(source, ability, echoEffect);
            }
        }
    }

    _getPooledBuff(unit, key) {
        let pool = this._buffPools.get(unit);
        if (!pool) {
            pool = {};
            this._buffPools.set(unit, pool);
        }
        let buff = pool[key];
        if (!buff) {
            buff = {};
            pool[key] = buff;
        }
        return buff;
    }

    _filterAliveInto(scratch, units) {
        scratch.length = 0;
        for (let i = 0; i < units.length; i++) {
            const unit = units[i];
            if (unit && unit.combatDetails.currentHitpoints > 0) {
                scratch.push(unit);
            }
        }
        return scratch;
    }

    _pickThreatTarget(targets) {
        let cumulativeThreat = 0;
        for (let i = 0; i < targets.length; i++) {
            cumulativeThreat += targets[i].combatDetails.combatStats.threat;
        }
        const randomValueHit = Math.random() * cumulativeThreat;
        let running = 0;
        for (let i = 0; i < targets.length; i++) {
            running += targets[i].combatDetails.combatStats.threat;
            if (randomValueHit < running) {
                return targets[i];
            }
        }
        return targets[targets.length - 1];
    }

    addToWipeLogs(logEntry) {
        const { buffer, maxSize } = this.wipeLogs;

        buffer[this.wipeLogs.index] = logEntry;
        this.wipeLogs.index = (this.wipeLogs.index + 1) % maxSize;
        this.wipeLogs.count = Math.min(this.wipeLogs.count + 1, maxSize);
    }

    logAndResetWipeLogs() {
        const logs = this.getOrderedWipeLogs();

        logs.forEach((log) => {
            if (log.error) {
                console.log(log.error);
            }
        });

        this.wipeLogs.index = 0;
        this.wipeLogs.count = 0;
    }

    buildCombatLog(source, ability, target, damageDone) {
        try {
            const sourceHrid = source?.hrid || 'UNKNOWN_SOURCE';
            const targetHrid = target?.hrid || 'UNKNOWN_TARGET';

            const afterHp = target?.combatDetails?.currentHitpoints || 0;
            const beforeHp = Math.max(0, afterHp + damageDone);

            const playersHp = this.players.map((p) => ({
                hrid: p.hrid || 'UNKNOWN_PLAYER',
                current: p.combatDetails?.currentHitpoints ?? 0,
                max: p.combatDetails?.maxHitpoints ?? 0,
            }));

            return {
                time: this.simulationTime,
                wave: this.zone.encountersKilled - 1,
                source: sourceHrid,
                ability: ability,
                target: targetHrid,
                damage: damageDone,
                beforeHp: beforeHp,
                afterHp: afterHp,
                playersHp: playersHp,
                isCrit: false,
            };
        } catch (e) {
            return {
                error: `[Log generation error] ${e.message}`,
            };
        }
    }

    generateCombatLog(source, ability, target, attackResult) {
        try {
            const sourceHrid = source?.hrid || 'UNKNOWN_SOURCE';
            const targetHrid = target?.hrid || 'UNKNOWN_TARGET';
            const damage = attackResult?.damageDone || 0;

            const afterHp = target?.combatDetails?.currentHitpoints || 0;
            const beforeHp = Math.max(0, afterHp + damage);

            const playersHp = this.players.map((p) => ({
                hrid: p.hrid || 'UNKNOWN_PLAYER',
                current: p.combatDetails?.currentHitpoints ?? 0,
                max: p.combatDetails?.maxHitpoints ?? 0,
            }));

            return {
                time: this.simulationTime,
                wave: this.zone.encountersKilled - 1,
                source: sourceHrid,
                ability: ability,
                target: targetHrid,
                damage: damage,
                beforeHp: beforeHp,
                afterHp: afterHp,
                playersHp: playersHp,
                isCrit: attackResult?.isCrit || false,
            };
        } catch (e) {
            return {
                error: `[Log generation error] ${e.message}`,
            };
        }
    }

    getOrderedWipeLogs() {
        const { buffer, maxSize, count } = this.wipeLogs;
        const logs = [];

        for (let i = 0; i < count; i++) {
            const idx = (this.wipeLogs.index - count + maxSize + i) % maxSize;
            logs.push(buffer[idx]);
        }

        return logs;
    }

    saveWipeLogsToSimResult(wave) {
        const logs = this.getOrderedWipeLogs();
        this.simResult.addWipeEvent(logs, this.simulationTime, wave);
    }

    /**
     * Run the combat simulation synchronously.
     * @param {number} simulationTimeLimit - Simulation time limit in nanoseconds
     * @returns {SimResult}
     */
    simulate(simulationTimeLimit) {
        this.reset();

        let ticks = 0;

        const combatStartEvent = new CombatStartEvent(0);
        this.eventQueue.addEvent(combatStartEvent);

        while (this.simulationTime < simulationTimeLimit) {
            const nextEvent = this.eventQueue.getNextEvent();
            this.processEvent(nextEvent);

            ticks++;
            if (ticks === 50000) {
                ticks = 0;
                if (this.onProgress) {
                    this.onProgress({
                        zone: this.zone.hrid,
                        difficultyTier: this.zone.difficultyTier,
                        progress: Math.min(this.simulationTime / simulationTimeLimit, 1),
                    });
                }
            }
        }

        this.simResult.isDungeon = this.zone.isDungeon;
        if (this.simResult.isDungeon) {
            this.simResult.dungeonsCompleted = this.zone.dungeonsCompleted;
            this.simResult.dungeonsFailed = this.zone.dungeonsFailed;
            if (this.simResult.dungeonsCompleted < 1) {
                this.simResult.maxWaveReached = 0;
                for (let i = 0; i <= this.zone.dungeonSpawnInfo.maxWaves; i++) {
                    const waveName = '#' + i.toString();
                    const idx = this.simResult.timeSpentAlive.findIndex((e) => e.name === waveName);
                    if (idx === -1 || this.simResult.timeSpentAlive[idx].count === 0) {
                        break;
                    }
                    this.simResult.maxWaveReached = i;
                }
            } else {
                this.simResult.maxWaveReached = this.zone.dungeonSpawnInfo.maxWaves;
            }
        }

        // Labyrinth result tracking
        if (this.labyrinth) {
            this.simResult.isLabyrinth = true;
            this.simResult.labyAttemptCount = this.labyrinth.attemptCount;
            this.simResult.labyrinthMonsterHrid = this.labyrinth.monsterHrid;
            this.simResult.roomLevel = this.labyrinth.roomLevel;
        }

        this.simResult.simulatedTime = this.simulationTime;

        for (let i = 0; i < this.players.length; i++) {
            this.simResult.setDropRateMultipliers(this.players[i]);
            this.simResult.setManaUsed(this.players[i]);
        }

        if (this.zone.isDungeon) {
            Object.entries(this.zone.dungeonSpawnInfo.fixedSpawnsMap).forEach(([wave, monsters]) => {
                let waveName = '#' + wave.toString();
                monsters.forEach((monster) => {
                    waveName += ',' + monster.combatMonsterHrid;
                });
                this.simResult.bossSpawns.push(waveName);
            });
        }
        if (this.zone.monsterSpawnInfo.bossSpawns) {
            for (const boss of this.zone.monsterSpawnInfo.bossSpawns) {
                this.simResult.bossSpawns.push(boss.combatMonsterHrid);
            }
        }

        return this.simResult;
    }

    reset() {
        this.tempDungeonCount = 0;
        this.simulationTime = 0;
        this.eventQueue.clear();
        this.simResult = new SimResult(this.zone, this.players.length);
    }

    processEvent(event) {
        this.simulationTime = event.time;

        // startNewEncounter() already runs checkTriggers() internally, so these two event
        // types don't need the trailing checkTriggers() below to run again.
        let needsTriggerCheck = event.type !== CombatStartEvent.type && event.type !== EnemyRespawnEvent.type;

        switch (event.type) {
            case CombatStartEvent.type:
                this.processCombatStartEvent(event);
                break;
            case PlayerRespawnEvent.type:
                this.processPlayerRespawnEvent(event);
                break;
            case EnemyRespawnEvent.type:
                this.processEnemyRespawnEvent(event);
                break;
            case AutoAttackEvent.type:
                this.processAutoAttackEvent(event);
                break;
            case ConsumableTickEvent.type:
                this.processConsumableTickEvent(event);
                break;
            case DamageOverTimeEvent.type:
                this.processDamageOverTimeTickEvent(event);
                break;
            case CheckBuffExpirationEvent.type:
                this.processCheckBuffExpirationEvent(event);
                break;
            case RegenTickEvent.type:
                this.processRegenTickEvent(event);
                break;
            case StunExpirationEvent.type:
                this.processStunExpirationEvent(event);
                break;
            case BlindExpirationEvent.type:
                this.processBlindExpirationEvent(event);
                break;
            case SilenceExpirationEvent.type:
                this.processSilenceExpirationEvent(event);
                break;
            case CurseExpirationEvent.type:
                this.processCurseExpirationEvent(event);
                break;
            case WeakenExpirationEvent.type:
                this.processWeakenExpirationEvent(event);
                break;
            case FuryExpirationEvent.type:
                this.processFuryExpirationEvent(event);
                break;
            case EnrageTickEvent.type:
                this.processEnrageTickEvent(event);
                break;
            case AbilityCastEndEvent.type:
                this.tryUseAbility(event.source, event.ability);
                break;
            case AwaitCooldownEvent.type:
                // Only reschedules an attack/ability; can't itself change trigger-relevant state.
                needsTriggerCheck = false;
                this.addNextAttackEvent(event.source);
                break;
            case CooldownReadyEvent.type:
                // Only used to check triggers
                break;
        }

        if (needsTriggerCheck) {
            this.checkTriggers();
        }
    }

    processCombatStartEvent(event) {
        for (let i = 0; i < this.players.length; i++) {
            if (event.time === 0) {
                // First combat start event
                this.players[i].generatePermanentBuffs();
            }
            if (this.labyrinth) {
                // Labyrinth: full reset every encounter (independent fights)
                this.players[i].reset(0);
            } else {
                this.players[i].reset(this.simulationTime);
            }
        }

        const regenTickEvent = new RegenTickEvent(this.simulationTime + REGEN_TICK_INTERVAL);
        this.eventQueue.addEvent(regenTickEvent);

        this.startNewEncounter();
    }

    processPlayerRespawnEvent(event) {
        const respawningPlayer = this.players.find((player) => player.hrid === event.hrid);
        respawningPlayer.combatDetails.currentHitpoints = respawningPlayer.combatDetails.maxHitpoints;
        respawningPlayer.combatDetails.currentManapoints = respawningPlayer.combatDetails.maxManapoints;
        respawningPlayer.clearBuffs();
        respawningPlayer.clearCCs();
        if (this.allPlayersDead) {
            this.allPlayersDead = false;
            this.startAttacks();
        } else {
            this.addNextAttackEvent(respawningPlayer);
        }
    }

    processEnemyRespawnEvent(_event) {
        this.startNewEncounter();
    }

    startNewEncounter() {
        if (this.allPlayersDead) {
            this.allPlayersDead = false;
            if (!this.labyrinth) {
                this.zone.failWave();
            }
        }

        if (this.labyrinth) {
            this.enemies = this.labyrinth.getMonster();
            this.labyrinth.updateEncounterStartTime(this.simulationTime);
        } else if (!this.zone.isDungeon) {
            this.enemies = this.zone.getRandomEncounter();
        } else {
            this.enemies = this.zone.getNextWave();
            this.simResult.updateTimeSpentAlive(
                '#' + (this.zone.encountersKilled - 1).toString(),
                true,
                this.simulationTime
            );
            const currentDungeonCount = this.zone.dungeonsCompleted;
            if (currentDungeonCount > this.tempDungeonCount) {
                this.tempDungeonCount = currentDungeonCount;
                for (let i = 0; i < this.players.length; i++) {
                    this.players[i].combatDetails.currentHitpoints = this.players[i].combatDetails.maxHitpoints;
                    this.players[i].combatDetails.currentManapoints = this.players[i].combatDetails.maxManapoints;
                }
            }
        }

        this.enemies.forEach((enemy) => {
            enemy.reset(this.simulationTime);
            this.simResult.updateTimeSpentAlive(enemy.hrid, true, this.simulationTime);
        });

        this.eventQueue.clearEventsOfType(EnrageTickEvent.type);
        const enrageTickEvent = new EnrageTickEvent(this.simulationTime + ENRAGE_TICK_INTERVAL, ENRAGE_TICK_INTERVAL);
        this.eventQueue.addEvent(enrageTickEvent);
        this.enrageBeginTime = this.simulationTime;

        this.eventQueue.clearEventsOfType(AbilityCastEndEvent.type);

        this.checkTriggers();
        this.startAttacks();
    }

    startAttacks() {
        const units = [...this.players];
        if (this.enemies) {
            units.push(...this.enemies);
        }

        for (const unit of units) {
            if (unit.combatDetails.currentHitpoints <= 0) {
                continue;
            }

            this.addNextAttackEvent(unit);
        }
    }

    checkParry(targets) {
        const parryUnits = this._scratchParry;
        parryUnits.length = 0;
        for (let i = 0; i < targets.length; i++) {
            const unit = targets[i];
            if (unit && unit.combatDetails.currentHitpoints > 0 && unit.combatDetails.combatStats.parry > 0) {
                parryUnits.push(unit);
            }
        }
        if (parryUnits.length <= 0) {
            return undefined;
        }
        const randomIndex = Math.floor(Math.random() * parryUnits.length);
        if (parryUnits[randomIndex].combatDetails.combatStats.parry > Math.random()) {
            return parryUnits[randomIndex];
        }
        return undefined;
    }

    processAutoAttackEvent(event) {
        const targets = event.source.isPlayer ? this.enemies : this.players;

        if (!targets) {
            return;
        }

        const aliveTargets = this._filterAliveInto(this._scratchAliveA, targets);

        for (let i = 0; i < aliveTargets.length; i++) {
            let target = aliveTargets[i];
            if (!event.source.isPlayer && aliveTargets.length > 1) {
                target = this._pickThreatTarget(aliveTargets);
            }
            let source = event.source;

            const parryTarget = this.checkParry(targets);
            if (parryTarget) {
                target = source;
                source = parryTarget;
                this._processParryHeal(parryTarget);
            }

            const isLastTarget = parryTarget !== undefined || i === aliveTargets.length - 1;
            const attackResult = CombatUtilities.processAttack(source, target, null, isLastTarget);
            this._processOnAttacked(source, target);
            if (this.zone.isDungeon && target.isPlayer && attackResult.didHit && attackResult.damageDone > 0) {
                const log = this.generateCombatLog(source, 'autoAttack', target, attackResult);
                this.addToWipeLogs(log);
            }

            const mayhem = source.combatDetails.combatStats.mayhem > Math.random();

            if (attackResult.didHit && source.combatDetails.combatStats.curse > 0) {
                const curseExpireTime = 15000000000;
                const currentCurseEvent = this.eventQueue.getByTypeAndSource(CurseExpirationEvent.type, target);
                let currentCurseAmount = 0;
                if (currentCurseEvent) currentCurseAmount = currentCurseEvent.curseAmount;
                this.eventQueue.clearByTypeAndSource(CurseExpirationEvent.type, target);

                const curseExpirationEvent = new CurseExpirationEvent(
                    this.simulationTime + curseExpireTime,
                    currentCurseAmount,
                    target
                );
                const curseBuff = this._getPooledBuff(target, 'curse');
                curseBuff.uniqueHrid = '/buff_uniques/curse';
                curseBuff.typeHrid = '/buff_types/damage_taken';
                curseBuff.ratioBoost = 0;
                curseBuff.ratioBoostLevelBonus = 0;
                curseBuff.flatBoost = source.combatDetails.combatStats.curse * curseExpirationEvent.curseAmount;
                curseBuff.flatBoostLevelBonus = 0;
                curseBuff.startTime = '0001-01-01T00:00:00Z';
                curseBuff.duration = curseExpireTime;
                target.addBuff(curseBuff);
                this.eventQueue.addEvent(curseExpirationEvent);
            }

            if (source.combatDetails.combatStats.fury > 0) {
                this._processFuryUpdate(source, attackResult.didHit);
            }

            if (target.combatDetails.combatStats.weaken > 0) {
                const weakenExpireTime = 15000000000;
                const currentWeakenEvent = this.eventQueue.getByTypeAndSource(WeakenExpirationEvent.type, source);
                let weakenAmount = 0;
                if (currentWeakenEvent) weakenAmount = currentWeakenEvent.weakenAmount;
                this.eventQueue.clearByTypeAndSource(WeakenExpirationEvent.type, source);
                const weakenExpirationEvent = new WeakenExpirationEvent(
                    this.simulationTime + 15000000000,
                    weakenAmount,
                    source
                );
                const weakenBuff = this._getPooledBuff(source, 'weaken');
                weakenBuff.uniqueHrid = '/buff_uniques/weaken';
                weakenBuff.typeHrid = '/buff_types/damage';
                weakenBuff.ratioBoost =
                    -1 * target.combatDetails.combatStats.weaken * weakenExpirationEvent.weakenAmount;
                weakenBuff.ratioBoostLevelBonus = 0;
                weakenBuff.flatBoost = 0;
                weakenBuff.flatBoostLevelBonus = 0;
                weakenBuff.startTime = '0001-01-01T00:00:00Z';
                weakenBuff.duration = weakenExpireTime;
                source.addBuff(weakenBuff);
                this.eventQueue.addEvent(weakenExpirationEvent);
            }

            if (!mayhem || (mayhem && attackResult.didHit) || (mayhem && i === aliveTargets.length - 1)) {
                this.simResult.addAttack(
                    source,
                    target,
                    'autoAttack',
                    attackResult.didHit ? attackResult.damageDone : 'miss'
                );
            }

            if (attackResult.lifeStealHeal > 0) {
                this.simResult.addHitpointsGained(source, 'lifesteal', attackResult.lifeStealHeal);
            }

            if (attackResult.manaLeechMana > 0) {
                this.simResult.addManapointsGained(source, 'manaLeech', attackResult.manaLeechMana);
            }

            if (attackResult.thornDamageDone > 0) {
                this.simResult.addAttack(target, source, attackResult.thornType, attackResult.thornDamageDone);
            }
            if (this.zone.isDungeon && attackResult.thornDamageDone > 0 && source.isPlayer) {
                const log = this.buildCombatLog(target, attackResult.thornType, source, attackResult.thornDamageDone);
                this.addToWipeLogs(log);
            }

            if (target.combatDetails.combatStats.retaliation > 0) {
                this.simResult.addAttack(
                    target,
                    source,
                    'retaliation',
                    attackResult.retaliationDamageDone > 0 ? attackResult.retaliationDamageDone : 'miss'
                );
            }
            if (this.zone.isDungeon && attackResult.retaliationDamageDone > 0 && source.isPlayer) {
                const log = this.buildCombatLog(target, 'retaliation', source, attackResult.retaliationDamageDone);
                this.addToWipeLogs(log);
            }

            if (target.combatDetails.currentHitpoints === 0) {
                this.eventQueue.clearEventsForUnit(target);
                this.simResult.addDeath(target);
                if (!target.isPlayer) {
                    this.simResult.updateTimeSpentAlive(target.hrid, false, this.simulationTime);
                }
            }

            // Could die from reflect damage
            if (
                source.combatDetails.currentHitpoints === 0 &&
                (attackResult.thornDamageDone !== 0 || attackResult.retaliationDamageDone !== 0)
            ) {
                this.eventQueue.clearEventsForUnit(source);
                this.simResult.addDeath(source);
                if (!source.isPlayer) {
                    this.simResult.updateTimeSpentAlive(source.hrid, false, this.simulationTime);
                }
                break;
            }

            if (mayhem && !attackResult.didHit) {
                continue;
            }

            if (!attackResult.didHit || parryTarget || source.combatDetails.combatStats.pierce <= Math.random()) {
                break;
            }
        }

        if (!this.checkEncounterEnd()) {
            this.addNextAttackEvent(event.source);
        }
    }

    checkEncounterEnd() {
        // Labyrinth timeout check
        if (this.labyrinth && this.enemies && this.labyrinth.checkTimeout(this.simulationTime)) {
            // Timeout = loss. Clear everything and immediately restart.
            this.enemies = null;
            this.eventQueue.clear();
            const combatStartEvent = new CombatStartEvent(this.simulationTime);
            this.eventQueue.addEvent(combatStartEvent);
            return true;
        }

        if (this.enemies) {
            const deadEnemies = this.enemies.filter(
                (enemy) => enemy.combatDetails.currentHitpoints <= 0 && enemy.experienceRate === 0
            );
            if (deadEnemies.length > 0) {
                deadEnemies.forEach((enemy) => {
                    let aliveDuration = this.simulationTime - this.enrageBeginTime;
                    if (aliveDuration > enemy.enrageTime) {
                        aliveDuration = enemy.enrageTime;
                    }
                    enemy.experienceRate = 1.0 + aliveDuration / enemy.enrageTime;
                });
            }
        }

        let encounterEnded = false;

        if (this.enemies && !this.enemies.some((enemy) => enemy.combatDetails.currentHitpoints > 0)) {
            this.eventQueue.clearEventsOfType(AutoAttackEvent.type);

            if (this.labyrinth) {
                // Labyrinth win: immediate restart (no respawn delay)
                this.enemies = null;
                this.simResult.addEncounterEnd();
                this.eventQueue.clear();
                const combatStartEvent = new CombatStartEvent(this.simulationTime);
                this.eventQueue.addEvent(combatStartEvent);
                return true;
            }

            const enemyRespawnEvent = new EnemyRespawnEvent(this.simulationTime + ENEMY_RESPAWN_INTERVAL);
            this.eventQueue.addEvent(enemyRespawnEvent);

            // calc exp before clear
            if (this.enemies.some((enemy) => enemy.experienceRate <= 0)) {
                console.warn('[CombatSimulator] Some enemies have no experience rate');
            }

            const totalExp = this.enemies
                .map((enemy) => enemy.experience * enemy.experienceRate)
                .reduce((a, b) => a + b, 0);
            this.players.forEach((player) => {
                this.simResult.addExperienceGain(player, totalExp / this.players.length);
            });

            this.enemies = null;

            if (this.zone.isDungeon) {
                this.simResult.updateTimeSpentAlive(
                    '#' + (this.zone.encountersKilled - 1).toString(),
                    false,
                    this.simulationTime
                );
            }
            this.simResult.addEncounterEnd();

            encounterEnded = true;
        }

        this.players.forEach((player) => {
            if (
                player.combatDetails.currentHitpoints <= 0 &&
                !this.eventQueue.containsEventOfTypeAndHrid(PlayerRespawnEvent.type, player.hrid)
            ) {
                if (!this.zone.isDungeon && !this.labyrinth) {
                    const playerRespawnEvent = new PlayerRespawnEvent(
                        this.simulationTime + PLAYER_RESPAWN_INTERVAL,
                        player.hrid
                    );
                    this.eventQueue.addEvent(playerRespawnEvent);
                }
                this.simResult.addRanOutOfManaCount(player, false, this.simulationTime);
            }
        });

        if (!this.players.some((player) => player.combatDetails.currentHitpoints > 0)) {
            if (this.labyrinth) {
                // Labyrinth death = loss. Immediate restart.
                this.enemies = null;
                this.eventQueue.clear();
                const combatStartEvent = new CombatStartEvent(this.simulationTime);
                this.eventQueue.addEvent(combatStartEvent);
                return true;
            } else if (this.zone.isDungeon) {
                this.saveWipeLogsToSimResult(this.zone.encountersKilled - 1);
                this.wipeLogs.index = 0;
                this.wipeLogs.count = 0;

                // Clear combat events but preserve buff expiration and cooldown events
                this.eventQueue.clearEventsOfType(AutoAttackEvent.type);
                this.eventQueue.clearEventsOfType(AbilityCastEndEvent.type);
                this.eventQueue.clearEventsOfType(DamageOverTimeEvent.type);
                this.eventQueue.clearEventsOfType(ConsumableTickEvent.type);
                this.eventQueue.clearEventsOfType(RegenTickEvent.type);
                this.eventQueue.clearEventsOfType(EnrageTickEvent.type);
                this.eventQueue.clearEventsOfType(StunExpirationEvent.type);
                this.eventQueue.clearEventsOfType(BlindExpirationEvent.type);
                this.eventQueue.clearEventsOfType(SilenceExpirationEvent.type);
                this.eventQueue.clearEventsOfType(AwaitCooldownEvent.type);
                this.enemies = null;

                const combatStartEvent = new CombatStartEvent(this.simulationTime + RESTART_INTERVAL);
                this.eventQueue.addEvent(combatStartEvent);
            } else {
                this.eventQueue.clearEventsOfType(AutoAttackEvent.type);
                this.eventQueue.clearEventsOfType(AbilityCastEndEvent.type);
            }
            encounterEnded = true;
            this.allPlayersDead = true;
        }

        return encounterEnded;
    }

    addNextAttackEvent(source) {
        // Check both event types via indexed lookups instead of O(n) getMatching
        if (
            this.eventQueue.getByTypeAndSource(AbilityCastEndEvent.type, source) ||
            this.eventQueue.getByTypeAndSource(AutoAttackEvent.type, source)
        ) {
            return;
        }

        source.isCharging = false;

        let target;
        let friendlies;
        let enemies;
        if (source.isPlayer) {
            target = CombatUtilities.getTarget(this.enemies);
            friendlies = this.players;
            enemies = this.enemies;
        } else {
            target = CombatUtilities.getTarget(this.players);
            friendlies = this.enemies;
            enemies = this.players;
        }

        // Use the first ability whose triggers are met; running out of mana for it means auto-attacking
        for (const ability of source.abilities) {
            if (!ability || !ability.shouldTrigger(this.simulationTime, source, target, friendlies, enemies)) {
                continue;
            }
            if (!this.canUseAbility(source, ability, true)) {
                break;
            }

            const castDuration = ability.castDuration / (1 + source.combatDetails.combatStats.castSpeed);
            this.eventQueue.addEvent(new AbilityCastEndEvent(this.simulationTime + castDuration, source, ability));
            source.isCharging = ability.isCharged;
            source.isOutOfMana = false;
            return;
        }

        if (!enemies) {
            return;
        }

        if (!source.isBlinded) {
            const autoAttackEvent = new AutoAttackEvent(
                this.simulationTime + source.combatDetails.combatStats.attackInterval,
                source
            );
            this.eventQueue.addEvent(autoAttackEvent);
        } else {
            source.isOutOfMana = true;
        }
    }

    processConsumableTickEvent(event) {
        if (event.consumable.hitpointRestore > 0) {
            const tickValue = CombatUtilities.calculateTickValue(
                event.consumable.hitpointRestore,
                event.totalTicks,
                event.currentTick
            );
            const hitpointsAdded = event.source.addHitpoints(tickValue);
            this.simResult.addHitpointsGained(event.source, event.consumable.hrid, hitpointsAdded);
        }

        if (event.consumable.manapointRestore > 0) {
            const tickValue = CombatUtilities.calculateTickValue(
                event.consumable.manapointRestore,
                event.totalTicks,
                event.currentTick
            );
            const manapointsAdded = event.source.addManapoints(tickValue);
            this.simResult.addManapointsGained(event.source, event.consumable.hrid, manapointsAdded);

            // when oom check ability trigger
            if (event.source.isOutOfMana) {
                const awaitCooldownEvent = new AwaitCooldownEvent(this.simulationTime, event.source);
                this.eventQueue.addEvent(awaitCooldownEvent);
            }
        }

        if (event.currentTick < event.totalTicks) {
            const consumableTickEvent = new ConsumableTickEvent(
                this.simulationTime + HOT_TICK_INTERVAL,
                event.source,
                event.consumable,
                event.totalTicks,
                event.currentTick + 1
            );
            this.eventQueue.addEvent(consumableTickEvent);
        }
    }

    processDamageOverTimeTickEvent(event) {
        const tickDamage = CombatUtilities.calculateTickValue(event.damage, event.totalTicks, event.currentTick);
        const damage = Math.min(tickDamage, event.target.combatDetails.currentHitpoints);

        event.target.combatDetails.currentHitpoints -= damage;
        this.simResult.addAttack(event.sourceRef, event.target, 'damageOverTime', damage);

        // Wipe logs are only ever reported for dungeons
        if (this.zone.isDungeon) {
            const log = this.buildCombatLog('', 'damageOverTime', event.target, damage);
            this.addToWipeLogs(log);
        }

        if (event.currentTick < event.totalTicks) {
            const damageOverTimeTickEvent = new DamageOverTimeEvent(
                this.simulationTime + DOT_TICK_INTERVAL,
                event.sourceRef,
                event.target,
                event.damage,
                event.totalTicks,
                event.currentTick + 1,
                event.combatStyleHrid
            );
            this.eventQueue.addEvent(damageOverTimeTickEvent);
        }

        if (event.target.combatDetails.currentHitpoints === 0) {
            this.eventQueue.clearEventsForUnit(event.target);
            this.simResult.addDeath(event.target);
            if (!event.target.isPlayer) {
                this.simResult.updateTimeSpentAlive(event.target.hrid, false, this.simulationTime);
            }
        }

        this.checkEncounterEnd();
    }

    processRegenTickEvent(_event) {
        const units = [...this.players];
        // Enemy regen is always 0 in game data — skip enemies

        for (const unit of units) {
            if (unit.combatDetails.currentHitpoints <= 0) {
                continue;
            }

            const hitpointRegen = Math.floor(
                unit.combatDetails.maxHitpoints * unit.combatDetails.combatStats.hpRegenPer10
            );
            const hitpointsAdded = unit.addHitpoints(hitpointRegen);
            this.simResult.addHitpointsGained(unit, 'regen', hitpointsAdded);

            const manapointRegen = Math.floor(
                unit.combatDetails.maxManapoints * unit.combatDetails.combatStats.mpRegenPer10
            );
            const manapointsAdded = unit.addManapoints(manapointRegen);
            this.simResult.addManapointsGained(unit, 'regen', manapointsAdded);

            // when oom check ability trigger
            if (unit.isOutOfMana) {
                const awaitCooldownEvent = new AwaitCooldownEvent(this.simulationTime, unit);
                this.eventQueue.addEvent(awaitCooldownEvent);
            }
        }

        const regenTickEvent = new RegenTickEvent(this.simulationTime + REGEN_TICK_INTERVAL);
        this.eventQueue.addEvent(regenTickEvent);
    }

    processCheckBuffExpirationEvent(event) {
        event.source.removeExpiredBuffs(this.simulationTime);
    }

    processStunExpirationEvent(event) {
        event.source.isStunned = false;
        this.addNextAttackEvent(event.source);
    }

    processBlindExpirationEvent(event) {
        event.source.isBlinded = false;
        this.addNextAttackEvent(event.source);
    }

    processSilenceExpirationEvent(event) {
        event.source.isSilenced = false;
    }

    processCurseExpirationEvent(event) {
        event.source.removeExpiredBuffs(this.simulationTime);
    }

    processWeakenExpirationEvent(event) {
        event.source.removeExpiredBuffs(this.simulationTime);
    }

    processFuryExpirationEvent(event) {
        event.source.furyAmount = 0;
        event.source.furyExpireTime = 0;
        event.source.updateFuryBuffs(0, 0, 0, 0);
    }

    _processFuryUpdate(source, didHit) {
        const FURY_EXPIRE_TIME = 15000000000;
        const MAX_FURY_STACK = 5;

        const oldAmount = source.furyAmount;
        const newAmount = didHit ? Math.min(oldAmount + 1, MAX_FURY_STACK) : Math.floor(oldAmount / 2);

        source.furyAmount = newAmount;

        // Always reschedule expiration (resets the 15s timer)
        this.eventQueue.clearByTypeAndSource(FuryExpirationEvent.type, source);
        if (newAmount > 0) {
            source.furyExpireTime = this.simulationTime + FURY_EXPIRE_TIME;
            this.eventQueue.addEvent(new FuryExpirationEvent(source.furyExpireTime, newAmount, source));
        }

        // Only recalculate combat stats if stacks actually changed
        if (newAmount !== oldAmount) {
            source.updateFuryBuffs(
                newAmount,
                source.combatDetails.combatStats.fury,
                this.simulationTime,
                FURY_EXPIRE_TIME
            );
        }
    }

    processEnrageTickEvent(event) {
        if (!this.enemies) return;
        const maxEnrageStack = 10;
        this.enemies
            .filter((enemy) => enemy.combatDetails.currentHitpoints > 0)
            .forEach((enemy) => {
                const nowStack = Math.min(maxEnrageStack, Math.floor(event.encounterTime / enemy.enrageTime));

                if (nowStack <= 0) {
                    return;
                }

                const enrageDamageBuff = this._getPooledBuff(enemy, 'enrageDamage');
                enrageDamageBuff.uniqueHrid = '/buff_uniques/enrage_damage';
                enrageDamageBuff.typeHrid = '/buff_types/damage';
                enrageDamageBuff.ratioBoost = nowStack * 0.1;
                enrageDamageBuff.ratioBoostLevelBonus = 0;
                enrageDamageBuff.flatBoost = 0;
                enrageDamageBuff.flatBoostLevelBonus = 0;
                enrageDamageBuff.startTime = '0001-01-01T00:00:00Z';
                enrageDamageBuff.duration = ENRAGE_TICK_INTERVAL;

                const enrageAccuracyBuff = this._getPooledBuff(enemy, 'enrageAccuracy');
                enrageAccuracyBuff.uniqueHrid = '/buff_uniques/enrage_accuracy';
                enrageAccuracyBuff.typeHrid = '/buff_types/accuracy';
                enrageAccuracyBuff.ratioBoost = nowStack * 0.1;
                enrageAccuracyBuff.ratioBoostLevelBonus = 0;
                enrageAccuracyBuff.flatBoost = 0;
                enrageAccuracyBuff.flatBoostLevelBonus = 0;
                enrageAccuracyBuff.startTime = '0001-01-01T00:00:00Z';
                enrageAccuracyBuff.duration = ENRAGE_TICK_INTERVAL;

                enemy.addBuff(enrageDamageBuff);
                enemy.addBuff(enrageAccuracyBuff);

                this.simResult.maxEnrageStack = Math.max(this.simResult.maxEnrageStack, nowStack);
            });

        const enrageTickEvent = new EnrageTickEvent(
            this.simulationTime + ENRAGE_TICK_INTERVAL,
            event.encounterTime + ENRAGE_TICK_INTERVAL
        );
        this.eventQueue.addEvent(enrageTickEvent);
    }

    /**
     * Use food and drinks whose triggers are met. Only players carry consumables.
     */
    checkTriggers() {
        let triggeredSomething;

        do {
            triggeredSomething = false;

            for (const player of this.players) {
                if (player.combatDetails.currentHitpoints > 0) {
                    if (this.checkTriggersForUnit(player, this.players, this.enemies)) {
                        triggeredSomething = true;
                    }
                }
            }
        } while (triggeredSomething);
    }

    checkTriggersForUnit(unit, friendlies, enemies) {
        if (unit.combatDetails.currentHitpoints <= 0) {
            throw new Error('Checking triggers for a dead unit');
        }

        let triggeredSomething = false;
        const target = CombatUtilities.getTarget(enemies);

        for (const food of unit.food) {
            if (food && food.shouldTrigger(this.simulationTime, unit, target, friendlies, enemies)) {
                const result = this.tryUseConsumable(unit, food);
                if (result) {
                    triggeredSomething = true;
                }
            }
        }

        for (const drink of unit.drinks) {
            if (drink && drink.shouldTrigger(this.simulationTime, unit, target, friendlies, enemies)) {
                const result = this.tryUseConsumable(unit, drink);
                if (result) {
                    triggeredSomething = true;
                }
            }
        }

        return triggeredSomething;
    }

    tryUseConsumable(source, consumable) {
        if (source.combatDetails.currentHitpoints <= 0) {
            return false;
        }

        consumable.lastUsed = this.simulationTime;
        let consumeCooldown = consumable.cooldownDuration;
        if (source.combatDetails.combatStats.drinkConcentration > 0 && consumable.isDrink) {
            consumeCooldown = consumeCooldown / (1 + source.combatDetails.combatStats.drinkConcentration);
        } else if (source.combatDetails.combatStats.foodHaste > 0 && consumable.isFood) {
            consumeCooldown = consumeCooldown / (1 + source.combatDetails.combatStats.foodHaste);
        }
        const cooldownReadyEvent = new CooldownReadyEvent(this.simulationTime + consumeCooldown);
        this.eventQueue.addEvent(cooldownReadyEvent);

        this.simResult.addConsumableUse(source, consumable);

        if (consumable.recoveryDuration === 0) {
            if (consumable.hitpointRestore > 0) {
                const hitpointsAdded = source.addHitpoints(consumable.hitpointRestore);
                this.simResult.addHitpointsGained(source, consumable.hrid, hitpointsAdded);
            }

            if (consumable.manapointRestore > 0) {
                const manapointsAdded = source.addManapoints(consumable.manapointRestore);
                this.simResult.addManapointsGained(source, consumable.hrid, manapointsAdded);

                // when oom check ability trigger
                if (source.isOutOfMana) {
                    const awaitCooldownEvent = new AwaitCooldownEvent(this.simulationTime, source);
                    this.eventQueue.addEvent(awaitCooldownEvent);
                }
            }
        } else {
            const consumableTickEvent = new ConsumableTickEvent(
                this.simulationTime + HOT_TICK_INTERVAL,
                source,
                consumable,
                consumable.recoveryDuration / HOT_TICK_INTERVAL,
                1
            );
            this.eventQueue.addEvent(consumableTickEvent);
        }

        const appliedBuffs = [];
        for (const buff of consumable.buffs) {
            const currentBuff = { ...buff };
            if (source.combatDetails.combatStats.drinkConcentration > 0 && consumable.isDrink) {
                currentBuff.ratioBoost *= 1 + source.combatDetails.combatStats.drinkConcentration;
                currentBuff.flatBoost *= 1 + source.combatDetails.combatStats.drinkConcentration;
                currentBuff.duration = currentBuff.duration / (1 + source.combatDetails.combatStats.drinkConcentration);
            }
            appliedBuffs.push(currentBuff);
            const checkBuffExpirationEvent = new CheckBuffExpirationEvent(
                this.simulationTime + currentBuff.duration,
                source
            );
            this.eventQueue.addEvent(checkBuffExpirationEvent);
        }
        if (appliedBuffs.length > 0) {
            source.addBuffs(appliedBuffs, this.simulationTime);
        }

        return true;
    }

    canUseAbility(source, ability, oomCheck) {
        if (source.combatDetails.currentHitpoints <= 0) {
            return false;
        }

        if (this.infiniteMana && source.isPlayer) {
            return true;
        }

        if (source.combatDetails.currentManapoints < ability.manaCost) {
            if (source.isPlayer && oomCheck) {
                this.simResult.addRanOutOfManaCount(source, true, this.simulationTime);
            }
            return false;
        }
        if (source.isPlayer && oomCheck) {
            this.simResult.addRanOutOfManaCount(source, false, this.simulationTime);
        }
        return true;
    }

    tryUseAbility(source, ability) {
        source.isCharging = false;
        this._castDamageDealt = 0;

        if (!this.canUseAbility(source, ability, true)) {
            return false;
        }

        if (source.isPlayer) {
            if (source.abilityManaCosts.has(ability.hrid)) {
                source.abilityManaCosts.set(ability.hrid, source.abilityManaCosts.get(ability.hrid) + ability.manaCost);
            } else {
                source.abilityManaCosts.set(ability.hrid, ability.manaCost);
            }
        }

        if (!this.infiniteMana || !source.isPlayer) {
            source.combatDetails.currentManapoints -= ability.manaCost;
        }

        ability.lastUsed = this.simulationTime;

        const haste = source.combatDetails.combatStats.abilityHaste;
        let _cooldownDuration = ability.cooldownDuration;
        if (haste > 0) {
            _cooldownDuration = (_cooldownDuration * 100) / (100 + haste);
        }

        const todoAbilities = [ability];

        if (source.combatDetails.combatStats.blaze > 0 && Math.random() < source.combatDetails.combatStats.blaze) {
            todoAbilities.push(new Ability('blaze'));
        }

        if (source.combatDetails.combatStats.bloom > 0 && Math.random() < source.combatDetails.combatStats.bloom) {
            todoAbilities.push(new Ability('bloom'));
        }

        for (const todoAbility of todoAbilities) {
            for (const abilityEffect of todoAbility.abilityEffects) {
                switch (abilityEffect.effectType) {
                    case '/ability_effect_types/buff':
                        this.processAbilityBuffEffect(source, todoAbility, abilityEffect);
                        break;
                    case '/ability_effect_types/damage':
                        this.processAbilityDamageEffect(source, todoAbility, abilityEffect);
                        break;
                    case '/ability_effect_types/heal':
                        this.processAbilityHealEffect(source, todoAbility, abilityEffect);
                        break;
                    case '/ability_effect_types/spend_hp':
                        this.processAbilitySpendHpEffect(source, todoAbility, abilityEffect);
                        break;
                    case '/ability_effect_types/revive':
                        this.processAbilityReviveEffect(source, todoAbility, abilityEffect);
                        break;
                    case '/ability_effect_types/promote':
                        this.eventQueue.clearEventsForUnit(source);
                        source = this.processAbilityPromoteEffect(source, todoAbility, abilityEffect);
                        this.addNextAttackEvent(source);
                        break;
                    default:
                        throw new Error(
                            'Unsupported effect type for ability: ' +
                                todoAbility.hrid +
                                ' effectType: ' +
                                abilityEffect.effectType
                        );
                }
            }
        }

        if (source.combatDetails.combatStats.echo > 0 && Math.random() < source.combatDetails.combatStats.echo) {
            this._processEcho(source, ability);
        }

        if (source.combatDetails.combatStats.ripple > 0 && Math.random() < source.combatDetails.combatStats.ripple) {
            const manapointsAdded = source.addManapoints(10);
            this.simResult.addManapointsGained(source, 'ripple', manapointsAdded);
            for (const ab of source.abilities) {
                if (ab && ab.lastUsed) {
                    const remainingCooldown = ab.lastUsed + ab.cooldownDuration - this.simulationTime;
                    if (remainingCooldown > 0) {
                        ab.lastUsed = Math.max(ab.lastUsed - ONE_SECOND * 2, this.simulationTime - ab.cooldownDuration);
                    }
                }
            }
        }

        this.addNextAttackEvent(source);

        // Could die from reflect damage
        if (source.combatDetails.currentHitpoints === 0) {
            this.eventQueue.clearEventsForUnit(source);
            this.simResult.addDeath(source);
            if (!source.isPlayer) {
                this.simResult.updateTimeSpentAlive(source.hrid, false, this.simulationTime);
            }
        }

        this.checkEncounterEnd();

        return true;
    }

    processAbilityBuffEffect(source, ability, abilityEffect) {
        if (abilityEffect.targetType === 'allAllies') {
            const targets = source.isPlayer ? this.players : this.enemies;
            const aliveTargets = this._filterAliveInto(this._scratchAliveA, targets);
            for (const target of aliveTargets) {
                for (const buff of abilityEffect.buffs) {
                    if (ability.isSpecialAbility && buff.multiplierForSkillHrid && buff.multiplierPerSkillLevel > 0) {
                        const multiplier =
                            1.0 +
                            source.combatDetails[buff.multiplierForSkillHrid.split('/')[2] + 'Level'] *
                                buff.multiplierPerSkillLevel;
                        const currentBuff = { ...buff };
                        currentBuff.flatBoost *= multiplier;
                        currentBuff.ratioBoost *= multiplier;
                        target.addBuff(currentBuff, this.simulationTime);
                    } else {
                        target.addBuff(buff, this.simulationTime);
                    }
                    const checkBuffExpirationEvent = new CheckBuffExpirationEvent(
                        this.simulationTime + buff.duration,
                        target
                    );
                    this.eventQueue.addEvent(checkBuffExpirationEvent);
                }
            }
            return;
        }

        if (abilityEffect.targetType !== 'self') {
            throw new Error('Unsupported target type for buff ability effect: ' + ability.hrid);
        }

        const appliedBuffs = [];
        for (const abilityBuff of abilityEffect.buffs) {
            let buff = abilityBuff;
            if (buff.isPerDamageDealt) {
                if (this._castDamageDealt <= 0) continue;
                buff = { ...buff, flatBoost: buff.flatBoost * this._castDamageDealt };
            }
            appliedBuffs.push(buff);
            const checkBuffExpirationEvent = new CheckBuffExpirationEvent(this.simulationTime + buff.duration, source);
            this.eventQueue.addEvent(checkBuffExpirationEvent);
        }
        if (appliedBuffs.length > 0) {
            source.addBuffs(appliedBuffs, this.simulationTime);
        }
    }

    processAbilityDamageEffect(source, ability, abilityEffect) {
        let targets;
        switch (abilityEffect.targetType) {
            case 'enemy':
            case 'allEnemies':
                targets = source.isPlayer ? this.enemies : this.players;
                break;
            default:
                throw new Error('Unsupported target type for damage ability effect: ' + ability.hrid);
        }

        if (!targets) {
            return;
        }

        const avoidTarget = [];

        let isSkipParry = false;

        const initialAliveTargets = this._filterAliveInto(this._scratchAliveB, targets);
        for (let target of initialAliveTargets) {
            let parryTarget;
            if (!isSkipParry) {
                parryTarget = this.checkParry(targets);
                isSkipParry = true; // parry check only once on first target
            }

            if (parryTarget) {
                const tempTarget = source;
                const tempSource = parryTarget;

                this._processParryHeal(parryTarget);
                const attackResult = CombatUtilities.processAttack(tempSource, tempTarget, null, true);
                this._processOnAttacked(tempSource, tempTarget);

                this.simResult.addAttack(
                    tempSource,
                    tempTarget,
                    'parry',
                    attackResult.didHit ? attackResult.damageDone : 'miss'
                );

                if (attackResult.lifeStealHeal > 0) {
                    this.simResult.addHitpointsGained(tempSource, 'lifesteal', attackResult.lifeStealHeal);
                }

                if (attackResult.manaLeechMana > 0) {
                    this.simResult.addManapointsGained(tempSource, 'manaLeech', attackResult.manaLeechMana);
                }

                if (attackResult.thornDamageDone > 0) {
                    this.simResult.addAttack(
                        tempTarget,
                        tempSource,
                        attackResult.thornType,
                        attackResult.thornDamageDone
                    );
                }
                if (tempTarget.combatDetails.combatStats.retaliation > 0) {
                    this.simResult.addAttack(
                        tempTarget,
                        tempSource,
                        'retaliation',
                        attackResult.retaliationDamageDone > 0 ? attackResult.retaliationDamageDone : 'miss'
                    );
                }

                if (tempTarget.combatDetails.currentHitpoints === 0) {
                    this.eventQueue.clearEventsForUnit(tempTarget);
                    this.simResult.addDeath(tempTarget);
                    if (!tempTarget.isPlayer) {
                        this.simResult.updateTimeSpentAlive(tempTarget.hrid, false, this.simulationTime);
                    }
                }

                // Could die from reflect damage
                if (
                    tempSource.combatDetails.currentHitpoints === 0 &&
                    (attackResult.thornDamageDone !== 0 || attackResult.retaliationDamageDone !== 0)
                ) {
                    this.eventQueue.clearEventsForUnit(tempSource);
                    this.simResult.addDeath(tempSource);
                    if (!tempSource.isPlayer) {
                        this.simResult.updateTimeSpentAlive(tempSource.hrid, false, this.simulationTime);
                    }
                }
            } else {
                // Kept apart from `targets`: each pass of the loop refills it from the full list
                const remainingTargets = this._scratchAliveC;
                remainingTargets.length = 0;
                for (let i = 0; i < targets.length; i++) {
                    const unit = targets[i];
                    if (unit && !avoidTarget.includes(unit.hrid) && unit.combatDetails.currentHitpoints > 0) {
                        remainingTargets.push(unit);
                    }
                }
                if (!source.isPlayer && remainingTargets.length > 0 && abilityEffect.targetType === 'enemy') {
                    target = this._pickThreatTarget(remainingTargets);
                    avoidTarget.push(target.hrid);
                }
                if (remainingTargets.length <= 0) {
                    break;
                }

                const attackResult = CombatUtilities.processAttack(source, target, abilityEffect);
                this._castDamageDealt += attackResult.damageDone;
                this._processOnAttacked(source, target);

                if (this.zone.isDungeon && target.isPlayer && attackResult.didHit && attackResult.damageDone > 0) {
                    const log = this.generateCombatLog(source, ability.hrid, target, attackResult);
                    this.addToWipeLogs(log);
                }

                if (attackResult.hpDrain > 0) {
                    this.simResult.addHitpointsGained(source, ability.hrid, attackResult.hpDrain);
                }

                if (attackResult.didHit && abilityEffect.buffs) {
                    target.addBuffs(abilityEffect.buffs, this.simulationTime);
                    for (const buff of abilityEffect.buffs) {
                        const checkBuffExpirationEvent = new CheckBuffExpirationEvent(
                            this.simulationTime + buff.duration,
                            target
                        );
                        this.eventQueue.addEvent(checkBuffExpirationEvent);
                    }
                }

                if (abilityEffect.damageOverTimeRatio > 0 && attackResult.damageDone > 0) {
                    const damageOverTimeEvent = new DamageOverTimeEvent(
                        this.simulationTime + DOT_TICK_INTERVAL,
                        source,
                        target,
                        attackResult.damageDone * abilityEffect.damageOverTimeRatio,
                        abilityEffect.damageOverTimeDuration / DOT_TICK_INTERVAL,
                        1,
                        abilityEffect.combatStyleHrid
                    );
                    this.eventQueue.addEvent(damageOverTimeEvent);
                }

                if (
                    attackResult.didHit &&
                    abilityEffect.stunChance > 0 &&
                    Math.random() < (abilityEffect.stunChance * 100) / (100 + target.combatDetails.combatStats.tenacity)
                ) {
                    target.isStunned = true;
                    target.isCharging = false;
                    target.stunExpireTime = this.simulationTime + abilityEffect.stunDuration;
                    // Clear all 3 event types via indexed lookups instead of O(n) clearMatching
                    this.eventQueue.clearByTypeAndSource(AutoAttackEvent.type, target);
                    this.eventQueue.clearByTypeAndSource(AbilityCastEndEvent.type, target);
                    this.eventQueue.clearByTypeAndSource(StunExpirationEvent.type, target);
                    const stunExpirationEvent = new StunExpirationEvent(target.stunExpireTime, target);
                    this.eventQueue.addEvent(stunExpirationEvent);
                }

                if (
                    attackResult.didHit &&
                    abilityEffect.blindChance > 0 &&
                    Math.random() <
                        (abilityEffect.blindChance * 100) / (100 + target.combatDetails.combatStats.tenacity)
                ) {
                    target.isBlinded = true;
                    target.blindExpireTime = this.simulationTime + abilityEffect.blindDuration;
                    this.eventQueue.clearByTypeAndSource(BlindExpirationEvent.type, target);
                    if (this.eventQueue.clearByTypeAndSource(AutoAttackEvent.type, target)) {
                        this.addNextAttackEvent(target);
                    }
                    const blindExpirationEvent = new BlindExpirationEvent(target.blindExpireTime, target);
                    this.eventQueue.addEvent(blindExpirationEvent);
                }

                if (
                    attackResult.didHit &&
                    abilityEffect.silenceChance > 0 &&
                    Math.random() <
                        (abilityEffect.silenceChance * 100) / (100 + target.combatDetails.combatStats.tenacity)
                ) {
                    target.isSilenced = true;
                    target.isCharging = false;
                    target.silenceExpireTime = this.simulationTime + abilityEffect.silenceDuration;
                    this.eventQueue.clearByTypeAndSource(SilenceExpirationEvent.type, target);
                    if (this.eventQueue.clearByTypeAndSource(AbilityCastEndEvent.type, target)) {
                        this.addNextAttackEvent(target);
                    }
                    const silenceExpirationEvent = new SilenceExpirationEvent(target.silenceExpireTime, target);
                    this.eventQueue.addEvent(silenceExpirationEvent);
                }

                if (attackResult.didHit && source.combatDetails.combatStats.curse > 0) {
                    const curseExpireTime = 15000000000;
                    const currentCurseEvent = this.eventQueue.getByTypeAndSource(CurseExpirationEvent.type, target);
                    let currentCurseAmount = 0;
                    if (currentCurseEvent) currentCurseAmount = currentCurseEvent.curseAmount;
                    this.eventQueue.clearByTypeAndSource(CurseExpirationEvent.type, target);

                    const curseExpirationEvent = new CurseExpirationEvent(
                        this.simulationTime + curseExpireTime,
                        currentCurseAmount,
                        target
                    );
                    const curseBuff = {
                        uniqueHrid: '/buff_uniques/curse',
                        typeHrid: '/buff_types/damage_taken',
                        ratioBoost: 0,
                        ratioBoostLevelBonus: 0,
                        flatBoost: source.combatDetails.combatStats.curse * curseExpirationEvent.curseAmount,
                        flatBoostLevelBonus: 0,
                        startTime: '0001-01-01T00:00:00Z',
                        duration: curseExpireTime,
                    };
                    target.addBuff(curseBuff);
                    this.eventQueue.addEvent(curseExpirationEvent);
                }

                if (target.combatDetails.combatStats.weaken > 0) {
                    const weakenExpireTime = 15000000000;
                    source.weakenExpireTime = this.simulationTime + weakenExpireTime;
                    const currentWeakenEvent = this.eventQueue.getByTypeAndSource(WeakenExpirationEvent.type, source);
                    let weakenAmount = 0;
                    if (currentWeakenEvent) weakenAmount = currentWeakenEvent.weakenAmount;
                    this.eventQueue.clearByTypeAndSource(WeakenExpirationEvent.type, source);
                    const weakenExpirationEvent = new WeakenExpirationEvent(
                        this.simulationTime + weakenExpireTime,
                        weakenAmount,
                        source
                    );
                    const weakenBuff = {
                        uniqueHrid: '/buff_uniques/weaken',
                        typeHrid: '/buff_types/damage',
                        ratioBoost: -1 * target.combatDetails.combatStats.weaken * weakenExpirationEvent.weakenAmount,
                        ratioBoostLevelBonus: 0,
                        flatBoost: 0,
                        flatBoostLevelBonus: 0,
                        startTime: '0001-01-01T00:00:00Z',
                        duration: weakenExpireTime,
                    };
                    source.addBuff(weakenBuff);
                    this.eventQueue.addEvent(weakenExpirationEvent);
                }

                if (source.combatDetails.combatStats.fury > 0) {
                    this._processFuryUpdate(source, attackResult.didHit);
                }

                this.simResult.addAttack(
                    source,
                    target,
                    ability.hrid,
                    attackResult.didHit ? attackResult.damageDone : 'miss'
                );

                if (attackResult.thornDamageDone > 0) {
                    this.simResult.addAttack(target, source, attackResult.thornType, attackResult.thornDamageDone);
                }
                if (this.zone.isDungeon && attackResult.thornDamageDone > 0 && source.isPlayer) {
                    const log = this.buildCombatLog(
                        target,
                        attackResult.thornType,
                        source,
                        attackResult.thornDamageDone
                    );
                    this.addToWipeLogs(log);
                }

                if (target.combatDetails.combatStats.retaliation > 0) {
                    this.simResult.addAttack(
                        target,
                        source,
                        'retaliation',
                        attackResult.retaliationDamageDone > 0 ? attackResult.retaliationDamageDone : 'miss'
                    );
                }
                if (this.zone.isDungeon && attackResult.retaliationDamageDone > 0 && source.isPlayer) {
                    const log = this.buildCombatLog(target, 'retaliation', source, attackResult.retaliationDamageDone);
                    this.addToWipeLogs(log);
                }

                if (target.combatDetails.currentHitpoints === 0) {
                    this.eventQueue.clearEventsForUnit(target);
                    this.simResult.addDeath(target);
                    if (!target.isPlayer) {
                        this.simResult.updateTimeSpentAlive(target.hrid, false, this.simulationTime);
                    }
                }

                if (attackResult.didHit && abilityEffect.pierceChance > Math.random()) {
                    continue;
                }
            }

            if (parryTarget) {
                break;
            }

            if (abilityEffect.targetType === 'enemy') {
                break;
            }
        }
    }

    processAbilityHealEffect(source, ability, abilityEffect) {
        if (abilityEffect.targetType === 'allAllies') {
            const targets = source.isPlayer ? this.players : this.enemies;
            const aliveTargets = this._filterAliveInto(this._scratchAliveA, targets);
            for (const target of aliveTargets) {
                const amountHealed = CombatUtilities.processHeal(source, abilityEffect, target);
                this.simResult.addHitpointsGained(target, ability.hrid, amountHealed);
            }
            return;
        }

        if (abilityEffect.targetType === 'lowestHpAlly') {
            const targets = source.isPlayer ? this.players : this.enemies;
            const aliveTargets = this._filterAliveInto(this._scratchAliveA, targets);
            let healTarget;
            for (const target of aliveTargets) {
                if (!healTarget) {
                    healTarget = target;
                    continue;
                }
                if (
                    target.combatDetails.currentHitpoints / target.combatDetails.maxHitpoints <
                    healTarget.combatDetails.currentHitpoints / healTarget.combatDetails.maxHitpoints
                ) {
                    healTarget = target;
                }
            }

            if (healTarget) {
                const amountHealed = CombatUtilities.processHeal(source, abilityEffect, healTarget);
                this.simResult.addHitpointsGained(healTarget, ability.hrid, amountHealed);
            }
            return;
        }

        if (abilityEffect.targetType !== 'self') {
            throw new Error('Unsupported target type for heal ability effect: ' + ability.hrid);
        }

        const amountHealed = CombatUtilities.processHeal(source, abilityEffect, source);
        this.simResult.addHitpointsGained(source, ability.hrid, amountHealed);
    }

    processAbilityReviveEffect(source, ability, abilityEffect) {
        if (abilityEffect.targetType !== 'deadAlly') {
            throw new Error('Unsupported target type for revive ability effect: ' + ability.hrid);
        }

        const targets = source.isPlayer ? this.players : this.enemies;
        const reviveTarget = targets.find((unit) => unit && unit.combatDetails.currentHitpoints <= 0);

        if (reviveTarget) {
            this.eventQueue.clearByTypeAndHrid(PlayerRespawnEvent.type, reviveTarget.hrid);

            reviveTarget.removeExpiredBuffs(this.simulationTime);

            const amountHealed = CombatUtilities.processRevive(source, abilityEffect, reviveTarget);
            this.simResult.addHitpointsGained(reviveTarget, ability.hrid, amountHealed);

            this.addNextAttackEvent(reviveTarget);

            if (!source.isPlayer) {
                this.simResult.updateTimeSpentAlive(reviveTarget.hrid, true, this.simulationTime);
            }
        }
    }

    /**
     * Replace a monster with a random promoted one, at full health.
     * @returns {Monster} The promoted monster
     */
    processAbilityPromoteEffect(source, _ability, _abilityEffect) {
        const promotionHrids = ['/monsters/enchanted_rook', '/monsters/enchanted_knight', '/monsters/enchanted_bishop'];
        const randomPromotionIndex = Math.floor(Math.random() * promotionHrids.length);
        const promoted = new Monster(promotionHrids[randomPromotionIndex], source.difficultyTier, source.roomLevel);
        promoted.reset(this.simulationTime);

        this.enemies = this.enemies.map((enemy) => (enemy === source ? promoted : enemy));
        this.simResult.updateTimeSpentAlive(source.hrid, false, this.simulationTime);
        this.simResult.updateTimeSpentAlive(promoted.hrid, true, this.simulationTime);
        return promoted;
    }

    processAbilitySpendHpEffect(source, ability, abilityEffect) {
        if (abilityEffect.targetType !== 'self') {
            throw new Error('Unsupported target type for spend hp ability effect: ' + ability.hrid);
        }

        const hpSpent = CombatUtilities.processSpendHp(source, abilityEffect);
        this.simResult.addHitpointsSpent(source, ability.hrid, hpSpent);
    }
}

export default CombatSimulator;
