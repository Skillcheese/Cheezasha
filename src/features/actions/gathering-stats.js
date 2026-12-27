/**
 * Gathering Stats Display Module
 *
 * Shows profit/hr and exp/hr on gathering action tiles
 * (foraging, woodcutting, milking)
 */

import dataManager from '../../core/data-manager.js';
import domObserver from '../../core/dom-observer.js';
import config from '../../core/config.js';
import actionPanelSort from './action-panel-sort.js';
import actionFilter from './action-filter.js';
import { ActionStatsLayout, addIndicators, getOverallTitle } from './action-stats-layout.js';
import { calculateGatheringProfit } from './gathering-profit.js';
import { formatKMB } from '../../utils/formatters.js';
import { calculateExpPerHour } from '../../utils/experience-calculator.js';
import { getActionHridFromName } from '../../utils/game-lookups.js';
import { getGlobalProfitAnchor } from '../../utils/tea-optimizer.js';
import { withSharedActionContext } from '../../utils/action-context.js';
import { createVisibleTask } from '../../utils/visible-task.js';

// Rank used for the gold-neutral recovery anchor: the Nth-best profit/hr among visible actions
// rather than the single best, so one outlier-priced item doesn't dictate the recovery bar alone.
const PROFIT_ANCHOR_RANK = 10;

class GatheringStats {
    constructor() {
        this.actionElements = new Map(); // actionPanel → {actionHrid, displayElement}
        this.unregisterObserver = null;
        this.itemsUpdatedHandler = null;
        this.actionCompletedHandler = null;
        this.consumablesUpdatedHandler = null; // Handler for tea/drink changes
        this.characterSwitchingHandler = null; // Handler for character switch cleanup
        this.pricingModeHandler = null; // Handler for pricing mode changes
        this.showProfitPerHourHandler = null;
        this.showExpPerHourHandler = null;
        this.isInitialized = false;
        this.itemsUpdatedDebounceTimer = null; // Debounce timer for items_updated events
        this.refreshTask = createVisibleTask(() => this.updateAllStats());
        this.consumablesUpdatedDebounceTimer = null; // Debounce timer for consumables_updated events
        this.indicatorUpdateDebounceTimer = null; // Debounce timer for indicator rendering
        this.DEBOUNCE_DELAY = 300; // 300ms debounce for event handlers
        this.layout = new ActionStatsLayout();
    }

    /**
     * Initialize the gathering stats display
     */
    async initialize() {
        if (this.isInitialized) {
            return;
        }

        if (
            !config.getSetting('actionPanel_showProfitPerHour_gathering') &&
            !config.getSetting('actionPanel_showExpPerHour_gathering')
        ) {
            return;
        }

        this.isInitialized = true;

        // Initialize shared sort manager
        await actionPanelSort.initialize();

        this.setupObserver();

        // Store handler references for cleanup with debouncing
        this.itemsUpdatedHandler = () => {
            clearTimeout(this.itemsUpdatedDebounceTimer);
            this.itemsUpdatedDebounceTimer = setTimeout(() => this.refreshTask.run(), this.DEBOUNCE_DELAY);
        };
        this.consumablesUpdatedHandler = () => {
            clearTimeout(this.consumablesUpdatedDebounceTimer);
            this.consumablesUpdatedDebounceTimer = setTimeout(() => this.refreshTask.run(), this.DEBOUNCE_DELAY);
        };

        this.characterSwitchingHandler = () => {
            this.clearAllReferences();
        };

        // Event-driven updates (no polling needed)
        dataManager.on('items_updated', this.itemsUpdatedHandler);
        dataManager.on('consumables_updated', this.consumablesUpdatedHandler);
        dataManager.on('character_switching', this.characterSwitchingHandler);

        this.pricingModeHandler = () => {
            this.updateAllStats();
        };
        config.onSettingChange('profitCalc_pricingMode', this.pricingModeHandler);
        this.showProfitPerHourHandler = () => this.updateAllStats();
        this.showExpPerHourHandler = () => this.updateAllStats();
        config.onSettingChange('actionPanel_showProfitPerHour_gathering', this.showProfitPerHourHandler);
        config.onSettingChange('actionPanel_showExpPerHour_gathering', this.showExpPerHourHandler);
    }

    /**
     * Setup DOM observer to watch for action panels
     */
    setupObserver() {
        // Watch for skill action panels (in skill screen, not detail modal)
        this.unregisterObserver = domObserver.onClass(
            'GatheringStats',
            'SkillAction_skillAction',
            (actionPanel) => {
                this.injectGatheringStats(actionPanel);
            },
            { debounce: true }
        );

        // Check for existing action panels that may already be open
        const existingPanels = document.querySelectorAll('[class*="SkillAction_skillAction"]');
        existingPanels.forEach((panel) => {
            this.injectGatheringStats(panel);
        });
    }

    /**
     * Inject gathering stats display into an action panel
     * @param {HTMLElement} actionPanel - The action panel element
     */
    injectGatheringStats(actionPanel) {
        // Extract action HRID from panel
        const actionHrid = this.getActionHridFromPanel(actionPanel);

        if (!actionHrid) {
            return;
        }

        const actionDetails = dataManager.getActionDetails(actionHrid);

        // Only show for gathering actions (no inputItems)
        const gatheringTypes = ['/action_types/foraging', '/action_types/woodcutting', '/action_types/milking'];
        if (!actionDetails || !gatheringTypes.includes(actionDetails.type)) {
            return;
        }

        // Check if already injected
        const existingDisplay = actionPanel.querySelector('.mwi-gathering-stats');
        if (existingDisplay) {
            // If the panel is already registered in our Map, it's being re-added by a
            // sort reorder (DocumentFragment move) — not genuine navigation. Skip
            // updateStats and triggerSort to avoid the sort→observer→triggerSort loop.
            if (this.actionElements.has(actionPanel)) {
                return;
            }

            // Re-register existing display (DOM elements may be reused across navigation).
            // Use skipRender so we don't wipe innerHTML (which would erase the emoji
            // set by addBestActionIndicators and cause a visible blink).
            this.actionElements.set(actionPanel, {
                actionHrid: actionHrid,
                displayElement: existingDisplay,
            });
            this.updateStats(actionPanel, { skipRender: true }).then(() => {
                this.scheduleIndicatorUpdate();
            });
            // Register with shared sort manager
            actionPanelSort.registerPanel(actionPanel, actionHrid);
            if (existingDisplay) {
                this.layout.scheduleSync(actionPanel, existingDisplay);
                this.layout.observe(existingDisplay);
            }
            // Trigger sort
            actionPanelSort.triggerSort();
            return;
        }

        // Create display element
        const display = document.createElement('div');
        display.className = 'mwi-gathering-stats';
        display.style.cssText = `
            position: absolute;
            top: 100%;
            left: 0;
            right: 0;
            font-size: 11px;
            padding: 4px 8px;
            text-align: center;
            background: rgba(0, 0, 0, 0.7);
            border-top: 1px solid var(--border-color, ${config.COLOR_BORDER});
            z-index: 10;
            line-height: 1.3;
            overflow: hidden;
        `;

        // Make sure the action panel has relative positioning and extra bottom margin
        if (actionPanel.style.position !== 'relative' && actionPanel.style.position !== 'absolute') {
            actionPanel.style.position = 'relative';
        }
        actionPanel.style.alignSelf = 'flex-start';
        actionPanel.style.overflow = 'visible';

        // Append directly to action panel with absolute positioning
        actionPanel.appendChild(display);

        this.layout.scheduleSync(actionPanel, display);
        this.layout.observe(display);

        // Store reference
        this.actionElements.set(actionPanel, {
            actionHrid: actionHrid,
            displayElement: display,
        });

        // Register with shared sort manager
        actionPanelSort.registerPanel(actionPanel, actionHrid);

        this.updateStats(actionPanel).then(() => {
            this.scheduleIndicatorUpdate();
        });

        // Trigger sort
        actionPanelSort.triggerSort();
    }

    /**
     * Extract action HRID from action panel
     * @param {HTMLElement} actionPanel - The action panel element
     * @returns {string|null} Action HRID or null
     */
    getActionHridFromPanel(actionPanel) {
        // Try to find action name from panel
        const nameElement = actionPanel.querySelector('div[class*="SkillAction_name"]');

        if (!nameElement) {
            return null;
        }

        const actionName = Array.from(nameElement.childNodes)
            .filter((n) => n.nodeType === Node.TEXT_NODE)
            .map((n) => n.textContent)
            .join('')
            .trim();

        return getActionHridFromName(actionName);
    }

    /**
     * Update stats display for a single action panel
     * @param {HTMLElement} actionPanel - The action panel element
     * @param {Object} [options] - Optional flags
     * @param {boolean} [options.skipRender=false] - Skip DOM rendering
     */
    async updateStats(actionPanel, options = {}) {
        const data = this.actionElements.get(actionPanel);

        if (!data) {
            return;
        }

        const { skipRender = false } = options;

        // Calculate profit/hr
        const profitData = await calculateGatheringProfit(data.actionHrid);
        const profitPerHour = profitData?.profitPerHour || null;
        const hasMissingPrices = profitData?.hasMissingPrices || false;

        // Calculate exp/hr using shared utility
        const expData = calculateExpPerHour(data.actionHrid);
        const expPerHour = expData?.expPerHour || null;

        // Store profit value for sorting and update shared sort manager
        data.profitPerHour = profitPerHour;
        data.expPerHour = expPerHour;
        data.hasMissingPrices = hasMissingPrices;
        actionPanelSort.updateProfit(actionPanel, profitPerHour);
        actionPanelSort.updateExpPerHour(actionPanel, expPerHour);

        // Check if we should hide actions with negative profit (unless pinned)
        const hideNegativeProfit = config.getSetting('actionPanel_hideNegativeProfit');
        const isPinned = actionPanelSort.isPinned(data.actionHrid);
        const isFilterHidden = actionFilter.isFilterHidden(actionPanel);

        if (hideNegativeProfit && profitPerHour !== null && profitPerHour < 0 && !isPinned) {
            // Hide the entire action panel
            actionPanel.style.display = 'none';
            return;
        } else if (isFilterHidden) {
            // Hide the panel if filter doesn't match
            actionPanel.style.display = 'none';
            return;
        } else {
            // Show the action panel (in case it was previously hidden)
            actionPanel.style.display = '';
        }

        if (skipRender) {
            return;
        }

        this.layout.render(actionPanel, data.displayElement, this.buildLines(data));
    }

    /**
     * Update all stats
     */
    async updateAllStats() {
        // Clean up stale references and update valid ones
        const panels = [];
        for (const actionPanel of [...this.actionElements.keys()]) {
            if (document.body.contains(actionPanel)) {
                panels.push(actionPanel);
            } else {
                // Panel no longer in DOM - remove injected elements BEFORE deleting from Map
                const data = this.actionElements.get(actionPanel);
                if (data && data.displayElement) {
                    data.displayElement.innerHTML = ''; // Clear innerHTML to break references
                    data.displayElement.remove();
                    data.displayElement = null; // Null out reference for GC
                }
                this.actionElements.delete(actionPanel);
                actionPanelSort.unregisterPanel(actionPanel);
            }
        }

        // skipRender: bulk updates are rendered once, together with their indicators
        const updatePanel = async (actionPanel) => {
            try {
                await this.updateStats(actionPanel, { skipRender: true });
            } catch (error) {
                console.error('[GatheringStats] Failed to update stats:', error);
            }
        };

        // Wait for all updates to complete
        await withSharedActionContext(() => Promise.all(panels.map(updatePanel)));

        // Find best actions and show all stats
        this.addBestActionIndicators();

        // Trigger sort via shared manager
        actionPanelSort.triggerSort();

        for (const [actionPanel, data] of this.actionElements) {
            if (data.displayElement) this.layout.scheduleSync(actionPanel, data.displayElement);
        }
    }

    /**
     * Debounce indicator rendering to batch panel updates
     */
    scheduleIndicatorUpdate() {
        clearTimeout(this.indicatorUpdateDebounceTimer);
        this.indicatorUpdateDebounceTimer = setTimeout(() => {
            this.addBestActionIndicators();
        }, this.DEBOUNCE_DELAY);
    }

    /**
     * Find best actions and add visual indicators
     */
    addBestActionIndicators() {
        const tiles = [...this.actionElements].filter(
            ([actionPanel, data]) => data.displayElement && document.body.contains(actionPanel)
        );
        // Without tiles there is nothing to compare, and no need to have the profit anchor computed
        if (tiles.length === 0) return;

        let bestProfit = null;
        let bestExp = null;
        let bestOverall = null;
        let bestProfitPanels = [];
        let bestExpPanels = [];
        let bestOverallPanels = [];
        const profitableEntries = [];

        // First pass: find the best values
        for (const [actionPanel, data] of tiles) {
            const { profitPerHour, expPerHour, hasMissingPrices } = data;

            // Skip actions with missing prices for profit comparison
            if (!hasMissingPrices && profitPerHour !== null) {
                if (profitPerHour > 0) {
                    profitableEntries.push({ profitPerHour, expPerHour, actionHrid: data.actionHrid });
                }
                if (bestProfit === null || profitPerHour > bestProfit) {
                    bestProfit = profitPerHour;
                    bestProfitPanels = [actionPanel];
                } else if (profitPerHour === bestProfit) {
                    bestProfitPanels.push(actionPanel);
                }
            }

            // Find best exp/hr
            if (expPerHour !== null && expPerHour > 0) {
                if (bestExp === null || expPerHour > bestExp) {
                    bestExp = expPerHour;
                    bestExpPanels = [actionPanel];
                } else if (expPerHour === bestExp) {
                    bestExpPanels.push(actionPanel);
                }
            }
        }

        // Recovery anchor: the Nth-best profit/hr across ALL skilling recipes (not just this menu)
        // rather than the single best, so one outlier-priced item doesn't single-handedly set the
        // recovery bar, and recipes with no profitable local recovery option still get a fair anchor.
        profitableEntries.sort((a, b) => b.profitPerHour - a.profitPerHour);
        const anchorIndex = Math.min(PROFIT_ANCHOR_RANK - 1, profitableEntries.length - 1);
        const localAnchor = profitableEntries[anchorIndex] || null;
        const globalAnchor = getGlobalProfitAnchor();
        const useGlobal = (globalAnchor?.profitPerHour ?? -Infinity) > (localAnchor?.profitPerHour ?? -Infinity);
        const recoveryAnchor = useGlobal ? globalAnchor : localAnchor;
        const recoveryProfit = recoveryAnchor?.profitPerHour ?? null;
        const recoveryActionName = useGlobal
            ? (recoveryAnchor?.name ?? null)
            : recoveryAnchor?.actionHrid
              ? dataManager.getActionDetails(recoveryAnchor.actionHrid)?.name || recoveryAnchor.actionHrid
              : null;

        // Second pass: compute gold-neutral effective XP/hr and find best overall
        for (const [actionPanel, data] of tiles) {
            const { profitPerHour, expPerHour, hasMissingPrices } = data;
            if (hasMissingPrices || profitPerHour === null || expPerHour === null || expPerHour <= 0) {
                continue;
            }

            let effectiveXp;
            if (profitPerHour >= 0) {
                effectiveXp = expPerHour;
            } else if (recoveryProfit > 0) {
                const loss = Math.abs(profitPerHour);
                const recoveryRatio = loss / recoveryProfit;
                // The recovery action's own XP is not fungible with this skill's XP (it's often a
                // different skill entirely), so it must never be blended in — recovery time is dead
                // time for this skill's XP, diluting the rate rather than adding to it.
                effectiveXp = expPerHour / (1 + recoveryRatio);
            } else {
                continue;
            }

            data.effectiveXpPerHour = effectiveXp;

            if (bestOverall === null || effectiveXp > bestOverall) {
                bestOverall = effectiveXp;
                bestOverallPanels = [actionPanel];
            } else if (effectiveXp === bestOverall) {
                bestOverallPanels.push(actionPanel);
            }
        }

        // Third pass: show the stats with emoji indicators and effective XP
        for (const [actionPanel, data] of tiles) {
            const lines = addIndicators(this.buildLines(data), {
                isBestProfit: bestProfitPanels.includes(actionPanel),
                isBestExp: bestExpPanels.includes(actionPanel),
                isBestOverall: bestOverallPanels.includes(actionPanel),
                effectiveXp: data.effectiveXpPerHour,
            });
            const title = getOverallTitle(data, recoveryProfit, recoveryActionName);
            this.layout.render(actionPanel, data.displayElement, lines, title);
        }
    }

    /**
     * Build the stat lines of a tile, without best-action indicators.
     * @param {Object} data - Stored action data
     * @returns {Array<{stat: string, color: string, text: string}>}
     */
    buildLines(data) {
        const { profitPerHour, expPerHour } = data;
        const showProfit = config.getSetting('actionPanel_showProfitPerHour_gathering');
        const showExp = config.getSetting('actionPanel_showExpPerHour_gathering');
        const hasExp = expPerHour !== null && expPerHour > 0;
        const lines = [];

        if (showProfit && profitPerHour !== null) {
            const profitColor = profitPerHour >= 0 ? config.COLOR_PROFIT : config.COLOR_LOSS;
            const profitSign = profitPerHour >= 0 ? '' : '-';
            lines.push({
                stat: 'profit',
                color: profitColor,
                text: `Profit/hr: ${profitSign}${formatKMB(Math.abs(profitPerHour))}`,
            });
        }

        if (showExp && hasExp) {
            lines.push({ stat: 'exp', color: '#fff', text: `Exp/hr: ${formatKMB(expPerHour)}` });
        }

        if (showProfit && showExp && profitPerHour !== null && hasExp) {
            lines.push({ stat: 'overall', color: '#fff', text: `Eff. XP/hr: ${formatKMB(expPerHour)}` });
        }

        return lines;
    }

    /**
     * Clear all DOM references to prevent memory leaks during character switch
     */
    clearAllReferences() {
        clearTimeout(this.indicatorUpdateDebounceTimer);
        this.indicatorUpdateDebounceTimer = null;

        this.layout.reset();

        // CRITICAL: Remove injected DOM elements BEFORE clearing Maps
        // This prevents detached SVG elements from accumulating
        // Note: .remove() is safe to call even if element is already detached
        for (const [actionPanel, data] of this.actionElements.entries()) {
            if (data.displayElement) {
                data.displayElement.innerHTML = ''; // Clear innerHTML to break event listener references
                data.displayElement.remove();
                data.displayElement = null; // Null out reference for GC
            }
            actionPanel.style.marginBottom = '';
            actionPanel.style.overflow = '';
        }

        // Clear all action element references (prevents detached DOM memory leak)
        this.actionElements.clear();

        // Clear shared sort manager's panel references
        actionPanelSort.clearAllPanels();
    }

    /**
     * Disable the gathering stats display
     */
    disable() {
        // Clear debounce timers
        clearTimeout(this.itemsUpdatedDebounceTimer);
        clearTimeout(this.actionCompletedDebounceTimer);
        clearTimeout(this.consumablesUpdatedDebounceTimer);
        clearTimeout(this.indicatorUpdateDebounceTimer);
        this.itemsUpdatedDebounceTimer = null;
        this.actionCompletedDebounceTimer = null;
        this.consumablesUpdatedDebounceTimer = null;
        this.indicatorUpdateDebounceTimer = null;
        this.refreshTask.cancel();

        if (this.itemsUpdatedHandler) {
            dataManager.off('items_updated', this.itemsUpdatedHandler);
            this.itemsUpdatedHandler = null;
        }

        if (this.consumablesUpdatedHandler) {
            dataManager.off('consumables_updated', this.consumablesUpdatedHandler);
            this.consumablesUpdatedHandler = null;
        }
        if (this.characterSwitchingHandler) {
            dataManager.off('character_switching', this.characterSwitchingHandler);
            this.characterSwitchingHandler = null;
        }

        if (this.pricingModeHandler) {
            config.offSettingChange('profitCalc_pricingMode', this.pricingModeHandler);
            this.pricingModeHandler = null;
        }

        if (this.showProfitPerHourHandler) {
            config.offSettingChange('actionPanel_showProfitPerHour_gathering', this.showProfitPerHourHandler);
            this.showProfitPerHourHandler = null;
        }

        if (this.showExpPerHourHandler) {
            config.offSettingChange('actionPanel_showExpPerHour_gathering', this.showExpPerHourHandler);
            this.showExpPerHourHandler = null;
        }

        // Clear all DOM references
        this.clearAllReferences();

        // Remove DOM observer
        if (this.unregisterObserver) {
            this.unregisterObserver();
            this.unregisterObserver = null;
        }

        // Remove all injected elements
        document.querySelectorAll('.mwi-gathering-stats').forEach((el) => el.remove());
        this.actionElements.clear();

        this.isInitialized = false;
    }
}

const gatheringStats = new GatheringStats();

export default gatheringStats;
