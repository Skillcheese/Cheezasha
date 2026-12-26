class Buff {
    startTime;

    constructor(buff, level = 1) {
        this.uniqueHrid = buff.uniqueHrid;
        this.typeHrid = buff.typeHrid;
        this.ratioBoost = buff.ratioBoost + (level - 1) * buff.ratioBoostLevelBonus;
        this.flatBoost = buff.flatBoost + (level - 1) * buff.flatBoostLevelBonus;
        this.duration = buff.duration;
        this.ratioBoostCap = buff.ratioBoostCap ?? 0;
        // When set, flatBoost is multiplied by the damage the same ability cast dealt (Shield Bash)
        this.isPerDamageDealt = buff.isPerDamageDealt ?? false;
        this.multiplierForSkillHrid = buff.multiplierForSkillHrid ?? '';
        this.multiplierPerSkillLevel = buff.multiplierPerSkillLevel ?? 0;
    }
}

export default Buff;
