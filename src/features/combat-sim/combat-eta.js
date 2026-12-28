/**
 * Combat ETA Estimator
 *
 * Estimates encounters (kills)/hr for a queued combat task by simulating it with the gear the task
 * uses, so finite ("Kill N") combat tasks can show a time remaining estimate the same way
 * non-combat actions do.
 *
 * Each task is simulated once, the first time its rate is needed, and the result is kept.
 */

import config from '../../core/config.js';
import {
    buildGameDataPayload,
    buildPlayerDTO,
    getCommunityBuffs,
    applyLoadoutSnapshotToDTO,
} from './combat-sim-adapter.js';
import { runSimulation } from './combat-sim-runner.js';
import loadoutSnapshot from '../combat/loadout-snapshot.js';

const SIM_HOURS = 100;
const ONE_HOUR_NS = 3600 * 1e9;

class CombatEtaEstimator {
    constructor() {
        this.cache = new Map(); // key -> encounters/hr
        this.pending = new Map(); // key -> in-flight simulation promise
        this.listeners = new Set();
    }

    /**
     * Get estimated encounters (kills)/hr for a combat task, simulating it on the first call.
     * @param {Object} action - Combat action object from dataManager
     * @returns {Promise<number|null>} Encounters/hr, or null if unavailable
     */
    async getKillsPerHour(action) {
        const loadoutName = this._resolveLoadoutName(action.characterLoadoutID);
        const key = this._buildKey(action, loadoutName);
        return this.cache.get(key) ?? this._startSim(key, action, loadoutName);
    }

    /**
     * Synchronous cache lookup for callers (e.g. queue-menu rendering) that can't await a sim.
     * Starts the simulation if the task has none yet; subscribers are notified once it resolves.
     * @param {Object} action - Combat action object from dataManager
     * @returns {number|null} Encounters/hr, or null if not simulated yet
     */
    peek(action) {
        const loadoutName = this._resolveLoadoutName(action.characterLoadoutID);
        const key = this._buildKey(action, loadoutName);
        const encountersPerHour = this.cache.get(key) ?? null;

        if (encountersPerHour === null) {
            this._startSim(key, action, loadoutName);
        }

        return encountersPerHour;
    }

    /**
     * Resolve which saved loadout the sim should run with: the loadout the action was queued
     * with, falling back to the "default loadout for combat estimates" setting, then '' (meaning
     * currently-equipped gear).
     * @param {number} [loadoutId] - characterLoadoutID from the queued action
     * @returns {string} Loadout snapshot name, or '' for currently-equipped gear
     */
    _resolveLoadoutName(loadoutId) {
        const queuedName = loadoutId ? loadoutSnapshot.snapshots[loadoutId]?.name : '';
        return queuedName || config.getSettingValue('combatSim_defaultLoadout', '');
    }

    /**
     * Build the cache key for a task. The loadout name is part of it because loadouts can finish
     * loading after the first lookup, and a rate for the wrong gear must not stick to the task.
     * @param {Object} action
     * @param {string} loadoutName
     * @returns {string}
     */
    _buildKey(action, loadoutName) {
        return `${action.id}|${action.actionHrid}|${action.difficultyTier || 0}|${loadoutName}`;
    }

    /**
     * Start (or join) the in-flight simulation for the given key.
     * @returns {Promise<number|null>}
     */
    _startSim(key, action, loadoutName) {
        const existing = this.pending.get(key);
        if (existing) {
            return existing;
        }

        const promise = this._runSim(key, action, loadoutName).finally(() => {
            this.pending.delete(key);
        });
        this.pending.set(key, promise);

        return promise;
    }

    /**
     * Subscribe to cache updates (e.g. to re-render once a background sim resolves).
     * @param {Function} fn
     * @returns {Function} Unsubscribe function
     */
    subscribe(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    _notify() {
        for (const fn of this.listeners) {
            try {
                fn();
            } catch (error) {
                console.error('[CombatEta] Listener error:', error);
            }
        }
    }

    /**
     * Simulate the task and cache its encounters/hr.
     * @param {string} key
     * @param {Object} action
     * @param {string} loadoutName - Loadout snapshot to apply, or '' for currently-equipped gear
     * @returns {Promise<number|null>}
     */
    async _runSim(key, action, loadoutName) {
        try {
            const gameData = buildGameDataPayload();
            const player = buildPlayerDTO();
            if (!gameData || !player) return null;

            if (loadoutName) {
                applyLoadoutSnapshotToDTO(player, loadoutName, gameData);
            }

            const result = await runSimulation({
                gameData,
                playerDTOs: [player],
                zoneHrid: action.actionHrid,
                difficultyTier: action.difficultyTier || 0,
                hours: SIM_HOURS,
                communityBuffs: getCommunityBuffs(),
            });

            const simHours = (result?.simulatedTime || 0) / ONE_HOUR_NS || SIM_HOURS;
            const encountersPerHour = (result?.encounters || 0) / simHours;

            this.cache.set(key, encountersPerHour);
            this._notify();
            return encountersPerHour;
        } catch (error) {
            console.error('[CombatEta] Simulation failed:', error);
            return null;
        }
    }

    /**
     * Clear cached/in-flight state (e.g. on character switch).
     */
    reset() {
        this.cache.clear();
        this.pending.clear();
    }
}

const combatEtaEstimator = new CombatEtaEstimator();
export default combatEtaEstimator;
