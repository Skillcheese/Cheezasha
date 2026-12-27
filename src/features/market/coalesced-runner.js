/**
 * Coalesced Runner
 * Runs a callback once after a burst of triggers (e.g. page-wide mutation batches).
 * Uses timers rather than requestAnimationFrame, which stops firing in hidden tabs.
 */

import { createMutationWatcher } from '../../utils/dom-observer-helpers.js';

/**
 * Create a coalesced version of a callback
 * @param {Function} callback - Work to run after triggers settle
 * @param {number} delay - Quiet time to wait for, in ms
 * @param {number} maxWait - Longest a pending run can be pushed back by new triggers, in ms
 * @returns {{schedule: Function, cancel: Function}} schedule() requests a run, cancel() drops a pending one
 */
export function createCoalescedRunner(callback, delay = 100, maxWait = 250) {
    let timer = null;
    let firstTriggerAt = 0;

    const run = () => {
        timer = null;
        callback();
    };

    return {
        schedule: () => {
            const now = Date.now();
            if (timer === null) {
                firstTriggerAt = now;
            } else {
                clearTimeout(timer);
            }
            const remaining = Math.max(0, firstTriggerAt + maxWait - now);
            timer = setTimeout(run, Math.min(delay, remaining));
        },
        cancel: () => {
            clearTimeout(timer);
            timer = null;
        },
    };
}

/**
 * Watch document.body for added/removed elements and run a callback once per burst of changes
 * @param {Function} callback - Work to run after changes settle
 * @returns {Function} Unwatch function (also drops a pending run)
 */
export function watchBodyCoalesced(callback) {
    const runner = createCoalescedRunner(callback);
    const unwatch = createMutationWatcher(document.body, runner.schedule, { childList: true, subtree: true });
    return () => {
        unwatch();
        runner.cancel();
    };
}
