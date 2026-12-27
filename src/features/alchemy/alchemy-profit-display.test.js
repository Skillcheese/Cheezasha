import { describe, test, expect, vi, beforeEach } from 'vitest';

import alchemyProfitDisplay from './alchemy-profit-display.js';

vi.mock('../../core/config.js', () => ({ default: {} }));
vi.mock('../../core/dom-observer.js', () => ({ default: {} }));
vi.mock('../../core/data-manager.js', () => ({ default: {} }));
vi.mock('../market/alchemy-profit-calculator.js', () => ({ default: {} }));
vi.mock('./alchemy-profit.js', () => ({ default: {} }));

/** Minimal container and elements: just enough DOM for syncSection() */
function createContainer() {
    const container = {
        children: [],
        insertBefore(element, next) {
            const index = next ? this.children.indexOf(next) : this.children.length;
            this.children.splice(index, 0, element);
            element.parentNode = this;
        },
    };
    return container;
}

function createElement() {
    return {
        parentNode: null,
        classList: { add: () => {} },
        setAttribute: () => {},
        remove() {
            if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((el) => el !== this);
            this.parentNode = null;
        },
        after(element) {
            const { children } = this.parentNode;
            this.parentNode.insertBefore(element, children[children.indexOf(this) + 1] ?? null);
        },
    };
}

describe('AlchemyProfitDisplay.syncSection', () => {
    let container;
    let build;

    const sync = (firstDeps, secondDeps) => {
        const first = alchemyProfitDisplay.syncSection(container, null, 'first', firstDeps, build);
        const second = alchemyProfitDisplay.syncSection(container, first, 'second', secondDeps, build);
        return [first, second];
    };

    beforeEach(() => {
        alchemyProfitDisplay.sections.clear();
        container = createContainer();
        container.insertBefore(createElement(), null);
        build = vi.fn(createElement);
    });

    test('keeps sections whose dependencies are unchanged', () => {
        const before = sync(['a'], [1]);
        expect(sync(['a'], [1])).toEqual(before);
        expect(build).toHaveBeenCalledTimes(2);
    });

    test('rebuilds only the changed section, in its place', () => {
        const [first, second] = sync(['a'], [1]);
        const [newFirst, sameSecond] = sync(['b'], [1]);
        expect(newFirst).not.toBe(first);
        expect(sameSecond).toBe(second);
        expect(container.children.slice(1)).toEqual([newFirst, second]);

        const [, newSecond] = sync(['b'], [2]);
        expect(container.children.slice(1)).toEqual([newFirst, newSecond]);
        expect(build).toHaveBeenCalledTimes(4);
    });

    test('restores a section that was removed from the page', () => {
        const [first] = sync(['a'], [1]);
        first.remove();
        const [newFirst, second] = sync(['a'], [1]);
        expect(container.children.slice(1)).toEqual([newFirst, second]);
    });
});
