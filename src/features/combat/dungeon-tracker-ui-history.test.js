import { beforeEach, describe, expect, test, vi } from 'vitest';

const { storage } = vi.hoisted(() => ({ storage: { getRunsSnapshot: vi.fn() } }));

vi.mock('./dungeon-tracker-storage.js', () => ({ default: storage }));
vi.mock('../../core/config.js', () => ({ default: { getSettingValue: (key, fallback) => fallback } }));
vi.mock('../../utils/formatters.js', () => ({ formatDateTime: () => 'date' }));

const { default: DungeonTrackerUIHistory } = await import('./dungeon-tracker-ui-history.js');

const runs = [{ timestamp: '2026-01-01T00:00:00.000Z', duration: 1000, teamKey: 'A,B', dungeonName: 'Den' }];

let state;
let history;
const container = { querySelector: (selector) => (selector === '#mwi-dt-run-list' ? container.runList : null) };

describe('run history update', () => {
    beforeEach(() => {
        container.runList = { innerHTML: '' };
        storage.getRunsSnapshot.mockResolvedValue(runs);
        state = {
            isRunHistoryExpanded: false,
            filterDungeon: 'all',
            filterTeam: 'all',
            groupBy: 'team',
            expandedGroups: new Set(),
        };
        history = new DungeonTrackerUIHistory(state, (ms) => String(ms));
        history.renderGroupedRuns = vi.fn();
        history.updateFilterDropdowns = vi.fn();
    });

    test('refreshes filters while collapsed, and builds the list on expanding', async () => {
        await history.update(container);
        await history.update(container);
        expect(history.renderGroupedRuns).not.toHaveBeenCalled();
        expect(history.updateFilterDropdowns).toHaveBeenCalledTimes(1);

        state.isRunHistoryExpanded = true;
        await history.update(container);
        await history.update(container);
        expect(history.renderGroupedRuns).toHaveBeenCalledTimes(1);
    });

    test('rebuilds when runs, a filter or the grouping change', async () => {
        state.isRunHistoryExpanded = true;
        await history.update(container);

        storage.getRunsSnapshot.mockResolvedValue([...runs, ...runs]);
        await history.update(container);
        state.groupBy = 'dungeon';
        await history.update(container);
        state.filterDungeon = 'Den';
        await history.update(container);
        expect(history.renderGroupedRuns).toHaveBeenCalledTimes(4);

        state.filterTeam = 'nobody';
        await history.update(container);
        expect(container.runList.innerHTML).toContain('No runs match filters');
    });
});
