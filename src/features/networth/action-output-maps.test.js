import { describe, expect, test } from 'vitest';
import { getAnyOutputActions, getPrimaryOutputActions } from './action-output-maps.js';

const first = { outputItems: [{ itemHrid: 'a', count: 2 }, { itemHrid: 'b' }] };
const second = { outputItems: [{ itemHrid: 'b', count: 5 }] };
const third = { outputItems: [{ itemHrid: 'a', count: 9 }] };
const actionDetailMap = { first, noOutputs: { outputItems: null }, empty: { outputItems: [] }, second, third };

describe('action output maps', () => {
    test('primary map only matches the first output, first action wins', () => {
        const map = getPrimaryOutputActions(actionDetailMap);
        expect(map.get('a')).toBe(first);
        expect(map.get('b')).toBe(second);
        expect(map.get('c')).toBeUndefined();
    });

    test('any-output map matches every output with its count, first action wins', () => {
        const map = getAnyOutputActions(actionDetailMap);
        expect(map.get('a')).toEqual({ action: first, outputCount: 2 });
        expect(map.get('b')).toEqual({ action: first, outputCount: 1 });
    });

    test('caches per actionDetailMap object and tolerates a missing one', () => {
        expect(getPrimaryOutputActions(actionDetailMap)).toBe(getPrimaryOutputActions(actionDetailMap));
        expect(getPrimaryOutputActions({ second }).get('a')).toBeUndefined();
        expect(getAnyOutputActions(undefined).size).toBe(0);
    });
});
