import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

import actionPanelSort from './action-panel-sort.js';

vi.mock('../../core/storage.js', () => ({ default: {} }));
vi.mock('../../core/data-manager.js', () => ({ default: { getActionDetails: () => null } }));
vi.mock('../../utils/dom.js', () => ({ dismissTooltips: vi.fn() }));

/** Minimal container: just enough DOM for sortPanelsByProfit() */
function createContainer(names) {
    const container = { children: [], appendCount: 0 };
    const link = (elements) => {
        container.children = elements;
        elements.forEach((el, i) => {
            el.parentElement = container;
            el.previousElementSibling = elements[i - 1] ?? null;
        });
        container.lastElementChild = elements.at(-1) ?? null;
    };
    container.appendChild = (fragment) => {
        container.appendCount++;
        link([...container.children.filter((el) => !fragment.nodes.includes(el)), ...fragment.nodes]);
    };
    link(names.map((name) => ({ name })));
    return container;
}

describe('ActionPanelSort.sortPanelsByProfit', () => {
    beforeEach(() => {
        vi.stubGlobal('document', {
            querySelector: () => null,
            createDocumentFragment: () => ({
                nodes: [],
                appendChild(node) {
                    this.nodes.push(node);
                },
            }),
        });
        actionPanelSort.panels.clear();
        actionPanelSort.sortMode = 'profit';
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test('moves tiles only when their order changes', () => {
        const container = createContainer(['other', 'low', 'high']);
        const [, low, high] = container.children;
        actionPanelSort.registerPanel(low, '/actions/low', 1);
        actionPanelSort.registerPanel(high, '/actions/high', 2);
        const names = () => container.children.map((el) => el.name);

        actionPanelSort.sortPanelsByProfit();
        expect(names()).toEqual(['other', 'high', 'low']);
        expect(container.appendCount).toBe(1);

        actionPanelSort.sortPanelsByProfit();
        expect(container.appendCount).toBe(1);

        actionPanelSort.updateProfit(low, 3);
        actionPanelSort.sortPanelsByProfit();
        expect(names()).toEqual(['other', 'low', 'high']);
        expect(container.appendCount).toBe(2);
    });

    test('moves sorted tiles behind elements that were added after them', () => {
        const container = createContainer(['tile', 'other']);
        actionPanelSort.registerPanel(container.children[0], '/actions/tile', 1);

        actionPanelSort.sortPanelsByProfit();
        expect(container.children.map((el) => el.name)).toEqual(['other', 'tile']);
    });
});
