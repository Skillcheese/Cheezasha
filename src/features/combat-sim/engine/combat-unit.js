// Buff types that change combat stats. updateCombatDetails() runs on nearly every hit, so it groups
// all buffs by type in one pass into shared scratch buffers instead of searching once per type.
const BUFF_TYPES = [
    'stamina_level',
    'intelligence_level',
    'attack_level',
    'melee_level',
    'defense_level',
    'ranged_level',
    'magic_level',
    'fury_accuracy',
    'fury_damage',
    'accuracy',
    'damage',
    'evasion',
    'dragonbreath_resistance',
    'damage_taken',
    'physical_amplify',
    'water_amplify',
    'nature_amplify',
    'fire_amplify',
    'healing_amplify',
    'attack_speed',
    'armor',
    'water_resistance',
    'nature_resistance',
    'fire_resistance',
    'hp_regen',
    'mp_regen',
    'life_steal',
    'physical_thorns',
    'elemental_thorns',
    'wisdom',
    'critical_rate',
    'critical_damage',
    'cast_speed',
    'combat_drop_rate',
    'rare_find',
    'combat_drop_quantity',
    'threat',
    'retaliation',
    'tenacity',
    'expose',
];

/** Combined boost of one buff type on the unit being updated. */
class BuffGroup {
    ratioBoost = 0;
    flatBoost = 0;
    buffs = [];
    count = 0;
}

// Buff type name -> group, for reading: groups.attack_level
const groups = {};
// Buff type HRID -> the same group, for filling
const groupsByHrid = new Map();
const groupList = [];
for (const type of BUFF_TYPES) {
    const group = new BuffGroup();
    groups[type] = group;
    groupsByHrid.set('/buff_types/' + type, group);
    groupList.push(group);
}

/**
 * Fill the shared groups from a unit's active buffs, in the order they were added.
 * @param {Map<string, Object>} combatBuffs
 */
function groupBuffs(combatBuffs) {
    for (let i = 0; i < groupList.length; i++) {
        const group = groupList[i];
        group.ratioBoost = 0;
        group.flatBoost = 0;
        group.count = 0;
    }
    for (const buff of combatBuffs.values()) {
        const group = groupsByHrid.get(buff.typeHrid);
        if (!group) continue;
        group.ratioBoost += buff.ratioBoost ?? 0;
        group.flatBoost += buff.flatBoost ?? 0;
        group.buffs[group.count++] = buff;
    }
}

function boostLevel(base, group) {
    let level = base;
    for (let i = 0; i < group.count; i++) {
        level += base * group.buffs[i].ratioBoost;
        level += group.buffs[i].flatBoost;
    }
    return level;
}

function boostRating(base, group) {
    let rating = base;
    for (let i = 0; i < group.count; i++) {
        rating += group.buffs[i].flatBoost;
        rating += base * group.buffs[i].ratioBoost;
    }
    return rating;
}

class CombatUnit {
    isPlayer;
    isStunned = false;
    stunExpireTime = null;
    isBlinded = false;
    blindExpireTime = null;
    isSilenced = false;
    silenceExpireTime = null;

    isOutOfMana = false;
    isCharging = false;
    isBoss = false;

    // Damage taken from gear rather than buffs (talismans)
    baseDamageTaken = 0;
    // Excess killing-blow damage waiting to be added to the next hit (Overkill)
    overkillDamage = 0;
    fortifyStacks = 0;
    fortifyExpireTime = 0;

    // Base levels which don't change after initialization
    staminaLevel = 1;
    intelligenceLevel = 1;
    attackLevel = 1;
    meleeLevel = 1;
    defenseLevel = 1;
    rangedLevel = 1;
    magicLevel = 1;

    experience = 0;
    experienceRate = 0;
    enrageTime = 0;

    abilities = [null, null, null, null];
    food = [null, null, null];
    drinks = [null, null, null];
    houseRooms = [];
    dropTable = [];
    rareDropTable = [];
    abilityManaCosts = new Map();

    // Calculated combat stats including temporary buffs
    combatDetails = {
        staminaLevel: 1,
        intelligenceLevel: 1,
        attackLevel: 1,
        meleeLevel: 1,
        defenseLevel: 1,
        rangedLevel: 1,
        magicLevel: 1,
        maxHitpoints: 110,
        currentHitpoints: 110,
        maxManapoints: 110,
        currentManapoints: 110,
        stabAccuracyRating: 11,
        slashAccuracyRating: 11,
        smashAccuracyRating: 11,
        rangedAccuracyRating: 11,
        magicAccuracyRating: 11,
        stabMaxDamage: 11,
        slashMaxDamage: 11,
        smashMaxDamage: 11,
        rangedMaxDamage: 11,
        magicMaxDamage: 11,
        stabEvasionRating: 11,
        slashEvasionRating: 11,
        smashEvasionRating: 11,
        rangedEvasionRating: 11,
        magicEvasionRating: 11,
        dragonbreathAccuracyRating: 11,
        dragonbreathMaxDamage: 11,
        dragonbreathEvasionRating: 11,
        dragonbreathResistance: 0,
        defensiveMaxDamage: 0,
        totalArmor: 0.2,
        totalWaterResistance: 0.4,
        totalNatureResistance: 0.4,
        totalFireResistance: 0.4,
        abilityHaste: 0,
        tenacity: 0,
        totalThreat: 100,
        combatStats: {
            combatStyleHrid: '/combat_styles/smash',
            damageType: '/damage_types/physical',
            attackInterval: 3000000000,
            autoAttackDamage: 0,
            abilityDamage: 0,
            criticalRate: 0,
            criticalDamage: 0,
            stabAccuracy: 0,
            slashAccuracy: 0,
            smashAccuracy: 0,
            rangedAccuracy: 0,
            magicAccuracy: 0,
            stabDamage: 0,
            slashDamage: 0,
            smashDamage: 0,
            rangedDamage: 0,
            magicDamage: 0,
            defensiveDamage: 0,
            taskDamage: 0,
            physicalAmplify: 0,
            waterAmplify: 0,
            natureAmplify: 0,
            fireAmplify: 0,
            healingAmplify: 0,
            physicalThorns: 0,
            elementalThorns: 0,
            maxHitpoints: 0,
            maxManapoints: 0,
            stabEvasion: 0,
            slashEvasion: 0,
            smashEvasion: 0,
            rangedEvasion: 0,
            magicEvasion: 0,
            armor: 0,
            waterResistance: 0,
            natureResistance: 0,
            fireResistance: 0,
            lifeSteal: 0,
            hpRegenPer10: 0.01,
            mpRegenPer10: 0.01,
            combatDropRate: 0,
            combatDropQuantity: 0,
            combatRareFind: 0,
            combatExperience: 0,
            maxHitpointsRatio: 0,
            maxManapointsRatio: 0,
            foodSlots: 1,
            drinkSlots: 1,
            armorPenetration: 0,
            waterPenetration: 0,
            naturePenetration: 0,
            firePenetration: 0,
            manaLeech: 0,
            castSpeed: 0,
            threat: 100,
            parry: 0,
            mayhem: 0,
            pierce: 0,
            curse: 0,
            ripple: 0,
            bloom: 0,
            blaze: 0,
            weaken: 0,
            fury: 0,
            foodHaste: 0,
            drinkConcentration: 0,
            damageTaken: 0,
            attackSpeed: 0,
            armorDamageRatio: 0,
            hpDrainRatio: 0,
            primaryTraining: '',
            focusTraining: '',
            staminaExperience: 0,
            intelligenceExperience: 0,
            attackExperience: 0,
            defenseExperience: 0,
            meleeExperience: 0,
            rangedExperience: 0,
            magicExperience: 0,
            retaliation: 0,
            finisher: 0,
            smite: 0,
            shatter: 0,
            overkill: 0,
            echo: 0,
            fortify: 0,
            consistency: 0,
        },
    };
    // Active buffs by unique HRID, in the order they were first added
    combatBuffs = new Map();
    // First active Expose buff (Provoke), if any
    exposeBuff = null;
    // Set when stats were changed without a recalculation
    statsDirty = true;
    // Unbuffed values of the stats that updateCombatDetails() adjusts in place
    baseStats = null;
    permanentBuffs = {};
    zoneBuffs = {};
    extraBuffs = {};
    furyAmount = 0;
    furyExpireTime = 0;

    constructor() {}

    /**
     * Remember the unbuffed values of every stat that updateCombatDetails() adjusts in place, so
     * later updates only have to restore these instead of recomputing all gear stats.
     */
    saveBaseStats() {
        const stats = this.combatDetails.combatStats;
        this.baseStats = {
            attackInterval: stats.attackInterval,
            physicalAmplify: stats.physicalAmplify,
            waterAmplify: stats.waterAmplify,
            natureAmplify: stats.natureAmplify,
            fireAmplify: stats.fireAmplify,
            healingAmplify: stats.healingAmplify,
            hpRegenPer10: stats.hpRegenPer10,
            mpRegenPer10: stats.mpRegenPer10,
            lifeSteal: stats.lifeSteal,
            physicalThorns: stats.physicalThorns,
            elementalThorns: stats.elementalThorns,
            combatExperience: stats.combatExperience,
            criticalRate: stats.criticalRate,
            criticalDamage: stats.criticalDamage,
            castSpeed: stats.castSpeed,
            combatDropRate: stats.combatDropRate,
            combatRareFind: stats.combatRareFind,
            combatDropQuantity: stats.combatDropQuantity,
            threat: stats.threat,
            retaliation: stats.retaliation,
            tenacity: stats.tenacity,
        };
    }

    restoreBaseStats() {
        const stats = this.combatDetails.combatStats;
        const base = this.baseStats;
        stats.attackInterval = base.attackInterval;
        stats.physicalAmplify = base.physicalAmplify;
        stats.waterAmplify = base.waterAmplify;
        stats.natureAmplify = base.natureAmplify;
        stats.fireAmplify = base.fireAmplify;
        stats.healingAmplify = base.healingAmplify;
        stats.hpRegenPer10 = base.hpRegenPer10;
        stats.mpRegenPer10 = base.mpRegenPer10;
        stats.lifeSteal = base.lifeSteal;
        stats.physicalThorns = base.physicalThorns;
        stats.elementalThorns = base.elementalThorns;
        stats.combatExperience = base.combatExperience;
        stats.criticalRate = base.criticalRate;
        stats.criticalDamage = base.criticalDamage;
        stats.castSpeed = base.castSpeed;
        stats.combatDropRate = base.combatDropRate;
        stats.combatRareFind = base.combatRareFind;
        stats.combatDropQuantity = base.combatDropQuantity;
        stats.threat = base.threat;
        stats.retaliation = base.retaliation;
        stats.tenacity = base.tenacity;
    }

    updateCombatDetails() {
        const details = this.combatDetails;
        const stats = details.combatStats;

        if (this.isPlayer) {
            stats.hpRegenPer10 = 0.01 + stats.hpRegenPer10;
            stats.mpRegenPer10 = 0.01 + stats.mpRegenPer10;
        }

        groupBuffs(this.combatBuffs);
        this.exposeBuff = groups.expose.count > 0 ? groups.expose.buffs[0] : null;
        this.statsDirty = false;

        details.staminaLevel = boostLevel(this.staminaLevel, groups.stamina_level);
        details.intelligenceLevel = boostLevel(this.intelligenceLevel, groups.intelligence_level);
        details.attackLevel = boostLevel(this.attackLevel, groups.attack_level);
        details.meleeLevel = boostLevel(this.meleeLevel, groups.melee_level);
        details.defenseLevel = boostLevel(this.defenseLevel, groups.defense_level);
        details.rangedLevel = boostLevel(this.rangedLevel, groups.ranged_level);
        details.magicLevel = boostLevel(this.magicLevel, groups.magic_level);

        details.maxHitpoints = Math.floor(
            (10 * (10 + details.staminaLevel) + stats.maxHitpoints) * (1 + stats.maxHitpointsRatio)
        );
        details.maxManapoints = Math.floor(
            (10 * (10 + details.intelligenceLevel) + stats.maxManapoints) * (1 + stats.maxManapointsRatio)
        );

        const accuracyBase = 10 + details.attackLevel;
        const accuracyMultiplier = 1 + groups.accuracy.ratioBoost;
        const furyAccuracyMultiplier = 1 + groups.fury_accuracy.ratioBoost;
        const damageMultiplier = 1 + groups.damage.ratioBoost;
        const furyDamageMultiplier = 1 + groups.fury_damage.ratioBoost;
        const evasionBase = 10 + details.defenseLevel;
        const evasion = groups.evasion;

        details.stabAccuracyRating =
            accuracyBase * (1 + stats.stabAccuracy) * accuracyMultiplier * furyAccuracyMultiplier;
        details.slashAccuracyRating =
            accuracyBase * (1 + stats.slashAccuracy) * accuracyMultiplier * furyAccuracyMultiplier;
        details.smashAccuracyRating =
            accuracyBase * (1 + stats.smashAccuracy) * accuracyMultiplier * furyAccuracyMultiplier;
        details.rangedAccuracyRating =
            accuracyBase * (1 + stats.rangedAccuracy) * accuracyMultiplier * furyAccuracyMultiplier;
        details.magicAccuracyRating =
            accuracyBase * (1 + stats.magicAccuracy) * accuracyMultiplier * furyAccuracyMultiplier;

        const meleeBase = 10 + details.meleeLevel;
        details.stabMaxDamage = meleeBase * (1 + stats.stabDamage) * damageMultiplier * furyDamageMultiplier;
        details.slashMaxDamage = meleeBase * (1 + stats.slashDamage) * damageMultiplier * furyDamageMultiplier;
        details.smashMaxDamage = meleeBase * (1 + stats.smashDamage) * damageMultiplier * furyDamageMultiplier;
        details.rangedMaxDamage =
            (10 + details.rangedLevel) * (1 + stats.rangedDamage) * damageMultiplier * furyDamageMultiplier;
        details.magicMaxDamage =
            (10 + details.magicLevel) * (1 + stats.magicDamage) * damageMultiplier * furyDamageMultiplier;

        details.defensiveMaxDamage =
            evasionBase * (1 + stats.defensiveDamage) * damageMultiplier * furyDamageMultiplier;
        // when equiped bulwark
        if (this.equipment?.['/equipment_types/two_hand']?.hrid.includes('bulwark')) {
            details.smashMaxDamage += details.defensiveMaxDamage;
        }

        details.stabEvasionRating = boostRating(evasionBase * (1 + stats.stabEvasion), evasion);
        details.slashEvasionRating = boostRating(evasionBase * (1 + stats.slashEvasion), evasion);
        details.smashEvasionRating = boostRating(evasionBase * (1 + stats.smashEvasion), evasion);
        details.rangedEvasionRating = boostRating(evasionBase * (1 + stats.rangedEvasion), evasion);
        details.magicEvasionRating = boostRating(evasionBase * (1 + stats.magicEvasion), evasion);

        // Dragonbreath ignores gear: it only uses the Attack level against the target's Defense level
        details.dragonbreathAccuracyRating = accuracyBase * accuracyMultiplier * furyAccuracyMultiplier;
        details.dragonbreathMaxDamage = accuracyBase * damageMultiplier * furyDamageMultiplier;
        details.dragonbreathEvasionRating = evasionBase;
        details.dragonbreathResistance = groups.dragonbreath_resistance.flatBoost;

        stats.damageTaken = this.baseDamageTaken + groups.damage_taken.flatBoost;

        stats.physicalAmplify += groups.physical_amplify.flatBoost;
        stats.waterAmplify += groups.water_amplify.flatBoost;
        stats.natureAmplify += groups.nature_amplify.flatBoost;
        stats.fireAmplify += groups.fire_amplify.flatBoost;
        stats.healingAmplify += groups.healing_amplify.flatBoost;

        stats.attackInterval /= 1 + details.attackLevel / 2000;
        stats.attackInterval /= 1 + stats.attackSpeed;
        stats.attackInterval /= 1 + groups.attack_speed.ratioBoost;

        const baseResistance = 0.2 * details.defenseLevel;
        details.totalArmor = boostRating(baseResistance + stats.armor, groups.armor);
        details.totalWaterResistance = boostRating(baseResistance + stats.waterResistance, groups.water_resistance);
        details.totalNatureResistance = boostRating(baseResistance + stats.natureResistance, groups.nature_resistance);
        details.totalFireResistance = boostRating(baseResistance + stats.fireResistance, groups.fire_resistance);

        stats.hpRegenPer10 += stats.hpRegenPer10 * groups.hp_regen.ratioBoost;
        stats.hpRegenPer10 += groups.hp_regen.flatBoost;
        stats.mpRegenPer10 += stats.mpRegenPer10 * groups.mp_regen.ratioBoost;
        stats.mpRegenPer10 += groups.mp_regen.flatBoost;

        stats.lifeSteal += groups.life_steal.flatBoost;
        stats.physicalThorns += groups.physical_thorns.flatBoost;
        stats.elementalThorns += groups.elemental_thorns.flatBoost;
        stats.combatExperience += groups.wisdom.flatBoost;
        stats.criticalRate += groups.critical_rate.flatBoost;
        stats.criticalDamage += groups.critical_damage.flatBoost;

        stats.castSpeed += groups.cast_speed.flatBoost;
        stats.castSpeed += details.attackLevel / 2000;

        stats.combatDropRate += (1 + stats.combatDropRate) * groups.combat_drop_rate.ratioBoost;
        stats.combatDropRate += groups.combat_drop_rate.flatBoost;
        stats.combatRareFind += (1 + stats.combatRareFind) * groups.rare_find.ratioBoost;
        stats.combatRareFind += groups.rare_find.flatBoost;
        stats.combatDropQuantity += (1 + stats.combatDropQuantity) * groups.combat_drop_quantity.ratioBoost;
        stats.combatDropQuantity += groups.combat_drop_quantity.flatBoost;

        const baseThreat = 100 + stats.threat;
        details.totalThreat = baseThreat;
        if (groups.threat.ratioBoost !== 0) {
            stats.threat += baseThreat * groups.threat.ratioBoost;
        } else {
            stats.threat = baseThreat;
        }
        stats.threat += groups.threat.flatBoost;

        stats.retaliation += groups.retaliation.flatBoost;
        stats.tenacity += groups.tenacity.flatBoost;
    }

    addBuff(buff, currentTime) {
        buff.startTime = currentTime;
        this.combatBuffs.set(buff.uniqueHrid, buff);

        this.updateCombatDetails();
    }

    /**
     * Add several buffs with a single stat recalculation.
     * @param {Object[]} buffs
     * @param {number} currentTime
     */
    addBuffs(buffs, currentTime) {
        for (const buff of buffs) {
            buff.startTime = currentTime;
            this.combatBuffs.set(buff.uniqueHrid, buff);
        }

        this.updateCombatDetails();
    }

    /**
     * Overall Resistance: average of armor and the average elemental resistance.
     * @returns {number}
     */
    getOverallResistance() {
        const { totalArmor, totalWaterResistance, totalNatureResistance, totalFireResistance } = this.combatDetails;
        return (totalArmor + (totalWaterResistance + totalNatureResistance + totalFireResistance) / 3) / 2;
    }

    removeBuff(buff) {
        if (!this.combatBuffs.delete(buff.uniqueHrid)) {
            return;
        }

        this.updateCombatDetails();
    }

    /**
     * Update fury accuracy and damage buffs in a single batch, calling updateCombatDetails() once.
     * @param {number} furyAmount - Current fury stack count (0-5)
     * @param {number} furyStat - Fury combat stat value
     * @param {number} currentTime - Simulation time for buff start
     * @param {number} duration - Buff duration (fury expire time)
     */
    updateFuryBuffs(furyAmount, furyStat, currentTime, duration) {
        if (furyAmount > 0) {
            this.combatBuffs.set('/buff_uniques/fury_accuracy', {
                uniqueHrid: '/buff_uniques/fury_accuracy',
                typeHrid: '/buff_types/fury_accuracy',
                ratioBoost: furyAmount * furyStat,
                ratioBoostLevelBonus: 0,
                flatBoost: 0,
                flatBoostLevelBonus: 0,
                startTime: currentTime,
                duration: duration,
            });
            this.combatBuffs.set('/buff_uniques/fury_damage', {
                uniqueHrid: '/buff_uniques/fury_damage',
                typeHrid: '/buff_types/fury_damage',
                ratioBoost: furyAmount * furyStat,
                ratioBoostLevelBonus: 0,
                flatBoost: 0,
                flatBoostLevelBonus: 0,
                startTime: currentTime,
                duration: duration,
            });
        } else {
            this.combatBuffs.delete('/buff_uniques/fury_accuracy');
            this.combatBuffs.delete('/buff_uniques/fury_damage');
        }
        this.updateCombatDetails();
    }

    addPermanentBuff(buff) {
        if (this.permanentBuffs[buff.typeHrid]) {
            this.permanentBuffs[buff.typeHrid].flatBoost += buff.flatBoost;
            this.permanentBuffs[buff.typeHrid].ratioBoost += buff.ratioBoost;
        } else {
            // Copy: zone/crate buffs are the worker's cached gameData objects, so accumulating into
            // the original would leak boosts into every later sim on the same pooled worker.
            this.permanentBuffs[buff.typeHrid] = { ...buff };
        }
    }

    generatePermanentBuffs() {
        for (let i = 0; i < this.houseRooms.length; i++) {
            const houseRoom = this.houseRooms[i];
            houseRoom.buffs.forEach((buff) => {
                this.addPermanentBuff(buff);
            });
        }
        if (this.zoneBuffs) {
            this.zoneBuffs.forEach((buff) => {
                this.addPermanentBuff(buff);
            });
        }
        if (this.extraBuffs) {
            this.extraBuffs.forEach((buff) => {
                this.addPermanentBuff(buff);
            });
        }
    }

    removeExpiredBuffs(currentTime) {
        let changed = this.statsDirty;
        for (const [uniqueHrid, buff] of this.combatBuffs) {
            if (buff.startTime + buff.duration <= currentTime) {
                this.combatBuffs.delete(uniqueHrid);
                changed = true;
            }
        }

        // Refreshing a buff leaves its old expiration events queued, so often nothing has expired
        if (changed) {
            this.updateCombatDetails();
        }
    }

    clearBuffs() {
        this.combatBuffs.clear();
        for (const typeHrid in this.permanentBuffs) {
            this.combatBuffs.set(typeHrid, { ...this.permanentBuffs[typeHrid] });
        }
        this.furyAmount = 0;
        this.furyExpireTime = 0;
        this.overkillDamage = 0;
        this.fortifyStacks = 0;
        this.fortifyExpireTime = 0;
        this.updateCombatDetails();
    }

    clearCCs() {
        this.isStunned = false;
        this.stunExpireTime = null;
        this.isSilenced = false;
        this.silenceExpireTime = null;
        this.isBlinded = false;
        this.blindExpireTime = null;
        this.isCharging = false;
        this.combatDetails.combatStats.damageTaken = this.baseDamageTaken;
        this.statsDirty = true;
    }

    reset(currentTime = 0) {
        this.clearCCs();

        if (currentTime === 0 || !this.isPlayer) {
            // First combat start or enemy reset: full reset
            this.clearBuffs();
            this.resetCooldowns(currentTime);
        } else {
            // Dungeon wipe restart (players only): remove expired buffs, keep cooldowns
            this.removeExpiredBuffs(currentTime);
        }

        this.updateCombatDetails();
        this.combatDetails.currentHitpoints = this.combatDetails.maxHitpoints;
        this.combatDetails.currentManapoints = this.combatDetails.maxManapoints;
    }

    resetCooldowns(currentTime = 0) {
        this.food.filter((food) => food !== null).forEach((food) => (food.lastUsed = Number.MIN_SAFE_INTEGER));
        this.drinks.filter((drink) => drink !== null).forEach((drink) => (drink.lastUsed = Number.MIN_SAFE_INTEGER));

        const haste = this.combatDetails.combatStats.abilityHaste;

        this.abilities
            .filter((ability) => ability !== null)
            .forEach((ability) => {
                if (this.isPlayer) {
                    ability.lastUsed = Number.MIN_SAFE_INTEGER;
                } else {
                    let cooldownDuration = ability.cooldownDuration;
                    if (haste > 0) {
                        cooldownDuration = (cooldownDuration * 100) / (100 + haste);
                    }
                    // First use comes after a random 30-70% of the cooldown
                    // (10-40% for auras and other special abilities)
                    const minWait = ability.isSpecialAbility ? 0.1 : 0.3;
                    const maxWait = ability.isSpecialAbility ? 0.4 : 0.7;
                    const waitFraction = minWait + Math.random() * (maxWait - minWait);
                    ability.lastUsed = currentTime - Math.floor(cooldownDuration * (1 - waitFraction));
                }
            });
    }

    addHitpoints(hitpoints) {
        let hitpointsAdded = 0;

        if (this.combatDetails.currentHitpoints >= this.combatDetails.maxHitpoints) {
            return hitpointsAdded;
        }

        const newHitpoints = Math.min(this.combatDetails.currentHitpoints + hitpoints, this.combatDetails.maxHitpoints);
        hitpointsAdded = newHitpoints - this.combatDetails.currentHitpoints;
        this.combatDetails.currentHitpoints = newHitpoints;

        return hitpointsAdded;
    }

    addManapoints(manapoints) {
        let manapointsAdded = 0;

        if (this.combatDetails.currentManapoints >= this.combatDetails.maxManapoints) {
            return manapointsAdded;
        }

        const newManapoints = Math.min(
            this.combatDetails.currentManapoints + manapoints,
            this.combatDetails.maxManapoints
        );
        manapointsAdded = newManapoints - this.combatDetails.currentManapoints;
        this.combatDetails.currentManapoints = newManapoints;

        return manapointsAdded;
    }
}

export default CombatUnit;
