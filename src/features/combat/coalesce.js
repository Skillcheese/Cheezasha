/**
 * Call Coalescing
 * For domObserver handlers that ignore the element they receive and refresh everything:
 * the observer calls them once per matching element, so a list of 300 icons would trigger
 * 300 identical refreshes.
 */

/**
 * Wrap a function so that any number of calls made in one go run it only once, right after
 * the current task and before the browser paints.
 * @param {Function} fn - Function to run (called without arguments)
 * @returns {Function & {cancel: Function}} Wrapped function; cancel() drops a run that is still due
 */
export function coalesce(fn) {
    let isDue = false;

    const schedule = () => {
        if (isDue) return;
        isDue = true;
        queueMicrotask(() => {
            if (!isDue) return;
            isDue = false;
            fn();
        });
    };
    schedule.cancel = () => {
        isDue = false;
    };

    return schedule;
}
