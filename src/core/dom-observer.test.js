/**
 * Tests for DOMObserver debounce behavior
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../utils/performance-monitor.js', () => ({
    default: { enabled: false, record: vi.fn() },
}));

describe('DOMObserver debounce', () => {
    let domObserver;

    beforeEach(async () => {
        vi.useFakeTimers();
        // Re-import fresh instance each test
        vi.resetModules();
        const mod = await import('./dom-observer.js');
        domObserver = mod.default;
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    test('queues one pending entry per event, coalesced into a single timer', () => {
        const nodes = [];
        for (let i = 0; i < 1000; i++) {
            nodes.push({ id: i });
        }

        const handler = { name: 'test-handler', debounce: true, debounceDelay: 50 };

        for (const node of nodes) {
            domObserver.debouncedCallback(handler, node, {});
        }

        // Every event is queued (so a matching node is never dropped), but only one timer runs.
        expect(domObserver.debouncedPending.get('test-handler').length).toBe(1000);
        expect(domObserver.debounceTimers.size).toBe(1);
    });

    test('callback fires for every node queued during the window, in order', () => {
        const callback = vi.fn();
        const handler = { name: 'test-latest', debounce: true, debounceDelay: 50, callback };

        const first = { id: 'first' };
        const last = { id: 'last' };

        domObserver.debouncedCallback(handler, first, { type: 'childList' });
        domObserver.debouncedCallback(handler, last, { type: 'childList' });

        vi.runAllTimers();

        expect(callback).toHaveBeenCalledTimes(2);
        expect(callback).toHaveBeenNthCalledWith(1, first, { type: 'childList' });
        expect(callback).toHaveBeenNthCalledWith(2, last, { type: 'childList' });
    });

    test('two handlers maintain independent latest values', () => {
        const cbA = vi.fn();
        const cbB = vi.fn();
        const handlerA = { name: 'handler-a', debounce: true, debounceDelay: 50, callback: cbA };
        const handlerB = { name: 'handler-b', debounce: true, debounceDelay: 50, callback: cbB };

        const nodeA = { id: 'a' };
        const nodeB = { id: 'b' };

        domObserver.debouncedCallback(handlerA, nodeA, {});
        domObserver.debouncedCallback(handlerB, nodeB, {});

        vi.runAllTimers();

        expect(cbA).toHaveBeenCalledWith(nodeA, {});
        expect(cbB).toHaveBeenCalledWith(nodeB, {});
    });

    test('unregistering before timer fires cancels callback and clears state', async () => {
        const callback = vi.fn();
        const node = { id: 'x' };

        const unregister = domObserver.register('cancel-test', callback, { debounce: true, debounceDelay: 50 });

        // Simulate a debounced event by calling debouncedCallback directly
        const handler = domObserver.handlers.find((h) => h.name === 'cancel-test');
        domObserver.debouncedCallback(handler, node, {});

        unregister();

        vi.runAllTimers();

        expect(callback).not.toHaveBeenCalled();
        expect(domObserver.debouncedPending.has('cancel-test')).toBe(false);
        expect(domObserver.debounceTimers.has('cancel-test')).toBe(false);
    });

    test('stop() clears all pending debounce state', () => {
        const handlerA = { name: 'stop-a', debounce: true, debounceDelay: 50, callback: vi.fn() };
        const handlerB = { name: 'stop-b', debounce: true, debounceDelay: 50, callback: vi.fn() };

        domObserver.debouncedCallback(handlerA, {}, {});
        domObserver.debouncedCallback(handlerB, {}, {});

        domObserver.stop();

        expect(domObserver.debounceTimers.size).toBe(0);
        expect(domObserver.debouncedPending.size).toBe(0);
    });
});

describe('DOMObserver.onClass filtering', () => {
    const makeNode = (className, descendantClasses = []) => {
        const children = descendantClasses.map((value) => ({ getAttribute: () => value }));
        return {
            nodeType: 1,
            className,
            childElementCount: children.length,
            querySelectorAll: vi.fn((selector) => {
                if (selector === '[class]') return children;
                const target = selector.match(/"(.*)"/)[1];
                return children.filter((child) => child.getAttribute().includes(target));
            }),
        };
    };

    let domObserver;
    let dispatch;

    beforeEach(async () => {
        vi.resetModules();
        vi.stubGlobal('document', { body: {} });
        vi.stubGlobal('Node', { ELEMENT_NODE: 1 });
        vi.stubGlobal(
            'MutationObserver',
            class {
                constructor(callback) {
                    dispatch = (...nodes) => callback([{ addedNodes: nodes }]);
                }
                observe() {}
            }
        );
        domObserver = (await import('./dom-observer.js')).default;
        domObserver.start();
    });

    afterEach(() => vi.unstubAllGlobals());

    test('reads a subtree once however many handlers do not match it', () => {
        const callback = vi.fn();
        for (let i = 0; i < 100; i++) domObserver.onClass(`handler-${i}`, `Missing_${i}`, callback);
        const node = makeNode('Panel', ['Row_a', 'Row_b']);

        dispatch(node);

        expect(node.querySelectorAll).toHaveBeenCalledTimes(1);
        expect(callback).not.toHaveBeenCalled();
    });

    test('finds the node itself and matching descendants by partial class', () => {
        const callback = vi.fn();
        domObserver.onClass('tiles', ['Tile_tile', 'Other'], callback);
        const self = makeNode('Tile_tile__x1');
        const container = makeNode('Grid', ['Tile_tile__x1 big', 'Row', 'Tile_tile__x1']);

        dispatch(self, container, makeNode('Unrelated'));

        expect(callback).toHaveBeenCalledTimes(3);
        expect(callback).toHaveBeenNthCalledWith(1, self);
    });

    test('does not reuse class names of a previous dispatch of the same node', () => {
        const callback = vi.fn();
        domObserver.onClass('late', 'Late', callback);
        const node = makeNode('Panel', ['Row']);
        dispatch(node);

        node.querySelectorAll = makeNode('Panel', ['Late_child']).querySelectorAll;
        dispatch(node);

        expect(callback).toHaveBeenCalledTimes(1);
    });
});
