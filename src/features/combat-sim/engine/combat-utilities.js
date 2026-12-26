const FINISHER_HP_THRESHOLD = 0.5;
const SMITE_MAX_HITPOINTS = 10000;
const MAYHEM_LAST_TARGET_DAMAGE = 0.05;
const PIERCE_LAST_TARGET_ARMOR_PENETRATION = 0.1;

class CombatUtilities {
    static getTarget(enemies) {
        if (!enemies) {
            return null;
        }
        const target = enemies.find((enemy) => enemy.combatDetails.currentHitpoints > 0);

        return target ?? null;
    }

    static randomInt(min, max) {
        if (max < min) {
            const temp = min;
            min = max;
            max = temp;
        }

        const minCeil = Math.ceil(min);
        const maxFloor = Math.floor(max);

        if (Math.floor(min) === maxFloor) {
            return Math.floor((min + max) / 2 + Math.random());
        }

        const minTail = -1 * (min - minCeil);
        const maxTail = max - maxFloor;

        const balancedWeight = 2 * minTail + (maxFloor - minCeil);
        const balancedAverage = (maxFloor + minCeil) / 2;
        const average = (max + min) / 2;
        const extraTailWeight = (balancedWeight * (average - balancedAverage)) / (maxFloor + 1 - average);
        const extraTailChance = Math.abs(extraTailWeight / (extraTailWeight + balancedWeight));

        if (Math.random() < extraTailChance) {
            if (maxTail > minTail) {
                return Math.floor(maxFloor + 1);
            } else {
                return Math.floor(minCeil - 1);
            }
        }

        if (maxTail > minTail) {
            return Math.floor(min + Math.random() * (maxFloor + minTail - min + 1));
        } else {
            return Math.floor(minCeil - maxTail + Math.random() * (max - (minCeil - maxTail) + 1));
        }
    }

    /**
     * Roll thorns or retaliation damage. Both can crit using the owner's critical rate and damage.
     * @param {Object} owner - Unit reflecting the damage
     * @param {number} minDamage
     * @param {number} maxDamage
     * @returns {number}
     */
    static rollReflectDamage(owner, minDamage, maxDamage) {
        const { criticalRate, criticalDamage } = owner.combatDetails.combatStats;
        if (Math.random() < criticalRate) {
            const critDamage = maxDamage * (1 + criticalDamage);
            return CombatUtilities.randomInt(critDamage, critDamage);
        }
        return CombatUtilities.randomInt(minDamage, maxDamage);
    }

    /**
     * Resolve one direct attack.
     * @param {Object} source
     * @param {Object} target
     * @param {Object|null} [abilityEffect] - Null for auto-attacks
     * @param {boolean} [isLastTarget] - No further enemy can be chained to (Mayhem and Pierce bonuses)
     * @returns {Object} Attack result
     */
    static processAttack(source, target, abilityEffect = null, isLastTarget = false) {
        const combatStyle = abilityEffect
            ? abilityEffect.combatStyleHrid
            : source.combatDetails.combatStats.combatStyleHrid;
        const damageType = abilityEffect ? abilityEffect.damageType : source.combatDetails.combatStats.damageType;

        let sourceAccuracyRating = 1;
        let sourceAutoAttackMaxDamage = 1;
        let targetEvasionRating = 1;

        switch (combatStyle) {
            case '/combat_styles/stab':
                sourceAccuracyRating = source.combatDetails.stabAccuracyRating;
                sourceAutoAttackMaxDamage = source.combatDetails.stabMaxDamage;
                targetEvasionRating = target.combatDetails.stabEvasionRating;
                break;
            case '/combat_styles/slash':
                sourceAccuracyRating = source.combatDetails.slashAccuracyRating;
                sourceAutoAttackMaxDamage = source.combatDetails.slashMaxDamage;
                targetEvasionRating = target.combatDetails.slashEvasionRating;
                break;
            case '/combat_styles/smash':
                sourceAccuracyRating = source.combatDetails.smashAccuracyRating;
                sourceAutoAttackMaxDamage = source.combatDetails.smashMaxDamage;
                targetEvasionRating = target.combatDetails.smashEvasionRating;
                break;
            case '/combat_styles/ranged':
                sourceAccuracyRating = source.combatDetails.rangedAccuracyRating;
                sourceAutoAttackMaxDamage = source.combatDetails.rangedMaxDamage;
                targetEvasionRating = target.combatDetails.rangedEvasionRating;
                break;
            case '/combat_styles/magic':
                sourceAccuracyRating = source.combatDetails.magicAccuracyRating;
                sourceAutoAttackMaxDamage = source.combatDetails.magicMaxDamage;
                targetEvasionRating = target.combatDetails.magicEvasionRating;
                break;
            case '/combat_styles/dragonbreath':
                sourceAccuracyRating = source.combatDetails.dragonbreathAccuracyRating;
                sourceAutoAttackMaxDamage = source.combatDetails.dragonbreathMaxDamage;
                targetEvasionRating = target.combatDetails.dragonbreathEvasionRating;
                break;
            default:
                throw new Error('Unknown combat style: ' + combatStyle);
        }

        let sourceDamageMultiplier = 1;
        let sourceResistance = 0;
        let sourcePenetration = 0;
        let targetResistance = 0;
        let targetThornPower = 0;
        let targetPenetration = 0;
        let targetThornAmplify = 0;
        let thornType;

        switch (damageType) {
            case '/damage_types/physical':
                sourceDamageMultiplier = 1 + source.combatDetails.combatStats.physicalAmplify;
                sourceResistance = source.combatDetails.totalArmor;
                sourcePenetration = source.combatDetails.combatStats.armorPenetration;
                targetResistance = target.combatDetails.totalArmor;
                targetThornPower = target.combatDetails.combatStats.physicalThorns;
                targetPenetration = target.combatDetails.combatStats.armorPenetration;
                targetThornAmplify = target.combatDetails.combatStats.physicalAmplify;
                thornType = 'physicalThorns';
                break;
            case '/damage_types/water':
                sourceDamageMultiplier = 1 + source.combatDetails.combatStats.waterAmplify;
                sourceResistance = source.combatDetails.totalWaterResistance;
                sourcePenetration = source.combatDetails.combatStats.waterPenetration;
                targetResistance = target.combatDetails.totalWaterResistance;
                targetThornPower = target.combatDetails.combatStats.elementalThorns;
                targetPenetration = target.combatDetails.combatStats.waterPenetration;
                targetThornAmplify = target.combatDetails.combatStats.waterAmplify;
                thornType = 'elementalThorns';
                break;
            case '/damage_types/nature':
                sourceDamageMultiplier = 1 + source.combatDetails.combatStats.natureAmplify;
                sourceResistance = source.combatDetails.totalNatureResistance;
                sourcePenetration = source.combatDetails.combatStats.naturePenetration;
                targetResistance = target.combatDetails.totalNatureResistance;
                targetThornPower = target.combatDetails.combatStats.elementalThorns;
                targetPenetration = target.combatDetails.combatStats.naturePenetration;
                targetThornAmplify = target.combatDetails.combatStats.natureAmplify;
                thornType = 'elementalThorns';
                break;
            case '/damage_types/fire':
                sourceDamageMultiplier = 1 + source.combatDetails.combatStats.fireAmplify;
                sourceResistance = source.combatDetails.totalFireResistance;
                sourcePenetration = source.combatDetails.combatStats.firePenetration;
                targetResistance = target.combatDetails.totalFireResistance;
                targetThornPower = target.combatDetails.combatStats.elementalThorns;
                targetPenetration = target.combatDetails.combatStats.firePenetration;
                targetThornAmplify = target.combatDetails.combatStats.fireAmplify;
                thornType = 'elementalThorns';
                break;
            case '/damage_types/dragonbreath':
                // No amplify, penetration or thorns exist for this damage type
                targetResistance = target.getOverallResistance() + target.combatDetails.dragonbreathResistance;
                break;
            default:
                throw new Error('Unknown damage type: ' + damageType);
        }

        let hitChance = 1;
        let critChance = 0;
        let isCrit = false;
        const bonusCritChance = source.combatDetails.combatStats.criticalRate;
        const bonusCritDamage = source.combatDetails.combatStats.criticalDamage;

        if (abilityEffect) {
            sourceAccuracyRating *= 1 + abilityEffect.bonusAccuracyRatio;
        }

        if (source.isWeakened) {
            sourceAccuracyRating = sourceAccuracyRating - source.weakenPercentage * sourceAccuracyRating;
        }

        hitChance =
            Math.pow(sourceAccuracyRating, 1.4) /
            (Math.pow(sourceAccuracyRating, 1.4) + Math.pow(targetEvasionRating, 1.4));

        if (combatStyle === '/combat_styles/ranged') {
            critChance = 0.3 * hitChance;
        }

        critChance = critChance + bonusCritChance;

        const baseDamageFlat = abilityEffect ? abilityEffect.damageFlat : 0;
        const baseDamageRatio = abilityEffect ? abilityEffect.damageRatio : 1;

        const resistanceDamageFlat = abilityEffect
            ? abilityEffect.armorDamageRatio * source.combatDetails.totalArmor +
              (abilityEffect.overallResistanceDamageRatio
                  ? abilityEffect.overallResistanceDamageRatio * source.getOverallResistance()
                  : 0)
            : 0;

        let sourceMinDamage = sourceDamageMultiplier * (1 + baseDamageFlat + resistanceDamageFlat);
        let sourceMaxDamage =
            sourceDamageMultiplier *
            (baseDamageRatio * sourceAutoAttackMaxDamage + baseDamageFlat + resistanceDamageFlat);

        if (!abilityEffect && source.combatDetails.combatStats.consistency > 0) {
            sourceMinDamage = Math.max(sourceMinDamage, source.combatDetails.combatStats.consistency * sourceMaxDamage);
        }

        if (Math.random() < critChance) {
            sourceMaxDamage = sourceMaxDamage * (1 + bonusCritDamage);
            sourceMinDamage = sourceMaxDamage;
            isCrit = true;
            sourcePenetration += source.combatDetails.combatStats.shatter;
        }

        let damageRoll = CombatUtilities.randomInt(sourceMinDamage, sourceMaxDamage);
        // taskDamage intentionally excluded — trinket slot not exported by reference sims
        // damageRoll *= 1 + source.combatDetails.combatStats.taskDamage;
        damageRoll *= 1 + target.combatDetails.combatStats.damageTaken;
        if (!abilityEffect) {
            damageRoll += damageRoll * source.combatDetails.combatStats.autoAttackDamage;
            if (isLastTarget && source.combatDetails.combatStats.mayhem > 0) {
                damageRoll *= 1 + MAYHEM_LAST_TARGET_DAMAGE;
            }
            if (
                isLastTarget &&
                source.combatDetails.combatStats.pierce > 0 &&
                damageType === '/damage_types/physical'
            ) {
                sourcePenetration += PIERCE_LAST_TARGET_ARMOR_PENETRATION;
            }
        } else {
            damageRoll *= 1 + source.combatDetails.combatStats.abilityDamage;
        }

        // The unboosted roll is what retaliation reflects; these depend on the target's HP
        let directDamageRoll = damageRoll;
        if (target.combatDetails.currentHitpoints < FINISHER_HP_THRESHOLD * target.combatDetails.maxHitpoints) {
            directDamageRoll *= 1 + source.combatDetails.combatStats.finisher;
        }
        directDamageRoll *=
            1 +
            source.combatDetails.combatStats.smite *
                Math.min(1, target.combatDetails.maxHitpoints / SMITE_MAX_HITPOINTS);

        let damageDone = 0;
        let thornDamageDone = 0;

        let didHit = false;
        if (Math.random() < hitChance) {
            didHit = true;
            let penetratedTargetResistance = targetResistance;

            if (sourcePenetration > 0 && targetResistance > 0) {
                penetratedTargetResistance = targetResistance / (1 + sourcePenetration);
            }

            let targetDamageTakenRatio = 100 / (100 + penetratedTargetResistance);
            if (penetratedTargetResistance < 0) {
                targetDamageTakenRatio = (100 - penetratedTargetResistance) / 100;
            }

            const mitigatedDamage = Math.ceil(targetDamageTakenRatio * directDamageRoll);
            const hitpointsBefore = target.combatDetails.currentHitpoints;
            const storedDamage = source.overkillDamage;
            source.overkillDamage = 0;
            damageDone = Math.min(mitigatedDamage + storedDamage, hitpointsBefore);
            target.combatDetails.currentHitpoints -= damageDone;

            if (source.combatDetails.combatStats.overkill > 0 && mitigatedDamage > hitpointsBefore) {
                source.overkillDamage = Math.floor(
                    source.combatDetails.combatStats.overkill * (mitigatedDamage - hitpointsBefore)
                );
            }
        }

        if (targetThornPower > 0.0 && targetResistance > -99.0) {
            let penetratedSourceResistance = sourceResistance;

            if (sourceResistance > 0) {
                penetratedSourceResistance = sourceResistance / (1 + targetPenetration);
            }

            let sourceDamageTakenRatio = 100.0 / (100 + penetratedSourceResistance);
            if (penetratedSourceResistance < 0) {
                sourceDamageTakenRatio = (100 - penetratedSourceResistance) / 100;
            }

            const targetTaskDamageMultiplier = 1.0 + target.combatDetails.combatStats.taskDamage;
            const sourceDamageTakenMultiplier = 1.0 + source.combatDetails.combatStats.damageTaken;
            const targetDamageMultiplier = targetTaskDamageMultiplier * sourceDamageTakenMultiplier;

            const thornsDamageRoll = CombatUtilities.rollReflectDamage(
                target,
                1,
                targetDamageMultiplier *
                    (1.0 + targetThornAmplify) *
                    target.combatDetails.defensiveMaxDamage *
                    (1.0 + targetResistance / 100.0) *
                    targetThornPower
            );

            const mitigatedThornsDamage = Math.ceil(sourceDamageTakenRatio * thornsDamageRoll);

            thornDamageDone = Math.min(mitigatedThornsDamage, source.combatDetails.currentHitpoints);
            source.combatDetails.currentHitpoints -= thornDamageDone;
        }

        let retaliationDamageDone = 0;
        if (target.combatDetails.combatStats.retaliation > 0) {
            const retaliationHitChance =
                Math.pow(target.combatDetails.smashAccuracyRating, 1.4) /
                (Math.pow(target.combatDetails.smashAccuracyRating, 1.4) +
                    Math.pow(source.combatDetails.smashEvasionRating, 1.4));

            if (retaliationHitChance > Math.random()) {
                let sourceEffectiveArmor = source.combatDetails.totalArmor;
                if (sourceEffectiveArmor > 0) {
                    sourceEffectiveArmor =
                        sourceEffectiveArmor / (1.0 + target.combatDetails.combatStats.armorPenetration);
                }

                let sourceDamageTakenRatio = 100.0 / (100.0 + sourceEffectiveArmor);
                if (sourceEffectiveArmor < 0) {
                    sourceDamageTakenRatio = (100.0 - sourceEffectiveArmor) / 100.0;
                }

                const targetTaskDamageMultiplier = 1.0 + target.combatDetails.combatStats.taskDamage;
                const sourceDamageTakenMultiplier = 1.0 + source.combatDetails.combatStats.damageTaken;
                const retaliationDamageMultiplier =
                    targetTaskDamageMultiplier *
                    sourceDamageTakenMultiplier *
                    (1.0 + target.combatDetails.combatStats.physicalAmplify);

                let premitigatedDamage = damageRoll;
                premitigatedDamage = Math.min(premitigatedDamage, target.combatDetails.defensiveMaxDamage * 5);

                const retaliationMinDamage =
                    retaliationDamageMultiplier * target.combatDetails.combatStats.retaliation * premitigatedDamage;
                const retaliationMaxDamage =
                    retaliationDamageMultiplier *
                    target.combatDetails.combatStats.retaliation *
                    (target.combatDetails.defensiveMaxDamage + premitigatedDamage);

                const retaliationDamageRoll = CombatUtilities.rollReflectDamage(
                    target,
                    retaliationMinDamage,
                    retaliationMaxDamage
                );
                const mitigatedRetaliationDamage = Math.ceil(sourceDamageTakenRatio * retaliationDamageRoll);
                retaliationDamageDone = Math.min(mitigatedRetaliationDamage, source.combatDetails.currentHitpoints);
                source.combatDetails.currentHitpoints -= retaliationDamageDone;
            }
        }

        let lifeStealHeal = 0;
        if (!abilityEffect && didHit && source.combatDetails.combatStats.lifeSteal > 0) {
            lifeStealHeal = source.addHitpoints(Math.floor(source.combatDetails.combatStats.lifeSteal * damageDone));
        }

        let hpDrain = 0;
        if (abilityEffect && didHit && abilityEffect.hpDrainRatio > 0) {
            const healingAmplify = 1 + source.combatDetails.combatStats.healingAmplify;
            hpDrain = source.addHitpoints(Math.floor(abilityEffect.hpDrainRatio * damageDone * healingAmplify));
        }

        let manaLeechMana = 0;
        if (!abilityEffect && didHit && source.combatDetails.combatStats.manaLeech > 0) {
            manaLeechMana = source.addManapoints(Math.floor(source.combatDetails.combatStats.manaLeech * damageDone));
        }

        return {
            damageDone,
            didHit,
            thornDamageDone,
            thornType,
            retaliationDamageDone,
            lifeStealHeal,
            hpDrain,
            manaLeechMana,
            isCrit,
        };
    }

    static processHeal(source, abilityEffect, target) {
        if (abilityEffect.combatStyleHrid !== '/combat_styles/magic') {
            throw new Error('Heal ability effect not supported for combat style: ' + abilityEffect.combatStyleHrid);
        }

        const healingAmplify = 1 + source.combatDetails.combatStats.healingAmplify;
        const magicMaxDamage = source.combatDetails.magicMaxDamage;

        const baseHealFlat = abilityEffect.damageFlat;
        const baseHealRatio = abilityEffect.damageRatio;

        const minHeal = healingAmplify * (1 + baseHealFlat);
        const maxHeal = healingAmplify * (baseHealRatio * magicMaxDamage + baseHealFlat);

        const heal = this.randomInt(minHeal, maxHeal);
        const amountHealed = target.addHitpoints(heal);

        return amountHealed;
    }

    static processRevive(source, abilityEffect, target) {
        if (abilityEffect.combatStyleHrid !== '/combat_styles/magic') {
            throw new Error('Heal ability effect not supported for combat style: ' + abilityEffect.combatStyleHrid);
        }

        const healingAmplify = 1 + source.combatDetails.combatStats.healingAmplify;
        const magicMaxDamage = source.combatDetails.magicMaxDamage;

        const baseHealFlat = abilityEffect.damageFlat;
        const baseHealRatio = abilityEffect.damageRatio;

        const minHeal = healingAmplify * (1 + baseHealFlat);
        const maxHeal = healingAmplify * (baseHealRatio * magicMaxDamage + baseHealFlat);

        const heal = this.randomInt(minHeal, maxHeal);
        const amountHealed = target.addHitpoints(heal);
        target.combatDetails.currentManapoints = target.combatDetails.maxManapoints;
        target.clearCCs();

        // target.clearBuffs();

        return amountHealed;
    }

    static processSpendHp(source, abilityEffect) {
        const currentHp = source.combatDetails.currentHitpoints;
        const spendHpRatio = abilityEffect.spendHpRatio;

        const spentHp = Math.floor(currentHp * spendHpRatio);

        source.combatDetails.currentHitpoints -= spentHp;

        return spentHp;
    }

    static calculateTickValue(totalValue, totalTicks, currentTick) {
        const currentSum = Math.floor((currentTick * totalValue) / totalTicks);
        const previousSum = Math.floor(((currentTick - 1) * totalValue) / totalTicks);

        return currentSum - previousSum;
    }
}

export default CombatUtilities;
