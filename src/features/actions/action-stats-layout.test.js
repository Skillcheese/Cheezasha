import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

import {
    ActionStatsLayout,
    addIndicators,
    buildStatLinesHtml,
    fitText,
    getOverallTitle,
} from './action-stats-layout.js';

const LINES = [
    { color: 'green', text: 'Can produce: 5' },
    { stat: 'profit', color: 'green', text: 'Profit/hr: 1K' },
    { stat: 'exp', color: '#fff', text: 'Exp/hr: 100' },
    { stat: 'overall', color: '#fff', text: 'Eff. XP/hr: 100' },
];

describe('fitText', () => {
    test('uses the largest size that fits', () => {
        expect(fitText(100, (size) => size * 9)).toEqual({ fontSize: 11, scaleX: 1 });
        expect(fitText(100, (size) => size * 11)).toEqual({ fontSize: 9, scaleX: 1 });
    });

    test('squeezes text that is too wide at the smallest size, up to a limit', () => {
        expect(fitText(100, (size) => size * 25)).toEqual({ fontSize: 5, scaleX: 0.8 });
        expect(fitText(100, (size) => size * 100)).toEqual({ fontSize: 5, scaleX: 0.6 });
    });
});

describe('indicators', () => {
    test('marks the best stats and shows the effective XP', () => {
        const texts = addIndicators(LINES, {
            isBestProfit: true,
            isBestExp: true,
            isBestOverall: true,
            effectiveXp: 80,
        }).map((line) => line.text);
        expect(texts).toEqual(['Can produce: 5', 'Profit/hr: 1K 💰', 'Exp/hr: 100 🧠', 'Eff. XP/hr: 80 🏆']);
    });

    test('leaves the lines as they are without indicators', () => {
        expect(addIndicators(LINES, {})).toEqual(LINES);
    });

    test('explains the effective XP of losing actions only', () => {
        const data = { profitPerHour: -500, expPerHour: 100, effectiveXpPerHour: 66 };
        expect(getOverallTitle(data, 1000, 'Milk Cow')).toContain('Ratio: 0.50hr recovery per 1hr action');
        expect(getOverallTitle({ ...data, profitPerHour: 5 }, 1000, 'Milk Cow')).toBe('');
        expect(getOverallTitle(data, null, null)).toBe('');
    });
});

describe('ActionStatsLayout.render', () => {
    let layout;
    let display;
    let htmlWrites;

    beforeEach(() => {
        vi.stubGlobal('requestAnimationFrame', vi.fn().mockReturnValue(1));
        layout = new ActionStatsLayout();
        htmlWrites = [];
        display = {
            style: {},
            querySelector: () => null,
            set innerHTML(html) {
                htmlWrites.push(html);
            },
        };
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test('writes only when the content changes', () => {
        layout.render({}, display, LINES);
        layout.render({}, display, LINES);
        expect(htmlWrites).toEqual([buildStatLinesHtml(LINES)]);

        layout.render({}, display, LINES, 'new title');
        expect(htmlWrites).toHaveLength(2);
    });

    test('hides an empty display and shows it again with unchanged content', () => {
        layout.render({}, display, LINES);
        display.style.display = 'none';
        layout.render({}, display, LINES);
        expect(display.style.display).toBe('block');
        expect(htmlWrites).toHaveLength(1);

        layout.render({}, display, []);
        expect(display.style.display).toBe('none');
    });
});
