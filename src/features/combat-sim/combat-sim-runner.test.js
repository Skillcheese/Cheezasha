import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const settings = vi.hoisted(() => ({ maxThreads: 0 }));

vi.mock('./combat-sim-worker-entry.js?worker', () => ({ default: '' }));
vi.mock('../../core/config.js', () => ({ default: { getSettingValue: () => settings.maxThreads } }));

import { getMaxBatchWorkers, getMaxWorkers, getThreadLimit } from './combat-sim-runner.js';

describe('simulation threads', () => {
    beforeEach(() => {
        settings.maxThreads = 0;
    });
    afterEach(() => vi.unstubAllGlobals());

    // cores, limit, single simulation, batch
    it.each([
        [1, 1, 1, 1],
        [2, 1, 1, 1],
        [4, 3, 3, 3],
        [8, 7, 4, 7],
        [32, 31, 4, 16],
    ])('leaves one of %i cores free by default', (cores, limit, single, batch) => {
        vi.stubGlobal('navigator', { hardwareConcurrency: cores });
        expect([getThreadLimit(), getMaxWorkers(), getMaxBatchWorkers()]).toEqual([limit, single, batch]);
    });

    it('uses all cores if the setting asks for it', () => {
        vi.stubGlobal('navigator', { hardwareConcurrency: 8 });
        settings.maxThreads = 32;
        expect([getThreadLimit(), getMaxWorkers(), getMaxBatchWorkers()]).toEqual([8, 8, 8]);
    });
});
