import { describe, expect, test, vi } from 'vitest';
import { coalesce } from './coalesce.js';

describe('coalesce', () => {
    test('runs once for many calls made together, and again for later calls', async () => {
        const fn = vi.fn();
        const run = coalesce(fn);

        for (let i = 0; i < 300; i++) run();
        expect(fn).not.toHaveBeenCalled();
        await Promise.resolve();
        expect(fn).toHaveBeenCalledTimes(1);

        run();
        await Promise.resolve();
        expect(fn).toHaveBeenCalledTimes(2);
    });

    test('cancel drops a run that is still due', async () => {
        const fn = vi.fn();
        const run = coalesce(fn);

        run();
        run.cancel();
        await Promise.resolve();
        expect(fn).not.toHaveBeenCalled();
    });

    test('keeps working after the function throws', () => {
        // The microtask is captured instead of run, so the error stays inside this test
        const queued = [];
        vi.stubGlobal('queueMicrotask', (task) => queued.push(task));
        const run = coalesce(() => {
            throw new Error('boom');
        });

        run();
        expect(queued[0]).toThrow('boom');
        run();
        expect(queued).toHaveLength(2);
        vi.unstubAllGlobals();
    });
});
