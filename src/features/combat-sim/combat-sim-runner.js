/**
 * Combat Simulator Runner
 * Runs simulations in parallel Web Workers for maximum speed.
 *
 * For large simulations (>= 20 hours), the time is split across multiple
 * workers (up to 4) running in parallel. Results are merged by summing
 * all additive counters. For small simulations, a single worker is used.
 */

// The ?worker suffix is handled by rollup's workerBundlePlugin at build time
import WORKER_SCRIPT from './combat-sim-worker-entry.js?worker';
import config from '../../core/config.js';
import { getEngineGameData } from './engine-game-data.js';

let workerBlobURL = null;
let taskIdCounter = 0;

const MIN_HOURS_PER_WORKER = 20;
const MAX_WORKERS = 4;

// Persistent worker pool: reused across many small sim calls (e.g. hundreds of calls during
// food/coffee optimization) instead of spinning up and terminating a fresh Worker per call.
// Worker boot + module init is the dominant per-call overhead for short sims, not the sim compute
// itself, so reuse alone is a large, purely mechanical speedup with no change in sim behavior.
const WORKER_POOL_MAX = 16;
let workerPool = []; // { worker, busy, currentTask, lastGameData }
const taskQueue = []; // tasks waiting for a free worker slot

/**
 * Number of simulation threads allowed: the combatSim_maxThreads setting, or by default all CPU
 * cores but one, so that the game itself stays responsive.
 * @returns {number}
 */
export function getThreadLimit() {
    const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
    const setting = config.getSettingValue('combatSim_maxThreads', 0) || 0;
    return setting > 0 ? Math.min(setting, cores) : Math.max(1, cores - 1);
}

/**
 * Get an idle pooled worker, creating a new one (up to the thread limit) if none are idle.
 * @returns {{worker: Worker, busy: boolean, currentTask: Object|null, lastGameData: Object|null}|null}
 */
function getIdleSlot() {
    const idle = workerPool.find((s) => !s.busy);
    if (idle) return idle;
    if (workerPool.length < getMaxBatchWorkers()) {
        const slot = { worker: new Worker(getWorkerURL()), busy: false, currentTask: null, lastGameData: null };
        workerPool.push(slot);
        return slot;
    }
    return null;
}

/**
 * Dispatch as many queued tasks as there are idle worker slots.
 */
function pumpQueue() {
    while (taskQueue.length) {
        const slot = getIdleSlot();
        if (!slot) break;
        runOnSlot(slot, taskQueue.shift());
    }
}

/**
 * Run one task on a pooled worker slot, posting gameData only when it differs from what that
 * worker already has loaded (identity check — gameData is a stable object reused across an
 * entire optimization run, so this skips the expensive re-clone on every call after the first).
 * @param {Object} slot
 * @param {{message: Object, onProgress: Function, resolve: Function, reject: Function}} task
 */
function runOnSlot(slot, task) {
    slot.busy = true;
    slot.currentTask = task;

    slot.worker.onmessage = (event) => {
        const msg = event.data;
        if (msg.taskId !== task.message.taskId) return;

        if (msg.type === 'progress') {
            if (task.onProgress) task.onProgress(msg.progress);
        } else if (msg.type === 'result') {
            finishSlot(slot);
            task.resolve(msg.simResult);
        } else if (msg.type === 'error') {
            finishSlot(slot);
            task.reject(new Error(msg.error));
        }
    };

    slot.worker.onerror = (error) => {
        finishSlot(slot);
        task.reject(new Error(error.message || 'Worker error'));
    };

    const { gameData, ...payload } = task.message;
    const engineGameData = getEngineGameData(gameData);
    if (slot.lastGameData !== engineGameData) {
        payload.gameData = engineGameData;
        slot.lastGameData = engineGameData;
    }
    slot.worker.postMessage(payload);
}

/**
 * Free a worker slot and pump the next queued task onto it.
 * @param {Object} slot
 */
function finishSlot(slot) {
    slot.busy = false;
    slot.currentTask = null;
    pumpQueue();
}

/**
 * @returns {number} Max workers for one simulation: the thread limit, by default no more than MAX_WORKERS
 */
export function getMaxWorkers() {
    const hasSetting = config.getSettingValue('combatSim_maxThreads', 0) > 0;
    return hasSetting ? getThreadLimit() : Math.min(MAX_WORKERS, getThreadLimit());
}

/**
 * Max concurrency for fanning out many independent single-worker tasks (one worker per task,
 * no intra-task chunking) — e.g. upgrade-candidate analysis. MAX_WORKERS=4 exists to avoid
 * oversubscribing the pool when each task might itself split into multiple sub-workers; that
 * doesn't apply here, so this scales up to the full pool (still capped by the user's
 * combatSim_maxThreads setting when set).
 * @returns {number}
 */
export function getMaxBatchWorkers() {
    return Math.min(WORKER_POOL_MAX, getThreadLimit());
}

/**
 * Get or create the worker Blob URL (created once, reused).
 * @returns {string}
 */
export function getWorkerURL() {
    if (!workerBlobURL) {
        const blob = new Blob([WORKER_SCRIPT], { type: 'application/javascript' });
        workerBlobURL = URL.createObjectURL(blob);
    }
    return workerBlobURL;
}

/**
 * Build extra buffs from community buffs, MooPass, and guild combat buffs.
 * @param {Object} communityBuffs - { mooPass, comExp, comDrop }
 * @param {Array} [guildCombatBuffs] - Pre-computed guild buff objects for /action_types/combat
 * @returns {Array<Object>}
 */
export function buildExtraBuffs(communityBuffs, guildCombatBuffs) {
    const extraBuffs = [];

    if (communityBuffs?.mooPass) {
        extraBuffs.push({
            uniqueHrid: '/buff_uniques/experience_moo_pass_buff',
            typeHrid: '/buff_types/wisdom',
            ratioBoost: 0,
            ratioBoostLevelBonus: 0,
            flatBoost: 0.05,
            flatBoostLevelBonus: 0,
            startTime: '0001-01-01T00:00:00Z',
            duration: 0,
        });
    }

    if (communityBuffs?.comExp > 0) {
        extraBuffs.push({
            uniqueHrid: '/buff_uniques/experience_community_buff',
            typeHrid: '/buff_types/wisdom',
            ratioBoost: 0,
            ratioBoostLevelBonus: 0,
            flatBoost: 0.005 * (communityBuffs.comExp - 1) + 0.2,
            flatBoostLevelBonus: 0,
            startTime: '0001-01-01T00:00:00Z',
            duration: 0,
        });
    }

    if (communityBuffs?.comDrop > 0) {
        extraBuffs.push({
            uniqueHrid: '/buff_uniques/combat_community_buff',
            typeHrid: '/buff_types/combat_drop_quantity',
            ratioBoost: 0,
            ratioBoostLevelBonus: 0,
            flatBoost: 0.005 * (communityBuffs.comDrop - 1) + 0.2,
            flatBoostLevelBonus: 0,
            startTime: '0001-01-01T00:00:00Z',
            duration: 0,
        });
    }

    if (Array.isArray(guildCombatBuffs)) {
        extraBuffs.push(...guildCombatBuffs);
    }

    return extraBuffs;
}

/**
 * Run a single simulation chunk in a Worker.
 * @param {Object} message - Worker message payload
 * @param {Function} [onProgress] - Progress callback (0-100 for this chunk)
 * @returns {Promise<Object>} SimResult
 */
export function runWorkerChunk(message, onProgress) {
    return new Promise((resolve, reject) => {
        taskQueue.push({ message, onProgress, resolve, reject });
        pumpQueue();
    });
}

/**
 * Merge multiple SimResults into one by summing all additive counters.
 * @param {Array<Object>} results - Array of SimResult objects
 * @returns {Object} Merged SimResult
 */
function mergeSimResults(results) {
    if (results.length === 1) return results[0];

    const merged = structuredClone(results[0]);

    for (let i = 1; i < results.length; i++) {
        const r = results[i];

        // Encounters
        merged.encounters += r.encounters;

        // Deaths (per unit hrid)
        for (const [hrid, count] of Object.entries(r.deaths)) {
            merged.deaths[hrid] = (merged.deaths[hrid] || 0) + count;
        }

        // Experience gained (per player → per skill)
        for (const [playerHrid, skills] of Object.entries(r.experienceGained)) {
            if (!merged.experienceGained[playerHrid]) {
                merged.experienceGained[playerHrid] = {};
            }
            for (const [skill, amount] of Object.entries(skills)) {
                merged.experienceGained[playerHrid][skill] = (merged.experienceGained[playerHrid][skill] || 0) + amount;
            }
        }

        // Consumables used (per player → per item)
        for (const [playerHrid, items] of Object.entries(r.consumablesUsed)) {
            if (!merged.consumablesUsed[playerHrid]) {
                merged.consumablesUsed[playerHrid] = {};
            }
            for (const [itemHrid, count] of Object.entries(items)) {
                merged.consumablesUsed[playerHrid][itemHrid] =
                    (merged.consumablesUsed[playerHrid][itemHrid] || 0) + count;
            }
        }

        // Mana used (per player → per ability)
        if (r.manaUsed) {
            if (!merged.manaUsed) merged.manaUsed = {};
            for (const [playerHrid, abilities] of Object.entries(r.manaUsed)) {
                if (!merged.manaUsed[playerHrid]) merged.manaUsed[playerHrid] = {};
                for (const [abilityHrid, amount] of Object.entries(abilities)) {
                    merged.manaUsed[playerHrid][abilityHrid] = (merged.manaUsed[playerHrid][abilityHrid] || 0) + amount;
                }
            }
        }

        // Hitpoints gained/spent (per unit → per source)
        for (const field of ['hitpointsGained', 'manapointsGained', 'hitpointsSpent']) {
            if (r[field]) {
                if (!merged[field]) merged[field] = {};
                for (const [unitHrid, sources] of Object.entries(r[field])) {
                    if (!merged[field][unitHrid]) merged[field][unitHrid] = {};
                    for (const [source, amount] of Object.entries(sources)) {
                        merged[field][unitHrid][source] = (merged[field][unitHrid][source] || 0) + amount;
                    }
                }
            }
        }

        // Attacks (per source → per target → per ability)
        if (r.attacks) {
            if (!merged.attacks) merged.attacks = {};
            for (const [sourceHrid, targets] of Object.entries(r.attacks)) {
                if (!merged.attacks[sourceHrid]) merged.attacks[sourceHrid] = {};
                for (const [targetHrid, abilities] of Object.entries(targets)) {
                    if (!merged.attacks[sourceHrid][targetHrid]) {
                        merged.attacks[sourceHrid][targetHrid] = {};
                    }
                    for (const [abilityName, stats] of Object.entries(abilities)) {
                        if (!merged.attacks[sourceHrid][targetHrid][abilityName]) {
                            merged.attacks[sourceHrid][targetHrid][abilityName] = { hit: 0, miss: 0 };
                        }
                        merged.attacks[sourceHrid][targetHrid][abilityName].hit += stats.hit || 0;
                        merged.attacks[sourceHrid][targetHrid][abilityName].miss += stats.miss || 0;
                    }
                }
            }
        }

        // Mana run out (OR across chunks — if any chunk went OOM, mark as true)
        if (r.playerRanOutOfMana) {
            if (!merged.playerRanOutOfMana) merged.playerRanOutOfMana = {};
            for (const [playerHrid, ranOut] of Object.entries(r.playerRanOutOfMana)) {
                merged.playerRanOutOfMana[playerHrid] = merged.playerRanOutOfMana[playerHrid] || ranOut;
            }
        }

        // Mana run out time (sum closed OOM windows; close any still-open window at chunk boundary)
        if (r.playerRanOutOfManaTime) {
            if (!merged.playerRanOutOfManaTime) merged.playerRanOutOfManaTime = {};
            for (const [playerHrid, stat] of Object.entries(r.playerRanOutOfManaTime)) {
                const openWindow = stat.isOutOfMana ? r.simulatedTime - stat.startTimeForOutOfMana : 0;
                const chunkTotal = stat.totalTimeForOutOfMana + openWindow;
                if (!merged.playerRanOutOfManaTime[playerHrid]) {
                    merged.playerRanOutOfManaTime[playerHrid] = {
                        isOutOfMana: false,
                        startTimeForOutOfMana: 0,
                        totalTimeForOutOfMana: 0,
                    };
                }
                merged.playerRanOutOfManaTime[playerHrid].totalTimeForOutOfMana += chunkTotal;
            }
        }

        // Debuff on level gap — constant per player, just take the value from any chunk
        if (r.debuffOnLevelGap) {
            if (!merged.debuffOnLevelGap) merged.debuffOnLevelGap = {};
            for (const [playerHrid, debuff] of Object.entries(r.debuffOnLevelGap)) {
                merged.debuffOnLevelGap[playerHrid] = debuff;
            }
        }

        // Wipe events — collect up to 20 across all chunks
        if (r.wipeEvents && r.wipeEvents.length > 0) {
            if (!merged.wipeEvents) merged.wipeEvents = [];
            for (const event of r.wipeEvents) {
                if (merged.wipeEvents.length < 20) merged.wipeEvents.push(event);
            }
        }

        // Dungeon stats
        if (r.isDungeon) {
            merged.dungeonsCompleted = (merged.dungeonsCompleted || 0) + (r.dungeonsCompleted || 0);
            merged.dungeonsFailed = (merged.dungeonsFailed || 0) + (r.dungeonsFailed || 0);
            merged.maxWaveReached = Math.max(merged.maxWaveReached || 0, r.maxWaveReached || 0);
        }

        // Simulated time
        merged.simulatedTime = (merged.simulatedTime || 0) + (r.simulatedTime || 0);

        // Total damage dealt per source
        if (r.totalDamageDealt) {
            if (!merged.totalDamageDealt) merged.totalDamageDealt = {};
            for (const [hrid, damage] of Object.entries(r.totalDamageDealt)) {
                merged.totalDamageDealt[hrid] = (merged.totalDamageDealt[hrid] || 0) + damage;
            }
        }

        // Time spent alive
        if (r.timeSpentAlive) {
            if (!merged.timeSpentAlive) merged.timeSpentAlive = [];
            for (const entry of r.timeSpentAlive) {
                const existing = merged.timeSpentAlive.find((e) => e.name === entry.name);
                if (existing) {
                    existing.timeSpentAlive += entry.timeSpentAlive;
                    existing.count += entry.count;
                } else {
                    merged.timeSpentAlive.push({ ...entry });
                }
            }
        }
    }

    return merged;
}

/**
 * Run a combat simulation, parallelized across multiple Workers when beneficial.
 * @param {Object} params
 * @param {Object} params.gameData - Game data maps from buildGameDataPayload()
 * @param {Array<Object>} params.playerDTOs - Player DTOs from buildAllPlayerDTOs()
 * @param {string} params.zoneHrid - Zone HRID
 * @param {number} params.difficultyTier - Difficulty tier (0+)
 * @param {number} params.hours - Hours to simulate
 * @param {Object} params.communityBuffs - { mooPass, comExp, comDrop }
 * @param {boolean} [params.singleWorker] - Force a single worker/chunk (no intra-sim splitting
 *   or result merging). Use when the caller is already running many independent sims concurrently
 *   (e.g. upgrade-candidate analysis) — splitting each one further just oversubscribes the shared
 *   worker pool and adds merge overhead without speeding up the overall batch.
 * @param {boolean} [params.infiniteMana] - Skip mana costs/OOM checks for player ability use, so
 *   candidates are compared on pure ability performance rather than being bottlenecked by whatever
 *   food/mana setup happens to be equipped (used by the ability-swap upgrade advisor).
 * @param {Function} [onProgress] - Called with (percent: 0-100)
 * @returns {Promise<Object>} Merged SimResult
 */
export async function runSimulation(params, onProgress) {
    const { gameData, playerDTOs, zoneHrid, difficultyTier, hours, communityBuffs, singleWorker, infiniteMana } =
        params;

    const guildCombatBuffs = playerDTOs[0]?.guildCombatBuffs;
    const extraBuffs = buildExtraBuffs(communityBuffs, guildCombatBuffs);
    const ONE_HOUR_NS = 3600 * 1e9;

    // Determine worker count
    const maxWorkers = getMaxWorkers();
    const workerCount = singleWorker
        ? 1
        : hours >= MIN_HOURS_PER_WORKER * 2
          ? Math.min(maxWorkers, Math.floor(hours / MIN_HOURS_PER_WORKER))
          : 1;

    // Split hours across workers
    const baseHours = Math.floor(hours / workerCount);
    const remainder = hours - baseHours * workerCount;

    const chunks = [];
    for (let i = 0; i < workerCount; i++) {
        const chunkHours = baseHours + (i < remainder ? 1 : 0);
        chunks.push(chunkHours);
    }

    // Track per-worker progress
    const workerProgress = new Array(workerCount).fill(0);
    const reportProgress = () => {
        if (!onProgress) return;
        const totalPercent = Math.round(workerProgress.reduce((sum, p) => sum + p, 0) / workerCount);
        onProgress(totalPercent);
    };

    // Launch all workers in parallel
    const promises = chunks.map((chunkHours, i) => {
        const taskId = ++taskIdCounter;
        const message = {
            type: 'start_simulation',
            taskId,
            gameData,
            playerDTOs,
            zoneHrid,
            difficultyTier,
            simulationTimeLimit: chunkHours * ONE_HOUR_NS,
            extraBuffs,
            infiniteMana,
        };

        return runWorkerChunk(message, (percent) => {
            workerProgress[i] = percent;
            reportProgress();
        });
    });

    const results = await Promise.all(promises);

    if (onProgress) onProgress(100);

    return mergeSimResults(results);
}

/**
 * Build labyrinth crate buff arrays from crate item HRIDs.
 * @param {string[]} crateHrids - Array of crate item HRIDs (e.g., ['/items/expert_coffee_crate'])
 * @param {Object} gameData - Game data containing labyrinthCrateDetailMap
 * @returns {Array<Object>} Buff objects compatible with zoneBuffs
 */
export function buildCrateBuffs(crateHrids, gameData) {
    if (!crateHrids || crateHrids.length === 0) return [];

    const crateMap = gameData.labyrinthCrateDetailMap;
    if (!crateMap) return [];

    let buffs = [];
    for (const hrid of crateHrids) {
        if (crateMap[hrid]) {
            buffs = buffs.concat(crateMap[hrid]);
        }
    }
    return buffs;
}

/**
 * Run a labyrinth simulation.
 * @param {Object} params
 * @param {Object} params.gameData - Game data maps from buildGameDataPayload()
 * @param {Array<Object>} params.playerDTOs - Player DTOs from buildAllPlayerDTOs()
 * @param {string} params.zoneHrid - Zone HRID (used for SimResult context; any combat zone works)
 * @param {string} params.monsterHrid - Labyrinth monster HRID
 * @param {number} params.roomLevel - Room level (scales monster stats)
 * @param {string[]} params.crates - Crate item HRIDs
 * @param {number} params.hours - Hours to simulate
 * @param {Object} params.communityBuffs - { mooPass, comExp, comDrop }
 * @param {Function} [onProgress] - Called with (percent: 0-100)
 * @returns {Promise<Object>} SimResult with labyrinth fields
 */
export async function runLabyrinthSimulation(params, onProgress) {
    const {
        gameData,
        playerDTOs,
        zoneHrid,
        monsterHrid,
        roomLevel,
        crates,
        hours,
        communityBuffs,
        labyrinthCombatBuffs,
    } = params;

    const guildCombatBuffs = playerDTOs[0]?.guildCombatBuffs;
    const extraBuffs = [...buildExtraBuffs(communityBuffs, guildCombatBuffs), ...(labyrinthCombatBuffs || [])];
    const ONE_HOUR_NS = 3600 * 1e9;

    const taskId = ++taskIdCounter;
    const message = {
        type: 'start_simulation',
        taskId,
        gameData,
        playerDTOs,
        zoneHrid,
        difficultyTier: 0,
        simulationTimeLimit: hours * ONE_HOUR_NS,
        extraBuffs,
        labyrinth: {
            monsterHrid,
            roomLevel,
            crates: crates || [],
        },
    };

    const result = await runWorkerChunk(message, onProgress);

    if (onProgress) onProgress(100);

    return result;
}

/**
 * Terminate all pooled workers (including any mid-simulation, since a running sim can't be
 * interrupted any other way) and reject every in-flight or queued task. The pool rebuilds itself
 * lazily on the next call.
 */
export function cancelSimulation() {
    const inFlight = workerPool.filter((s) => s.busy).map((s) => s.currentTask);
    for (const slot of workerPool) {
        slot.worker.terminate();
    }
    workerPool = [];

    const queued = taskQueue.splice(0);
    for (const task of [...inFlight, ...queued]) {
        if (task) task.reject(new Error('Cancelled'));
    }
}
