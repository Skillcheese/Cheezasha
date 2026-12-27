import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

import dataManager from './data-manager.js';
import featureRegistry from './feature-registry.js';

vi.mock('./config.js', () => ({
    default: {
        isFeatureEnabled: () => true,
        clearSettingsCache: vi.fn(),
        loadSettings: vi.fn(async () => {}),
        applyColorSettings: vi.fn(),
    },
}));
vi.mock('./data-manager.js', () => ({
    default: { on: vi.fn(), getIsCharacterSwitching: () => false },
}));
vi.mock('../utils/performance-monitor.js', () => ({ default: { snapshot: vi.fn() } }));

/** Block the thread long enough that the next feature starts in a new slice */
function block() {
    const end = performance.now() + 15;
    while (performance.now() < end);
}

describe('feature initialization', () => {
    let log;
    let handlers;
    let onInit;

    beforeEach(() => {
        log = [];
        onInit = () => {};
        featureRegistry.replaceFeatures(
            ['a', 'b', 'c'].map((key) => ({
                key,
                name: key,
                initialize: () => {
                    log.push(`init ${key}`);
                    onInit(key);
                    block();
                },
                cleanup: () => log.push(`cleanup ${key}`),
            }))
        );
        featureRegistry.setupCharacterSwitchHandler();
        handlers = Object.fromEntries(dataManager.on.mock.calls.slice(-2));
    });

    afterEach(async () => {
        await handlers.character_switching();
    });

    test('keeps the order and lets other tasks run in between', async () => {
        setTimeout(() => log.push('other task'), 0);
        expect(await featureRegistry.initializeFeatures()).toBe(true);

        expect(log.filter((entry) => entry.startsWith('init'))).toEqual(['init a', 'init b', 'init c']);
        expect(log.indexOf('other task')).toBeLessThan(log.indexOf('init c'));
    });

    test('a character switch stops the running initialization, and initializes everything again', async () => {
        let switched;
        onInit = (key) => {
            if (key !== 'a' || switched) return;
            switched = new Promise((resolve) => {
                setTimeout(() => {
                    handlers.character_switching();
                    resolve(handlers.character_switched());
                }, 0);
            });
        };

        expect(await featureRegistry.initializeFeatures()).toBe(false);
        await switched;
        const lastCleanup = log.findLastIndex((entry) => entry.startsWith('cleanup'));
        expect(log.slice(lastCleanup + 1)).toEqual(['init a', 'init b', 'init c']);
    });

    test('a switch during the re-initialization of another switch is not lost', async () => {
        let hasSwitchedAgain = false;
        onInit = (key) => {
            if (key !== 'a' || hasSwitchedAgain) return;
            hasSwitchedAgain = true;
            setTimeout(() => {
                handlers.character_switching();
                handlers.character_switched();
            }, 0);
        };

        handlers.character_switching();
        await handlers.character_switched();
        const lastCleanup = log.findLastIndex((entry) => entry.startsWith('cleanup'));
        expect(lastCleanup).toBeGreaterThan(0);
        expect(log.slice(lastCleanup + 1)).toEqual(['init a', 'init b', 'init c']);
    });
});
