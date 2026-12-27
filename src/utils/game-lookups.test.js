import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

import dataManager from '../core/data-manager.js';
import { findFibersForElements, getActionHridFromName, getItemHridFromName } from './game-lookups.js';

vi.mock('../core/data-manager.js', () => ({
    default: { getInitClientData: vi.fn() },
}));

describe('name lookups', () => {
    beforeEach(() => {
        dataManager.getInitClientData.mockReturnValue({
            actionDetailMap: {
                '/actions/a': { name: 'Milk Cow' },
                '/actions/b': { name: 'Milk Cow' },
                '/actions/refined': { name: 'Sword (R)' },
            },
            itemDetailMap: {
                '/items/star': { name: 'Bow ★' },
                '/items/both_r': { name: 'Axe (R)' },
                '/items/both_star': { name: 'Axe ★' },
            },
        });
    });

    test('returns the first entry for duplicate names', () => {
        expect(getActionHridFromName('Milk Cow')).toBe('/actions/a');
    });

    test('falls back to the other refined notation', () => {
        expect(getActionHridFromName('Sword ★')).toBe('/actions/refined');
        expect(getItemHridFromName('Bow (R)')).toBe('/items/star');
    });

    test('prefers the exact name over the other notation', () => {
        expect(getItemHridFromName('Axe ★')).toBe('/items/both_star');
        expect(getItemHridFromName('Axe (R)')).toBe('/items/both_r');
    });

    test('returns null for unknown names and missing game data', () => {
        expect(getItemHridFromName('Nothing')).toBeNull();
        dataManager.getInitClientData.mockReturnValue(null);
        expect(getItemHridFromName('Bow ★')).toBeNull();
    });

    test('follows new game data', () => {
        expect(getActionHridFromName('New')).toBeNull();
        dataManager.getInitClientData.mockReturnValue({ actionDetailMap: { '/actions/new': { name: 'New' } } });
        expect(getActionHridFromName('New')).toBe('/actions/new');
    });
});

describe('findFibersForElements', () => {
    const setRoot = (root) => {
        vi.stubGlobal('document', { getElementById: () => ({ _reactRootContainer: { current: root } }) });
    };

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test('finds several elements, the first match in child-then-sibling order', () => {
        const a = {};
        const b = {};
        const deep = { stateNode: a, id: 'deep' };
        const later = { stateNode: a, id: 'later' };
        const other = { stateNode: b, sibling: later };
        setRoot({ child: { child: deep, sibling: other } });

        const fibers = findFibersForElements([a, b, {}]);
        expect(fibers.get(a)).toBe(deep);
        expect(fibers.get(b)).toBe(other);
        expect(fibers.size).toBe(2);
    });

    test('handles sibling lists longer than the call stack', () => {
        const target = {};
        let fiber = { stateNode: target };
        for (let i = 0; i < 200000; i++) fiber = { sibling: fiber };
        setRoot({ child: fiber });

        expect(findFibersForElements([target]).has(target)).toBe(true);
    });

    test('returns nothing without a React root', () => {
        vi.stubGlobal('document', { getElementById: () => null });
        expect(findFibersForElements([{}]).size).toBe(0);
    });
});
