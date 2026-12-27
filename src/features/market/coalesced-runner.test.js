import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../../utils/dom-observer-helpers.js', () => ({ createMutationWatcher: vi.fn() }));

const { createCoalescedRunner } = await import('./coalesced-runner.js');

describe('createCoalescedRunner', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    test('runs once after a burst settles', () => {
        const callback = vi.fn();
        const runner = createCoalescedRunner(callback);
        runner.schedule();
        vi.advanceTimersByTime(50);
        runner.schedule();
        vi.advanceTimersByTime(99);
        expect(callback).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(callback).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(1000);
        expect(callback).toHaveBeenCalledTimes(1);
    });

    test('continuous triggers cannot postpone it past maxWait', () => {
        const callback = vi.fn();
        const runner = createCoalescedRunner(callback);
        for (let elapsed = 0; elapsed < 250; elapsed += 10) {
            runner.schedule();
            vi.advanceTimersByTime(10);
        }
        expect(callback).toHaveBeenCalledTimes(1);
    });

    test('cancel drops a pending run', () => {
        const callback = vi.fn();
        const runner = createCoalescedRunner(callback);
        runner.schedule();
        runner.cancel();
        vi.advanceTimersByTime(1000);
        expect(callback).not.toHaveBeenCalled();
        runner.schedule();
        vi.advanceTimersByTime(100);
        expect(callback).toHaveBeenCalledTimes(1);
    });
});
