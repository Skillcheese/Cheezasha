import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../core/storage.js', () => ({
    default: { getJSON: async (_key, _store, fallback) => fallback, setJSON: async () => {}, get: async () => null },
}));
vi.mock('../core/config.js', () => ({ default: { getSetting: () => true, Z_FLOATING_PANEL: 1100 } }));
vi.mock('../core/data-manager.js', () => ({
    default: { on: () => {}, off: () => {}, getCurrentCharacterId: () => 1, getInitClientData: () => null },
}));
vi.mock('../core/websocket.js', () => ({ default: { on: () => {}, off: () => {} } }));
vi.mock('../api/marketplace.js', () => ({ default: { on: () => {}, off: () => {} } }));

// Import a module again as a separate copy, like another library of the production build has
async function importCopy(load) {
    vi.resetModules();
    return load();
}

describe('state shared between library copies', () => {
    beforeEach(() => {
        delete globalThis.__cheezashaShared;
    });

    it.each([
        ['loadout snapshots', () => import('../features/combat/loadout-snapshot.js')],
        ['scroll simulator', () => import('../features/combat/scroll-simulator.js')],
        ['action panel sort', () => import('../features/actions/action-panel-sort.js')],
        ['expected value calculator', () => import('../features/market/expected-value-calculator.js')],
    ])('has one instance of the %s', async (_name, load) => {
        const first = await importCopy(load);
        const second = await importCopy(load);
        expect(second).not.toBe(first);
        expect(second.default).toBe(first.default);
    });

    it('applies custom prices in every copy as soon as they are set', async () => {
        const load = () => import('../features/settings/custom-price-overrides.js');
        const calculations = await importCopy(load);
        await calculations.initCustomPriceOverrides();
        const settings = await importCopy(load);
        await settings.setCustomPriceOverride('/items/egg', 0, 5, 7);
        expect(calculations.getCustomPrice('/items/egg', 0, 'sell')).toBe(7);
    });

    it('brings a panel in front of the panels of other copies', async () => {
        const load = () => import('./panel-z-index.js');
        const [first, second] = [await importCopy(load), await importCopy(load)];
        const other = { style: { zIndex: '1150' } };
        const panel = { style: {} };
        first.registerFloatingPanel(other);
        second.registerFloatingPanel(panel);
        second.bringPanelToFront(panel);
        expect(panel.style.zIndex).toBe('1151');
    });
});
