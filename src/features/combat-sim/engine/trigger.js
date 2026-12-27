import { getGameData } from './game-data.js';

class Trigger {
    constructor(dependencyHrid, conditionHrid, comparatorHrid, value = 0) {
        this.dependencyHrid = dependencyHrid;
        this.conditionHrid = conditionHrid;
        this.comparatorHrid = comparatorHrid;
        this.value = value;
        // Buff (or buff name prefix) that buff conditions look for
        this.buffHrid = '/buff_uniques' + conditionHrid.slice(conditionHrid.lastIndexOf('/'));
    }

    static createFromDTO(dto) {
        const trigger = new Trigger(dto.dependencyHrid, dto.conditionHrid, dto.comparatorHrid, dto.value);

        return trigger;
    }

    isActive(source, target, friendlies, enemies, currentTime) {
        const combatTriggerDependencyDetailMap = getGameData().combatTriggerDependencyDetailMap;
        if (combatTriggerDependencyDetailMap[this.dependencyHrid].isSingleTarget) {
            return this.isActiveSingleTarget(source, target, currentTime);
        } else {
            return this.isActiveMultiTarget(friendlies, enemies, currentTime);
        }
    }

    isActiveSingleTarget(source, target, currentTime) {
        let dependencyValue;
        switch (this.dependencyHrid) {
            case '/combat_trigger_dependencies/self':
                dependencyValue = this.getDependencyValue(source, currentTime);
                break;
            case '/combat_trigger_dependencies/targeted_enemy':
                if (!target) {
                    return false;
                }
                dependencyValue = this.getDependencyValue(target, currentTime);
                break;
            default:
                throw new Error('Unknown dependencyHrid in trigger: ' + this.dependencyHrid);
        }

        return this.compareValue(dependencyValue);
    }

    isActiveMultiTarget(friendlies, enemies, currentTime) {
        let dependency;
        switch (this.dependencyHrid) {
            case '/combat_trigger_dependencies/all_allies':
                if (!friendlies) {
                    return false;
                }
                dependency = friendlies;
                break;
            case '/combat_trigger_dependencies/all_enemies':
                if (!enemies) {
                    return false;
                }
                dependency = enemies;
                break;
            default:
                throw new Error('Unknown dependencyHrid in trigger: ' + this.dependencyHrid);
        }

        if (!dependency) {
            return false;
        }

        let dependencyValue;
        switch (this.conditionHrid) {
            case '/combat_trigger_conditions/number_of_active_units':
                dependencyValue = 0;
                for (const unit of dependency) {
                    if (unit.combatDetails.currentHitpoints > 0) dependencyValue++;
                }
                break;
            case '/combat_trigger_conditions/number_of_dead_units':
                dependencyValue = 0;
                for (const unit of dependency) {
                    if (unit.combatDetails.currentHitpoints <= 0) dependencyValue++;
                }
                break;
            case '/combat_trigger_conditions/lowest_hp_percentage': {
                let lowest = 2;
                for (const unit of dependency) {
                    const { currentHitpoints, maxHitpoints } = unit.combatDetails;
                    if (currentHitpoints > 0 && currentHitpoints / maxHitpoints < lowest) {
                        lowest = currentHitpoints / maxHitpoints;
                    }
                }
                dependencyValue = lowest * 100;
                break;
            }
            default:
                dependencyValue = 0;
                for (const unit of dependency) {
                    if (unit.combatDetails.currentHitpoints > 0) {
                        dependencyValue += this.getDependencyValue(unit, currentTime);
                    }
                }
                break;
        }

        return this.compareValue(dependencyValue);
    }

    getDependencyValue(source, currentTime) {
        switch (this.conditionHrid) {
            case '/combat_trigger_conditions/berserk':
            case '/combat_trigger_conditions/frenzy':
            case '/combat_trigger_conditions/precision':
            case '/combat_trigger_conditions/vampirism':
            case '/combat_trigger_conditions/attack_coffee':
            case '/combat_trigger_conditions/defense_coffee':
            case '/combat_trigger_conditions/dragon_scale_coffee':
            case '/combat_trigger_conditions/lucky_coffee':
            case '/combat_trigger_conditions/magic_coffee':
            case '/combat_trigger_conditions/melee_coffee':
            case '/combat_trigger_conditions/ranged_coffee':
            case '/combat_trigger_conditions/swiftness_coffee':
            case '/combat_trigger_conditions/wisdom_coffee':
            case '/combat_trigger_conditions/ice_spear':
            case '/combat_trigger_conditions/puncture':
            case '/combat_trigger_conditions/frost_surge':
            case '/combat_trigger_conditions/elusiveness':
            case '/combat_trigger_conditions/channeling_coffee':
            case '/combat_trigger_conditions/fierce_aura':
            case '/combat_trigger_conditions/invincible_armor':
            case '/combat_trigger_conditions/invincible_fire_resistance':
            case '/combat_trigger_conditions/invincible_nature_resistance':
            case '/combat_trigger_conditions/invincible_water_resistance':
            case '/combat_trigger_conditions/provoke':
            case '/combat_trigger_conditions/taunt':
            case '/combat_trigger_conditions/crippling_slash':
            case '/combat_trigger_conditions/mana_spring':
            case '/combat_trigger_conditions/retribution':
            case '/combat_trigger_conditions/fracturing_impact':
            case '/combat_trigger_conditions/maim':
            case '/combat_trigger_conditions/curse':
            case '/combat_trigger_conditions/weaken': {
                return source.combatBuffs.get(this.buffHrid);
            }
            case '/combat_trigger_conditions/critical_aura':
            case '/combat_trigger_conditions/critical_coffee':
            case '/combat_trigger_conditions/intelligence_coffee':
            case '/combat_trigger_conditions/stamina_coffee':
            case '/combat_trigger_conditions/elemental_affinity':
            case '/combat_trigger_conditions/fury':
            case '/combat_trigger_conditions/guardian_aura':
            case '/combat_trigger_conditions/insanity':
            case '/combat_trigger_conditions/spike_shell':
            case '/combat_trigger_conditions/toxic_pollen':
            case '/combat_trigger_conditions/invincible':
            case '/combat_trigger_conditions/mystic_aura':
            case '/combat_trigger_conditions/pestilent_shot':
            case '/combat_trigger_conditions/smoke_burst':
            case '/combat_trigger_conditions/speed_aura':
            case '/combat_trigger_conditions/toughness':
            case '/combat_trigger_conditions/enrage': {
                for (const [uniqueHrid, buff] of source.combatBuffs) {
                    if (uniqueHrid.startsWith(this.buffHrid)) return buff;
                }
                return undefined;
            }
            case '/combat_trigger_conditions/current_hp':
                return source.combatDetails.currentHitpoints;
            case '/combat_trigger_conditions/current_mp':
                return source.combatDetails.currentManapoints;
            case '/combat_trigger_conditions/missing_hp':
                return source.combatDetails.maxHitpoints - source.combatDetails.currentHitpoints;
            case '/combat_trigger_conditions/missing_mp':
                return source.combatDetails.maxManapoints - source.combatDetails.currentManapoints;
            case '/combat_trigger_conditions/stun_status':
                // Replicate the game's behaviour of "stun status active" triggers activating
                // immediately after the stun has worn off
                return source.isStunned || source.stunExpireTime === currentTime;
            case '/combat_trigger_conditions/blind_status':
                return source.isBlinded || source.blindExpireTime === currentTime;
            case '/combat_trigger_conditions/silence_status':
                return source.isSilenced || source.silenceExpireTime === currentTime;
            case '/combat_trigger_conditions/charging_status':
                return source.isCharging;
            case '/combat_trigger_conditions/boss_status':
                return source.isBoss;
            default:
                throw new Error('Unknown conditionHrid in trigger: ' + this.conditionHrid);
        }
    }

    compareValue(dependencyValue) {
        switch (this.comparatorHrid) {
            case '/combat_trigger_comparators/greater_than_equal':
                return dependencyValue >= this.value;
            case '/combat_trigger_comparators/less_than_equal':
                return dependencyValue <= this.value;
            case '/combat_trigger_comparators/is_active':
                return !!dependencyValue;
            case '/combat_trigger_comparators/is_inactive':
                return !dependencyValue;
            default:
                throw new Error('Unknown comparatorHrid in trigger: ' + this.comparatorHrid);
        }
    }
}

export default Trigger;
