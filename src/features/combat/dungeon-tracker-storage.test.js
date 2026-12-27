import { beforeEach, describe, expect, test, vi } from 'vitest';

const { stored, storage } = vi.hoisted(() => {
    const stored = { runs: null };
    return {
        stored,
        storage: {
            // IndexedDB hands out a copy on every read
            getJSON: vi.fn(async (key, store, fallback) =>
                stored.runs === null ? fallback : structuredClone(stored.runs)
            ),
            setJSON: vi.fn(async (key, runs) => {
                stored.runs = structuredClone(runs);
                return true;
            }),
        },
    };
});

vi.mock('../../core/storage.js', () => ({ default: storage }));
vi.mock('../../core/data-manager.js', () => ({ default: {} }));

const channels = [];
class FakeBroadcastChannel {
    constructor() {
        this.postMessage = vi.fn();
        channels.push(this);
    }
}
vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);

const { default: dungeonTrackerStorage } = await import('./dungeon-tracker-storage.js');

const run = (timestamp, duration = 1000) => ({ timestamp, duration, teamKey: 'A,B', dungeonName: 'Den' });

describe('dungeon runs snapshot', () => {
    beforeEach(() => {
        stored.runs = [run('2026-01-01T00:00:00.000Z')];
        dungeonTrackerStorage.invalidateRunsSnapshot();
        storage.getJSON.mockClear();
    });

    test('reads storage once and returns the same array until runs change', async () => {
        const first = await dungeonTrackerStorage.getRunsSnapshot();
        expect(await dungeonTrackerStorage.getRunsSnapshot()).toBe(first);
        expect(storage.getJSON).toHaveBeenCalledTimes(1);
    });

    test('saving a run refreshes the snapshot and tells other tabs', async () => {
        const first = await dungeonTrackerStorage.getRunsSnapshot();
        await dungeonTrackerStorage.saveTeamRun('A,B', run('2026-01-02T00:00:00.000Z'));

        const second = await dungeonTrackerStorage.getRunsSnapshot();
        expect(second).not.toBe(first);
        expect(second).toHaveLength(2);
        expect(first).toHaveLength(1);
        expect(channels[0].postMessage).toHaveBeenCalled();
    });

    test('a change in another tab refreshes the snapshot', async () => {
        await dungeonTrackerStorage.getRunsSnapshot();
        stored.runs = [];
        channels[0].onmessage();
        expect(await dungeonTrackerStorage.getRunsSnapshot()).toEqual([]);
    });

    test('a read overtaken by a change is not kept', async () => {
        const pending = dungeonTrackerStorage.getRunsSnapshot();
        stored.runs = [run('2026-01-03T00:00:00.000Z')];
        dungeonTrackerStorage.invalidateRunsSnapshot();
        expect(await pending).toEqual(stored.runs);
    });

    test('nothing stored gives one stable empty array and keeps checking', async () => {
        stored.runs = null;
        const empty = await dungeonTrackerStorage.getRunsSnapshot();
        expect(empty).toEqual([]);
        expect(await dungeonTrackerStorage.getRunsSnapshot()).toBe(empty);

        stored.runs = [run('2026-01-04T00:00:00.000Z')];
        expect(await dungeonTrackerStorage.getRunsSnapshot()).toHaveLength(1);
    });

    test('getAllRuns returns a private copy', async () => {
        const snapshot = await dungeonTrackerStorage.getRunsSnapshot();
        const copy = await dungeonTrackerStorage.getAllRuns();
        copy.length = 0;
        expect(snapshot).toHaveLength(1);
    });
});
