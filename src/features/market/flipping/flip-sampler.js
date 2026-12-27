/**
 * Flip Sampler
 * Periodically polls the global marketplace.json feed (covers every tradeable
 * item, not just ones the player has opened) and records ask/bid samples over
 * time, so the flip analyzer has price history to compute rolling averages
 * and detect under/over-priced listings. Deliberately does not track the player's own fills,
 * to keep the average an unbiased market signal rather than skewed by our own trading.
 */

import storage from '../../../core/storage.js';
import config from '../../../core/config.js';
import marketAPI from '../../../api/marketplace.js';
import { createTimerRegistry } from '../../../utils/timer-registry.js';

const STORE_NAME = 'flippingHistory';
const LEGACY_HISTORY_KEY = 'flipPriceHistory'; // Old format: the whole history in one record
const SNAPSHOT_PREFIX = 'snap:'; // One record per snapshot: "snap:<time>" -> { t, prices: { "itemHrid:enh": [ask, bid] } }
const THINNED_BEFORE_KEY = 'thinnedBefore'; // Snapshots older than this only hold samples still within the per-item limit
const POLL_INTERVAL_MS = 2 * 60 * 1000; // How often we ask marketAPI to check for fresh data; actual snapshots only
// happen when marketAPI's own cache expires and a real fetch occurs, so this just shortens the delay between a
// server-side update landing and us picking it up (fetch() is a no-op while the cache is still valid).
const MAX_SAMPLES_PER_ITEM = 300; // ~3 days of samples at a 15-min effective sampling cadence
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000; // Drop samples older than 14 days
const THIN_SLACK = 50; // Extra full snapshots to let build up before thinning again (~12 hours)
const MAX_UNSAVED_SNAPSHOTS = 20; // Snapshots kept in memory while storage is failing
const READ_BATCH_SIZE = 4;
const SLICE_MS = 8; // Longest uninterrupted work while converting the old format

/**
 * @typedef {{t: number, prices: Object<string, [number|null, number|null]>}} Snapshot
 */

/**
 * Get the storage key for a snapshot
 * @param {number} time - Snapshot time in ms
 * @returns {string}
 */
function snapshotKey(time) {
    return `${SNAPSHOT_PREFIX}${time}`;
}

/**
 * Get the snapshot times found in a list of storage keys
 * @param {string[]} keys - Keys of the flippingHistory store
 * @returns {number[]} Times in ms, newest first
 */
function getSnapshotTimes(keys) {
    return keys
        .filter((key) => String(key).startsWith(SNAPSHOT_PREFIX))
        .map((key) => Number(key.slice(SNAPSHOT_PREFIX.length)))
        .sort((a, b) => b - a);
}

class FlipSampler {
    constructor() {
        this.isInitialized = false;
        this.timerRegistry = createTimerRegistry();
        this.history = null; // { "itemHrid:enh": [{ t, a, b }, ...] }, only loaded while the flip UI is open
        this.historyWanted = false;
        this.unsavedSnapshots = []; // Snapshots whose storage write has not succeeded yet
        this.storageQueue = Promise.resolve(); // Storage work runs one task at a time
        this.lastSampledFetchTimestamp = null;
        this._marketListener = null;
    }

    async initialize() {
        if (this.isInitialized) return;
        if (!config.getSetting('market_flippingTool')) return;

        this.isInitialized = true;

        // Runs in the background; snapshots and history loads queue up behind it
        this._enqueue(() => this._migrateLegacyHistory());

        this._marketListener = () => this._maybeSnapshot();
        marketAPI.on(this._marketListener);

        // Keep polling even if nothing else triggers a marketAPI fetch (e.g. player idle
        // outside the marketplace page); fetch() itself no-ops against the 15-min cache.
        const interval = setInterval(() => marketAPI.fetch(), POLL_INTERVAL_MS);
        this.timerRegistry.registerInterval(interval);

        if (marketAPI.isLoaded()) {
            this._maybeSnapshot();
        } else {
            marketAPI.fetch();
        }
    }

    /**
     * Run a storage task after all earlier ones, so snapshots, migration and loads never interleave
     * @param {Function} task - Async task
     * @returns {Promise<*>} The task's result, or undefined if it failed
     */
    async _enqueue(task) {
        const previous = this.storageQueue;
        let release;
        this.storageQueue = new Promise((resolve) => {
            release = resolve;
        });

        await previous;
        try {
            return await task();
        } catch (error) {
            console.error('[FlipSampler] Storage task failed:', error);
            return undefined;
        } finally {
            release();
        }
    }

    /**
     * Take a full-catalog snapshot only when marketAPI has genuinely fetched new data,
     * to avoid re-sampling identical data on every order-book patch notification.
     */
    _maybeSnapshot() {
        if (marketAPI.lastFetchTimestamp === this.lastSampledFetchTimestamp) return;
        this.lastSampledFetchTimestamp = marketAPI.lastFetchTimestamp;
        this._snapshotAllItems();
    }

    /**
     * Record the current price of every item
     * @returns {Promise<void>} Resolves once the snapshot is stored
     */
    async _snapshotAllItems() {
        const marketData = marketAPI.marketData;
        if (!marketData) return;

        const snapshot = { t: Date.now(), prices: {} };

        for (const [itemHrid, byEnh] of Object.entries(marketData)) {
            if (!byEnh || typeof byEnh !== 'object') continue;

            for (const [enh, price] of Object.entries(byEnh)) {
                const ask = typeof price?.a === 'number' && price.a >= 0 ? price.a : null;
                const bid = typeof price?.b === 'number' && price.b >= 0 ? price.b : null;
                if (ask === null && bid === null) continue;

                // Always record a sample per real fetch, even if the price is unchanged from
                // last time — the rolling average needs enough independent observations to be
                // trustworthy, and skipping unchanged prices meant stable-priced items could
                // never accumulate past 1 sample no matter how long the sampler ran.
                snapshot.prices[`${itemHrid}:${enh}`] = [ask, bid];
            }
        }

        if (Object.keys(snapshot.prices).length === 0) return;

        await this._enqueue(async () => {
            this.unsavedSnapshots.push(snapshot);
            if (this.history) {
                this._appendToHistory(snapshot);
            }
            await this._writeUnsavedSnapshots();
            await this._pruneStorage();
        });
    }

    /**
     * Write snapshots that are not in storage yet, keeping any that fail for the next attempt
     */
    async _writeUnsavedSnapshots() {
        const failed = [];
        for (const snapshot of this.unsavedSnapshots) {
            const saved = await storage.set(snapshotKey(snapshot.t), snapshot, STORE_NAME, true);
            if (!saved) failed.push(snapshot);
        }
        this.unsavedSnapshots = failed.slice(-MAX_UNSAVED_SNAPSHOTS);
    }

    /**
     * Add a new snapshot to the loaded history, applying the sample limit and retention
     * @param {Snapshot} snapshot
     */
    _appendToHistory(snapshot) {
        for (const [key, [a, b]] of Object.entries(snapshot.prices)) {
            const series = this.history[key] || (this.history[key] = []);
            series.push({ t: snapshot.t, a, b });
        }

        const cutoff = snapshot.t - RETENTION_MS;
        for (const [key, series] of Object.entries(this.history)) {
            const firstFresh = series.findIndex((sample) => sample.t >= cutoff);
            if (firstFresh === -1) {
                delete this.history[key];
                continue;
            }
            const excess = Math.max(firstFresh, series.length - MAX_SAMPLES_PER_ITEM);
            if (excess > 0) series.splice(0, excess);
        }
    }

    /**
     * Delete expired snapshots and, once enough new ones have built up, thin the old ones
     */
    async _pruneStorage() {
        const cutoff = Date.now() - RETENTION_MS;
        const times = [];
        for (const time of getSnapshotTimes(await storage.getAllKeys(STORE_NAME))) {
            if (time >= cutoff) {
                times.push(time);
            } else {
                await storage.delete(snapshotKey(time), STORE_NAME);
            }
        }

        const thinnedBefore = await storage.get(THINNED_BEFORE_KEY, STORE_NAME, 0);
        const fullCount = times.filter((time) => time >= thinnedBefore).length;
        if (fullCount > MAX_SAMPLES_PER_ITEM + THIN_SLACK) {
            await this._thinOldSnapshots(times);
        }
    }

    /**
     * Drop samples beyond the per-item limit. Most items are in every snapshot, so this empties
     * most of what is older than the newest 300 snapshots; rarely listed items keep their samples.
     * @param {number[]} times - Snapshot times, newest first
     */
    async _thinOldSnapshots(times) {
        const counts = new Map();

        for (let i = 0; i < times.length; i++) {
            const key = snapshotKey(times[i]);
            const snapshot = await storage.get(key, STORE_NAME, null);
            if (!snapshot) continue;

            const entries = Object.entries(snapshot.prices);
            const kept = entries.filter(([itemKey]) => (counts.get(itemKey) || 0) < MAX_SAMPLES_PER_ITEM);
            for (const [itemKey] of kept) {
                counts.set(itemKey, (counts.get(itemKey) || 0) + 1);
            }

            if (kept.length === 0) {
                await storage.delete(key, STORE_NAME);
            } else if (kept.length < entries.length) {
                await storage.set(key, { t: snapshot.t, prices: Object.fromEntries(kept) }, STORE_NAME, true);
            }
        }

        await storage.set(THINNED_BEFORE_KEY, times[MAX_SAMPLES_PER_ITEM - 1], STORE_NAME, true);
    }

    /**
     * Read the old single-record history, regrouped into snapshots
     * @returns {Promise<Snapshot[]|null>} Snapshots, or null if there is no old history
     */
    async _readLegacySnapshots() {
        const keys = await storage.getAllKeys(STORE_NAME);
        if (!keys.includes(LEGACY_HISTORY_KEY)) return null;

        const legacy = await storage.getJSON(LEGACY_HISTORY_KEY, STORE_NAME, null);
        if (!legacy) return null;

        const cutoff = Date.now() - RETENTION_MS;
        const byTime = new Map();
        let sliceStart = Date.now();

        for (const [key, series] of Object.entries(legacy)) {
            for (const sample of series || []) {
                if (!(sample?.t >= cutoff)) continue;
                if (!byTime.has(sample.t)) {
                    byTime.set(sample.t, { t: sample.t, prices: {} });
                }
                byTime.get(sample.t).prices[key] = [sample.a ?? null, sample.b ?? null];
            }

            // Let the page breathe: this is up to 300 samples for each of thousands of items
            if (Date.now() - sliceStart >= SLICE_MS) {
                await new Promise((resolve) => setTimeout(resolve, 0));
                sliceStart = Date.now();
            }
        }

        return [...byTime.values()];
    }

    /**
     * Convert the old single-record history into snapshot records (runs once).
     * The old record is only deleted after every snapshot is confirmed to be in storage. If
     * anything fails or the page closes midway, the next start simply writes the same keys again.
     */
    async _migrateLegacyHistory() {
        const snapshots = await this._readLegacySnapshots();
        if (!snapshots) return;

        for (const snapshot of snapshots) {
            const saved = await storage.set(snapshotKey(snapshot.t), snapshot, STORE_NAME, true);
            if (!saved) {
                console.warn('[FlipSampler] Could not convert price history, will retry on next load');
                return;
            }
        }

        // set() resolves before its transaction commits, so check what actually got stored
        const storedKeys = new Set(await storage.getAllKeys(STORE_NAME));
        if (!snapshots.every((snapshot) => storedKeys.has(snapshotKey(snapshot.t)))) {
            console.warn('[FlipSampler] Could not verify converted price history, will retry on next load');
            return;
        }

        await storage.delete(LEGACY_HISTORY_KEY, STORE_NAME);
    }

    /**
     * Load the full price history into memory. Needed before getHistory()/getAllHistory().
     * @returns {Promise<void>}
     */
    async loadHistory() {
        this.historyWanted = true;
        await this._enqueue(async () => {
            if (this.history || !this.historyWanted) return;

            const history = await this._assembleHistory();
            if (this.historyWanted) {
                this.history = history;
            }
        });

        // Show "no data" rather than loading forever if reading failed
        if (this.historyWanted && !this.history) {
            this.history = {};
        }
    }

    /**
     * Free the loaded history; loadHistory() brings it back from storage
     */
    releaseHistory() {
        this.historyWanted = false;
        this.history = null;
    }

    /**
     * Check if the price history is in memory
     * @returns {boolean}
     */
    isHistoryLoaded() {
        return this.history !== null;
    }

    /**
     * Build the per-item history from the stored snapshots
     * @returns {Promise<Object>} { "itemHrid:enh": [{ t, a, b }, ...] } sorted oldest first
     */
    async _assembleHistory() {
        const cutoff = Date.now() - RETENTION_MS;
        const history = {};

        const addSnapshot = (snapshot) => {
            for (const [key, [a, b]] of Object.entries(snapshot.prices)) {
                const series = history[key] || (history[key] = []);
                if (series.length < MAX_SAMPLES_PER_ITEM) {
                    series.push({ t: snapshot.t, a, b });
                }
            }
        };

        // Snapshots that are not (all) in storage: failed writes, or an old history that failed to convert
        const inMemory = new Map();
        for (const snapshot of [...((await this._readLegacySnapshots()) || []), ...this.unsavedSnapshots]) {
            inMemory.set(snapshot.t, snapshot);
        }

        const storedTimes = getSnapshotTimes(await storage.getAllKeys(STORE_NAME));
        const times = [...new Set([...storedTimes, ...inMemory.keys()])]
            .filter((time) => time >= cutoff)
            .sort((a, b) => b - a);

        // Newest first, so the per-item limit keeps the most recent samples
        for (let i = 0; i < times.length; i += READ_BATCH_SIZE) {
            const batch = await Promise.all(
                times
                    .slice(i, i + READ_BATCH_SIZE)
                    .map((time) => inMemory.get(time) || storage.get(snapshotKey(time), STORE_NAME, null))
            );
            for (const snapshot of batch) {
                if (snapshot) addSnapshot(snapshot);
            }
        }

        for (const series of Object.values(history)) {
            series.reverse();
        }
        return history;
    }

    /**
     * Get the stored price sample history for an item (empty until loadHistory() has finished).
     * @param {string} itemHrid
     * @param {number} [enhancementLevel=0]
     * @returns {Array<{t: number, a: number|null, b: number|null}>}
     */
    getHistory(itemHrid, enhancementLevel = 0) {
        return this.history?.[`${itemHrid}:${enhancementLevel}`] || [];
    }

    /**
     * Get the full history map (all tracked item:enh keys, empty until loadHistory() has finished).
     * @returns {Object}
     */
    getAllHistory() {
        return this.history || {};
    }

    disable() {
        if (this._marketListener) {
            marketAPI.off(this._marketListener);
            this._marketListener = null;
        }
        this.timerRegistry.clearAll();
        this.releaseHistory();
        this.isInitialized = false;
    }
}

const flipSampler = new FlipSampler();
export default flipSampler;
