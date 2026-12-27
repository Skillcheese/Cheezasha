/**
 * Networth Feature - Main Coordinator
 * Manages networth calculation and display updates
 */

import config from '../../core/config.js';
import connectionState from '../../core/connection-state.js';
import dataManager from '../../core/data-manager.js';
import marketAPI from '../../api/marketplace.js';
import { calculateNetworth } from './networth-calculator.js';
import { networthHeaderDisplay, networthInventoryDisplay } from './networth-display.js';
import { createTimerRegistry } from '../../utils/timer-registry.js';
import { createPauseRegistry } from '../../utils/pause-registry.js';
import { createVisibleTask } from '../../utils/visible-task.js';
import networthCache from './networth-cache.js';
import networthHistory from './networth-history.js';
import networthHistoryChart from './networth-history-chart.js';
import { initExclusions } from './networth-exclusions.js';
import networthExclusionPopup from './networth-exclusion-popup.js';

const ITEMS_UPDATE_DELAY = 500; // Lets a burst of inventory changes finish first
const ITEMS_UPDATE_INTERVAL = 15000; // Inventory changes recalculate at most this often

class NetworthFeature {
    constructor() {
        this.isActive = false;
        this.currentData = null;
        this.timerRegistry = createTimerRegistry();
        this.pauseRegistry = null;
        this.priceUpdateHandler = null;
        this.pricingModeHandler = null;
        this.itemsUpdateHandler = null;
        this.priceUpdateDebounceTimer = null;
        this.itemsUpdateTimer = null;
        this.lastRecalculationAt = 0;
        // Nobody sees the result while the tab is hidden, so wait until it is shown
        this.refreshTask = createVisibleTask(() => {
            if (this.isActive && connectionState.isConnected()) {
                this.recalculate();
            }
        });
    }

    /**
     * Initialize the networth feature
     */
    async initialize() {
        if (this.isActive) return;

        // Set reference in display components so they can trigger recalculation
        networthHeaderDisplay.setNetworthFeature(this);
        networthInventoryDisplay.setNetworthFeature(this);

        // Initialize exclusions from storage
        await initExclusions();

        // Initialize header display (always enabled with networth feature)
        if (config.isFeatureEnabled('networth')) {
            networthHeaderDisplay.initialize();
        }

        // Initialize inventory panel display (separate toggle)
        if (config.isFeatureEnabled('inventorySummary')) {
            networthInventoryDisplay.initialize();
        }

        if (!this.pauseRegistry) {
            this.pauseRegistry = createPauseRegistry();
            this.pauseRegistry.register(
                'networth-event-listeners',
                () => this.pauseListeners(),
                () => this.resumeListeners()
            );
        }

        // Set up event-driven updates instead of polling
        this.setupEventListeners();

        // Initial calculation
        if (connectionState.isConnected()) {
            await this.recalculate();
        }

        // Initialize networth history tracker (hourly snapshots for chart)
        if (config.getSetting('networth_historyChart')) {
            networthHistoryChart.setNetworthFeature(this);
            await networthHistory.initialize(this);
        }

        this.isActive = true;
    }

    /**
     * Set up event listeners for automatic updates
     */
    setupEventListeners() {
        // Listen for market price updates
        this.priceUpdateHandler = () => {
            // Debounce price updates to avoid excessive recalculation
            clearTimeout(this.priceUpdateDebounceTimer);
            this.priceUpdateDebounceTimer = setTimeout(() => this.refreshTask.run(), 1000);
        };

        marketAPI.on(this.priceUpdateHandler);

        // Listen for pricing mode changes
        this.pricingModeHandler = () => {
            if (this.isActive && connectionState.isConnected()) {
                networthCache.clear();
                this.recalculate();
            }
        };
        config.onSettingChange('networth_pricingMode', this.pricingModeHandler);

        // Listen for inventory changes
        this.itemsUpdateHandler = () => {
            if (this.itemsUpdateTimer) return;

            const nextAllowedAt = this.lastRecalculationAt + ITEMS_UPDATE_INTERVAL;
            this.itemsUpdateTimer = setTimeout(
                () => {
                    this.itemsUpdateTimer = null;
                    this.refreshTask.run();
                },
                Math.max(ITEMS_UPDATE_DELAY, nextAllowedAt - Date.now())
            );
        };

        dataManager.on('items_updated', this.itemsUpdateHandler);
    }

    /**
     * Drop scheduled recalculations (called when the connection is lost)
     */
    pauseListeners() {
        clearTimeout(this.priceUpdateDebounceTimer);
        clearTimeout(this.itemsUpdateTimer);
        this.itemsUpdateTimer = null;
        this.refreshTask.cancel();
    }

    /**
     * Catch up after a lost connection
     */
    resumeListeners() {
        this.refreshTask.run();
    }

    /**
     * Do a recalculation that is being held back because the tab is hidden, if there is one
     */
    async refreshIfHeldBack() {
        if (this.refreshTask.isPending()) {
            await this.recalculate();
        }
    }

    /**
     * Recalculate networth and update displays
     */
    async recalculate() {
        if (!connectionState.isConnected()) {
            return;
        }

        // Everything scheduled so far is covered by this recalculation
        clearTimeout(this.itemsUpdateTimer);
        this.itemsUpdateTimer = null;
        this.refreshTask.cancel();
        this.lastRecalculationAt = Date.now();

        try {
            // Calculate networth
            const networthData = await calculateNetworth();
            this.currentData = networthData;

            // Update displays
            if (config.isFeatureEnabled('networth')) {
                networthHeaderDisplay.update(networthData);
            }

            if (config.isFeatureEnabled('inventorySummary')) {
                networthInventoryDisplay.update(networthData);
            }

            // Refresh exclusion popup if open (updates amounts after recalculation)
            networthExclusionPopup.refresh(networthData);
        } catch (error) {
            console.error('[Networth] Error calculating networth:', error);
        }
    }

    /**
     * Disable the feature
     */
    disable() {
        this.pauseListeners();

        // Unregister event listeners
        if (this.priceUpdateHandler) {
            marketAPI.off(this.priceUpdateHandler);
            this.priceUpdateHandler = null;
        }

        if (this.pricingModeHandler) {
            config.offSettingChange('networth_pricingMode', this.pricingModeHandler);
            this.pricingModeHandler = null;
        }

        if (this.itemsUpdateHandler) {
            dataManager.off('items_updated', this.itemsUpdateHandler);
            this.itemsUpdateHandler = null;
        }

        if (this.pauseRegistry) {
            this.pauseRegistry.unregister('networth-event-listeners');
            this.pauseRegistry.cleanup();
            this.pauseRegistry = null;
        }

        this.timerRegistry.clearAll();

        networthHeaderDisplay.disable();
        networthInventoryDisplay.disable();
        networthHistory.disable();
        networthHistoryChart.closeModal();
        networthExclusionPopup.close();

        // Clear the enhancement cost cache (character-specific)
        networthCache.clear();

        this.currentData = null;
        this.isActive = false;
    }
}

const networthFeature = new NetworthFeature();

export default networthFeature;
