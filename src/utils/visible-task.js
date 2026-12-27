/**
 * Visible Task
 * Holds back display work while the tab is hidden and runs it once when the tab is shown again.
 */

/**
 * @param {Function} task - Work that only matters while the page can be seen (called without arguments)
 * @returns {{run: Function, cancel: Function, isPending: Function}} run() does the work now, or once the
 *  hidden tab is shown; cancel() drops held back work; isPending() tells if there is any
 */
export function createVisibleTask(task) {
    let isPending = false;

    const onVisibilityChange = () => {
        if (document.hidden) return;
        document.removeEventListener('visibilitychange', onVisibilityChange);
        // A separate timer per task, so the page can respond between them
        setTimeout(() => {
            if (!isPending) return;
            isPending = false;
            task();
        }, 0);
    };

    const cancel = () => {
        isPending = false;
        document.removeEventListener('visibilitychange', onVisibilityChange);
    };

    const run = () => {
        if (document.hidden) {
            isPending = true;
            document.addEventListener('visibilitychange', onVisibilityChange);
            return;
        }
        cancel();
        task();
    };

    return { run, cancel, isPending: () => isPending };
}
