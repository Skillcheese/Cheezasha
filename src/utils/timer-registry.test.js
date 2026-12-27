import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

import { createCoalescedCallback } from './timer-registry.js';

describe('createCoalescedCallback', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    test('runs once, after the last call of a burst', () => {
        const callback = vi.fn();
        const { schedule } = createCoalescedCallback(callback);

        schedule();
        vi.advanceTimersByTime(80);
        schedule();
        vi.advanceTimersByTime(99);
        expect(callback).not.toHaveBeenCalled();

        vi.advanceTimersByTime(1);
        expect(callback).toHaveBeenCalledTimes(1);
    });

    test('does not wait longer than maxWait under sustained calls', () => {
        const callback = vi.fn();
        const { schedule } = createCoalescedCallback(callback);

        for (let elapsed = 0; elapsed < 1000; elapsed += 10) {
            schedule();
            vi.advanceTimersByTime(10);
        }
        expect(callback).toHaveBeenCalledTimes(4);
    });

    test('waits for the last call when maxWait is unlimited', () => {
        const callback = vi.fn();
        const { schedule } = createCoalescedCallback(callback, { delay: 150, maxWait: Infinity });

        for (let i = 0; i < 20; i++) {
            schedule();
            vi.advanceTimersByTime(100);
        }
        expect(callback).not.toHaveBeenCalled();

        vi.advanceTimersByTime(50);
        expect(callback).toHaveBeenCalledTimes(1);
    });

    test('cancel drops the pending call but allows new ones', () => {
        const callback = vi.fn();
        const { schedule, cancel } = createCoalescedCallback(callback);

        schedule();
        cancel();
        vi.advanceTimersByTime(500);
        expect(callback).not.toHaveBeenCalled();

        schedule();
        vi.advanceTimersByTime(100);
        expect(callback).toHaveBeenCalledTimes(1);
    });
});
