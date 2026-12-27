/**
 * Timer Registry Utility
 * Centralized registration for intervals and timeouts.
 */

/**
 * Create a timer registry for deterministic teardown.
 * @returns {{
 *   registerInterval: (intervalId: number) => void,
 *   registerTimeout: (timeoutId: number) => void,
 *   clearAll: () => void
 * }} Timer registry API
 */
export function createTimerRegistry() {
    const intervals = [];
    const timeouts = [];

    const registerInterval = (intervalId) => {
        if (!intervalId) {
            console.warn('[TimerRegistry] registerInterval called with invalid interval id');
            return;
        }

        intervals.push(intervalId);
    };

    const registerTimeout = (timeoutId) => {
        if (!timeoutId) {
            console.warn('[TimerRegistry] registerTimeout called with invalid timeout id');
            return;
        }

        timeouts.push(timeoutId);
    };

    const clearAll = () => {
        intervals.forEach((intervalId) => {
            try {
                clearInterval(intervalId);
            } catch (error) {
                console.error('[TimerRegistry] Failed to clear interval:', error);
            }
        });
        intervals.length = 0;

        timeouts.forEach((timeoutId) => {
            try {
                clearTimeout(timeoutId);
            } catch (error) {
                console.error('[TimerRegistry] Failed to clear timeout:', error);
            }
        });
        timeouts.length = 0;
    };

    return {
        registerInterval,
        registerTimeout,
        clearAll,
    };
}

/**
 * Coalesce a burst of calls into one trailing callback. The callback runs `delay` ms after the
 * last call, but never later than `maxWait` ms after the first one, so sustained activity can't
 * postpone it forever.
 * @param {Function} callback - Called without arguments
 * @param {Object} [options]
 * @param {number} [options.delay=100] - Quiet time before the callback runs, in ms
 * @param {number} [options.maxWait=250] - Longest time a call may wait, in ms
 * @returns {{ schedule: () => void, cancel: () => void }}
 */
export function createCoalescedCallback(callback, { delay = 100, maxWait = 250 } = {}) {
    let timer = null;
    let windowStart = 0;

    const run = () => {
        timer = null;
        callback();
    };

    const schedule = () => {
        const now = Date.now();
        if (timer === null) {
            windowStart = now;
        } else {
            // Past the deadline the pending timer is already due; re-arming could starve it
            if (now - windowStart >= maxWait) return;
            clearTimeout(timer);
        }
        timer = setTimeout(run, Math.min(delay, windowStart + maxWait - now));
    };

    const cancel = () => {
        clearTimeout(timer);
        timer = null;
    };

    return { schedule, cancel };
}
