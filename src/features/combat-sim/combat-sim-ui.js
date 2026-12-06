/**
 * Combat Simulator UI
 * Floating panel for configuring and running combat simulations.
 */

import config from '../../core/config.js';
import dataManager from '../../core/data-manager.js';
import marketAPI from '../../api/marketplace.js';
import expectedValueCalculator from '../market/expected-value-calculator.js';
import { registerFloatingPanel, unregisterFloatingPanel, bringPanelToFront } from '../../utils/panel-z-index.js';
import { formatWithSeparator, formatKMB } from '../../utils/formatters.js';
import assetManifest from '../../utils/asset-manifest.js';
import {
    buildItemSquareHtml,
    buildAbilitySquareHtml,
    setupResultSquareInteractions,
} from '../../utils/result-square.js';
import {
    buildGameDataPayload,
    buildAllPlayerDTOs,
    buildPlayerDTO,
    getCombatZones,
    getCurrentCombatZone,
    getCommunityBuffs,
    calculateExpectedDrops,
    calculateDungeonKeyCosts,
    calculateSimRevenue,
    getZonesThatDropItem,
} from './combat-sim-adapter.js';
import { runSimulation, cancelSimulation, buildExtraBuffs } from './combat-sim-runner.js';
import { runAllZonesSimulation, cancelAllZonesSimulation } from './all-zones-runner.js';
import { runUpgradeAnalysis } from './upgrade-advisor.js';
import { SimEditor } from './sim-editor.js';
import { runFoodOptimization, rankFoodResults, describeFoodTriggers } from './optimize-food-core.js';
import { runCoffeeOptimization } from './optimize-coffee-core.js';
import { runUltimateSim } from './ultimate-sim-runner.js';
import { runLevelTargetAnalysis, COMBAT_SKILLS } from './level-target-core.js';
import simBuilds from './sim-builds.js';
import { runProgressionZoneSearch } from './progression-planner.js';
import { runProgressionOptimization, cancelProgressionOptimization } from './progression-optimizer-runner.js';
import { BREWING_STAGE_LABEL, isStageEligible, STYLE_RELEVANT_SKILLS } from './progression-optimizer.js';
import { getLevelForXp } from './combat-level-xp-table.js';

const PHASE_LABELS = { food: 'Optimizing food', coffee: 'Optimizing coffee', zones: 'Simulating all zones' };
// Sub-phases reported by runFoodOptimization while phase is 'food' (see optimize-food-core.js).
const FOOD_SUB_PHASE_LABELS = {
    search: 'searching combos',
    gathering: 'gathering candidates',
    narrowing: 'narrowing down safest combos',
    refining: 'refining triggers',
};
// Combos are considered "tied" on deaths/hr or OOM% within this margin (matches optimize-food-core).
const FOOD_COMBOS_TO_REFINE = 10;

const PANEL_ID = 'mwi-combat-sim-panel';
const ACCENT = '#4a9eff';
const ACCENT_BORDER = 'rgba(74, 158, 255, 0.5)';
const ACCENT_BG = 'rgba(74, 158, 255, 0.12)';
const ACCENT_BTN_BG = 'rgba(74, 158, 255, 0.2)';
const ACCENT_BTN_BORDER = 'rgba(74, 158, 255, 0.4)';

/**
 * Format elapsed seconds as "Xs" or "Xm Ys".
 * @param {number} seconds
 * @returns {string}
 */
function formatElapsed(seconds) {
    if (seconds < 60) return `${seconds.toFixed(1)}s`;
    const m = Math.floor(seconds / 60);
    const s = (seconds % 60).toFixed(0);
    return `${m}m ${s}s`;
}

class CombatSimUI {
    constructor() {
        this.panel = null;
        this._editor = null;
        this.isRunning = false;
        this.isDragging = false;
        this.dragOffset = { x: 0, y: 0 };
        this.elapsedTimer = null;
        this._activePlayerTab = 'player1';
        this._playerInfo = [];
        this._lastSimResult = null;
        this._lastSimHours = null;
        this._lastGameData = null;
        // Session history for multi-scenario comparison
        this._simHistory = [];
        this._comparisonIndex = null;
        // Comparison table state
        this._comparisonBaseline = null; // index into _simHistory
        this._comparisonSlots = []; // array of _simHistory indices to compare
        this._activeDetailIndex = null; // which history entry's details are shown
        this._activeMainTab = 'configure';
        // All Zones state
        this._allZonesMode = null; // null = off, 'group' or 'solo'
        this._allZonesResults = null; // Array of {zone, simResult, revenue}
        this._allZonesSortCol = null;
        this._allZonesSortAsc = true;
        this._earlyExitEnabled = true; // default on
        // Seek state
        this._seekItems = []; // [{itemHrid, name}] — droppable items across all combat zones
        this._seekSelectedItem = null;
        this._seekResults = null;
        this._seekSortCol = null;
        this._seekSortAsc = true;
        // Optimize Food tab state
        this._foodRunning = false;
        this._foodAborted = false;
        // Optimize Coffee tab state
        this._coffeeRunning = false;
        this._coffeeAborted = false;
        // Ultimate Sim tab state
        this._usimRunning = false;
        this._usimAborted = false;
        this._usimLastTopZones = [];
        this._usimTopSortCol = 'score';
        this._usimTopSortAsc = false;
        this._usimLastTopCoffees = [];
        this._usimCoffeeSortCol = 'score';
        this._usimCoffeeSortAsc = false;
        this._usimLastTopFoods = [];
        this._usimFoodSortCol = 'deathsPerHour';
        this._usimFoodSortAsc = true;
        // Progression tab state
        this._progressionRunning = false;
        this._progressionAborted = false;
        this._progressionSelectedBuilds = new Set();
        this._progressionSeenBuilds = new Set(); // builds ever shown — new ones default to checked
        this._progressionLastResult = null;
        // Caches raw per-zone sim results by exact DTO+zones+hours content, so re-running the
        // analysis (e.g. after only nudging the hours/objective slider) skips re-simulating any
        // build whose gear/abilities/consumables/skills haven't actually changed.
        this._progressionZoneCache = new Map();
    }

    /**
     * Build and append the floating panel to the document body.
     */
    buildPanel() {
        if (this.panel) return;

        this.panel = document.createElement('div');
        this.panel.id = PANEL_ID;
        this.panel.style.cssText = `
            position: fixed;
            top: 60px;
            right: 60px;
            z-index: ${config.Z_FLOATING_PANEL};
            background: rgba(10, 10, 20, 0.97);
            border: 2px solid ${ACCENT_BORDER};
            border-radius: 10px;
            width: 600px;
            height: 600px;
            min-width: 400px;
            min-height: 300px;
            max-width: 90vw;
            max-height: 90vh;
            display: none;
            flex-direction: column;
            font-family: 'Segoe UI', sans-serif;
            color: #e0e0e0;
            font-size: 13px;
            box-shadow: 0 8px 24px rgba(0,0,0,0.6);
        `;

        // Header
        const header = document.createElement('div');
        header.style.cssText = `
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 10px 14px;
            cursor: grab;
            background: ${ACCENT_BG};
            border-bottom: 1px solid ${ACCENT_BORDER};
            border-radius: 8px 8px 0 0;
            flex-shrink: 0;
        `;
        header.innerHTML = `
            <span style="font-weight:700; font-size:14px; color:${ACCENT};">Combat Simulator</span>
            <button id="mwi-csim-close" style="
                background:none; border:none; color:#aaa; font-size:22px;
                cursor:pointer; padding:0; line-height:1;">×</button>
        `;
        this._setupDrag(header);

        // Tab bar (Configure | Results)
        const tabBar = document.createElement('div');
        tabBar.id = 'mwi-csim-tabbar';
        tabBar.style.cssText = `
            display: flex;
            gap: 0;
            padding: 0;
            flex-shrink: 0;
            border-bottom: 1px solid #222;
        `;
        const tabStyle = (active) => `
            flex: 1;
            padding: 7px 0;
            text-align: center;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            border: none;
            font-family: inherit;
            transition: all 0.1s;
            background: ${active ? ACCENT_BG : 'transparent'};
            color: ${active ? ACCENT : '#888'};
            border-bottom: 2px solid ${active ? ACCENT : 'transparent'};
        `;
        tabBar.innerHTML = `
            <button id="mwi-csim-tab-configure" style="${tabStyle(true)}">Configure</button>
            <button id="mwi-csim-tab-results" style="${tabStyle(false)}">Results</button>
            <button id="mwi-csim-tab-seek" style="${tabStyle(false)}">Seek</button>
            <button id="mwi-csim-tab-upgrade" style="${tabStyle(false)}">Upgrade</button>
            <button id="mwi-csim-tab-leveltarget" style="${tabStyle(false)}">Level Goal</button>
            <button id="mwi-csim-tab-optfood" style="${tabStyle(false)}">Optimize Food</button>
            <button id="mwi-csim-tab-optcoffee" style="${tabStyle(false)}">Optimize Coffee</button>
            <button id="mwi-csim-tab-optultimate" style="${tabStyle(false)}">Ultimate Sim</button>
            <button id="mwi-csim-tab-progression" style="${tabStyle(false)}">Progression</button>
        `;

        // Configure tab content
        const configureContent = document.createElement('div');
        configureContent.id = 'mwi-csim-configure-content';
        configureContent.style.cssText = 'display:flex; flex-direction:column; flex:1; overflow:hidden;';

        // Controls (zone, tier, hours, simulate)
        const controls = document.createElement('div');
        controls.style.cssText = `
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            padding: 10px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;

        const selectStyle =
            'background:#1a1a2e; color:#e0e0e0; border:1px solid #444; border-radius:4px; padding:3px 6px; font-size:12px; flex:1; min-width:0;';
        const inputStyle =
            'width:60px; background:#1a1a2e; color:#e0e0e0; border:1px solid #444; border-radius:4px; padding:3px 6px; font-size:12px; text-align:center;';

        controls.innerHTML = `
            <label style="color:#888; font-size:12px;">Zone</label>
            <select id="mwi-csim-zone" style="${selectStyle}"></select>
            <label style="color:#888; font-size:12px;">Tier</label>
            <select id="mwi-csim-tier" style="${selectStyle} flex:0; width:64px; min-width:64px;">
            </select>
            <label style="color:#888; font-size:12px;">Hours</label>
            <input id="mwi-csim-hours" type="number" min="1" max="10000" value="${config.getSettingValue('combatSim_defaultHours', 100)}" style="${inputStyle}">
            <button id="mwi-csim-run" style="
                margin-left: auto;
                background: ${ACCENT_BTN_BG};
                color: ${ACCENT};
                border: 1px solid ${ACCENT_BTN_BORDER};
                border-radius: 6px;
                padding: 5px 14px;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;">Simulate</button>
        `;

        // All Zones controls row
        const allZonesRow = document.createElement('div');
        allZonesRow.id = 'mwi-csim-allzones-row';
        allZonesRow.style.cssText = `
            display: flex;
            align-items: center;
            gap: 12px;
            padding: 6px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
            font-size: 12px;
        `;
        const checkboxStyle = 'margin:0; cursor:pointer;';
        const labelStyle = 'display:flex; align-items:center; gap:4px; color:#888; cursor:pointer;';
        allZonesRow.innerHTML = `
            <label style="${labelStyle}">
                <input type="checkbox" id="mwi-csim-allzones-group" style="${checkboxStyle}">
                Sim All Zones
            </label>
            <label style="${labelStyle}">
                <input type="checkbox" id="mwi-csim-allzones-solo" style="${checkboxStyle}">
                Sim All Solo
            </label>
            <label id="mwi-csim-allzones-hours-label" style="color:#888; font-size:12px; display:none;">Hours</label>
            <input id="mwi-csim-allzones-hours" type="number" min="1" max="10000" value="${config.getSettingValue('combatSim_allZonesDefaultHours', 10)}" style="display:none; width:60px; background:#1a1a2e; color:#e0e0e0; border:1px solid #444; border-radius:4px; padding:3px 6px; font-size:12px; text-align:center;">
            <label id="mwi-csim-earlyexit-label" style="${labelStyle} display:none;" title="Stop simming higher tiers for a zone if both XP/hr and profit/hr declined vs the previous tier">
                <input type="checkbox" id="mwi-csim-earlyexit" style="${checkboxStyle}" checked>
                Skip Worse Tiers
            </label>
        `;

        // Zone checklist (hidden by default)
        const zoneChecklist = document.createElement('div');
        zoneChecklist.id = 'mwi-csim-zone-checklist';
        zoneChecklist.style.cssText = `
            display: none;
            max-height: 150px;
            overflow-y: auto;
            padding: 6px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;

        // Loadout editor area (scrollable)
        const editorArea = document.createElement('div');
        editorArea.id = 'mwi-csim-editor';
        editorArea.style.cssText = 'flex:1; overflow-y:auto; padding:10px 14px;';
        editorArea.innerHTML = `<div style="color:#555; font-size:12px; text-align:center; padding:20px 0;">Loading loadout...</div>`;

        this._editor = new SimEditor({ editorEl: editorArea, labMode: false });

        configureContent.appendChild(controls);
        configureContent.appendChild(allZonesRow);
        configureContent.appendChild(zoneChecklist);
        configureContent.appendChild(editorArea);

        // Results tab content (hidden by default)
        const resultsContent = document.createElement('div');
        resultsContent.id = 'mwi-csim-results-content';
        resultsContent.style.cssText = 'display:none; flex-direction:column; flex:1; overflow:hidden;';

        // Progress bar container (hidden by default)
        const progressContainer = document.createElement('div');
        progressContainer.id = 'mwi-csim-progress-container';
        progressContainer.style.cssText = 'display:none; padding:6px 14px; flex-shrink:0;';
        progressContainer.innerHTML = `
            <div style="display:flex; align-items:center; gap:8px;">
                <div style="
                    flex:1;
                    background:#1a1a2e;
                    border-radius:4px;
                    height:18px;
                    overflow:hidden;
                    position:relative;
                    border:1px solid #333;">
                    <div id="mwi-csim-progress-fill" style="
                        height:100%;
                        width:0%;
                        background:linear-gradient(90deg, ${ACCENT_BTN_BG}, ${ACCENT});
                        border-radius:3px;
                        transition:width 0.2s ease;"></div>
                    <span id="mwi-csim-progress-text" style="
                        position:absolute;
                        top:0; left:0; right:0;
                        text-align:center;
                        font-size:11px;
                        line-height:18px;
                        color:#e0e0e0;
                        font-weight:600;">0%</span>
                </div>
                <button id="mwi-csim-stop" style="
                    background:rgba(244, 67, 54, 0.2);
                    border:1px solid rgba(244, 67, 54, 0.4);
                    color:#f44336;
                    border-radius:4px;
                    padding:2px 10px;
                    font-size:11px;
                    font-weight:600;
                    cursor:pointer;
                    font-family:inherit;
                    flex-shrink:0;">Stop</button>
            </div>
        `;

        // Results container
        const resultsContainer = document.createElement('div');
        resultsContainer.id = 'mwi-csim-results';
        resultsContainer.style.cssText = 'display:none; overflow-y:auto; flex:1; padding:10px 14px;';

        resultsContent.appendChild(progressContainer);
        resultsContent.appendChild(resultsContainer);

        // Seek tab content (hidden by default)
        const seekContent = document.createElement('div');
        seekContent.id = 'mwi-csim-seek-content';
        seekContent.style.cssText = 'display:none; flex-direction:column; flex:1; overflow:hidden;';

        const seekControls = document.createElement('div');
        seekControls.style.cssText = `
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            padding: 10px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;
        seekControls.innerHTML = `
            <label style="color:#888; font-size:12px;">Item</label>
            <input id="mwi-csim-seek-input" type="text" placeholder="Search item..." style="
                flex:1; min-width:0;
                background:#1a1a2e; color:#e0e0e0;
                border:1px solid #444; border-radius:4px;
                padding:3px 6px; font-size:12px; font-family:inherit;">
            <label style="color:#888; font-size:12px;">Hours</label>
            <input id="mwi-csim-seek-hours" type="number" min="1" max="10000" value="${config.getSettingValue('combatSim_seekDefaultHours', 10)}" style="
                width:60px; background:#1a1a2e; color:#e0e0e0;
                border:1px solid #444; border-radius:4px;
                padding:3px 6px; font-size:12px; text-align:center;">
            <button id="mwi-csim-seek-run" style="
                background: ${ACCENT_BTN_BG};
                color: ${ACCENT};
                border: 1px solid ${ACCENT_BTN_BORDER};
                border-radius: 6px;
                padding: 5px 14px;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                font-family: inherit;">Seek</button>
            <button id="mwi-csim-seek-stop" style="
                display:none;
                background:rgba(244, 67, 54, 0.2);
                border:1px solid rgba(244, 67, 54, 0.4);
                color:#f44336;
                border-radius:4px;
                padding:5px 10px;
                font-size:12px;
                font-weight:600;
                cursor:pointer;
                font-family:inherit;">Stop</button>
        `;

        const seekSuggestions = document.createElement('div');
        seekSuggestions.id = 'mwi-csim-seek-suggestions';
        seekSuggestions.style.cssText = `
            display: none;
            max-height: 140px;
            overflow-y: auto;
            padding: 4px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;

        const seekProgress = document.createElement('div');
        seekProgress.id = 'mwi-csim-seek-progress';
        seekProgress.style.cssText = 'display:none; padding:6px 14px; flex-shrink:0;';
        seekProgress.innerHTML = `
            <div style="display:flex; align-items:center; gap:8px;">
                <div style="flex:1; background:#1a1a2e; border-radius:4px; height:18px; overflow:hidden; position:relative; border:1px solid #333;">
                    <div id="mwi-csim-seek-progress-fill" style="height:100%; width:0%; background:linear-gradient(90deg, ${ACCENT_BTN_BG}, ${ACCENT}); border-radius:3px; transition:width 0.2s ease;"></div>
                    <span id="mwi-csim-seek-progress-text" style="position:absolute; top:0; left:0; right:0; text-align:center; font-size:11px; line-height:18px; color:#e0e0e0; font-weight:600;">0%</span>
                </div>
            </div>
        `;

        const seekResults = document.createElement('div');
        seekResults.id = 'mwi-csim-seek-results';
        seekResults.style.cssText = 'flex:1; overflow-y:auto; padding:10px 14px;';

        seekContent.appendChild(seekControls);
        seekContent.appendChild(seekSuggestions);
        seekContent.appendChild(seekProgress);
        seekContent.appendChild(seekResults);

        // Upgrade tab content (hidden by default)
        const upgradeContent = document.createElement('div');
        upgradeContent.id = 'mwi-csim-upgrade-content';
        upgradeContent.style.cssText = 'display:none; flex-direction:column; flex:1; overflow:hidden;';

        const upgradeControls = document.createElement('div');
        upgradeControls.style.cssText = `
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            padding: 10px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;
        upgradeControls.innerHTML = `
            <label style="color:#888; font-size:12px;">Player</label>
            <select id="mwi-csim-upgrade-player" style="${selectStyle}"></select>
            <label style="color:#888; font-size:12px;">Mode</label>
            <select id="mwi-csim-upgrade-mode" style="${selectStyle}">
                <option value="equipment">Equipment</option>
                <option value="ability_level">Ability Levels</option>
                <option value="ability_swap">Ability Swaps</option>
                <option value="ability_optimize">Optimize Abilities</option>
            </select>
            <span id="mwi-csim-upgrade-level-group" style="display:none; align-items:center; gap:4px;">
                <select id="mwi-csim-upgrade-level-type" style="
                    background:#1a1a2e; color:#e0e0e0; border:1px solid #444;
                    border-radius:3px; padding:3px 5px; font-size:12px;">
                    <option value="increment">+Levels</option>
                    <option value="target">Target Lv</option>
                    <option value="budget">Budget (M)</option>
                </select>
                <input id="mwi-csim-upgrade-target-level" type="number" min="1" max="200" step="1" value="5" placeholder="+5" style="
                    width:55px; background:#1a1a2e; color:#e0e0e0; border:1px solid #444;
                    border-radius:3px; padding:3px 5px; font-size:12px; text-align:center;"
                    title="Number of levels to add to each ability">
            </span>
            <span id="mwi-csim-upgrade-budget-group" style="display:inline-flex; align-items:center; gap:4px;">
                <label id="mwi-csim-upgrade-budget-label" style="color:#888; font-size:12px;">Max Cost (M coins)</label>
                <input id="mwi-csim-upgrade-swap-budget" type="number" min="0" step="0.01" placeholder="e.g. 1" style="
                    width:70px; background:#1a1a2e; color:#e0e0e0; border:1px solid #444;
                    border-radius:3px; padding:3px 5px; font-size:12px; text-align:center;"
                    title="Coin budget (in millions, decimals allowed) to filter equipment candidates by. Leave blank to default to 1M.">
            </span>
            <span id="mwi-csim-upgrade-level-boost-group" style="display:inline-flex; align-items:center; gap:4px;">
                <label style="color:#888; font-size:12px;">+Levels</label>
                <input id="mwi-csim-upgrade-level-boost" type="number" min="0" step="1" placeholder="0" style="
                    width:55px; background:#1a1a2e; color:#e0e0e0; border:1px solid #444;
                    border-radius:3px; padding:3px 5px; font-size:12px; text-align:center;"
                    title="Check equip requirements against all your skills at their current level plus this many levels, to plan future upgrades. Leave blank for 0 (current levels).">
            </span>
            <label style="display:flex; align-items:center; gap:4px; color:#888; font-size:12px; cursor:pointer;">
                <input type="checkbox" id="mwi-csim-upgrade-skip-back" style="margin:0; cursor:pointer;">
                Skip Back
            </label>
            <label id="mwi-csim-upgrade-reorder-group" style="display:none; align-items:center; gap:4px; color:#888; font-size:12px; cursor:pointer;"
                title="Also try every ordering of your currently equipped abilities across the 4 normal slots (up to 24 extra sims), since slot order can affect cast timing.">
                <input type="checkbox" id="mwi-csim-upgrade-reorder" style="margin:0; cursor:pointer;">
                Try Reordering
            </label>
            <span id="mwi-csim-upgrade-depth-group" style="display:none; align-items:center; gap:4px;">
                <label style="color:#888; font-size:12px;">Search Depth</label>
                <select id="mwi-csim-upgrade-depth" style="${selectStyle}"
                    title="Shallow tests the top 15 ranked abilities in every combination (fast). Full tests the top 30, catching more off-meta abilities but can take several minutes.">
                    <option value="15">Shallow (fast)</option>
                    <option value="30">Full (slow, more thorough)</option>
                </select>
            </span>
            <label style="color:#888; font-size:12px;">Test Hours</label>
            <input id="mwi-csim-upgrade-hours" type="number" min="1" max="1000" step="1" value="${config.getSettingValue('combatSim_upgradeAdvisorHours', 2)}" style="
                width:55px; background:#1a1a2e; color:#e0e0e0; border:1px solid #444;
                border-radius:3px; padding:3px 5px; font-size:12px; text-align:center;"
                title="Simulated hours run per candidate when ranking upgrades. Lower = faster search, more noise.">
            <button id="mwi-csim-upgrade-run" style="
                background: ${ACCENT_BTN_BG};
                color: ${ACCENT};
                border: 1px solid ${ACCENT_BTN_BORDER};
                border-radius: 6px;
                padding: 5px 14px;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                font-family: inherit;">Analyze</button>
            <button id="mwi-csim-upgrade-stop" style="
                display:none;
                background:rgba(244, 67, 54, 0.2);
                border:1px solid rgba(244, 67, 54, 0.4);
                color:#f44336;
                border-radius:4px;
                padding:5px 10px;
                font-size:12px;
                font-weight:600;
                cursor:pointer;
                font-family:inherit;">Stop</button>
        `;

        const upgradeProgress = document.createElement('div');
        upgradeProgress.id = 'mwi-csim-upgrade-progress';
        upgradeProgress.style.cssText = 'display:none; padding:6px 14px; flex-shrink:0;';
        upgradeProgress.innerHTML = `
            <div style="display:flex; align-items:center; gap:8px;">
                <div style="flex:1; background:#1a1a2e; border-radius:4px; height:18px; overflow:hidden; position:relative; border:1px solid #333;">
                    <div id="mwi-csim-upgrade-progress-fill" style="height:100%; width:0%; background:linear-gradient(90deg, ${ACCENT_BTN_BG}, ${ACCENT}); border-radius:3px; transition:width 0.2s ease;"></div>
                    <span id="mwi-csim-upgrade-progress-text" style="position:absolute; top:0; left:0; right:0; text-align:center; font-size:11px; line-height:18px; color:#e0e0e0; font-weight:600;">0 / 0</span>
                </div>
            </div>
        `;

        const upgradeResults = document.createElement('div');
        upgradeResults.id = 'mwi-csim-upgrade-results';
        upgradeResults.style.cssText = 'flex:1; overflow-y:auto; padding:10px 14px;';

        upgradeContent.appendChild(upgradeControls);
        upgradeContent.appendChild(upgradeProgress);
        upgradeContent.appendChild(upgradeResults);

        // Level Goal tab content (hidden by default)
        const levelTargetContent = document.createElement('div');
        levelTargetContent.id = 'mwi-csim-leveltarget-content';
        levelTargetContent.style.cssText = 'display:none; flex-direction:column; flex:1; overflow:hidden;';

        const ltControls = document.createElement('div');
        ltControls.style.cssText = `
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            padding: 10px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;
        ltControls.innerHTML = `
            <span style="color:#888; font-size:12px;">Uses the zone, tier, hours, and loadout from Configure.</span>
            <button id="mwi-csim-lt-run" style="
                margin-left: auto;
                background: ${ACCENT_BTN_BG};
                color: ${ACCENT};
                border: 1px solid ${ACCENT_BTN_BORDER};
                border-radius: 6px;
                padding: 5px 14px;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                font-family: inherit;">Simulate</button>
            <button id="mwi-csim-lt-stop" style="
                display:none;
                background:rgba(244, 67, 54, 0.2);
                border:1px solid rgba(244, 67, 54, 0.4);
                color:#f44336;
                border-radius:4px;
                padding:5px 10px;
                font-size:12px;
                font-weight:600;
                cursor:pointer;
                font-family:inherit;">Stop</button>
        `;

        const ltLevelsRow = document.createElement('div');
        ltLevelsRow.style.cssText = `
            display: flex;
            flex-wrap: wrap;
            align-items: flex-end;
            gap: 10px;
            padding: 8px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;
        const ltTargetInputsHtml = COMBAT_SKILLS.map(
            ({ key, label }) => `
            <span style="display:inline-flex; flex-direction:column; align-items:center; gap:2px;">
                <label style="color:#888; font-size:11px;">${label}</label>
                <input id="mwi-csim-lt-target-${key}" type="number" min="1" max="200" step="1" placeholder="—" style="
                    width:50px; background:#1a1a2e; color:#e0e0e0;
                    border:1px solid #444; border-radius:4px;
                    padding:3px 4px; font-size:12px; text-align:center; font-family:inherit;">
            </span>`
        ).join('');
        ltLevelsRow.innerHTML = `
            <span style="color:#888; font-size:12px; align-self:center;">Target Level</span>
            ${ltTargetInputsHtml}
        `;

        const ltProgress = document.createElement('div');
        ltProgress.id = 'mwi-csim-lt-progress';
        ltProgress.style.cssText = 'display:none; padding:6px 14px; flex-shrink:0;';
        ltProgress.innerHTML = `
            <div style="background:#1a1a2e; border-radius:4px; height:18px; overflow:hidden; position:relative; border:1px solid #333;">
                <div id="mwi-csim-lt-progress-fill" style="height:100%; width:0%; background:linear-gradient(90deg, ${ACCENT_BTN_BG}, ${ACCENT}); border-radius:3px; transition:width 0.2s ease;"></div>
                <span id="mwi-csim-lt-progress-text" style="position:absolute; top:0; left:0; right:0; text-align:center; font-size:11px; line-height:18px; color:#e0e0e0; font-weight:600;">0%</span>
            </div>
        `;

        const ltResults = document.createElement('div');
        ltResults.id = 'mwi-csim-lt-results';
        ltResults.style.cssText = 'flex:1; overflow-y:auto; padding:10px 14px;';
        ltResults.innerHTML = `<div style="color:#555; font-size:12px; text-align:center; padding:20px 0;">Enter a target level for one or more skills, then click Simulate.</div>`;

        levelTargetContent.appendChild(ltControls);
        levelTargetContent.appendChild(ltLevelsRow);
        levelTargetContent.appendChild(ltProgress);
        levelTargetContent.appendChild(ltResults);

        // Optimize Food tab content
        const optFoodContent = document.createElement('div');
        optFoodContent.id = 'mwi-csim-optfood-content';
        optFoodContent.style.cssText = 'display:none; flex-direction:column; flex:1; overflow:hidden;';

        const optFoodControls = document.createElement('div');
        optFoodControls.style.cssText = `
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            padding: 10px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;
        optFoodControls.innerHTML = `
            <label style="color:#888; font-size:12px;">Zone</label>
            <select id="mwi-csim-optfood-zone" style="${selectStyle}"></select>
            <label style="color:#888; font-size:12px;">Tier</label>
            <select id="mwi-csim-optfood-tier" style="${selectStyle} flex:0; width:64px; min-width:64px;"></select>
            <label style="color:#888; font-size:12px;">Test Hours</label>
            <input id="mwi-csim-optfood-hours" type="number" min="1" max="1000" value="${config.getSettingValue('combatSim_optimizeFoodHours', 2)}" style="${inputStyle}">
            <button id="mwi-csim-optfood-run" style="
                margin-left: auto;
                background: ${ACCENT_BTN_BG};
                color: ${ACCENT};
                border: 1px solid ${ACCENT_BTN_BORDER};
                border-radius: 6px;
                padding: 5px 14px;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                font-family: inherit;">Optimize</button>
            <button id="mwi-csim-optfood-stop" style="
                display:none;
                background:rgba(244, 67, 54, 0.2);
                border:1px solid rgba(244, 67, 54, 0.4);
                color:#f44336;
                border-radius:4px;
                padding:5px 10px;
                font-size:12px;
                font-weight:600;
                cursor:pointer;
                font-family:inherit;">Stop</button>
        `;

        const optFoodProgress = document.createElement('div');
        optFoodProgress.id = 'mwi-csim-optfood-progress-container';
        optFoodProgress.style.cssText = 'display:none; padding:6px 14px; flex-shrink:0;';
        optFoodProgress.innerHTML = `
            <div style="background:#1a1a2e; border-radius:4px; height:18px; overflow:hidden; position:relative; border:1px solid #333;">
                <div id="mwi-csim-optfood-progress-fill" style="height:100%; width:0%; background:linear-gradient(90deg, ${ACCENT_BTN_BG}, ${ACCENT}); border-radius:3px; transition:width 0.2s ease;"></div>
                <span id="mwi-csim-optfood-progress-text" style="position:absolute; top:0; left:0; right:0; text-align:center; font-size:11px; line-height:18px; color:#e0e0e0; font-weight:600;">0 / 0</span>
            </div>
        `;

        const optFoodResults = document.createElement('div');
        optFoodResults.id = 'mwi-csim-optfood-results';
        optFoodResults.style.cssText = 'flex:1; overflow-y:auto; padding:10px 14px;';
        optFoodResults.innerHTML = `<div style="color:#555; font-size:12px; text-align:center; padding:20px 0;">Select a zone and click Optimize.</div>`;

        optFoodContent.appendChild(optFoodControls);
        optFoodContent.appendChild(optFoodProgress);
        optFoodContent.appendChild(optFoodResults);

        // Optimize Coffee tab content
        const optCoffeeContent = document.createElement('div');
        optCoffeeContent.id = 'mwi-csim-optcoffee-content';
        optCoffeeContent.style.cssText = 'display:none; flex-direction:column; flex:1; overflow:hidden;';

        const optCoffeeControls = document.createElement('div');
        optCoffeeControls.style.cssText = `
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            padding: 10px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;
        optCoffeeControls.innerHTML = `
            <label style="color:#888; font-size:12px;">Zone</label>
            <select id="mwi-csim-optcoffee-zone" style="${selectStyle}"></select>
            <label style="color:#888; font-size:12px;">Tier</label>
            <select id="mwi-csim-optcoffee-tier" style="${selectStyle} flex:0; width:64px; min-width:64px;"></select>
            <label style="color:#888; font-size:12px;">Test Hours</label>
            <input id="mwi-csim-optcoffee-hours" type="number" min="1" max="1000" value="${config.getSettingValue('combatSim_optimizeCoffeeHours', 2)}" style="${inputStyle}">
            <button id="mwi-csim-optcoffee-run" style="
                margin-left: auto;
                background: ${ACCENT_BTN_BG};
                color: ${ACCENT};
                border: 1px solid ${ACCENT_BTN_BORDER};
                border-radius: 6px;
                padding: 5px 14px;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                font-family: inherit;">Optimize</button>
            <button id="mwi-csim-optcoffee-stop" style="
                display:none;
                background:rgba(244, 67, 54, 0.2);
                border:1px solid rgba(244, 67, 54, 0.4);
                color:#f44336;
                border-radius:4px;
                padding:5px 10px;
                font-size:12px;
                font-weight:600;
                cursor:pointer;
                font-family:inherit;">Stop</button>
        `;

        const optCoffeeProgress = document.createElement('div');
        optCoffeeProgress.id = 'mwi-csim-optcoffee-progress-container';
        optCoffeeProgress.style.cssText = 'display:none; padding:6px 14px; flex-shrink:0;';
        optCoffeeProgress.innerHTML = `
            <div style="background:#1a1a2e; border-radius:4px; height:18px; overflow:hidden; position:relative; border:1px solid #333;">
                <div id="mwi-csim-optcoffee-progress-fill" style="height:100%; width:0%; background:linear-gradient(90deg, ${ACCENT_BTN_BG}, ${ACCENT}); border-radius:3px; transition:width 0.2s ease;"></div>
                <span id="mwi-csim-optcoffee-progress-text" style="position:absolute; top:0; left:0; right:0; text-align:center; font-size:11px; line-height:18px; color:#e0e0e0; font-weight:600;">0 / 0</span>
            </div>
        `;

        const optCoffeeResults = document.createElement('div');
        optCoffeeResults.id = 'mwi-csim-optcoffee-results';
        optCoffeeResults.style.cssText = 'flex:1; overflow-y:auto; padding:10px 14px;';
        optCoffeeResults.innerHTML = `<div style="color:#555; font-size:12px; text-align:center; padding:20px 0;">Select a zone and click Optimize.</div>`;

        optCoffeeContent.appendChild(optCoffeeControls);
        optCoffeeContent.appendChild(optCoffeeProgress);
        optCoffeeContent.appendChild(optCoffeeResults);

        // Ultimate Sim tab content
        const optUltimateContent = document.createElement('div');
        optUltimateContent.id = 'mwi-csim-optultimate-content';
        optUltimateContent.style.cssText = 'display:none; flex-direction:column; flex:1; overflow:hidden;';

        const usimControls = document.createElement('div');
        usimControls.style.cssText = `
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            padding: 10px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;
        usimControls.innerHTML = `
            <label style="color:#888; font-size:12px;">Start Zone</label>
            <select id="mwi-csim-usim-zone" style="${selectStyle}"></select>
            <label style="color:#888; font-size:12px;">Tier</label>
            <select id="mwi-csim-usim-tier" style="${selectStyle} flex:0; width:56px; min-width:56px;"></select>
            <label style="color:#888; font-size:12px;">Optimize for</label>
            <select id="mwi-csim-usim-metric" style="${selectStyle} flex:0; width:110px; min-width:110px;">
                <option value="xp">XP/hr</option>
                <option value="mixed">Best Mixed</option>
                <option value="profit">Profit/hr</option>
            </select>
        `;

        const usimControls2 = document.createElement('div');
        usimControls2.style.cssText = `
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            padding: 0 14px 10px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;
        usimControls2.innerHTML = `
            <label style="color:#888; font-size:12px;">Food hrs</label>
            <input id="mwi-csim-usim-food-hours" type="number" min="1" max="1000" value="${config.getSettingValue('combatSim_ultimateSimFoodHours', 2)}" style="${inputStyle}">
            <label style="color:#888; font-size:12px;">Coffee hrs</label>
            <input id="mwi-csim-usim-coffee-hours" type="number" min="1" max="1000" value="${config.getSettingValue('combatSim_ultimateSimCoffeeHours', 2)}" style="${inputStyle}">
            <label style="color:#888; font-size:12px;">All-zones hrs</label>
            <input id="mwi-csim-usim-zones-hours" type="number" min="1" max="10000" value="${config.getSettingValue('combatSim_ultimateSimZonesHours', 10)}" style="${inputStyle}">
            <label style="color:#888; font-size:12px;">Max iterations</label>
            <input id="mwi-csim-usim-max-iter" type="number" min="1" max="50" value="${config.getSettingValue('combatSim_ultimateSimMaxIterations', 10)}" style="${inputStyle}">
            <label style="color:#888; font-size:12px; display:flex; align-items:center; gap:4px; cursor:pointer;">
                <input id="mwi-csim-usim-exclude-dungeons" type="checkbox">Exclude dungeons
            </label>
            <label style="color:#888; font-size:12px; display:flex; align-items:center; gap:4px; cursor:pointer;">
                <input id="mwi-csim-usim-include-zones" type="checkbox" checked>Zones
            </label>
            <label style="color:#888; font-size:12px; display:flex; align-items:center; gap:4px; cursor:pointer;">
                <input id="mwi-csim-usim-include-solo" type="checkbox">Individual Mobs
            </label>
            <button id="mwi-csim-usim-run" style="
                margin-left: auto;
                background: ${ACCENT_BTN_BG};
                color: ${ACCENT};
                border: 1px solid ${ACCENT_BTN_BORDER};
                border-radius: 6px;
                padding: 5px 14px;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                font-family: inherit;">Start</button>
            <button id="mwi-csim-usim-stop" style="
                display:none;
                background:rgba(244, 67, 54, 0.2);
                border:1px solid rgba(244, 67, 54, 0.4);
                color:#f44336;
                border-radius:4px;
                padding:5px 10px;
                font-size:12px;
                font-weight:600;
                cursor:pointer;
                font-family:inherit;">Stop</button>
        `;

        const usimProgress = document.createElement('div');
        usimProgress.id = 'mwi-csim-usim-progress-container';
        usimProgress.style.cssText = 'display:none; padding:6px 14px; flex-shrink:0;';
        usimProgress.innerHTML = `
            <div style="background:#1a1a2e; border-radius:4px; height:18px; overflow:hidden; position:relative; border:1px solid #333;">
                <div id="mwi-csim-usim-progress-fill" style="height:100%; width:0%; background:linear-gradient(90deg, ${ACCENT_BTN_BG}, ${ACCENT}); border-radius:3px; transition:width 0.2s ease;"></div>
                <span id="mwi-csim-usim-progress-text" style="position:absolute; top:0; left:0; right:0; text-align:center; font-size:11px; line-height:18px; color:#e0e0e0; font-weight:600;">Ready</span>
            </div>
        `;

        const usimResults = document.createElement('div');
        usimResults.id = 'mwi-csim-usim-results';
        usimResults.style.cssText = 'flex:1; overflow-y:auto; padding:10px 14px;';
        usimResults.innerHTML = `<div style="color:#555; font-size:12px; text-align:center; padding:20px 0;">Select a start zone and click Start.</div>`;

        optUltimateContent.appendChild(usimControls);
        optUltimateContent.appendChild(usimControls2);
        optUltimateContent.appendChild(usimProgress);
        optUltimateContent.appendChild(usimResults);

        // Progression tab content: plan brew-vs-combat over a fixed time budget using saved Builds.
        const progressionContent = document.createElement('div');
        progressionContent.id = 'mwi-csim-progression-content';
        progressionContent.style.cssText = 'display:none; flex-direction:column; flex:1; overflow:hidden;';

        const progControls = document.createElement('div');
        progControls.style.cssText = `
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            padding: 10px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;
        progControls.innerHTML = `
            <label style="color:#888; font-size:12px;">Style</label>
            <select id="mwi-csim-prog-style" style="${selectStyle} flex:0; width:90px; min-width:90px;">
                <option value="all">All</option>
                <option value="melee">Melee</option>
                <option value="ranged">Ranged</option>
                <option value="magic">Magic</option>
            </select>
            <label style="color:#888; font-size:12px;">Hours</label>
            <input id="mwi-csim-prog-hours" type="number" min="1" max="1000000" value="1000" style="${inputStyle}">
            <label style="color:#888; font-size:12px;">Alt. Gold/hr</label>
            <input id="mwi-csim-prog-brewgph" type="number" min="0" step="1000" value="2300000" style="${inputStyle} width:90px;">
            <label title="Stop the plan search after checking this many plans and use the best one found so far" style="color:#888; font-size:12px;">Max Plans</label>
            <input id="mwi-csim-prog-maxplans" type="number" min="1000" step="10000" value="100000" style="${inputStyle} width:80px;">
            <label title="When moving to a new gear stage, credit selling off any old gear that isn't reused (at 90% of its buy price, minus 5% market tax) toward the new stage's cost" style="color:#888; font-size:12px; display:flex; align-items:center; gap:4px; cursor:pointer;">
                <input id="mwi-csim-prog-sell-old" type="checkbox" style="accent-color:${ACCENT};">
                Sell old gear
            </label>
            <button id="mwi-csim-prog-run" style="
                margin-left: auto;
                background: ${ACCENT_BTN_BG};
                color: ${ACCENT};
                border: 1px solid ${ACCENT_BTN_BORDER};
                border-radius: 6px;
                padding: 5px 14px;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                font-family: inherit;">Run Analysis</button>
            <button id="mwi-csim-prog-stop" style="
                display:none;
                background:rgba(244, 67, 54, 0.2);
                border:1px solid rgba(244, 67, 54, 0.4);
                color:#f44336;
                border-radius:4px;
                padding:5px 10px;
                font-size:12px;
                font-weight:600;
                cursor:pointer;
                font-family:inherit;">Stop</button>
            <button id="mwi-csim-prog-clear-cache" title="Force every checked build to be re-simulated on the next run, instead of reusing cached rates" style="
                background:transparent;
                border:1px solid #555;
                color:#888;
                border-radius:4px;
                padding:5px 10px;
                font-size:11px;
                cursor:pointer;
                font-family:inherit;">Clear Cache</button>
        `;

        const progWeightRow = document.createElement('div');
        progWeightRow.style.cssText = `
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 8px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
        `;
        progWeightRow.innerHTML = `
            <label style="color:#888; font-size:12px; flex-shrink:0;">Optimize for</label>
            <span style="color:#e8a87c; font-size:11px; flex-shrink:0; width:34px;">Gold</span>
            <input id="mwi-csim-prog-weight" type="range" min="0" max="100" value="100" style="flex:1; accent-color:${ACCENT};">
            <span style="color:${ACCENT}; font-size:11px; flex-shrink:0; width:26px;">XP</span>
            <span id="mwi-csim-prog-weight-label" style="color:#e0e0e0; font-size:11px; flex-shrink:0; width:80px; text-align:right;">100% XP</span>
        `;

        const progBuildsRow = document.createElement('div');
        progBuildsRow.style.cssText = `
            padding: 8px 14px;
            border-bottom: 1px solid #222;
            flex-shrink: 0;
            max-height: 110px;
            overflow-y: auto;
        `;
        progBuildsRow.innerHTML = `
            <div style="color:#888; font-size:11px; margin-bottom:4px;">Saved Builds to include (your current gear counts as items in your bank)</div>
            <div id="mwi-csim-prog-builds" style="display:flex; flex-direction:column; gap:2px;"></div>
        `;

        const progProgress = document.createElement('div');
        progProgress.id = 'mwi-csim-prog-progress';
        progProgress.style.cssText = 'display:none; padding:6px 14px; flex-shrink:0;';
        progProgress.innerHTML = `
            <div style="background:#1a1a2e; border-radius:4px; height:18px; overflow:hidden; position:relative; border:1px solid #333;">
                <div id="mwi-csim-prog-progress-fill" style="height:100%; width:0%; background:linear-gradient(90deg, ${ACCENT_BTN_BG}, ${ACCENT}); border-radius:3px; transition:width 0.2s ease;"></div>
                <span id="mwi-csim-prog-progress-text" style="position:absolute; top:0; left:0; right:0; text-align:center; font-size:11px; line-height:18px; color:#e0e0e0; font-weight:600;">Ready</span>
            </div>
        `;

        const progResults = document.createElement('div');
        progResults.id = 'mwi-csim-prog-results';
        progResults.style.cssText = 'flex:1; overflow-y:auto; padding:10px 14px;';
        progResults.innerHTML = `<div style="color:#555; font-size:12px; text-align:center; padding:20px 0;">Save a few gear Builds in Configure, pick your target hours and objective, then click Run Analysis.</div>`;

        progressionContent.appendChild(progControls);
        progressionContent.appendChild(progWeightRow);
        progressionContent.appendChild(progBuildsRow);
        progressionContent.appendChild(progProgress);
        progressionContent.appendChild(progResults);

        // Status bar
        const status = document.createElement('div');
        status.id = 'mwi-csim-status';
        status.style.cssText =
            'padding:6px 14px; color:#555; font-size:11px; border-top:1px solid #1a1a1a; flex-shrink:0; text-align:center;';
        status.textContent = 'Select a zone and click Simulate.';

        this.panel.appendChild(header);
        this.panel.appendChild(tabBar);
        this.panel.appendChild(configureContent);
        this.panel.appendChild(resultsContent);
        this.panel.appendChild(seekContent);
        this.panel.appendChild(upgradeContent);
        this.panel.appendChild(levelTargetContent);
        this.panel.appendChild(optFoodContent);
        this.panel.appendChild(optCoffeeContent);
        this.panel.appendChild(optUltimateContent);
        this.panel.appendChild(progressionContent);
        this.panel.appendChild(status);

        const resizeHandle = document.createElement('div');
        resizeHandle.style.cssText = `
            position: absolute;
            bottom: 0;
            right: 0;
            width: 16px;
            height: 16px;
            cursor: nwse-resize;
            background: linear-gradient(135deg, transparent 50%, rgba(74, 158, 255, 0.4) 50%);
            border-radius: 0 0 8px 0;
            z-index: 1;
        `;
        this.panel.appendChild(resizeHandle);
        this._setupResize(resizeHandle);

        document.body.appendChild(this.panel);
        registerFloatingPanel(this.panel);

        // Event listeners
        this.panel.querySelector('#mwi-csim-close').addEventListener('click', () => {
            this.panel.style.display = 'none';
        });
        this.panel.querySelector('#mwi-csim-run').addEventListener('click', () => this._onSimulate());
        this.panel.querySelector('#mwi-csim-stop').addEventListener('click', () => this._onSimulate());
        this.panel.addEventListener('mousedown', () => bringPanelToFront(this.panel));

        // Tab switching
        this.panel
            .querySelector('#mwi-csim-tab-configure')
            .addEventListener('click', () => this._switchTab('configure'));
        this.panel.querySelector('#mwi-csim-tab-results').addEventListener('click', () => this._switchTab('results'));
        this.panel.querySelector('#mwi-csim-tab-seek').addEventListener('click', () => this._switchTab('seek'));
        this.panel.querySelector('#mwi-csim-tab-upgrade').addEventListener('click', () => this._switchTab('upgrade'));
        this.panel
            .querySelector('#mwi-csim-tab-leveltarget')
            .addEventListener('click', () => this._switchTab('leveltarget'));
        this.panel.querySelector('#mwi-csim-tab-optfood').addEventListener('click', () => this._switchTab('optfood'));
        this.panel
            .querySelector('#mwi-csim-tab-optcoffee')
            .addEventListener('click', () => this._switchTab('optcoffee'));
        this.panel
            .querySelector('#mwi-csim-tab-optultimate')
            .addEventListener('click', () => this._switchTab('optultimate'));
        this.panel
            .querySelector('#mwi-csim-tab-progression')
            .addEventListener('click', () => this._switchTab('progression'));

        this.panel
            .querySelector('#mwi-csim-optfood-zone')
            .addEventListener('change', () =>
                this._updateGenericTierDropdown('mwi-csim-optfood-zone', 'mwi-csim-optfood-tier')
            );
        this.panel.querySelector('#mwi-csim-optfood-run').addEventListener('click', () => this._onOptimizeFood());
        this.panel.querySelector('#mwi-csim-optfood-stop').addEventListener('click', () => {
            this._foodAborted = true;
            cancelSimulation();
        });

        this.panel
            .querySelector('#mwi-csim-optcoffee-zone')
            .addEventListener('change', () =>
                this._updateGenericTierDropdown('mwi-csim-optcoffee-zone', 'mwi-csim-optcoffee-tier')
            );
        this.panel.querySelector('#mwi-csim-optcoffee-run').addEventListener('click', () => this._onOptimizeCoffee());
        this.panel.querySelector('#mwi-csim-optcoffee-stop').addEventListener('click', () => {
            this._coffeeAborted = true;
            cancelSimulation();
        });

        this.panel
            .querySelector('#mwi-csim-usim-zone')
            .addEventListener('change', () =>
                this._updateGenericTierDropdown('mwi-csim-usim-zone', 'mwi-csim-usim-tier', true)
            );
        this.panel.querySelector('#mwi-csim-usim-run').addEventListener('click', () => this._onUltimateSimRun());
        this.panel.querySelector('#mwi-csim-usim-stop').addEventListener('click', () => {
            this._usimAborted = true;
            cancelSimulation();
            cancelAllZonesSimulation();
        });
        this.panel.querySelector('#mwi-csim-upgrade-run').addEventListener('click', () => this._onUpgradeAnalyze());
        this.panel.querySelector('#mwi-csim-upgrade-stop').addEventListener('click', () => {
            this._upgradeAborted = true;
        });
        this.panel.querySelector('#mwi-csim-lt-run').addEventListener('click', () => this._onLevelTargetRun());
        this.panel.querySelector('#mwi-csim-lt-stop').addEventListener('click', () => {
            this._levelTargetAborted = true;
            cancelSimulation();
        });
        this.panel.querySelector('#mwi-csim-prog-run').addEventListener('click', () => this._onProgressionRun());
        this.panel.querySelector('#mwi-csim-prog-stop').addEventListener('click', () => {
            this._progressionAborted = true;
            cancelAllZonesSimulation();
            cancelProgressionOptimization();
        });
        this.panel.querySelector('#mwi-csim-prog-clear-cache').addEventListener('click', () => {
            this._progressionZoneCache.clear();
            this._setStatus('Progression zone cache cleared — next run will re-simulate everything.');
        });
        this.panel.querySelector('#mwi-csim-prog-style').addEventListener('change', () => {
            this._populateProgressionBuilds();
        });
        this.panel.querySelector('#mwi-csim-prog-weight').addEventListener('input', (e) => {
            this._updateProgressionWeightLabel(e.target.value);
        });
        this.panel.querySelector('#mwi-csim-upgrade-mode').addEventListener('change', (e) => {
            const levelGroup = this.panel.querySelector('#mwi-csim-upgrade-level-group');
            const budgetGroup = this.panel.querySelector('#mwi-csim-upgrade-budget-group');
            const budgetLabel = this.panel.querySelector('#mwi-csim-upgrade-budget-label');
            const budgetInput = this.panel.querySelector('#mwi-csim-upgrade-swap-budget');
            const levelBoostGroup = this.panel.querySelector('#mwi-csim-upgrade-level-boost-group');
            const reorderGroup = this.panel.querySelector('#mwi-csim-upgrade-reorder-group');
            const depthGroup = this.panel.querySelector('#mwi-csim-upgrade-depth-group');
            const isEquipmentMode = e.target.value === 'equipment';
            const isLevelMode = e.target.value === 'ability_level';
            const isSwapMode = e.target.value === 'ability_swap';
            const isOptimizeMode = e.target.value === 'ability_optimize';
            levelGroup.style.display = isLevelMode ? 'inline-flex' : 'none';
            budgetGroup.style.display = isLevelMode ? 'none' : 'inline-flex';
            levelBoostGroup.style.display = isEquipmentMode ? 'inline-flex' : 'none';
            reorderGroup.style.display = isSwapMode ? 'inline-flex' : 'none';
            depthGroup.style.display = isOptimizeMode ? 'inline-flex' : 'none';
            if (isEquipmentMode) {
                budgetLabel.textContent = 'Max Cost (M coins)';
                budgetInput.title =
                    'Coin budget (in millions, decimals allowed) to filter equipment candidates by. Leave blank to default to 1M.';
            } else if (isSwapMode) {
                budgetLabel.textContent = 'Budget (M coins)';
                budgetInput.title =
                    'Coin budget (in millions, decimals allowed) to size swap/level candidates against. Leave blank to use the average cost already invested in your equipped abilities.';
            } else if (isOptimizeMode) {
                budgetLabel.textContent = 'Total Budget (M coins)';
                budgetInput.title =
                    'Total coin budget (in millions) to spend across your whole ability loadout (special + all unlocked normal slots). Ignores what you currently have equipped and searches for the best affordable combination from scratch. Leave blank to size against the average cost already invested in your equipped abilities.';
            }
            if (isLevelMode) {
                this._setDefaultAbilityTargetLevel();
            }
        });
        this.panel.querySelector('#mwi-csim-upgrade-level-type').addEventListener('change', (e) => {
            const input = this.panel.querySelector('#mwi-csim-upgrade-target-level');
            if (e.target.value === 'increment') {
                input.value = '5';
                input.placeholder = '+5';
                input.title = 'Number of levels to add to each ability';
                input.step = '1';
            } else if (e.target.value === 'target') {
                input.value = '';
                input.placeholder = 'e.g. 80';
                input.title = 'Absolute target level for all abilities';
                input.step = '1';
            } else {
                // budget
                input.value = '';
                input.placeholder = 'e.g. 1.5';
                input.title =
                    'Coin budget (in millions, decimals allowed) to level each equipped ability up to. ' +
                    'Cost shown is the total value of the ability including XP already invested.';
                input.step = '0.01';
            }
        });
        this.panel.querySelector('#mwi-csim-upgrade-target-level').addEventListener('change', (e) => {
            const levelType = this.panel.querySelector('#mwi-csim-upgrade-level-type')?.value;
            if (levelType === 'budget') return;
            // Increment/target modes are integer levels — floor any decimal input.
            const val = Math.floor(parseFloat(e.target.value));
            if (Number.isNaN(val)) return;
            e.target.value = Math.min(200, Math.max(1, val));
        });

        // Zone change → update tier dropdown
        this.panel.querySelector('#mwi-csim-zone').addEventListener('change', () => this._updateTierDropdown());

        // All Zones toggles
        this.panel.querySelector('#mwi-csim-allzones-group').addEventListener('change', (e) => {
            if (e.target.checked) {
                this.panel.querySelector('#mwi-csim-allzones-solo').checked = false;
                this._allZonesMode = 'group';
            } else {
                this._allZonesMode = null;
            }
            this._updateAllZonesUI();
        });
        this.panel.querySelector('#mwi-csim-allzones-solo').addEventListener('change', (e) => {
            if (e.target.checked) {
                this.panel.querySelector('#mwi-csim-allzones-group').checked = false;
                this._allZonesMode = 'solo';
            } else {
                this._allZonesMode = null;
            }
            this._updateAllZonesUI();
        });

        // Early exit toggle
        this.panel.querySelector('#mwi-csim-earlyexit').addEventListener('change', (e) => {
            this._earlyExitEnabled = e.target.checked;
        });

        // Seek: item search input
        this.panel.querySelector('#mwi-csim-seek-input').addEventListener('input', (e) => {
            this._updateSeekSuggestions(e.target.value);
        });
        this.panel.querySelector('#mwi-csim-seek-input').addEventListener('focus', (e) => {
            this._updateSeekSuggestions(e.target.value);
        });
        this.panel.querySelector('#mwi-csim-seek-input').addEventListener('blur', () => {
            // Delay hide to allow click on suggestion
            setTimeout(() => {
                const sug = this.panel.querySelector('#mwi-csim-seek-suggestions');
                if (sug) sug.style.display = 'none';
            }, 150);
        });
        this.panel.querySelector('#mwi-csim-seek-run').addEventListener('click', () => this._onSeek());
        this.panel.querySelector('#mwi-csim-seek-stop').addEventListener('click', () => {
            cancelAllZonesSimulation();
        });

        this.populateZones();
        this._populateGenericZoneSelect('mwi-csim-optfood-zone', 'mwi-csim-optfood-tier');
        this._populateGenericZoneSelect('mwi-csim-optcoffee-zone', 'mwi-csim-optcoffee-tier');
        this._populateGenericZoneSelect('mwi-csim-usim-zone', 'mwi-csim-usim-tier', true);
        this._setupResultSquareInteractions();
    }

    /**
     * Wire up hover-tooltip/click-menu interactions for item/ability squares rendered in the
     * Upgrade, Optimize Food, Optimize Coffee, and Ultimate Sim result tables (see
     * _buildItemSquares / _renderUpgradeResults / _displayFoodResults / _displayCoffeeResults /
     * _renderUltimateResults). Delegated on the whole panel so it keeps working across the
     * innerHTML rebuilds each result render does.
     * @private
     */
    _setupResultSquareInteractions() {
        this._resultSquareCleanup = setupResultSquareInteractions(this.panel, {
            getItemDetailMap: () => this._gameDataForSquares?.itemDetailMap,
            getAbilityDetailMap: () => this._gameDataForSquares?.abilityDetailMap,
            getLevelExperienceTable: () => this._gameDataForSquares?.levelExperienceTable,
        });
    }

    /**
     * Build the inline item/ability square HTML for a candidate upgrade/combo item, resolving
     * sprite icon names/URLs the same way the shared Lab Sim result squares do.
     * @param {string} hrid - Item or ability hrid.
     * @param {number} [level] - Enhancement level (items) or ability level.
     * @param {boolean} [isAbility]
     * @returns {string}
     * @private
     */
    _buildResultSquareHtml(hrid, level = 0, isAbility = false) {
        if (!hrid) return '';
        const spriteUrl = isAbility ? this._abilitiesSpriteUrl : this._itemsSpriteUrl;
        if (!spriteUrl) return '';
        const iconName = isAbility
            ? hrid.split('/').pop()
            : hrid.startsWith('/ability_books/')
              ? 'ability_book'
              : hrid === '/consumables/coin'
                ? 'coin'
                : hrid.split('/').pop();
        return isAbility
            ? buildAbilitySquareHtml(hrid, iconName, level, spriteUrl)
            : buildItemSquareHtml(hrid, iconName, level, spriteUrl);
    }

    /**
     * Ensure sprite URLs and the gameData used by result-square tooltips are loaded, caching
     * both for reuse across the Upgrade/Optimize Food/Optimize Coffee/Ultimate Sim result
     * renders. Safe to call before every render — resolves instantly once cached.
     * @param {Object} [gameData]
     * @private
     */
    async _ensureResultSquareAssets(gameData) {
        if (gameData) this._gameDataForSquares = gameData;
        if (this._itemsSpriteUrl && this._abilitiesSpriteUrl) return;
        const [itemsSpriteUrl, abilitiesSpriteUrl] = await Promise.all([
            assetManifest.getSpriteUrl('items'),
            assetManifest.getSpriteUrl('abilities'),
        ]);
        this._itemsSpriteUrl = itemsSpriteUrl;
        this._abilitiesSpriteUrl = abilitiesSpriteUrl;
    }

    /**
     * Fill a zone dropdown (by element id) from getCombatZones() and select the current zone,
     * used by the Optimize Food / Optimize Coffee / Ultimate Sim tabs.
     * @param {string} zoneSelectId
     * @param {string} tierSelectId
     * @param {boolean} [useMaxDifficulty] - Ultimate Sim uses zone.maxDifficulty for the tier cap
     *   instead of the isDungeon-based 2/5 cap the other tabs use.
     */
    _populateGenericZoneSelect(zoneSelectId, tierSelectId, useMaxDifficulty = false) {
        const zoneSelect = this.panel?.querySelector(`#${zoneSelectId}`);
        if (!zoneSelect) return;

        const zones = getCombatZones();
        zoneSelect.innerHTML = '';
        for (const zone of zones) {
            const option = document.createElement('option');
            option.value = zone.hrid;
            option.textContent = zone.isDungeon ? `[D] ${zone.name}` : zone.name;
            zoneSelect.appendChild(option);
        }

        const current = getCurrentCombatZone();
        if (current) zoneSelect.value = current.zoneHrid;

        this._updateGenericTierDropdown(zoneSelectId, tierSelectId, useMaxDifficulty);

        if (current) {
            const tierSelect = this.panel.querySelector(`#${tierSelectId}`);
            if (tierSelect) tierSelect.value = String(current.difficultyTier);
        }
    }

    /**
     * Update a tier dropdown (by element id) based on its paired zone select's current value.
     * @param {string} zoneSelectId
     * @param {string} tierSelectId
     * @param {boolean} [useMaxDifficulty]
     */
    _updateGenericTierDropdown(zoneSelectId, tierSelectId, useMaxDifficulty = false) {
        const zoneSelect = this.panel?.querySelector(`#${zoneSelectId}`);
        const tierSelect = this.panel?.querySelector(`#${tierSelectId}`);
        if (!zoneSelect || !tierSelect) return;

        const zones = getCombatZones();
        const zone = zones.find((z) => z.hrid === zoneSelect.value);
        const maxTier = useMaxDifficulty ? (zone?.maxDifficulty ?? 0) : zone?.isDungeon ? 2 : 5;

        const currentTier = parseInt(tierSelect.value) || 0;
        tierSelect.innerHTML = Array.from({ length: maxTier + 1 }, (_, i) => `<option value="${i}">${i}</option>`).join(
            ''
        );
        tierSelect.value = String(Math.min(currentTier, maxTier));
    }

    /**
     * Build player DTOs from the shared Configure-tab loadout (SimEditor), if edited, falling back
     * to live game state otherwise. Used by Optimize Food / Optimize Coffee / Ultimate Sim so all
     * sims operate on the same configured loadout as the main Simulate tab.
     * @returns {Promise<{playerDTOs: Array<Object>, selfHrid: string, baseIndex: number}>}
     */
    async _getConfiguredPlayerDTOs() {
        let playerDTOs;
        let selfHrid;

        const editedDTOs = this._editor?.getEditedDTOs();
        if (editedDTOs) {
            playerDTOs = Object.values(editedDTOs);
            selfHrid = this._editor?.getSelfHrid() || playerDTOs[0]?.hrid || 'player1';
        } else {
            const result = await buildAllPlayerDTOs();
            playerDTOs = result.players;
            selfHrid = result.selfHrid;
        }

        const selfIndex = playerDTOs.findIndex((p) => p.hrid === selfHrid || p === playerDTOs[0]);
        const baseIndex = selfIndex >= 0 ? selfIndex : 0;
        return { playerDTOs, selfHrid, baseIndex };
    }

    /**
     * Fill the zone dropdown from getCombatZones() and select the current zone.
     */
    populateZones() {
        const zoneSelect = this.panel?.querySelector('#mwi-csim-zone');
        if (!zoneSelect) return;

        const zones = getCombatZones();
        zoneSelect.innerHTML = '';

        for (const zone of zones) {
            const option = document.createElement('option');
            option.value = zone.hrid;
            option.textContent = zone.isDungeon ? `[D] ${zone.name}` : zone.name;
            zoneSelect.appendChild(option);
        }

        // Select current zone and tier if available
        const current = getCurrentCombatZone();
        if (current) {
            zoneSelect.value = current.zoneHrid;
        }

        this._updateTierDropdown();

        // Restore current tier after dropdown is rebuilt
        if (current) {
            const tierSelect = this.panel.querySelector('#mwi-csim-tier');
            if (tierSelect) {
                tierSelect.value = String(current.difficultyTier);
            }
        }
    }

    /**
     * Update the tier dropdown based on the currently selected zone.
     * Regular zones: T0-T5, Dungeons: T0-T2.
     * @private
     */
    _updateTierDropdown() {
        const zoneSelect = this.panel?.querySelector('#mwi-csim-zone');
        const tierSelect = this.panel?.querySelector('#mwi-csim-tier');
        if (!zoneSelect || !tierSelect) return;

        const selectedHrid = zoneSelect.value;
        const zones = getCombatZones();
        const zone = zones.find((z) => z.hrid === selectedHrid);
        const maxTier = zone?.isDungeon ? 2 : 5;

        const currentTier = parseInt(tierSelect.value) || 0;
        tierSelect.innerHTML = Array.from({ length: maxTier + 1 }, (_, i) => `<option value="${i}">${i}</option>`).join(
            ''
        );
        tierSelect.value = String(Math.min(currentTier, maxTier));
    }

    /**
     * Update UI visibility when All Zones mode changes.
     * Shows/hides zone checklist, hides single-zone controls.
     * @private
     */
    _updateAllZonesUI() {
        const checklist = this.panel?.querySelector('#mwi-csim-zone-checklist');
        const zoneSelect = this.panel?.querySelector('#mwi-csim-zone');
        const tierSelect = this.panel?.querySelector('#mwi-csim-tier');
        const zoneLabel = zoneSelect?.previousElementSibling;
        const tierLabel = tierSelect?.previousElementSibling;
        const earlyExitLabel = this.panel?.querySelector('#mwi-csim-earlyexit-label');
        const allZonesHoursInput = this.panel?.querySelector('#mwi-csim-allzones-hours');
        const allZonesHoursLabel = this.panel?.querySelector('#mwi-csim-allzones-hours-label');
        const mainHoursInput = this.panel?.querySelector('#mwi-csim-hours');
        const mainHoursLabel = mainHoursInput?.previousElementSibling;

        if (!checklist) return;

        if (this._allZonesMode) {
            // Hide single-zone controls
            if (zoneSelect) zoneSelect.style.display = 'none';
            if (tierSelect) tierSelect.style.display = 'none';
            if (zoneLabel) zoneLabel.style.display = 'none';
            if (tierLabel) tierLabel.style.display = 'none';
            if (mainHoursInput) mainHoursInput.style.display = 'none';
            if (mainHoursLabel) mainHoursLabel.style.display = 'none';
            if (earlyExitLabel) earlyExitLabel.style.display = 'flex';
            if (allZonesHoursInput) allZonesHoursInput.style.display = '';
            if (allZonesHoursLabel) allZonesHoursLabel.style.display = '';

            // Show checklist with zones
            checklist.style.display = 'block';
            this._populateZoneChecklist();
        } else {
            // Show single-zone controls
            if (zoneSelect) zoneSelect.style.display = '';
            if (tierSelect) tierSelect.style.display = '';
            if (zoneLabel) zoneLabel.style.display = '';
            if (tierLabel) tierLabel.style.display = '';
            if (mainHoursInput) mainHoursInput.style.display = '';
            if (mainHoursLabel) mainHoursLabel.style.display = '';
            if (earlyExitLabel) earlyExitLabel.style.display = 'none';
            if (allZonesHoursInput) allZonesHoursInput.style.display = 'none';
            if (allZonesHoursLabel) allZonesHoursLabel.style.display = 'none';

            // Hide checklist
            checklist.style.display = 'none';
        }
    }

    /**
     * Populate the zone checklist based on current all-zones mode.
     * @private
     */
    _populateZoneChecklist() {
        const checklist = this.panel?.querySelector('#mwi-csim-zone-checklist');
        if (!checklist) return;

        const zones = getCombatZones().filter((z) => {
            if (z.isDungeon) return false;
            if (this._allZonesMode === 'group') return z.maxSpawnCount > 1;
            if (this._allZonesMode === 'solo') return z.maxSpawnCount === 1;
            return false;
        });

        const checkAllId = 'mwi-csim-checkall';
        checklist.innerHTML = `
            <label style="display:flex; align-items:center; gap:4px; color:${ACCENT}; font-size:11px; font-weight:600; margin-bottom:4px; cursor:pointer;">
                <input type="checkbox" id="${checkAllId}" checked style="margin:0; cursor:pointer;">
                Check All
            </label>
        `;

        for (const zone of zones) {
            const label = document.createElement('label');
            label.style.cssText =
                'display:flex; align-items:center; gap:4px; color:#ccc; font-size:11px; padding:1px 0; cursor:pointer;';
            label.innerHTML = `<input type="checkbox" class="mwi-csim-zone-cb" data-hrid="${zone.hrid}" checked style="margin:0; cursor:pointer;"> ${zone.name}`;
            checklist.appendChild(label);
        }

        // Check All toggle
        checklist.querySelector(`#${checkAllId}`).addEventListener('change', (e) => {
            checklist.querySelectorAll('.mwi-csim-zone-cb').forEach((cb) => {
                cb.checked = e.target.checked;
            });
        });
    }

    /**
     * Get selected zones expanded into all difficulty tiers.
     * @returns {Array<{zoneHrid: string, difficultyTier: number, name: string}>}
     * @private
     */
    _getSelectedAllZones() {
        const checklist = this.panel?.querySelector('#mwi-csim-zone-checklist');
        if (!checklist) return [];

        const allZones = getCombatZones();
        const selected = [];

        checklist.querySelectorAll('.mwi-csim-zone-cb:checked').forEach((cb) => {
            const hrid = cb.dataset.hrid;
            const zone = allZones.find((z) => z.hrid === hrid);
            if (!zone) return;

            for (let t = 0; t <= zone.maxDifficulty; t++) {
                selected.push({ zoneHrid: zone.hrid, difficultyTier: t, name: zone.name });
            }
        });

        return selected;
    }

    /**
     * Display all-zones comparison results in a sortable table.
     * @param {Array<Object>} zoneResults - Array of {zone, simResult, revenue}
     * @param {number} hours - Simulation hours
     * @param {Object} gameData - Game data maps
     * @private
     */
    _displayAllZonesResults(zoneResults, hours, gameData) {
        const container = this.panel?.querySelector('#mwi-csim-results');
        if (!container) return;

        this._allZonesResults = zoneResults;
        container.style.display = 'block';

        const skillCols = [
            { key: 'totalXP', label: 'Total XP/hr' },
            { key: 'profitDay', label: 'Profit/day' },
            { key: 'stamina', label: 'Stam' },
            { key: 'intelligence', label: 'Int' },
            { key: 'attack', label: 'Atk' },
            { key: 'melee', label: 'Melee' },
            { key: 'defense', label: 'Def' },
            { key: 'ranged', label: 'Ranged' },
            { key: 'magic', label: 'Magic' },
        ];

        const cols = [
            { key: 'zone', label: 'Zone' },
            { key: 'tier', label: 'T' },
            { key: 'encounters', label: 'Enc/hr' },
            { key: 'deaths', label: 'Deaths/hr' },
            { key: 'oom', label: 'Mana OOM' },
            ...skillCols,
            { key: 'revenue', label: 'Rev/hr' },
            { key: 'expenses', label: 'Cost/hr' },
            { key: 'profit', label: 'Profit/hr' },
        ];

        // Build row data
        const playerHrid = this._activePlayerTab || 'player1';
        const rows = zoneResults
            .filter((r) => r && r.simResult)
            .map((r) => {
                const sim = r.simResult;
                const simHours = (sim.simulatedTime || 0) / (3600 * 1e9) || hours;
                const xp = sim.experienceGained?.[playerHrid] || {};

                const totalXP = Object.values(xp).reduce((s, v) => s + v, 0) / simHours;
                const playerDeaths = (sim.deaths?.[playerHrid] || 0) / simHours;
                const encounters = (sim.encounters || 0) / simHours;
                const oom = sim.playerRanOutOfMana?.[playerHrid] ?? false;

                return {
                    zone: r.zone.name,
                    tier: r.zone.difficultyTier,
                    encounters,
                    deaths: playerDeaths,
                    oom,
                    totalXP,
                    stamina: (xp.stamina || 0) / simHours,
                    intelligence: (xp.intelligence || 0) / simHours,
                    attack: (xp.attack || 0) / simHours,
                    melee: (xp.melee || 0) / simHours,
                    defense: (xp.defense || 0) / simHours,
                    ranged: (xp.ranged || 0) / simHours,
                    magic: (xp.magic || 0) / simHours,
                    revenue: r.revenue?.revenuePerHour || 0,
                    expenses: r.revenue?.costPerHour || 0,
                    profit: r.revenue?.netPerHour || 0,
                    profitDay: (r.revenue?.netPerHour || 0) * 24,
                };
            });

        // Sort
        if (this._allZonesSortCol) {
            const col = this._allZonesSortCol;
            const asc = this._allZonesSortAsc;
            rows.sort((a, b) => {
                const va = a[col] ?? 0;
                const vb = b[col] ?? 0;
                if (typeof va === 'string') return asc ? va.localeCompare(vb) : vb.localeCompare(va);
                return asc ? va - vb : vb - va;
            });
        }

        // Find max values per numeric column for highlighting
        const maxVals = {};
        const minVals = {};
        for (const col of cols) {
            if (col.key === 'zone' || col.key === 'tier' || col.key === 'oom') continue;
            const values = rows.map((r) => r[col.key] || 0);
            maxVals[col.key] = Math.max(...values);
            minVals[col.key] = Math.min(...values);
        }

        // Render table
        const headerCells = cols
            .map((col) => {
                const arrow = this._allZonesSortCol === col.key ? (this._allZonesSortAsc ? ' ▲' : ' ▼') : '';
                return `<th data-col="${col.key}" style="padding:3px 4px; cursor:pointer; white-space:nowrap; font-size:10px; font-weight:600; color:#888; border-bottom:1px solid #333; user-select:none;">${col.label}${arrow}</th>`;
            })
            .join('');

        const bodyRows = rows
            .map((row) => {
                const cells = cols
                    .map((col) => {
                        const val = row[col.key];
                        let display;
                        let style = 'padding:2px 4px; font-size:10px; white-space:nowrap;';

                        if (col.key === 'zone') {
                            display = val;
                            style += ' color:#e0e0e0;';
                        } else if (col.key === 'tier') {
                            display = `T${val}`;
                            style += ' color:#888; text-align:center;';
                        } else if (col.key === 'deaths') {
                            display = val.toFixed(2);
                            style += ' text-align:right; font-variant-numeric:tabular-nums;';

                            const bestVal = minVals[col.key];
                            const isBest = bestVal !== undefined && val === bestVal && rows.length > 1;
                            if (isBest) {
                                style += ' color:#4caf50; font-weight:600;';
                            } else if (val > 0) {
                                style += ' color:#f44336;';
                            } else {
                                style += ' color:#e0e0e0;';
                            }
                        } else if (col.key === 'oom') {
                            display = val ? 'Yes' : 'No';
                            style += ' text-align:center;';
                            style += val ? ' color:#f44336; font-weight:600;' : ' color:#4caf50;';
                        } else {
                            display = formatKMB(Math.round(val));
                            style += ' text-align:right; font-variant-numeric:tabular-nums;';

                            // Highlight best value per column in green
                            const isLowerBetter = col.key === 'expenses';
                            const bestVal = isLowerBetter ? minVals[col.key] : maxVals[col.key];
                            const isBest = bestVal !== undefined && val === bestVal && rows.length > 1;

                            if (isBest) {
                                style += ' color:#4caf50; font-weight:600;';
                            } else if ((col.key === 'profit' || col.key === 'profitDay') && val < 0) {
                                style += ' color:#f44336;';
                            } else {
                                style += ' color:#e0e0e0;';
                            }
                        }

                        return `<td style="${style}">${display}</td>`;
                    })
                    .join('');
                return `<tr style="border-bottom:1px solid #1a1a1a;">${cells}</tr>`;
            })
            .join('');

        container.innerHTML = `
            <div style="overflow-x:auto;">
                <table style="width:100%; border-collapse:collapse; min-width:800px;">
                    <thead><tr>${headerCells}</tr></thead>
                    <tbody>${bodyRows}</tbody>
                </table>
            </div>
        `;

        // Add sort listeners
        container.querySelectorAll('th[data-col]').forEach((th) => {
            th.addEventListener('click', () => {
                const col = th.dataset.col;
                if (this._allZonesSortCol === col) {
                    this._allZonesSortAsc = !this._allZonesSortAsc;
                } else {
                    this._allZonesSortCol = col;
                    this._allZonesSortAsc = col === 'zone'; // Ascending for zone name, descending for numbers
                }
                this._displayAllZonesResults(zoneResults, hours, gameData);
            });
        });
    }

    /**
     * Populate (or refresh) the seekable item list from all combat zone drop tables.
     * Only called once per game data session; subsequent calls are no-ops if list is cached.
     * @private
     */
    _populateSeekItems() {
        if (this._seekItems.length > 0) return;

        const gameData = buildGameDataPayload();
        if (!gameData) return;

        const { actionDetailMap, combatMonsterDetailMap } = gameData;
        if (!actionDetailMap || !combatMonsterDetailMap) return;

        const itemHridSet = new Set();

        for (const action of Object.values(actionDetailMap)) {
            if (action.type !== '/action_types/combat') continue;
            const isDungeon = action.combatZoneInfo?.isDungeon || false;

            if (isDungeon) {
                for (const drop of action.combatZoneInfo?.dungeonInfo?.rewardDropTable || []) {
                    if (drop.itemHrid) itemHridSet.add(drop.itemHrid);
                }
            } else {
                const spawns = action.combatZoneInfo?.fightInfo?.randomSpawnInfo?.spawns || [];
                const bossSpawns = action.combatZoneInfo?.fightInfo?.bossSpawns || [];
                for (const spawn of [...spawns, ...bossSpawns]) {
                    const monster = combatMonsterDetailMap[spawn.combatMonsterHrid];
                    if (!monster) continue;
                    for (const drop of monster.dropTable || []) {
                        if (drop.itemHrid) itemHridSet.add(drop.itemHrid);
                    }
                    for (const drop of monster.rareDropTable || []) {
                        if (drop.itemHrid) itemHridSet.add(drop.itemHrid);
                    }
                }
            }
        }

        const clientData = dataManager.getInitClientData();
        const itemDetailMap = clientData?.itemDetailMap || {};

        this._seekItems = Array.from(itemHridSet)
            .map((hrid) => ({ itemHrid: hrid, name: itemDetailMap[hrid]?.name || hrid.split('/').pop() }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    /**
     * Update the seek suggestion list based on the current search text.
     * @param {string} query
     * @private
     */
    _updateSeekSuggestions(query) {
        const container = this.panel?.querySelector('#mwi-csim-seek-suggestions');
        if (!container) return;

        this._populateSeekItems();

        const q = (query || '').toLowerCase().trim();
        if (!q) {
            container.style.display = 'none';
            return;
        }

        const matches = this._seekItems.filter((item) => item.name.toLowerCase().includes(q)).slice(0, 20);

        if (!matches.length) {
            container.style.display = 'none';
            return;
        }

        container.innerHTML = '';
        for (const item of matches) {
            const el = document.createElement('div');
            el.style.cssText =
                'padding:3px 0; font-size:12px; color:#ccc; cursor:pointer; border-bottom:1px solid #1a1a2e;';
            el.textContent = item.name;
            el.addEventListener('mousedown', () => {
                this._seekSelectedItem = item;
                const input = this.panel.querySelector('#mwi-csim-seek-input');
                if (input) input.value = item.name;
                container.style.display = 'none';
            });
            container.appendChild(el);
        }
        container.style.display = 'block';
    }

    /**
     * Run the Seek simulation: find all zones that drop the selected item and rank by items/hr.
     * @private
     */
    async _onSeek() {
        const input = this.panel?.querySelector('#mwi-csim-seek-input');
        const queryText = input?.value?.trim() || '';

        // Resolve selected item — either from prior click or by exact name match
        if (!this._seekSelectedItem || this._seekSelectedItem.name !== queryText) {
            const match = this._seekItems.find((i) => i.name.toLowerCase() === queryText.toLowerCase());
            if (match) {
                this._seekSelectedItem = match;
            } else {
                this._setStatus('No item selected. Type a name and pick from the list.');
                return;
            }
        }

        const { itemHrid, name: itemName } = this._seekSelectedItem;

        const gameData = buildGameDataPayload();
        if (!gameData) {
            this._setStatus('No game data available.');
            return;
        }

        const zones = getZonesThatDropItem(itemHrid, gameData);
        if (!zones.length) {
            const resultsEl = this.panel?.querySelector('#mwi-csim-seek-results');
            if (resultsEl)
                resultsEl.innerHTML =
                    '<div style="color:#888; font-size:12px; padding:20px 0; text-align:center;">No zones drop this item.</div>';
            return;
        }

        const hoursEl = this.panel?.querySelector('#mwi-csim-seek-hours');
        const hours = Math.min(
            10000,
            Math.max(1, parseInt(hoursEl?.value) || config.getSettingValue('combatSim_seekDefaultHours', 10))
        );

        let playerDTOs;
        const editedDTOs = this._editor?.getEditedDTOs();
        if (editedDTOs) {
            playerDTOs = Object.values(editedDTOs);
        } else {
            const result = await buildAllPlayerDTOs();
            playerDTOs = result.players;
            this._playerInfo = result.playerInfo;
            this._activePlayerTab = result.selfHrid;
        }

        if (!playerDTOs.length) {
            this._setStatus('No character data available.');
            return;
        }

        const communityBuffs = getCommunityBuffs();

        // UI setup
        this.isRunning = true;
        const runBtn = this.panel.querySelector('#mwi-csim-seek-run');
        const stopBtn = this.panel.querySelector('#mwi-csim-seek-stop');
        const progressEl = this.panel.querySelector('#mwi-csim-seek-progress');
        const progressFill = this.panel.querySelector('#mwi-csim-seek-progress-fill');
        const progressText = this.panel.querySelector('#mwi-csim-seek-progress-text');
        const resultsEl = this.panel.querySelector('#mwi-csim-seek-results');

        runBtn.disabled = true;
        runBtn.style.opacity = '0.5';
        runBtn.style.cursor = 'not-allowed';
        stopBtn.style.display = '';
        progressEl.style.display = 'block';
        progressFill.style.width = '0%';
        progressText.textContent = '0%';
        resultsEl.innerHTML = '';

        const simStartTime = Date.now();
        const zoneCount = zones.length;
        this.elapsedTimer = setInterval(() => {
            const elapsed = (Date.now() - simStartTime) / 1000;
            this._setStatus(`Seeking ${itemName} in ${zoneCount} zone/tiers... ${formatElapsed(elapsed)}`);
        }, 100);

        try {
            const simZones = zones.map((z) => ({ zoneHrid: z.zoneHrid, difficultyTier: z.difficultyTier }));

            const simResults = await runAllZonesSimulation(
                { gameData, playerDTOs, zones: simZones, hours, communityBuffs, useEarlyExit: false },
                (percent) => {
                    progressFill.style.width = `${percent}%`;
                    progressText.textContent = `${percent}%`;
                }
            );

            clearInterval(this.elapsedTimer);
            this.elapsedTimer = null;
            const totalElapsed = formatElapsed((Date.now() - simStartTime) / 1000);

            const playerHrid = this._activePlayerTab || 'player1';

            const seekRows = simResults
                .map((simResult, i) => {
                    if (!simResult) return null;
                    const zone = zones[i];
                    const simHours = (simResult.simulatedTime || 0) / (3600 * 1e9) || hours;

                    const dropMap = calculateExpectedDrops(simResult, gameData, playerHrid);
                    const itemCount = dropMap.get(itemHrid) || 0;
                    const itemsPerHour = itemCount / simHours;
                    if (itemsPerHour <= 0) return null;

                    let profitPerHour = 0;
                    let costPerHour = 0;
                    try {
                        const revenue = calculateSimRevenue(simResult, gameData, playerHrid, simHours);
                        profitPerHour = revenue.netPerHour;
                        costPerHour = revenue.costPerHour;
                    } catch {
                        // Revenue may not be available
                    }

                    const costPerDrop = itemsPerHour > 0 ? costPerHour / itemsPerHour : 0;

                    return { zone, itemsPerHour, profitPerHour, costPerHour, costPerDrop };
                })
                .filter(Boolean);

            this._seekResults = seekRows;
            this._seekSortCol = 'itemsPerHour';
            this._seekSortAsc = false;
            this._displaySeekResults(seekRows, itemName);
            this._setStatus(`Seek complete in ${totalElapsed}: ${seekRows.length} sources found for ${itemName}`);
        } catch (error) {
            clearInterval(this.elapsedTimer);
            this.elapsedTimer = null;
            if (error.message === 'Cancelled') {
                this._setStatus('Seek cancelled.');
            } else {
                console.error('[CombatSimUI] Seek simulation failed:', error);
                this._setStatus(`Seek error: ${error.message || 'Unknown error'}`);
            }
        } finally {
            this.isRunning = false;
            runBtn.disabled = false;
            runBtn.style.opacity = '1';
            runBtn.style.cursor = 'pointer';
            stopBtn.style.display = 'none';
            progressEl.style.display = 'none';
        }
    }

    /**
     * Render seek results in a sortable table.
     * @param {Array<Object>} rows - seek result rows
     * @param {string} itemName - display name of the sought item
     * @private
     */
    _displaySeekResults(rows, itemName) {
        const container = this.panel?.querySelector('#mwi-csim-seek-results');
        if (!container) return;

        if (!rows.length) {
            container.innerHTML = `<div style="color:#888; font-size:12px; padding:20px 0; text-align:center;">No zones drop ${itemName}.</div>`;
            return;
        }

        const cols = [
            { key: 'zone', label: 'Zone' },
            { key: 'tier', label: 'T' },
            { key: 'itemsPerHour', label: 'Items/hr' },
            { key: 'profitPerHour', label: 'Profit/hr' },
            { key: 'costPerHour', label: 'Cost/hr' },
            { key: 'costPerDrop', label: 'Cost/Drop' },
        ];

        // Sort
        const sortCol = this._seekSortCol || 'itemsPerHour';
        const sortAsc = this._seekSortAsc;
        const sorted = [...rows].sort((a, b) => {
            const va =
                sortCol === 'zone' ? a.zone.name : sortCol === 'tier' ? a.zone.difficultyTier : (a[sortCol] ?? 0);
            const vb =
                sortCol === 'zone' ? b.zone.name : sortCol === 'tier' ? b.zone.difficultyTier : (b[sortCol] ?? 0);
            if (typeof va === 'string') return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
            return sortAsc ? va - vb : vb - va;
        });

        // Best per numeric column (for green highlight)
        const bestItemsPerHour = Math.max(...rows.map((r) => r.itemsPerHour));
        const bestProfitPerHour = Math.max(...rows.map((r) => r.profitPerHour));
        const lowestCostPerHour =
            rows.filter((r) => r.costPerHour > 0).length > 0
                ? Math.min(...rows.filter((r) => r.costPerHour > 0).map((r) => r.costPerHour))
                : null;
        const lowestCostPerDrop =
            rows.filter((r) => r.costPerDrop > 0).length > 0
                ? Math.min(...rows.filter((r) => r.costPerDrop > 0).map((r) => r.costPerDrop))
                : null;

        const arrow = (col) => (this._seekSortCol === col ? (this._seekSortAsc ? ' ▲' : ' ▼') : '');

        const headerCells = cols
            .map(
                (col) =>
                    `<th data-col="${col.key}" style="padding:3px 4px; cursor:pointer; white-space:nowrap; font-size:10px; font-weight:600; color:#888; border-bottom:1px solid #333; user-select:none;">${col.label}${arrow(col.key)}</th>`
            )
            .join('');

        const bodyRows = sorted
            .map((row) => {
                const cells = cols
                    .map((col) => {
                        let display = '';
                        let highlight = false;
                        const cellStyle = 'padding:2px 4px; font-size:10px; white-space:nowrap;';

                        if (col.key === 'zone') {
                            display = row.zone.name;
                        } else if (col.key === 'tier') {
                            display = String(row.zone.difficultyTier);
                        } else if (col.key === 'itemsPerHour') {
                            display = row.itemsPerHour.toFixed(3);
                            highlight = row.itemsPerHour === bestItemsPerHour;
                        } else if (col.key === 'profitPerHour') {
                            display = formatKMB(row.profitPerHour);
                            highlight = row.profitPerHour === bestProfitPerHour && row.profitPerHour > 0;
                        } else if (col.key === 'costPerHour') {
                            display = row.costPerHour > 0 ? formatKMB(row.costPerHour) : '—';
                            highlight = lowestCostPerHour !== null && row.costPerHour === lowestCostPerHour;
                        } else if (col.key === 'costPerDrop') {
                            display = row.costPerDrop > 0 ? formatKMB(row.costPerDrop) : '—';
                            highlight = lowestCostPerDrop !== null && row.costPerDrop === lowestCostPerDrop;
                        }

                        const color = highlight ? '#4caf50' : '#ccc';
                        return `<td style="${cellStyle} color:${color};">${display}</td>`;
                    })
                    .join('');
                return `<tr style="border-bottom:1px solid #1a1a2e;">${cells}</tr>`;
            })
            .join('');

        container.innerHTML = `
            <div style="font-size:11px; color:#888; margin-bottom:8px;">Best sources for <strong style="color:${ACCENT};">${itemName}</strong></div>
            <div style="overflow-x:auto;">
                <table style="width:100%; border-collapse:collapse; min-width:400px;">
                    <thead><tr>${headerCells}</tr></thead>
                    <tbody>${bodyRows}</tbody>
                </table>
            </div>
        `;

        container.querySelectorAll('th[data-col]').forEach((th) => {
            th.addEventListener('click', () => {
                const col = th.dataset.col;
                if (this._seekSortCol === col) {
                    this._seekSortAsc = !this._seekSortAsc;
                } else {
                    this._seekSortCol = col;
                    this._seekSortAsc = col === 'zone' || col === 'tier';
                }
                this._displaySeekResults(rows, itemName);
            });
        });
    }

    /**
     * Reset the Simulate button to its default state.
     * @param {HTMLElement} btn
     * @private
     */
    _resetRunButton(btn) {
        btn.disabled = false;
        btn.style.opacity = '1';
        btn.style.cursor = 'pointer';
    }

    /**
     * Switch between Configure and Results tabs.
     * @param {string} tab - 'configure' or 'results'
     * @private
     */
    _switchTab(tab) {
        this._activeMainTab = tab;
        const configureContent = this.panel.querySelector('#mwi-csim-configure-content');
        const resultsContent = this.panel.querySelector('#mwi-csim-results-content');
        const seekContent = this.panel.querySelector('#mwi-csim-seek-content');
        const upgradeContent = this.panel.querySelector('#mwi-csim-upgrade-content');
        const levelTargetContent = this.panel.querySelector('#mwi-csim-leveltarget-content');
        const optFoodContent = this.panel.querySelector('#mwi-csim-optfood-content');
        const optCoffeeContent = this.panel.querySelector('#mwi-csim-optcoffee-content');
        const optUltimateContent = this.panel.querySelector('#mwi-csim-optultimate-content');
        const progressionContent = this.panel.querySelector('#mwi-csim-progression-content');
        const tabConfigure = this.panel.querySelector('#mwi-csim-tab-configure');
        const tabResults = this.panel.querySelector('#mwi-csim-tab-results');
        const tabSeek = this.panel.querySelector('#mwi-csim-tab-seek');
        const tabUpgrade = this.panel.querySelector('#mwi-csim-tab-upgrade');
        const tabLevelTarget = this.panel.querySelector('#mwi-csim-tab-leveltarget');
        const tabOptFood = this.panel.querySelector('#mwi-csim-tab-optfood');
        const tabOptCoffee = this.panel.querySelector('#mwi-csim-tab-optcoffee');
        const tabOptUltimate = this.panel.querySelector('#mwi-csim-tab-optultimate');
        const tabProgression = this.panel.querySelector('#mwi-csim-tab-progression');

        const activeStyle = `flex:1; padding:7px 0; text-align:center; font-size:12px; font-weight:600; cursor:pointer; border:none; font-family:inherit; transition:all 0.1s; background:${ACCENT_BG}; color:${ACCENT}; border-bottom:2px solid ${ACCENT};`;
        const inactiveStyle =
            'flex:1; padding:7px 0; text-align:center; font-size:12px; font-weight:600; cursor:pointer; border:none; font-family:inherit; transition:all 0.1s; background:transparent; color:#888; border-bottom:2px solid transparent;';

        configureContent.style.display = 'none';
        resultsContent.style.display = 'none';
        if (seekContent) seekContent.style.display = 'none';
        if (upgradeContent) upgradeContent.style.display = 'none';
        if (levelTargetContent) levelTargetContent.style.display = 'none';
        if (optFoodContent) optFoodContent.style.display = 'none';
        if (optCoffeeContent) optCoffeeContent.style.display = 'none';
        if (optUltimateContent) optUltimateContent.style.display = 'none';
        if (progressionContent) progressionContent.style.display = 'none';
        tabConfigure.style.cssText = inactiveStyle;
        tabResults.style.cssText = inactiveStyle;
        if (tabSeek) tabSeek.style.cssText = inactiveStyle;
        if (tabUpgrade) tabUpgrade.style.cssText = inactiveStyle;
        if (tabLevelTarget) tabLevelTarget.style.cssText = inactiveStyle;
        if (tabOptFood) tabOptFood.style.cssText = inactiveStyle;
        if (tabOptCoffee) tabOptCoffee.style.cssText = inactiveStyle;
        if (tabOptUltimate) tabOptUltimate.style.cssText = inactiveStyle;
        if (tabProgression) tabProgression.style.cssText = inactiveStyle;

        if (tab === 'configure') {
            configureContent.style.display = 'flex';
            tabConfigure.style.cssText = activeStyle;
            this._setStatus('Select a zone and click Simulate.');
        } else if (tab === 'seek') {
            if (seekContent) seekContent.style.display = 'flex';
            if (tabSeek) tabSeek.style.cssText = activeStyle;
            this._populateSeekItems();
            this._setStatus('Search for a combat drop item, then click Seek.');
        } else if (tab === 'upgrade') {
            if (upgradeContent) upgradeContent.style.display = 'flex';
            if (tabUpgrade) tabUpgrade.style.cssText = activeStyle;
            this._populateUpgradePlayerSelector();
            this._setStatus('Select a player and click Analyze.');
        } else if (tab === 'leveltarget') {
            if (levelTargetContent) levelTargetContent.style.display = 'flex';
            if (tabLevelTarget) tabLevelTarget.style.cssText = activeStyle;
            this._populateLevelTargetInputs();
            this._setStatus('Enter target levels and click Simulate. Uses the zone/loadout from Configure.');
        } else if (tab === 'optfood') {
            if (optFoodContent) optFoodContent.style.display = 'flex';
            if (tabOptFood) tabOptFood.style.cssText = activeStyle;
            this._setStatus('Select a zone and click Optimize. Uses the loadout from Configure.');
        } else if (tab === 'optcoffee') {
            if (optCoffeeContent) optCoffeeContent.style.display = 'flex';
            if (tabOptCoffee) tabOptCoffee.style.cssText = activeStyle;
            this._setStatus('Select a zone and click Optimize. Uses the loadout from Configure.');
        } else if (tab === 'optultimate') {
            if (optUltimateContent) optUltimateContent.style.display = 'flex';
            if (tabOptUltimate) tabOptUltimate.style.cssText = activeStyle;
            this._setStatus('Select a start zone and click Start. Uses the loadout from Configure.');
        } else if (tab === 'progression') {
            if (progressionContent) progressionContent.style.display = 'flex';
            if (tabProgression) tabProgression.style.cssText = activeStyle;
            this._populateProgressionBuilds();
            this._setStatus('Pick builds, hours, and an objective, then click Run Analysis.');
        } else {
            resultsContent.style.display = 'flex';
            tabResults.style.cssText = activeStyle;
            if (!this.isRunning && !this._lastSimResult && !this._allZonesResults) {
                this._setStatus('No results yet. Run a simulation first.');
            }
        }
    }

    /**
     * Handle the Simulate button click.
     * @private
     */
    async _onSimulate() {
        if (this.isRunning) {
            // Stop the running simulation
            cancelSimulation();
            cancelAllZonesSimulation();
            this._setStatus('Simulation cancelled.');
            this._switchTab('configure');
            return;
        }

        // Route to all-zones simulation if active
        if (this._allZonesMode) {
            return this._onSimulateAllZones();
        }

        const zoneHrid = this.panel.querySelector('#mwi-csim-zone')?.value;
        const difficultyTier = parseInt(this.panel.querySelector('#mwi-csim-tier')?.value) || 0;
        const hours = Math.min(
            10000,
            Math.max(
                1,
                parseInt(this.panel.querySelector('#mwi-csim-hours')?.value) ||
                    config.getSettingValue('combatSim_defaultHours', 100)
            )
        );

        if (!zoneHrid) {
            this._setStatus('No zone selected.');
            return;
        }

        const gameData = buildGameDataPayload();
        if (!gameData) {
            this._setStatus('No game data available.');
            return;
        }

        // Use edited DTOs if available, otherwise auto-fill
        let playerDTOs;
        let playerInfo;
        let selfHrid;
        let missingMembers;

        const editedDTOs = this._editor?.getEditedDTOs();
        if (editedDTOs) {
            playerDTOs = Object.values(editedDTOs);
            playerInfo = this._editor?.getPlayerInfo() || [];
            selfHrid = this._editor?.getSelfHrid() || playerDTOs[0]?.hrid || 'player1';
            missingMembers = this._editor?.getMissingMembers() || [];
        } else {
            const result = await buildAllPlayerDTOs();
            playerDTOs = result.players;
            playerInfo = result.playerInfo;
            selfHrid = result.selfHrid;
            missingMembers = result.missingMembers;
        }

        if (!playerDTOs.length) {
            this._setStatus('No character data available.');
            return;
        }

        // Enforce 3-player max for non-dungeon zones
        const zones = getCombatZones();
        const selectedZone = zones.find((z) => z.hrid === zoneHrid);
        if (selectedZone && !selectedZone.isDungeon && playerDTOs.length > 3) {
            this._showWarning(
                `Non-dungeon zones support max 3 players (you have ${playerDTOs.length}). Remove players to continue.`
            );
            return;
        }

        this._playerInfo = playerInfo;
        this._activePlayerTab = selfHrid;

        const communityBuffs = getCommunityBuffs();

        // Show party info
        const partyInfo =
            playerDTOs.length > 1
                ? `Party (${playerDTOs.length} loaded${missingMembers.length ? ', ' + missingMembers.length + ' missing' : ''})`
                : 'Solo';

        // Disable Simulate button during run
        this.isRunning = true;
        const runBtn = this.panel.querySelector('#mwi-csim-run');
        runBtn.disabled = true;
        runBtn.style.opacity = '0.5';
        runBtn.style.cursor = 'not-allowed';

        const progressContainer = this.panel.querySelector('#mwi-csim-progress-container');
        const progressFill = this.panel.querySelector('#mwi-csim-progress-fill');
        const progressText = this.panel.querySelector('#mwi-csim-progress-text');
        const resultsContainer = this.panel.querySelector('#mwi-csim-results');

        progressContainer.style.display = 'block';
        progressFill.style.width = '0%';
        progressText.textContent = '0%';
        resultsContainer.style.display = 'none';

        // Switch to results tab to show progress
        this._switchTab('results');

        const simStartTime = Date.now();
        this.elapsedTimer = setInterval(() => {
            const elapsed = (Date.now() - simStartTime) / 1000;
            this._setStatus(`Simulating (${partyInfo})... ${formatElapsed(elapsed)}`);
        }, 100);

        try {
            const simResult = await runSimulation(
                { gameData, playerDTOs, zoneHrid, difficultyTier, hours, communityBuffs },
                (percent) => {
                    progressFill.style.width = `${percent}%`;
                    progressText.textContent = `${percent}%`;
                }
            );

            clearInterval(this.elapsedTimer);
            this.elapsedTimer = null;
            const totalElapsed = formatElapsed((Date.now() - simStartTime) / 1000);

            this._lastSimResult = simResult;
            this._lastSimHours = hours;
            this._lastGameData = gameData;

            // Generate label before displaying (display may re-render)
            const historyLabel = this._editor?.generateSimLabel() || 'Current Gear';

            // Add history entry (metrics filled after _displayResults computes them)
            const historyEntry = {
                label: historyLabel,
                simResult,
                hours,
                gameData,
                metrics: null, // Filled by _displayResults
                timestamp: Date.now(),
            };

            // Auto-set comparison baseline to first entry when adding second+ result
            if (this._simHistory.length > 0 && this._comparisonBaseline === null) {
                this._comparisonBaseline = 0;
            }
            if (this._simHistory.length > 0 && this._comparisonIndex === null) {
                this._comparisonIndex = 0;
            }

            this._simHistory.push(historyEntry);
            if (this._simHistory.length > 10) {
                this._simHistory.shift();
                // Adjust comparison indices
                if (this._comparisonIndex !== null) {
                    this._comparisonIndex = Math.max(0, this._comparisonIndex - 1);
                }
                if (this._comparisonBaseline !== null) {
                    this._comparisonBaseline = Math.max(0, this._comparisonBaseline - 1);
                }
                this._comparisonSlots = this._comparisonSlots.map((i) => i - 1).filter((i) => i >= 0);
                if (this._activeDetailIndex !== null) {
                    this._activeDetailIndex = Math.max(0, this._activeDetailIndex - 1);
                }
            }

            // Show the newly run sim's details
            this._activeDetailIndex = this._simHistory.length - 1;
            this._displayResults(simResult, hours, gameData);
            this._switchTab('results');
            const modeLabels = {
                conservative: 'Buy: Ask / Sell: Bid',
                hybrid: 'Buy: Ask / Sell: Ask',
                optimistic: 'Buy: Bid / Sell: Ask',
                patientBuy: 'Buy: Bid / Sell: Bid',
            };
            const mode = config.getSettingValue('profitCalc_pricingMode', 'hybrid');
            const modeLabel = modeLabels[mode] || mode;
            const missingNote = missingMembers.length
                ? ` | Missing: ${missingMembers.join(', ')} (open their profiles)`
                : '';
            this._setStatus(
                `Simulation complete in ${totalElapsed}: ${formatWithSeparator(hours)} hours · ${partyInfo} · Pricing: ${modeLabel}${missingNote}`
            );
        } catch (error) {
            clearInterval(this.elapsedTimer);
            this.elapsedTimer = null;
            if (error.message === 'Cancelled') {
                this._setStatus('Simulation cancelled.');
            } else {
                console.error('[CombatSimUI] Simulation failed:', error);
                this._setStatus(`Simulation error: ${error.message || 'Unknown error'}`);
            }
        } finally {
            this.isRunning = false;
            this._resetRunButton(runBtn);
            progressContainer.style.display = 'none';
        }
    }

    /**
     * Run simulations for all selected zones.
     * @private
     */
    async _onSimulateAllZones() {
        const selectedZones = this._getSelectedAllZones();
        if (!selectedZones.length) {
            this._setStatus('No zones selected.');
            return;
        }

        const hours = Math.min(
            10000,
            Math.max(
                1,
                parseInt(this.panel.querySelector('#mwi-csim-allzones-hours')?.value) ||
                    config.getSettingValue('combatSim_allZonesDefaultHours', 10)
            )
        );

        const gameData = buildGameDataPayload();
        if (!gameData) {
            this._setStatus('No game data available.');
            return;
        }

        // Use edited DTOs if available, otherwise auto-fill
        let playerDTOs;
        const editedDTOs = this._editor?.getEditedDTOs();
        if (editedDTOs) {
            playerDTOs = Object.values(editedDTOs);
        } else {
            const result = await buildAllPlayerDTOs();
            playerDTOs = result.players;
            this._playerInfo = result.playerInfo;
            this._activePlayerTab = result.selfHrid;
        }

        if (!playerDTOs.length) {
            this._setStatus('No character data available.');
            return;
        }

        // All-zones is always non-dungeon — enforce 3-player max
        if (playerDTOs.length > 3) {
            this._showWarning(
                `Non-dungeon zones support max 3 players (you have ${playerDTOs.length}). Remove players to continue.`
            );
            return;
        }

        const communityBuffs = getCommunityBuffs();

        // UI: disable Simulate button, show progress
        this.isRunning = true;
        const runBtn = this.panel.querySelector('#mwi-csim-run');
        runBtn.disabled = true;
        runBtn.style.opacity = '0.5';
        runBtn.style.cursor = 'not-allowed';

        const progressContainer = this.panel.querySelector('#mwi-csim-progress-container');
        const progressFill = this.panel.querySelector('#mwi-csim-progress-fill');
        const progressText = this.panel.querySelector('#mwi-csim-progress-text');
        const resultsContainer = this.panel.querySelector('#mwi-csim-results');

        progressContainer.style.display = 'block';
        progressFill.style.width = '0%';
        progressText.textContent = '0%';
        resultsContainer.style.display = 'none';

        this._switchTab('results');

        const simStartTime = Date.now();
        const zoneCount = selectedZones.length;
        this.elapsedTimer = setInterval(() => {
            const elapsed = (Date.now() - simStartTime) / 1000;
            this._setStatus(`Simulating ${zoneCount} zones... ${formatElapsed(elapsed)}`);
        }, 100);

        try {
            const zones = selectedZones.map((z) => ({ zoneHrid: z.zoneHrid, difficultyTier: z.difficultyTier }));

            const simResults = await runAllZonesSimulation(
                { gameData, playerDTOs, zones, hours, communityBuffs, useEarlyExit: this._earlyExitEnabled },
                (percent) => {
                    progressFill.style.width = `${percent}%`;
                    progressText.textContent = `${percent}%`;
                }
            );

            clearInterval(this.elapsedTimer);
            this.elapsedTimer = null;
            const totalElapsed = formatElapsed((Date.now() - simStartTime) / 1000);

            // Build zone results with revenue calculations
            const playerHrid = this._activePlayerTab || 'player1';
            const zoneResults = simResults
                .map((simResult, i) => {
                    if (!simResult) return null;

                    let revenue = null;
                    try {
                        revenue = calculateSimRevenue(simResult, gameData, playerHrid, hours);
                    } catch {
                        // Revenue calculation may not be available
                    }

                    return {
                        zone: selectedZones[i],
                        simResult,
                        revenue,
                    };
                })
                .filter(Boolean);

            this._allZonesSortCol = 'profit';
            this._allZonesSortAsc = false;
            this._displayAllZonesResults(zoneResults, hours, gameData);
            this._switchTab('results');
            this._setStatus(
                `All zones complete in ${totalElapsed}: ${zoneCount} zones · ${formatWithSeparator(hours)} hours each`
            );
        } catch (error) {
            clearInterval(this.elapsedTimer);
            this.elapsedTimer = null;
            if (error.message === 'Cancelled') {
                this._setStatus('Simulation cancelled.');
            } else {
                console.error('[CombatSimUI] All zones simulation failed:', error);
                this._setStatus(`Simulation error: ${error.message || 'Unknown error'}`);
            }
        } finally {
            this.isRunning = false;
            this._resetRunButton(runBtn);
            progressContainer.style.display = 'none';
        }
    }

    /**
     * Format and display simulation results.
     * @param {Object} simResult - SimResult from the combat simulator engine
     * @param {number} hours - Number of hours simulated
     * @param {Object} gameData - Game data maps for drop calculation
     * @private
     */
    _displayResults(simResult, hours, gameData) {
        // If an active detail index is set, show that history entry's details instead
        if (this._activeDetailIndex !== null && this._simHistory[this._activeDetailIndex]) {
            const entry = this._simHistory[this._activeDetailIndex];
            simResult = entry.simResult;
            hours = entry.hours;
            gameData = entry.gameData;
        }

        const container = this.panel.querySelector('#mwi-csim-results');
        if (!container) return;

        const activeTab = this._activePlayerTab;
        const playerInfo = this._playerInfo;
        const numberOfPlayers = simResult.numberOfPlayers || 1;

        const sectionStyle = 'margin-bottom:12px;';
        const headingStyle = `color:${ACCENT}; font-weight:700; font-size:12px; margin-bottom:6px; border-bottom:1px solid #222; padding-bottom:4px;`;
        const rowStyle = 'display:flex; justify-content:space-between; padding:2px 0; font-size:12px;';
        const labelStyle = 'color:#aaa;';
        const valueStyle = 'color:#e0e0e0; font-weight:600;';

        let html = '';

        // Pre-compute metrics for the latest history entry if not yet populated
        this._ensureHistoryMetrics(simResult, hours, gameData, activeTab);

        // History panel (above everything)
        if (this._simHistory.length > 0) {
            html += this._renderHistoryPanel();
        }

        // Player tabs (only shown for party sims)
        if (numberOfPlayers > 1) {
            html += `<div style="display:flex; gap:4px; margin-bottom:10px; flex-wrap:wrap;">`;
            for (const { hrid, name } of playerInfo) {
                const isActive = hrid === activeTab;
                const tabStyle = isActive
                    ? `background:${ACCENT_BG}; border:1px solid ${ACCENT_BORDER}; color:${ACCENT}; font-weight:700;`
                    : 'background:rgba(255,255,255,0.04); border:1px solid #333; color:#aaa;';
                html += `<button data-tab="${hrid}" style="
                    ${tabStyle}
                    padding:3px 10px; border-radius:5px; font-size:12px; cursor:pointer;
                    font-family:inherit; transition:all 0.1s;
                ">${name}</button>`;
            }
            html += '</div>';
        }

        // Compute previous values for delta comparison (from history)
        // Use baseline for deltas (comparison table baseline, not the old comparisonIndex)
        const compIdx = this._comparisonBaseline ?? this._comparisonIndex;
        const compEntry = compIdx !== null ? this._simHistory[compIdx] : null;
        const compResult = compEntry?.simResult;
        const compHours = compEntry?.hours;
        const compMetrics = compEntry?.metrics;
        const hasPrev = compResult && compHours;
        const prevEncPerHr = hasPrev ? compResult.encounters / compHours : null;
        const prevDeathsPerHr = hasPrev ? (compResult.deaths?.[activeTab] || 0) / compHours : null;

        // Overview: encounters/hr (party-wide) + deaths/hr (per active player)
        const encountersPerHr = simResult.encounters / hours;
        const playerDeaths = simResult.deaths?.[activeTab] || 0;
        const deathsPerHr = playerDeaths / hours;

        html += `<div style="${sectionStyle}">`;
        html += `<div style="${headingStyle}">Overview</div>`;
        html += `<div style="${rowStyle}">`;
        html += `<span style="${labelStyle}">Encounters/hr</span>`;
        html += `<span style="${valueStyle}">${formatWithSeparator(Math.round(encountersPerHr))}${this._formatDelta(encountersPerHr, prevEncPerHr)}</span>`;
        html += '</div>';
        html += `<div style="${rowStyle}">`;
        html += `<span style="${labelStyle}">Deaths/hr</span>`;
        html += `<span style="${valueStyle}">${this._formatDeaths(deathsPerHr)}${this._formatDelta(deathsPerHr, prevDeathsPerHr, false)}</span>`;
        html += '</div>';

        // Mana Run Out
        const ranOutOfMana = simResult.playerRanOutOfMana?.[activeTab] ?? false;
        const oomColor = ranOutOfMana ? '#ff6b6b' : '#4ade80';
        html += `<div style="${rowStyle}">`;
        html += `<span style="${labelStyle}">Mana Run Out</span>`;
        html += `<span style="color:${oomColor}; font-weight:600;">${ranOutOfMana ? 'Yes' : 'No'}</span>`;
        html += '</div>';
        if (ranOutOfMana && simResult.playerRanOutOfManaTime?.[activeTab] && simResult.simulatedTime) {
            const stat = simResult.playerRanOutOfManaTime[activeTab];
            const openWindow = stat.isOutOfMana ? simResult.simulatedTime - stat.startTimeForOutOfMana : 0;
            const totalOomTime = stat.totalTimeForOutOfMana + openWindow;
            const oomRatio = ((totalOomTime / simResult.simulatedTime) * 100).toFixed(2);
            html += `<div style="${rowStyle}">`;
            html += `<span style="${labelStyle}">Run Out Ratio</span>`;
            html += `<span style="color:#ff6b6b; font-weight:600;">${oomRatio}%</span>`;
            html += '</div>';
        }

        // Debuff on level gap — only shown when non-zero
        const debuff = simResult.debuffOnLevelGap?.[activeTab] ?? 0;
        if (debuff !== 0) {
            html += `<div style="${rowStyle}">`;
            html += `<span style="${labelStyle}">Debuff on Level Gap</span>`;
            html += `<span style="color:#ff6b6b; font-weight:600;">${Math.round(Math.abs(debuff) * 100)}%</span>`;
            html += '</div>';
        }

        // DPS — from actual damage dealt per player
        if (simResult.totalDamageDealt && simResult.simulatedTime > 0) {
            const simSeconds = simResult.simulatedTime / 1e9;
            let partyDamage = 0;
            for (const { hrid } of playerInfo) {
                partyDamage += simResult.totalDamageDealt[hrid] || 0;
            }
            const partyDps = partyDamage / simSeconds;
            this._lastComputedDps = partyDps;

            let prevPartyDps = null;
            if (hasPrev && compResult.totalDamageDealt && compResult.simulatedTime > 0) {
                const compSimSeconds = compResult.simulatedTime / 1e9;
                let prevDamage = 0;
                for (const { hrid } of playerInfo) {
                    prevDamage += compResult.totalDamageDealt[hrid] || 0;
                }
                prevPartyDps = prevDamage / compSimSeconds;
            }

            const dpsLabel = numberOfPlayers > 1 ? 'Party DPS' : 'DPS';
            html += `<div style="${rowStyle}">`;
            html += `<span style="${labelStyle}">${dpsLabel}</span>`;
            html += `<span style="${valueStyle}">${formatWithSeparator(Math.round(partyDps))}${this._formatDelta(partyDps, prevPartyDps)}</span>`;
            html += '</div>';

            if (numberOfPlayers > 1) {
                for (const { hrid, name } of playerInfo) {
                    const playerDps = (simResult.totalDamageDealt[hrid] || 0) / simSeconds;
                    let prevPlayerDps = null;
                    if (hasPrev && compResult.totalDamageDealt && compResult.simulatedTime > 0) {
                        prevPlayerDps = (compResult.totalDamageDealt[hrid] || 0) / (compResult.simulatedTime / 1e9);
                    }
                    html += `<div style="${rowStyle}">`;
                    html += `<span style="color:#888; padding-left:12px;">${name}</span>`;
                    html += `<span style="${valueStyle}">${formatWithSeparator(Math.round(playerDps))}${this._formatDelta(playerDps, prevPlayerDps)}</span>`;
                    html += '</div>';
                }
            }
        }

        // Dungeon stats if applicable
        if (simResult.isDungeon) {
            const completedPerHr = simResult.dungeonsCompleted / hours;
            const failedPerHr = simResult.dungeonsFailed / hours;

            html += `<div style="${rowStyle}">`;
            html += `<span style="${labelStyle}">Dungeons completed/hr</span>`;
            html += `<span style="${valueStyle}">${this._formatRate(completedPerHr)}</span>`;
            html += '</div>';
            html += `<div style="${rowStyle}">`;
            html += `<span style="${labelStyle}">Dungeons failed/hr</span>`;
            html += `<span style="${valueStyle}">${this._formatRate(failedPerHr)}</span>`;
            html += '</div>';
            html += `<div style="${rowStyle}">`;
            html += `<span style="${labelStyle}">Total completed / failed</span>`;
            html += `<span style="${valueStyle}">${formatWithSeparator(simResult.dungeonsCompleted)} / ${formatWithSeparator(simResult.dungeonsFailed)}</span>`;
            html += '</div>';
            if (simResult.dungeonsCompleted > 0) {
                const avgTimeNs = simResult.simulatedTime / simResult.dungeonsCompleted;
                const avgTimeSec = avgTimeNs / 1e9;
                let avgTimeStr;
                if (config.getSettingValue('combatSim_decimalMinutes', false)) {
                    avgTimeStr = `${(avgTimeSec / 60).toFixed(2)} min`;
                } else {
                    const avgMin = Math.floor(avgTimeSec / 60);
                    const avgSec = Math.round(avgTimeSec % 60);
                    avgTimeStr = `${avgMin}m ${avgSec}s`;
                }
                html += `<div style="${rowStyle}">`;
                html += `<span style="${labelStyle}">Avg completion time</span>`;
                html += `<span style="${valueStyle}">${avgTimeStr}</span>`;
                html += '</div>';
            }
            html += `<div style="${rowStyle}">`;
            html += `<span style="${labelStyle}">Max wave reached</span>`;
            html += `<span style="${valueStyle}">${simResult.maxWaveReached}</span>`;
            html += '</div>';
        }
        html += '</div>';

        // XP/hr by skill — per active tab player
        const xpTotals = {};
        if (simResult.experienceGained[activeTab]) {
            for (const [skill, amount] of Object.entries(simResult.experienceGained[activeTab])) {
                xpTotals[skill] = (xpTotals[skill] || 0) + amount;
            }
        }

        // Build previous XP map for delta comparison
        const prevXpPerHr = {};
        if (hasPrev && compResult.experienceGained?.[activeTab]) {
            for (const [skill, amount] of Object.entries(compResult.experienceGained[activeTab])) {
                prevXpPerHr[skill] = Math.round(amount / compHours);
            }
        }

        const xpEntries = Object.entries(xpTotals).filter(([, total]) => total > 0);
        if (xpEntries.length > 0) {
            html += `<div style="${sectionStyle}">`;
            html += `<div style="${headingStyle}">XP/hr</div>`;
            for (const [skill, total] of xpEntries) {
                const perHr = Math.round(total / hours);
                const prevVal = hasPrev ? prevXpPerHr[skill] || null : null;
                const skillLabel = skill.charAt(0).toUpperCase() + skill.slice(1);
                html += `<div style="${rowStyle}">`;
                html += `<span style="${labelStyle}">${skillLabel}</span>`;
                html += `<span style="${valueStyle}">${formatWithSeparator(perHr)}${this._formatDelta(perHr, prevVal)}</span>`;
                html += '</div>';
            }
            // Total XP/hr row
            const totalXpPerHr = xpEntries.reduce((sum, [, total]) => sum + Math.round(total / hours), 0);
            const prevTotalXpPerHr = hasPrev ? Object.values(prevXpPerHr).reduce((sum, v) => sum + v, 0) : null;
            html += `<div style="display:flex; justify-content:space-between; padding:4px 0 0; font-size:12px; border-top:1px solid #333; margin-top:4px;">`;
            html += `<span style="color:#aaa; font-weight:700;">Total</span>`;
            html += `<span style="${valueStyle}">${formatWithSeparator(totalXpPerHr)}${this._formatDelta(totalXpPerHr, prevTotalXpPerHr)}</span>`;
            html += '</div>';
            html += '</div>';
        }

        // Consumable costs — per active tab player
        const consumableTotals = {};
        const selfConsumables = simResult.consumablesUsed?.[activeTab] || {};
        for (const [itemHrid, count] of Object.entries(selfConsumables)) {
            consumableTotals[itemHrid] = (consumableTotals[itemHrid] || 0) + count;
        }

        // Track totals for net profit calculation
        let dropGoldPerHr = 0;
        let dropGoldTotal = 0;
        let consumableGoldPerHr = 0;
        let consumableGoldTotal = 0;
        let keyCostPerHr = 0;
        let keyCostTotal = 0;
        let dungeonKeyCosts = [];

        // Drops — calculated from kill counts × drop tables × multipliers
        if (gameData) {
            const dropMap = calculateExpectedDrops(simResult, gameData, activeTab);

            // Pre-compute gold values for sorting
            const dropData = [...dropMap.entries()]
                .filter(([, total]) => total > 0)
                .map(([itemHrid, total]) => {
                    const price = marketAPI.getPrice(itemHrid);
                    // Revenue: use sell price based on pricing mode
                    let unitValue = this._getSellPrice(price);
                    if (unitValue === 0 && itemHrid === '/items/coin') {
                        unitValue = 1;
                    }
                    if (unitValue === 0) {
                        // Use cached EV or calculate directly (matches combat stats approach)
                        const ev =
                            expectedValueCalculator.getCachedValue(itemHrid) ||
                            expectedValueCalculator.calculateSingleContainer(itemHrid);
                        if (ev !== null && ev > 0) unitValue = ev;
                    }
                    return { itemHrid, total, unitValue, totalGold: total * unitValue };
                })
                .sort((a, b) => b.totalGold - a.totalGold); // Sort by gold value descending

            if (dropData.length > 0) {
                const dropRowStyle = 'display:flex; align-items:center; padding:2px 0; font-size:12px; gap:6px;';
                const colNum = 'flex:0; white-space:nowrap; min-width:56px; text-align:right;';
                const colGold = 'flex:0; white-space:nowrap; min-width:76px; text-align:right; white-space:normal;';

                html += `<div style="${sectionStyle}">`;
                html += `<div style="${headingStyle}">Drops</div>`;
                // Column headers
                html += `<div style="display:flex; align-items:center; padding:0 0 4px; font-size:10px; gap:6px; color:#666;">`;
                html += `<span style="flex:1;">Item</span>`;
                html += `<span style="${colNum}">/hr</span>`;
                html += `<span style="${colNum}">/day</span>`;
                html += `<span style="${colGold}">Gold/hr</span>`;
                html += `<span style="${colGold}">Gold/day</span>`;
                html += `<span style="${colNum}">Total</span>`;
                html += `<span style="${colGold}">Total Gold</span>`;
                html += '</div>';

                for (const drop of dropData) {
                    const perHr = drop.total / hours;
                    const itemDetails = dataManager.getItemDetails(drop.itemHrid);
                    const name = itemDetails?.name || drop.itemHrid.split('/').pop();

                    const perHrStr = perHr >= 1 ? formatWithSeparator(Math.round(perHr)) : perHr.toFixed(2);
                    const perDay = perHr * 24;
                    const perDayStr = perDay >= 1 ? formatWithSeparator(Math.round(perDay)) : perDay.toFixed(2);
                    const totalStr =
                        drop.total >= 1 ? formatWithSeparator(Math.round(drop.total)) : drop.total.toFixed(2);

                    const goldPerHr = perHr * drop.unitValue;
                    dropGoldPerHr += goldPerHr;
                    dropGoldTotal += drop.totalGold;

                    const goldHrStr = drop.unitValue > 0 ? formatKMB(Math.round(goldPerHr)) : '—';
                    const goldDayStr = drop.unitValue > 0 ? formatKMB(Math.round(goldPerHr * 24)) : '—';
                    const goldTotalStr = drop.unitValue > 0 ? formatKMB(Math.round(drop.totalGold)) : '—';
                    const goldColor = drop.unitValue > 0 ? '#e8a87c' : '#444';

                    html += `<div style="${dropRowStyle}">`;
                    html += `<span style="${labelStyle} flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${name}</span>`;
                    html += `<span style="${valueStyle} ${colNum}">${perHrStr}</span>`;
                    html += `<span style="${valueStyle} ${colNum}">${perDayStr}</span>`;
                    html += `<span style="color:${goldColor}; font-weight:600; ${colGold}">${goldHrStr}</span>`;
                    html += `<span style="color:${goldColor}; font-weight:600; ${colGold}">${goldDayStr}</span>`;
                    html += `<span style="${valueStyle} ${colNum}">${totalStr}</span>`;
                    html += `<span style="color:${goldColor}; font-weight:600; ${colGold}">${goldTotalStr}</span>`;
                    html += '</div>';
                }
                // Totals row
                const prevRevPerHr = compMetrics?.revenuePerHr ?? null;
                const revDelta =
                    prevRevPerHr !== null && prevRevPerHr !== undefined
                        ? this._formatDelta(dropGoldPerHr, prevRevPerHr, true, true)
                        : '';
                html += `<div style="display:flex; align-items:center; padding:4px 0 0; font-size:12px; border-top:1px solid #333; margin-top:4px; gap:6px;">`;
                html += `<span style="color:#aaa; font-weight:700; flex:1;">Total Revenue</span>`;
                const revDayDelta =
                    prevRevPerHr !== null && prevRevPerHr !== undefined
                        ? this._formatDelta(dropGoldPerHr * 24, prevRevPerHr * 24, true, true)
                        : '';
                html += `<span style="${colNum}"></span>`;
                html += `<span style="${colNum}"></span>`;
                html += `<span style="color:#e8a87c; font-weight:700; ${colGold}">${formatKMB(Math.round(dropGoldPerHr))}<br>${revDelta}</span>`;
                html += `<span style="color:#e8a87c; font-weight:700; ${colGold}">${formatKMB(Math.round(dropGoldPerHr * 24))}<br>${revDayDelta}</span>`;
                html += `<span style="${colNum}"></span>`;
                html += `<span style="color:#e8a87c; font-weight:700; ${colGold}">${formatKMB(Math.round(dropGoldTotal))}</span>`;
                html += '</div>';
                html += '</div>';
            }

            // Compute dungeon key costs from drop map
            if (simResult.isDungeon) {
                const getBuyPriceForKey = (keyHrid) => {
                    const price = marketAPI.getPrice(keyHrid);
                    return this._getBuyPrice(price);
                };
                dungeonKeyCosts = calculateDungeonKeyCosts(dropMap, getBuyPriceForKey);
                for (const key of dungeonKeyCosts) {
                    keyCostPerHr += (key.count / hours) * key.unitCost;
                    keyCostTotal += key.totalCost;
                }
            }
        }

        // Consumable costs — same column layout as drops
        const consumableEntries = Object.entries(consumableTotals)
            .map(([itemHrid, total]) => {
                const price = marketAPI.getPrice(itemHrid);
                const unitCost = this._getBuyPrice(price);
                return { itemHrid, total, unitCost, totalCost: total * unitCost };
            })
            .sort((a, b) => b.totalCost - a.totalCost);

        if (consumableEntries.length > 0) {
            const costRowStyle = 'display:flex; align-items:center; padding:2px 0; font-size:12px; gap:6px;';
            const colNum = 'flex:0; white-space:nowrap; min-width:56px; text-align:right;';
            const colGold = 'flex:0; white-space:nowrap; min-width:76px; text-align:right; white-space:normal;';
            const costColor = '#ff6b6b';

            html += `<div style="${sectionStyle}">`;
            html += `<div style="${headingStyle}">Consumable Costs</div>`;
            // Column headers
            html += `<div style="display:flex; align-items:center; padding:0 0 4px; font-size:10px; gap:6px; color:#666;">`;
            html += `<span style="flex:1;">Item</span>`;
            html += `<span style="${colNum}">/hr</span>`;
            html += `<span style="${colNum}">/day</span>`;
            html += `<span style="${colGold}">Cost/hr</span>`;
            html += `<span style="${colGold}">Cost/day</span>`;
            html += `<span style="${colNum}">Total</span>`;
            html += `<span style="${colGold}">Total Cost</span>`;
            html += '</div>';

            for (const cons of consumableEntries) {
                const perHr = cons.total / hours;
                const itemDetails = dataManager.getItemDetails(cons.itemHrid);
                const name = itemDetails?.name || cons.itemHrid.split('/').pop();

                const perHrStr = formatWithSeparator(Math.round(perHr));
                const perDayStr = formatWithSeparator(Math.round(perHr * 24));
                const totalStr = formatWithSeparator(Math.round(cons.total));

                const costPerHr = perHr * cons.unitCost;
                consumableGoldPerHr += costPerHr;
                consumableGoldTotal += cons.totalCost;

                const costHrStr = cons.unitCost > 0 ? formatKMB(Math.round(costPerHr)) : '—';
                const costDayStr = cons.unitCost > 0 ? formatKMB(Math.round(costPerHr * 24)) : '—';
                const costTotalStr = cons.unitCost > 0 ? formatKMB(Math.round(cons.totalCost)) : '—';
                const cColor = cons.unitCost > 0 ? costColor : '#444';

                html += `<div style="${costRowStyle}">`;
                html += `<span style="${labelStyle} flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${name}</span>`;
                html += `<span style="${valueStyle} ${colNum}">${perHrStr}</span>`;
                html += `<span style="${valueStyle} ${colNum}">${perDayStr}</span>`;
                html += `<span style="color:${cColor}; font-weight:600; ${colGold}">${costHrStr}</span>`;
                html += `<span style="color:${cColor}; font-weight:600; ${colGold}">${costDayStr}</span>`;
                html += `<span style="${valueStyle} ${colNum}">${totalStr}</span>`;
                html += `<span style="color:${cColor}; font-weight:600; ${colGold}">${costTotalStr}</span>`;
                html += '</div>';
            }
            // Totals row
            const prevConsumableCostPerHr = compMetrics?.consumableCostPerHr ?? null;
            const expDelta =
                prevConsumableCostPerHr !== null && prevConsumableCostPerHr !== undefined
                    ? this._formatDelta(consumableGoldPerHr, prevConsumableCostPerHr, false, true)
                    : '';
            const expDayDelta =
                prevConsumableCostPerHr !== null && prevConsumableCostPerHr !== undefined
                    ? this._formatDelta(consumableGoldPerHr * 24, prevConsumableCostPerHr * 24, false, true)
                    : '';
            html += `<div style="display:flex; align-items:center; padding:4px 0 0; font-size:12px; border-top:1px solid #333; margin-top:4px; gap:6px;">`;
            html += `<span style="color:#aaa; font-weight:700; flex:1;">Total Expenses</span>`;
            html += `<span style="${colNum}"></span>`;
            html += `<span style="${colNum}"></span>`;
            html += `<span style="color:${costColor}; font-weight:700; ${colGold}">${formatKMB(Math.round(consumableGoldPerHr))}<br>${expDelta}</span>`;
            html += `<span style="color:${costColor}; font-weight:700; ${colGold}">${formatKMB(Math.round(consumableGoldPerHr * 24))}<br>${expDayDelta}</span>`;
            html += `<span style="${colNum}"></span>`;
            html += `<span style="color:${costColor}; font-weight:700; ${colGold}">${formatKMB(Math.round(consumableGoldTotal))}</span>`;
            html += '</div>';
            html += '</div>';
        }

        // Dungeon key costs
        if (dungeonKeyCosts.length > 0) {
            const costRowStyle = 'display:flex; align-items:center; padding:2px 0; font-size:12px; gap:6px;';
            const colNum = 'flex:0; white-space:nowrap; min-width:56px; text-align:right;';
            const colGold = 'flex:0; white-space:nowrap; min-width:76px; text-align:right; white-space:normal;';
            const costColor = '#ff6b6b';

            html += `<div style="${sectionStyle}">`;
            html += `<div style="${headingStyle}">Key Costs</div>`;
            html += `<div style="display:flex; align-items:center; padding:0 0 4px; font-size:10px; gap:6px; color:#666;">`;
            html += `<span style="flex:1;">Item</span>`;
            html += `<span style="${colNum}">/hr</span>`;
            html += `<span style="${colNum}">/day</span>`;
            html += `<span style="${colGold}">Cost/hr</span>`;
            html += `<span style="${colGold}">Cost/day</span>`;
            html += `<span style="${colNum}">Total</span>`;
            html += `<span style="${colGold}">Total Cost</span>`;
            html += '</div>';

            for (const key of dungeonKeyCosts) {
                const perHr = key.count / hours;
                const perHrStr = perHr >= 1 ? formatWithSeparator(Math.round(perHr)) : perHr.toFixed(2);
                const perDayStr = formatWithSeparator(Math.round(perHr * 24));
                const totalStr = key.count >= 1 ? formatWithSeparator(Math.round(key.count)) : key.count.toFixed(2);

                const costPerHr = perHr * key.unitCost;
                const costHrStr = key.unitCost > 0 ? formatKMB(Math.round(costPerHr)) : '—';
                const costDayStr = key.unitCost > 0 ? formatKMB(Math.round(costPerHr * 24)) : '—';
                const costTotalStr = key.unitCost > 0 ? formatKMB(Math.round(key.totalCost)) : '—';
                const cColor = key.unitCost > 0 ? costColor : '#444';

                html += `<div style="${costRowStyle}">`;
                html += `<span style="${labelStyle} flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${key.name}</span>`;
                html += `<span style="${valueStyle} ${colNum}">${perHrStr}</span>`;
                html += `<span style="${valueStyle} ${colNum}">${perDayStr}</span>`;
                html += `<span style="color:${cColor}; font-weight:600; ${colGold}">${costHrStr}</span>`;
                html += `<span style="color:${cColor}; font-weight:600; ${colGold}">${costDayStr}</span>`;
                html += `<span style="${valueStyle} ${colNum}">${totalStr}</span>`;
                html += `<span style="color:${cColor}; font-weight:600; ${colGold}">${costTotalStr}</span>`;
                html += '</div>';
            }

            // Totals row
            html += `<div style="display:flex; align-items:center; padding:4px 0 0; font-size:12px; border-top:1px solid #333; margin-top:4px; gap:6px;">`;
            html += `<span style="color:#aaa; font-weight:700; flex:1;">Total Key Costs</span>`;
            html += `<span style="${colNum}"></span>`;
            html += `<span style="${colNum}"></span>`;
            html += `<span style="color:${costColor}; font-weight:700; ${colGold}">${formatKMB(Math.round(keyCostPerHr))}</span>`;
            html += `<span style="color:${costColor}; font-weight:700; ${colGold}">${formatKMB(Math.round(keyCostPerHr * 24))}</span>`;
            html += `<span style="${colNum}"></span>`;
            html += `<span style="color:${costColor}; font-weight:700; ${colGold}">${formatKMB(Math.round(keyCostTotal))}</span>`;
            html += '</div>';
            html += '</div>';
        }

        // Net Profit (includes consumable costs + key costs)
        const totalExpensesPerHr = consumableGoldPerHr + keyCostPerHr;
        const totalExpensesTotal = consumableGoldTotal + keyCostTotal;
        const netProfitPerHr = dropGoldPerHr - totalExpensesPerHr;
        const netProfitTotal = dropGoldTotal - totalExpensesTotal;
        const profitColor = netProfitPerHr >= 0 ? '#7ec87e' : '#ff6b6b';
        const profitSign = netProfitPerHr >= 0 ? '' : '-';
        const totalProfitSign = netProfitTotal >= 0 ? '' : '-';

        // Metrics already pre-computed by _ensureHistoryMetrics

        // Compute delta from comparison entry
        const prevProfit = compMetrics?.profitPerHr ?? null;
        const profitDelta =
            prevProfit !== null && prevProfit !== undefined
                ? this._formatDelta(netProfitPerHr, prevProfit, true, true)
                : '';

        const netProfitPerDay = netProfitPerHr * 24;
        const profitDaySign = netProfitPerDay >= 0 ? '' : '-';

        html += `<div style="${sectionStyle}">`;
        html += `<div style="${headingStyle}">Net Profit</div>`;
        const netColGold = 'flex:0; white-space:nowrap; min-width:76px; text-align:right; white-space:normal;';
        const netColNum = 'flex:0; white-space:nowrap; min-width:56px; text-align:right;';
        // Column headers
        html += `<div style="display:flex; align-items:center; padding:0 0 4px; font-size:10px; gap:6px; color:#666;">`;
        html += `<span style="flex:1;"></span>`;
        html += `<span style="${netColNum}"></span>`;
        html += `<span style="${netColNum}"></span>`;
        html += `<span style="${netColGold}">/hr</span>`;
        html += `<span style="${netColGold}">/day</span>`;
        html += `<span style="${netColNum}"></span>`;
        html += `<span style="${netColGold}">Total</span>`;
        html += '</div>';
        html += `<div style="display:flex; align-items:center; padding:2px 0; font-size:13px; gap:6px;">`;
        html += `<span style="color:#aaa; font-weight:700; flex:1;">Profit</span>`;
        html += `<span style="${netColNum}"></span>`;
        html += `<span style="${netColNum}"></span>`;
        const profitDayDelta =
            prevProfit !== null && prevProfit !== undefined
                ? this._formatDelta(netProfitPerDay, prevProfit * 24, true, true)
                : '';
        html += `<span style="color:${profitColor}; font-weight:700; ${netColGold}">${profitSign}${formatKMB(Math.abs(Math.round(netProfitPerHr)))}<br>${profitDelta}</span>`;
        html += `<span style="color:${profitColor}; font-weight:700; ${netColGold}">${profitDaySign}${formatKMB(Math.abs(Math.round(netProfitPerDay)))}<br>${profitDayDelta}</span>`;
        html += `<span style="${netColNum}"></span>`;
        html += `<span style="color:${profitColor}; font-weight:700; ${netColGold}">${totalProfitSign}${formatKMB(Math.abs(Math.round(netProfitTotal)))}</span>`;
        html += '</div>';
        html += '</div>';

        // Wipe Events
        const wipeEvents = simResult.wipeEvents;
        if (wipeEvents && wipeEvents.length > 0) {
            html += `<div style="${sectionStyle}">`;
            html += `<div style="${headingStyle}">Wipe Events (${wipeEvents.length})</div>`;
            for (let wi = 0; wi < wipeEvents.length; wi++) {
                const event = wipeEvents[wi];
                const wave = event.wave ?? '?';
                const timeSec = ((event.simulationTime || 0) / 1e9).toFixed(2);
                const eventId = `mwi-wipe-${wi}`;
                html += `<div style="margin-bottom:6px; border:1px solid #333; border-radius:4px; overflow:hidden;">`;
                html += `<div id="${eventId}-header" data-wipe-toggle="${wi}" style="
                    display:flex; justify-content:space-between; align-items:center;
                    padding:4px 8px; background:#1a1a1a; cursor:pointer; font-size:12px;
                ">`;
                html += `<span style="color:#aaa;">Wipe #${wi + 1} — Wave ${wave} @ ${timeSec}s</span>`;
                html += `<span style="color:#666; font-size:10px;">▶</span>`;
                html += `</div>`;
                html += `<div id="${eventId}-body" style="display:none; padding:6px 8px; font-size:11px; font-family:monospace; background:#111; max-height:300px; overflow-y:auto;">`;

                // Group logs by time
                const logs = event.logs || [];
                const groups = [];
                for (const log of logs) {
                    if (log?.error) continue;
                    const last = groups[groups.length - 1];
                    if (last && last.time === log.time) {
                        last.logs.push(log);
                    } else {
                        groups.push({ time: log.time, wave: log.wave, logs: [log] });
                    }
                }

                const baseTime = groups.length > 0 ? groups[0].time : 0;
                for (const group of groups) {
                    const rel = ((group.time - baseTime) / 1e9).toFixed(2);
                    html += `<div style="margin-top:6px; color:#666; border-top:1px solid #222; padding-top:4px;">[+${rel}s] Wave ${group.wave ?? '?'}</div>`;
                    const damagedPlayers = new Set(group.logs.map((l) => l.target));
                    for (const log of group.logs) {
                        const abilityLabel =
                            log.ability === 'autoAttack'
                                ? 'Auto Attack'
                                : log.ability === 'damageOverTime'
                                  ? 'DoT'
                                  : log.ability === 'physicalThorns'
                                    ? 'Physical Thorns'
                                    : log.ability === 'elementalThorns'
                                      ? 'Elemental Thorns'
                                      : log.ability === 'retaliation'
                                        ? 'Retaliation'
                                        : log.ability;
                        const critMark = log.isCrit ? '!!!' : '';
                        html += `<div style="padding:1px 0; color:#ccc;">`;
                        html += `<span style="color:#9ca3af;">${log.source}</span>`;
                        html += ` cast <span style="color:#c4b5fd;">${abilityLabel}</span>`;
                        html += ` → <span style="color:#93c5fd;">${log.target}</span>`;
                        html += ` <span style="color:#ff6b6b;">${log.damage}${critMark}</span>`;
                        html += ` <span style="color:#666;">HP ${log.beforeHp}→${log.afterHp}</span>`;
                        html += `</div>`;
                    }
                    // Players HP summary at end of each time group
                    if (group.logs.length > 0 && group.logs[group.logs.length - 1].playersHp) {
                        const playersHp = group.logs[group.logs.length - 1].playersHp;
                        const hpParts = playersHp.map((p) => {
                            const color = p.current <= 0 ? '#ff6b6b' : damagedPlayers.has(p.hrid) ? '#93c5fd' : '#666';
                            return `<span style="color:${color};">${p.hrid}: ${p.current}/${p.max}</span>`;
                        });
                        html += `<div style="padding:2px 0; font-size:10px;">Players HP: ${hpParts.join(' | ')}</div>`;
                    }
                }

                html += `</div>`; // body
                html += `</div>`; // card
            }
            html += `</div>`;
        }

        container.innerHTML = html;
        container.style.display = 'block';

        // Tab click handler — re-render with new active player
        container.querySelectorAll('[data-tab]').forEach((btn) => {
            btn.addEventListener('click', () => {
                this._activePlayerTab = btn.dataset.tab;
                this._displayResults(this._lastSimResult, this._lastSimHours, this._lastGameData);
            });
        });

        // History row click handler — show detail view for that scenario
        container.querySelectorAll('[data-history-idx]').forEach((row) => {
            const idx = parseInt(row.dataset.historyIdx, 10);
            row.addEventListener('click', () => {
                this._activeDetailIndex = idx;
                this._displayResults(this._lastSimResult, this._lastSimHours, this._lastGameData);
            });
        });

        // Comparison: baseline selector
        const baselineSelect = container.querySelector('#mwi-csim-baseline-select');
        if (baselineSelect) {
            baselineSelect.addEventListener('change', () => {
                const newBase = parseInt(baselineSelect.value, 10);
                this._comparisonBaseline = newBase;
                // Remove the new baseline from comparison slots if present
                this._comparisonSlots = this._comparisonSlots.filter((i) => i !== newBase);
                this._displayResults(this._lastSimResult, this._lastSimHours, this._lastGameData);
            });
        }

        // Comparison: add sim dropdown
        const addCompSelect = container.querySelector('#mwi-csim-add-comparison');
        if (addCompSelect) {
            addCompSelect.addEventListener('change', () => {
                const idx = parseInt(addCompSelect.value, 10);
                if (!isNaN(idx) && !this._comparisonSlots.includes(idx)) {
                    this._comparisonSlots.push(idx);
                    this._activeDetailIndex = idx;
                    this._displayResults(this._lastSimResult, this._lastSimHours, this._lastGameData);
                }
            });
        }

        // Comparison: remove × buttons
        container.querySelectorAll('[data-remove-comparison]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const idx = parseInt(btn.dataset.removeComparison, 10);
                this._comparisonSlots = this._comparisonSlots.filter((i) => i !== idx);
                this._displayResults(this._lastSimResult, this._lastSimHours, this._lastGameData);
            });
        });

        // History: delete result buttons
        container.querySelectorAll('[data-delete-history]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const idx = parseInt(btn.dataset.deleteHistory, 10);
                this._deleteHistoryEntry(idx);
            });
        });

        // Wipe event collapsible toggles
        container.querySelectorAll('[data-wipe-toggle]').forEach((header) => {
            header.addEventListener('click', () => {
                const wi = header.dataset.wipeToggle;
                const body = container.querySelector(`#mwi-wipe-${wi}-body`);
                const arrow = header.querySelector('span:last-child');
                if (body) {
                    const isOpen = body.style.display !== 'none';
                    body.style.display = isOpen ? 'none' : 'block';
                    if (arrow) arrow.textContent = isOpen ? '▶' : '▼';
                }
            });
        });

        // History collapsible toggle
        container.querySelectorAll('[data-toggle="history-section"]').forEach((el) => {
            el.addEventListener('click', () => {
                const section = container.querySelector('#mwi-csim-history-section');
                const arrow = container.querySelector('[data-arrow="history-section"]');
                if (section) {
                    const isOpen = section.style.display !== 'none';
                    section.style.display = isOpen ? 'none' : 'block';
                    if (arrow) arrow.innerHTML = isOpen ? '&#9654;' : '&#9660;';
                }
            });
        });
    }

    /**
     * Pre-compute and store metrics for the latest history entry if not yet populated.
     * Also ensures all history entries have metrics for comparison table.
     * @private
     */
    _ensureHistoryMetrics(simResult, hours, gameData, activeTab) {
        const latestEntry = this._simHistory[this._simHistory.length - 1];
        if (latestEntry && !latestEntry.metrics) {
            latestEntry.metrics = this._computeMetrics(simResult, hours, gameData, activeTab);
        }

        // Ensure all entries have metrics (for comparison table)
        for (const entry of this._simHistory) {
            if (!entry.metrics) {
                entry.metrics = this._computeMetrics(entry.simResult, entry.hours, entry.gameData, activeTab);
            }
        }
    }

    /**
     * Compute metrics for a sim result.
     * @private
     */
    _computeMetrics(simResult, hours, gameData, activeTab) {
        // Encounters
        const encountersPerHr = simResult.encounters / hours;

        // DPS from actual damage dealt
        const simSeconds = simResult.simulatedTime > 0 ? simResult.simulatedTime / 1e9 : hours * 3600;
        let totalDamage = 0;
        for (const [hrid, damage] of Object.entries(simResult.totalDamageDealt || {})) {
            if (hrid.startsWith('player')) totalDamage += damage;
        }
        const dps = simSeconds > 0 ? totalDamage / simSeconds : 0;

        // XP/hr for active player
        let totalXpPerHr = 0;
        if (simResult.experienceGained?.[activeTab]) {
            for (const amount of Object.values(simResult.experienceGained[activeTab])) {
                totalXpPerHr += Math.round(amount / hours);
            }
        }

        // Revenue from drops
        let revenuePerHr = 0;
        if (gameData) {
            const dropMap = calculateExpectedDrops(simResult, gameData, activeTab);
            for (const [itemHrid, total] of dropMap.entries()) {
                if (total <= 0) continue;
                const price = marketAPI.getPrice(itemHrid);
                let unitValue = this._getSellPrice(price);
                if (unitValue === 0 && itemHrid === '/items/coin') unitValue = 1;
                if (unitValue === 0) {
                    const evData = expectedValueCalculator.calculateExpectedValue(itemHrid);
                    if (evData?.expectedValue > 0) unitValue = evData.expectedValue;
                }
                revenuePerHr += (total / hours) * unitValue;
            }
        }

        // Expenses from consumables
        let consumableCostPerHr = 0;
        const selfConsumables = simResult.consumablesUsed?.[activeTab] || {};
        for (const [itemHrid, count] of Object.entries(selfConsumables)) {
            const price = marketAPI.getPrice(itemHrid);
            const unitCost = this._getBuyPrice(price);
            consumableCostPerHr += (count / hours) * unitCost;
        }

        // Dungeon key costs
        let keyCostPerHrMetric = 0;
        if (simResult.isDungeon && gameData) {
            const dropMap = calculateExpectedDrops(simResult, gameData, activeTab);
            const getBuyPriceForKey = (keyHrid) => {
                const price = marketAPI.getPrice(keyHrid);
                return this._getBuyPrice(price);
            };
            const keyCosts = calculateDungeonKeyCosts(dropMap, getBuyPriceForKey);
            for (const key of keyCosts) {
                keyCostPerHrMetric += (key.count / hours) * key.unitCost;
            }
        }

        const expensesPerHr = consumableCostPerHr + keyCostPerHrMetric;

        return {
            encountersPerHr,
            dps,
            totalXpPerHr,
            revenuePerHr,
            expensesPerHr,
            consumableCostPerHr,
            keyCostPerHr: keyCostPerHrMetric,
            profitPerHr: revenuePerHr - expensesPerHr,
            successRate: simResult.isDungeon
                ? simResult.dungeonsCompleted / Math.max(1, simResult.dungeonsCompleted + simResult.dungeonsFailed)
                : null,
        };
    }

    /**
     * Render the comparison panel with baseline + selected comparison sims.
     * @returns {string} HTML string
     * @private
     */
    /**
     * Delete a history entry by index and re-render results.
     * @param {number} idx - Index in _simHistory to remove
     * @private
     */
    _deleteHistoryEntry(idx) {
        if (idx < 0 || idx >= this._simHistory.length) return;

        this._simHistory.splice(idx, 1);

        // If only one or zero results remain, clear all comparison state
        if (this._simHistory.length <= 1) {
            this._comparisonBaseline = null;
            this._comparisonIndex = null;
            this._comparisonSlots = [];
        } else {
            // Adjust comparisonBaseline
            if (this._comparisonBaseline === idx) {
                this._comparisonBaseline = Math.max(0, this._simHistory.length - 1);
            } else if (this._comparisonBaseline !== null && this._comparisonBaseline > idx) {
                this._comparisonBaseline--;
            }

            // Adjust comparisonSlots
            this._comparisonSlots = this._comparisonSlots.filter((i) => i !== idx).map((i) => (i > idx ? i - 1 : i));

            // Adjust comparisonIndex
            if (this._comparisonIndex === idx) {
                this._comparisonIndex = null;
            } else if (this._comparisonIndex !== null && this._comparisonIndex > idx) {
                this._comparisonIndex--;
            }
        }

        // Adjust activeDetailIndex
        if (this._activeDetailIndex === idx) {
            this._activeDetailIndex = this._simHistory.length > 0 ? this._simHistory.length - 1 : null;
        } else if (this._activeDetailIndex !== null && this._activeDetailIndex > idx) {
            this._activeDetailIndex--;
        }

        // If history is now empty, clear results display
        if (this._simHistory.length === 0) {
            this._lastSimResult = null;
            this._lastSimHours = null;
            this._lastGameData = null;
            const container = this.panel?.querySelector('#mwi-csim-results');
            if (container) container.style.display = 'none';
            return;
        }

        // Re-render with the active entry
        const activeEntry =
            this._activeDetailIndex !== null
                ? this._simHistory[this._activeDetailIndex]
                : this._simHistory[this._simHistory.length - 1];
        this._lastSimResult = activeEntry.simResult;
        this._lastSimHours = activeEntry.hours;
        this._lastGameData = activeEntry.gameData;
        this._displayResults(activeEntry.simResult, activeEntry.hours, activeEntry.gameData);
    }

    _renderHistoryPanel() {
        const history = this._simHistory;
        if (history.length < 2) return '';

        const baseIdx = this._comparisonBaseline ?? 0;
        const baseEntry = history[baseIdx];
        const baseM = baseEntry?.metrics;

        // Check if any sim is a dungeon
        const hasDungeon = history.some((e) => e.simResult?.isDungeon);

        let html = '<div style="margin-bottom:12px;">';
        html +=
            '<div style="color:' +
            ACCENT +
            '; font-weight:700; font-size:12px; margin-bottom:6px; cursor:pointer; user-select:none;" data-toggle="history-section">';
        html +=
            '<span data-arrow="history-section" style="display:inline-block; width:14px; font-size:10px;">&#9660;</span> Comparison (' +
            history.length +
            ' runs)';
        html += '</div>';
        html += '<div id="mwi-csim-history-section" style="display:block;">';

        // Baseline selector
        html += '<div style="display:flex; align-items:center; gap:6px; margin-bottom:6px; font-size:11px;">';
        html += '<span style="color:#888;">Baseline:</span>';
        html +=
            '<select id="mwi-csim-baseline-select" style="flex:1; background:#1a1a2e; color:#e0e0e0; border:1px solid #444; border-radius:4px; padding:1px 4px; font-size:11px; font-family:inherit;">';
        for (let i = 0; i < history.length; i++) {
            const sel = i === baseIdx ? ' selected' : '';
            html += '<option value="' + i + '"' + sel + '>' + history[i].label + '</option>';
        }
        html += '</select></div>';

        // Table
        html += '<table style="width:100%; font-size:11px; border-collapse:collapse;">';
        html += '<tr style="border-bottom:1px solid #333; color:#666;">';
        html += '<th style="text-align:left; padding:2px 4px;">Scenario</th>';
        html += '<th style="text-align:right; padding:2px 4px;">EPH</th>';
        html += '<th style="text-align:right; padding:2px 4px;">DPS</th>';
        html += '<th style="text-align:right; padding:2px 4px;">Profit/hr</th>';
        html += '<th style="text-align:right; padding:2px 4px;">XP/hr</th>';
        if (hasDungeon) html += '<th style="text-align:right; padding:2px 4px;">Success</th>';
        html += '<th style="width:20px;"></th>';
        html += '<th style="width:20px;"></th>';
        html += '</tr>';

        // Baseline row
        const baseProfitColor = baseM?.profitPerHr >= 0 ? '#7ec87e' : '#ff6b6b';
        html += '<tr style="background:rgba(232,168,124,0.08); cursor:pointer;" data-history-idx="' + baseIdx + '">';
        html +=
            '<td style="padding:2px 4px; color:#e8a87c; max-width:160px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="' +
            baseEntry.label +
            '">★ ' +
            baseEntry.label +
            '</td>';
        html +=
            '<td style="text-align:right; padding:2px 4px; color:#e0e0e0;">' +
            (baseM ? formatWithSeparator(Math.round(baseM.encountersPerHr)) : '—') +
            '</td>';
        html +=
            '<td style="text-align:right; padding:2px 4px; color:#e0e0e0;">' +
            (baseM ? formatWithSeparator(Math.round(baseM.dps)) : '—') +
            '</td>';
        html +=
            '<td style="text-align:right; padding:2px 4px; color:' +
            baseProfitColor +
            ';">' +
            (baseM ? formatKMB(Math.round(baseM.profitPerHr)) : '—') +
            '</td>';
        html +=
            '<td style="text-align:right; padding:2px 4px; color:#e0e0e0;">' +
            (baseM ? formatWithSeparator(Math.round(baseM.totalXpPerHr)) : '—') +
            '</td>';
        if (hasDungeon) {
            html +=
                '<td style="text-align:right; padding:2px 4px; color:#e0e0e0;">' +
                (baseM?.successRate != null ? (baseM.successRate * 100).toFixed(1) + '%' : '—') +
                '</td>';
        }
        html += '<td></td>';
        html +=
            '<td style="text-align:center; padding:2px; cursor:pointer; color:#555;" data-delete-history="' +
            baseIdx +
            '" title="Delete result">✕</td>';
        html += '</tr>';
        for (const idx of this._comparisonSlots) {
            if (idx === baseIdx || idx >= history.length) continue;
            const entry = history[idx];
            const m = entry.metrics;
            const profitColor = m?.profitPerHr >= 0 ? '#7ec87e' : '#ff6b6b';

            const ephDelta = baseM && m ? this._formatDelta(m.encountersPerHr, baseM.encountersPerHr, true) : '';
            const dpsDelta = baseM && m ? this._formatDelta(m.dps, baseM.dps, true) : '';
            const profitDelta = baseM && m ? this._formatDelta(m.profitPerHr, baseM.profitPerHr, true, true) : '';
            const xpDelta = baseM && m ? this._formatDelta(m.totalXpPerHr, baseM.totalXpPerHr, true) : '';

            html += '<tr style="cursor:pointer;" data-history-idx="' + idx + '">';
            html +=
                '<td style="padding:2px 4px; color:#ccc; max-width:160px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="' +
                entry.label +
                '">' +
                entry.label +
                '</td>';
            html +=
                '<td style="text-align:right; padding:2px 4px; color:#e0e0e0;">' +
                (m ? formatWithSeparator(Math.round(m.encountersPerHr)) : '—') +
                ephDelta +
                '</td>';
            html +=
                '<td style="text-align:right; padding:2px 4px; color:#e0e0e0;">' +
                (m ? formatWithSeparator(Math.round(m.dps)) : '—') +
                dpsDelta +
                '</td>';
            html +=
                '<td style="text-align:right; padding:2px 4px; color:' +
                profitColor +
                ';">' +
                (m ? formatKMB(Math.round(m.profitPerHr)) : '—') +
                profitDelta +
                '</td>';
            html +=
                '<td style="text-align:right; padding:2px 4px; color:#e0e0e0;">' +
                (m ? formatWithSeparator(Math.round(m.totalXpPerHr)) : '—') +
                xpDelta +
                '</td>';
            if (hasDungeon) {
                const successDelta =
                    baseM?.successRate != null && m?.successRate != null
                        ? this._formatDelta(m.successRate * 100, baseM.successRate * 100, true)
                        : '';
                html +=
                    '<td style="text-align:right; padding:2px 4px; color:#e0e0e0;">' +
                    (m?.successRate != null ? (m.successRate * 100).toFixed(1) + '%' : '—') +
                    successDelta +
                    '</td>';
            }
            html +=
                '<td style="text-align:center; padding:2px; cursor:pointer; color:#666;" data-remove-comparison="' +
                idx +
                '" title="Remove from comparison">×</td>';
            html +=
                '<td style="text-align:center; padding:2px; cursor:pointer; color:#555;" data-delete-history="' +
                idx +
                '" title="Delete result">✕</td>';
            html += '</tr>';
        }

        html += '</table>';

        // Add to comparison dropdown
        const available = [];
        for (let i = 0; i < history.length; i++) {
            if (i === baseIdx || this._comparisonSlots.includes(i)) continue;
            available.push(i);
        }
        if (available.length > 0) {
            html += '<div style="margin-top:6px;">';
            html +=
                '<select id="mwi-csim-add-comparison" style="width:100%; background:#1a1a2e; color:#aaa; border:1px solid #444; border-radius:4px; padding:2px 4px; font-size:11px; font-family:inherit;">';
            html += '<option value="">+ Add sim to comparison...</option>';
            for (const i of available) {
                html += '<option value="' + i + '">' + history[i].label + '</option>';
            }
            html += '</select></div>';
        }

        html += '</div></div>';
        return html;
    }

    /**
     * Format a delta value as colored HTML span.
     * Returns empty string if no previous value or delta is zero.
     * @param {number} current - Current value
     * @param {number|null} previous - Previous value (null if no comparison)
     * @param {boolean} [higherIsBetter=true] - Whether higher values are positive
     * @param {boolean} [useKMB=false] - Use KMB formatting for the delta
     * @returns {string} HTML span or empty string
     * @private
     */
    _formatDelta(current, previous, higherIsBetter = true, useKMB = false) {
        if (previous === null || previous === undefined) return '';
        const delta = current - previous;
        if (Math.abs(delta) < 0.5) return '';
        const isPositive = higherIsBetter ? delta > 0 : delta < 0;
        const color = isPositive ? '#7ec87e' : '#ff6b6b';
        const sign = delta > 0 ? '+' : '';
        const formatted = useKMB ? formatKMB(Math.round(delta)) : formatWithSeparator(Math.round(delta));
        return ` <span style="color:${color}; font-size:11px;">(${sign}${formatted})</span>`;
    }

    /**
     * Format a deaths/hr value, showing decimals for low rates.
     * @param {number} value
     * @returns {string}
     * @private
     */
    _formatDeaths(value) {
        if (value === 0) return '0';
        if (value < 0.1) return value.toFixed(2);
        if (value < 1) return value.toFixed(1);
        return formatWithSeparator(Math.round(value));
    }

    /**
     * Format a rate value with one decimal place.
     * @param {number} value
     * @returns {string}
     * @private
     */
    _formatRate(value) {
        if (value === 0) return '0';
        if (value < 0.1) return value.toFixed(2);
        return (Math.round(value * 10) / 10).toString();
    }

    /**
     * Set the status bar text.
     * @param {string} text
     * @private
     */
    _setStatus(text) {
        const status = this.panel?.querySelector('#mwi-csim-status');
        if (status) status.textContent = text;
    }

    /**
     * Show a temporary warning toast overlaid on the panel.
     * @param {string} text - Warning message
     * @param {number} [duration=3000] - Duration in ms before auto-dismiss
     * @private
     */
    _showWarning(text, duration = 3000) {
        // Remove existing warning
        this.panel?.querySelector('.mwi-csim-warning')?.remove();

        const toast = document.createElement('div');
        toast.className = 'mwi-csim-warning';
        toast.style.cssText = `
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            background: rgba(30, 20, 10, 0.97);
            border: 1px solid rgba(255, 152, 0, 0.6);
            border-radius: 8px;
            padding: 12px 20px;
            color: #ffb74d;
            font-size: 13px;
            font-weight: 600;
            text-align: center;
            z-index: 10;
            max-width: 80%;
            box-shadow: 0 4px 16px rgba(0,0,0,0.5);
            animation: mwi-csim-fade-in 0.15s ease;
        `;
        toast.textContent = text;
        this.panel.appendChild(toast);

        setTimeout(() => {
            toast.style.transition = 'opacity 0.3s ease';
            toast.style.opacity = '0';
            setTimeout(() => toast.remove(), 300);
        }, duration);
    }

    /**
     * Set up drag handling on the header element.
     * @param {HTMLElement} header
     * @private
     */
    _setupDrag(header) {
        header.addEventListener('mousedown', (e) => {
            if (e.target.id === 'mwi-csim-close') return;
            this.isDragging = true;
            header.style.cursor = 'grabbing';
            const rect = this.panel.getBoundingClientRect();
            this.dragOffset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
            bringPanelToFront(this.panel);

            const onMove = (ev) => {
                if (!this.isDragging) return;
                this.panel.style.left = `${ev.clientX - this.dragOffset.x}px`;
                this.panel.style.top = `${ev.clientY - this.dragOffset.y}px`;
                this.panel.style.right = 'auto';
            };
            const onUp = () => {
                this.isDragging = false;
                header.style.cursor = 'grab';
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
            };
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
        });
    }

    /**
     * @private
     */
    _setupResize(handle) {
        handle.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const startX = e.clientX;
            const startY = e.clientY;
            const startWidth = this.panel.offsetWidth;
            const startHeight = this.panel.offsetHeight;
            bringPanelToFront(this.panel);

            const onMove = (ev) => {
                const newWidth = Math.max(400, startWidth + (ev.clientX - startX));
                const newHeight = Math.max(300, startHeight + (ev.clientY - startY));
                this.panel.style.width = `${newWidth}px`;
                this.panel.style.height = `${newHeight}px`;
            };
            const onUp = () => {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
            };
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
        });
    }

    /**
     * Open the sim panel pre-loaded with an external player DTO.
     * Used by the profile page "Sim Character" button.
     * @param {Object} dto - Player DTO in sim engine format
     * @param {string} playerName - Display name for the player tab
     */
    openWithExternalDTO(dto, playerName) {
        if (!this.panel) {
            this.buildPanel();
        }

        this._editor.openWithExternalDTO(dto, playerName);

        this.panel.style.display = 'flex';
        bringPanelToFront(this.panel);
        this.populateZones();
        this._switchTab('configure');
    }

    /**
     * Handle the Optimize Food tab's Optimize button. Uses the shared Configure-tab loadout.
     * @private
     */
    async _onOptimizeFood() {
        if (this._foodRunning) return;

        const zoneHrid = this.panel?.querySelector('#mwi-csim-optfood-zone')?.value;
        const difficultyTier = parseInt(this.panel?.querySelector('#mwi-csim-optfood-tier')?.value) || 0;
        const hours = Math.min(
            1000,
            Math.max(1, parseInt(this.panel?.querySelector('#mwi-csim-optfood-hours')?.value) || 2)
        );
        const setStatus = (text) => this._setStatus(text);

        if (!zoneHrid) {
            setStatus('Select a zone first.');
            return;
        }

        const gameData = buildGameDataPayload();
        if (!gameData) {
            setStatus('No game data available.');
            return;
        }
        await this._ensureResultSquareAssets(gameData);

        const { playerDTOs, selfHrid, baseIndex } = await this._getConfiguredPlayerDTOs();
        if (!playerDTOs.length) {
            setStatus('No character data available.');
            return;
        }

        const communityBuffs = getCommunityBuffs();
        const extraBuffs = buildExtraBuffs(communityBuffs, playerDTOs[0]?.guildCombatBuffs);

        this._foodRunning = true;
        this._foodAborted = false;
        const runBtn = this.panel.querySelector('#mwi-csim-optfood-run');
        const stopBtn = this.panel.querySelector('#mwi-csim-optfood-stop');
        const progressContainer = this.panel.querySelector('#mwi-csim-optfood-progress-container');
        const progressFill = this.panel.querySelector('#mwi-csim-optfood-progress-fill');
        const progressText = this.panel.querySelector('#mwi-csim-optfood-progress-text');
        const resultsEl = this.panel.querySelector('#mwi-csim-optfood-results');

        runBtn.disabled = true;
        runBtn.style.opacity = '0.5';
        runBtn.style.cursor = 'not-allowed';
        stopBtn.style.display = '';
        progressContainer.style.display = 'block';
        resultsEl.innerHTML = '';

        const showRunningLabel = (text) => {
            resultsEl.innerHTML = `<div style="color:#aaa; font-size:12px; text-align:center; padding:20px 0;">${text}</div>`;
        };

        try {
            const { results, refined } = await runFoodOptimization({
                gameData,
                playerDTOs,
                baseIndex,
                zoneHrid,
                difficultyTier,
                hours,
                extraBuffs,
                selfHrid,
                isAborted: () => this._foodAborted,
                onProgress: ({ completed, total, phase }) => {
                    progressFill.style.width = `${Math.round((completed / total) * 100)}%`;
                    progressText.textContent = `${completed} / ${total}`;
                    let text;
                    if (phase === 'search') text = `Tested ${completed} food combos (binary search)...`;
                    else if (phase === 'gathering')
                        text = `Found a 0-death, 0% OOM combo. Gathering more candidates...`;
                    else if (phase === 'narrowing')
                        text = `No combo reaches 0 deaths/0% OOM — narrowing down the safest combos...`;
                    else if (phase === 'refining')
                        text = `Refining trigger thresholds: ${completed}/${total} combos done...`;
                    setStatus(text);
                    showRunningLabel(text);
                },
            });

            if (this._foodAborted) {
                setStatus(`Stopped after ${results.length} combos.`);
                this._displayFoodResults(results);
                return;
            }

            setStatus(`Done: tested ${results.length} food combos, refined triggers for top ${refined.length}.`);
            this._displayFoodResults(refined, { refined: true });
        } finally {
            this._foodRunning = false;
            runBtn.disabled = false;
            runBtn.style.opacity = '1';
            runBtn.style.cursor = 'pointer';
            stopBtn.style.display = 'none';
            progressContainer.style.display = 'none';
        }
    }

    /**
     * Render Optimize Food results.
     * @param {Array<Object>} results
     * @param {{refined?: boolean}} [options]
     * @private
     */
    _displayFoodResults(results, options = {}) {
        const container = this.panel?.querySelector('#mwi-csim-optfood-results');
        if (!container) return;

        if (!results.length) {
            container.innerHTML = `<div style="color:#888; font-size:12px; padding:20px 0; text-align:center;">No results.</div>`;
            return;
        }

        const ranked = rankFoodResults(results, 10);

        const headerCells = ['Food Combination', 'Deaths/hr', 'Mana OOM %', 'Cost/hr']
            .map(
                (label, i) =>
                    `<th style="padding:3px 4px; font-size:10px; font-weight:600; color:#888; text-align:${i === 0 ? 'left' : 'right'}; border-bottom:1px solid #333;">${label}</th>`
            )
            .join('');

        const bodyRows = ranked
            .map((r, i) => {
                const rowColor = i === 0 ? '#4caf50' : '#ccc';
                const rowWeight = i === 0 ? '700' : '400';
                const rowBg = i === 0 ? 'background:rgba(76,175,80,0.08);' : '';
                const triggerDesc = describeFoodTriggers(r);
                const squaresHtml = (r.combo || []).map((item) => this._buildResultSquareHtml(item.hrid)).join('');
                return `
                    <tr style="border-bottom:1px solid #1a1a1a; ${rowBg}">
                        <td style="padding:4px 4px; font-size:11px; color:${rowColor}; font-weight:${rowWeight};">
                            ${squaresHtml}
                            ${r.label}
                            ${triggerDesc ? `<div style="font-size:10px; color:#888; font-weight:400;">${triggerDesc}</div>` : ''}
                        </td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${r.deathsPerHour.toFixed(2)}</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${r.oomPercent.toFixed(1)}%</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${formatKMB(Math.round(r.costPerHour))}</td>
                    </tr>
                `;
            })
            .join('');

        const note = options.refined
            ? `Top ${ranked.length} combo${ranked.length === 1 ? '' : 's'} (of the best ${FOOD_COMBOS_TO_REFINE} tested), ranked by lowest deaths/hr, then lowest mana-OOM%, then cheapest, after refining each food's trigger threshold.`
            : `Top ${ranked.length} combo${ranked.length === 1 ? '' : 's'}, ranked by lowest deaths/hr, then lowest mana-OOM%, then cheapest, found across ${results.length} tested combos.`;

        container.innerHTML = `
            <div style="color:#888; font-size:11px; margin-bottom:8px;">${note}</div>
            <table style="width:100%; border-collapse:collapse;">
                <thead><tr>${headerCells}</tr></thead>
                <tbody>${bodyRows}</tbody>
            </table>
        `;
    }

    /**
     * Handle the Optimize Coffee tab's Optimize button. Uses the shared Configure-tab loadout.
     * @private
     */
    async _onOptimizeCoffee() {
        if (this._coffeeRunning) return;

        const zoneHrid = this.panel?.querySelector('#mwi-csim-optcoffee-zone')?.value;
        const difficultyTier = parseInt(this.panel?.querySelector('#mwi-csim-optcoffee-tier')?.value) || 0;
        const hours = Math.min(
            1000,
            Math.max(1, parseInt(this.panel?.querySelector('#mwi-csim-optcoffee-hours')?.value) || 2)
        );
        const setStatus = (text) => this._setStatus(text);

        if (!zoneHrid) {
            setStatus('Select a zone first.');
            return;
        }

        const gameData = buildGameDataPayload();
        if (!gameData) {
            setStatus('No game data available.');
            return;
        }
        await this._ensureResultSquareAssets(gameData);

        const { playerDTOs, selfHrid, baseIndex } = await this._getConfiguredPlayerDTOs();
        if (!playerDTOs.length) {
            setStatus('No character data available.');
            return;
        }

        const communityBuffs = getCommunityBuffs();
        const extraBuffs = buildExtraBuffs(communityBuffs, playerDTOs[0]?.guildCombatBuffs);

        this._coffeeRunning = true;
        this._coffeeAborted = false;
        const runBtn = this.panel.querySelector('#mwi-csim-optcoffee-run');
        const stopBtn = this.panel.querySelector('#mwi-csim-optcoffee-stop');
        const progressContainer = this.panel.querySelector('#mwi-csim-optcoffee-progress-container');
        const progressFill = this.panel.querySelector('#mwi-csim-optcoffee-progress-fill');
        const progressText = this.panel.querySelector('#mwi-csim-optcoffee-progress-text');
        const resultsEl = this.panel.querySelector('#mwi-csim-optcoffee-results');

        runBtn.disabled = true;
        runBtn.style.opacity = '0.5';
        runBtn.style.cursor = 'not-allowed';
        stopBtn.style.display = '';
        progressContainer.style.display = 'block';
        resultsEl.innerHTML = '';

        const showRunningLabel = (text) => {
            resultsEl.innerHTML = `<div style="color:#aaa; font-size:12px; text-align:center; padding:20px 0;">${text}</div>`;
        };

        try {
            const results = await runCoffeeOptimization({
                gameData,
                playerDTOs,
                baseIndex,
                zoneHrid,
                difficultyTier,
                hours,
                extraBuffs,
                selfHrid,
                isAborted: () => this._coffeeAborted,
                onProgress: ({ completed, total }) => {
                    progressFill.style.width = `${Math.round((completed / total) * 100)}%`;
                    progressText.textContent = `${completed} / ${total}`;
                    const text = `Tested ${completed}/${total} coffee combos...`;
                    setStatus(text);
                    showRunningLabel(text);
                },
            });

            progressFill.style.width = '100%';

            if (this._coffeeAborted) {
                setStatus(`Stopped after ${results.length} combos.`);
            } else {
                setStatus(`Done: tested ${results.length} coffee combos.`);
            }

            this._displayCoffeeResults(results);
        } finally {
            this._coffeeRunning = false;
            runBtn.disabled = false;
            runBtn.style.opacity = '1';
            runBtn.style.cursor = 'pointer';
            stopBtn.style.display = 'none';
            progressContainer.style.display = 'none';
        }
    }

    /**
     * Render Optimize Coffee results (best XP/hr, best coins/hr, best mixed).
     * @param {Array<Object>} results
     * @private
     */
    _displayCoffeeResults(results) {
        const container = this.panel?.querySelector('#mwi-csim-optcoffee-results');
        if (!container) return;

        if (!results.length) {
            container.innerHTML = `<div style="color:#888; font-size:12px; padding:20px 0; text-align:center;">No results.</div>`;
            return;
        }

        const byXP = [...results].sort((a, b) => b.xpPerHour - a.xpPerHour).slice(0, 8);
        const byProfit = [...results].sort((a, b) => b.profitPerHour - a.profitPerHour).slice(0, 8);
        const byMixed = [...results].sort((a, b) => b.mixedScore - a.mixedScore).slice(0, 8);

        const fmtXP = (v) => formatKMB(Math.round(v));
        const fmtCoins = (v) => formatKMB(Math.round(v));

        const renderColumn = (title, rows, valueKey, valueFmt) => {
            const primaryLabel =
                valueKey === 'xpPerHour' ? 'XP/hr' : valueKey === 'profitPerHour' ? 'Coins/hr' : 'Eff. XP/hr';
            const showXP = valueKey !== 'xpPerHour';
            const showCoins = valueKey !== 'profitPerHour';

            const headerCells = [
                `<th style="padding:2px 4px; font-size:10px; font-weight:600; color:#888; text-align:left; border-bottom:1px solid #333;">Coffee</th>`,
                `<th style="padding:2px 4px; font-size:10px; font-weight:600; color:#888; text-align:right; border-bottom:1px solid #333;">${primaryLabel}</th>`,
            ];
            if (showXP)
                headerCells.push(
                    `<th style="padding:2px 4px; font-size:10px; font-weight:600; color:#888; text-align:right; border-bottom:1px solid #333;">XP/hr</th>`
                );
            if (showCoins)
                headerCells.push(
                    `<th style="padding:2px 4px; font-size:10px; font-weight:600; color:#888; text-align:right; border-bottom:1px solid #333;">Coins/hr</th>`
                );

            const bodyRows = rows
                .map((r, i) => {
                    const rowColor = i === 0 ? '#4caf50' : '#ccc';
                    const rowWeight = i === 0 ? '700' : '400';
                    const rowBg = i === 0 ? 'background:rgba(76,175,80,0.08);' : '';
                    const squaresHtml = (r.combo || []).map((item) => this._buildResultSquareHtml(item.hrid)).join('');
                    const cells = [
                        `<td style="padding:4px 4px; font-size:11px; color:${rowColor}; font-weight:${rowWeight};">${squaresHtml}${r.label}</td>`,
                        `<td style="padding:4px 4px; font-size:11px; text-align:right; white-space:nowrap; color:${rowColor}; font-weight:${rowWeight};">${valueFmt(r[valueKey])}</td>`,
                    ];
                    if (showXP)
                        cells.push(
                            `<td style="padding:4px 4px; font-size:11px; text-align:right; white-space:nowrap; color:#999;">${fmtXP(r.xpPerHour)}</td>`
                        );
                    if (showCoins)
                        cells.push(
                            `<td style="padding:4px 4px; font-size:11px; text-align:right; white-space:nowrap; color:#999;">${fmtCoins(r.profitPerHour)}</td>`
                        );
                    return `<tr style="border-bottom:1px solid #1a1a1a; ${rowBg}">${cells.join('')}</tr>`;
                })
                .join('');

            return `
                <div style="flex:1; min-width:0;">
                    <div style="font-weight:700; font-size:12px; color:${ACCENT}; margin-bottom:6px; text-align:center;">${title}</div>
                    <table style="width:100%; border-collapse:collapse;">
                        <thead><tr>${headerCells.join('')}</tr></thead>
                        <tbody>${bodyRows}</tbody>
                    </table>
                </div>
            `;
        };

        container.innerHTML = `
            <div style="display:flex; gap:14px; align-items:flex-start;">
                ${renderColumn('Best XP/hr', byXP, 'xpPerHour', fmtXP)}
                ${renderColumn('Best Coins/hr', byProfit, 'profitPerHour', fmtCoins)}
                ${renderColumn('Best Mixed (Eff. XP/hr)', byMixed, 'mixedScore', fmtXP)}
            </div>
        `;
    }

    /**
     * Handle the Ultimate Sim tab's Start button. Uses the shared Configure-tab loadout as the
     * starting point for its food/coffee/zone optimization loop.
     * @private
     */
    async _onUltimateSimRun() {
        if (this._usimRunning) return;

        const zoneSelect = this.panel?.querySelector('#mwi-csim-usim-zone');
        const tierSelect = this.panel?.querySelector('#mwi-csim-usim-tier');
        const metricSelect = this.panel?.querySelector('#mwi-csim-usim-metric');
        const foodHoursEl = this.panel?.querySelector('#mwi-csim-usim-food-hours');
        const coffeeHoursEl = this.panel?.querySelector('#mwi-csim-usim-coffee-hours');
        const zonesHoursEl = this.panel?.querySelector('#mwi-csim-usim-zones-hours');
        const maxIterEl = this.panel?.querySelector('#mwi-csim-usim-max-iter');
        const excludeDungeonsEl = this.panel?.querySelector('#mwi-csim-usim-exclude-dungeons');
        const includeZonesEl = this.panel?.querySelector('#mwi-csim-usim-include-zones');
        const includeSoloEl = this.panel?.querySelector('#mwi-csim-usim-include-solo');
        const setStatus = (text) => this._setStatus(text);

        const startZoneHrid = zoneSelect?.value;
        if (!startZoneHrid) {
            setStatus('Select a zone first.');
            return;
        }
        const startTier = parseInt(tierSelect?.value) || 0;
        const metric = metricSelect?.value || 'mixed';
        const foodHours = Math.min(1000, Math.max(1, parseInt(foodHoursEl?.value) || 2));
        const coffeeHours = Math.min(1000, Math.max(1, parseInt(coffeeHoursEl?.value) || 2));
        const allZonesHours = Math.min(10000, Math.max(1, parseInt(zonesHoursEl?.value) || 10));
        const maxIterations = Math.min(50, Math.max(1, parseInt(maxIterEl?.value) || 10));
        const excludeDungeons = !!excludeDungeonsEl?.checked;
        const includeZones = includeZonesEl ? includeZonesEl.checked : true;
        const includeSoloMobs = includeSoloEl ? includeSoloEl.checked : true;

        if (!includeZones && !includeSoloMobs) {
            setStatus('Enable at least one of "Zones" or "Individual Mobs".');
            return;
        }

        const { playerDTOs, selfHrid } = await this._getConfiguredPlayerDTOs();
        if (!playerDTOs.length) {
            setStatus('No character data available.');
            return;
        }
        await this._ensureResultSquareAssets(buildGameDataPayload());

        this._usimRunning = true;
        this._usimAborted = false;
        this._usimPhaseLabel = null;
        const runBtn = this.panel.querySelector('#mwi-csim-usim-run');
        const stopBtn = this.panel.querySelector('#mwi-csim-usim-stop');
        const progressContainer = this.panel.querySelector('#mwi-csim-usim-progress-container');
        const progressFill = this.panel.querySelector('#mwi-csim-usim-progress-fill');
        const progressText = this.panel.querySelector('#mwi-csim-usim-progress-text');
        const resultsEl = this.panel.querySelector('#mwi-csim-usim-results');

        runBtn.disabled = true;
        runBtn.style.opacity = '0.5';
        runBtn.style.cursor = 'not-allowed';
        stopBtn.style.display = '';
        progressContainer.style.display = 'block';
        resultsEl.innerHTML = '';
        this._renderUltimateHistory([]);

        try {
            const result = await runUltimateSim({
                startZoneHrid,
                startTier,
                foodHours,
                coffeeHours,
                allZonesHours,
                metric,
                maxIterations,
                excludeDungeons,
                includeZones,
                includeSoloMobs,
                playerDTOs,
                selfHrid,
                isAborted: () => this._usimAborted,
                onProgress: (p) => {
                    let phaseLabel = PHASE_LABELS[p.phase] || p.phase;
                    if (p.phase === 'food' && p.subPhase) {
                        phaseLabel += ` (${FOOD_SUB_PHASE_LABELS[p.subPhase] || p.subPhase})`;
                    }
                    let percent = 0;
                    let detail = '';
                    if (p.phase === 'zones') {
                        percent = p.percent || 0;
                    } else if (p.total) {
                        percent = Math.round((p.completed / p.total) * 100);
                        detail = ` (${p.completed}/${p.total})`;
                    }
                    progressFill.style.width = `${percent}%`;
                    progressText.textContent = `${percent}%`;
                    setStatus(`Iteration ${p.iteration + 1}: ${phaseLabel}${detail}...`);
                    this._usimPhaseLabel = `Iteration ${p.iteration + 1}: ${phaseLabel}${detail}...`;
                    this._renderUltimateHistory([]);
                },
            });

            this._usimLastTopZones = result.history[result.history.length - 1]?.topZones || [];
            this._usimLastTopCoffees = result.history[result.history.length - 1]?.topCoffees || [];
            this._usimLastTopFoods = result.history[result.history.length - 1]?.topFoods || [];
            this._renderUltimateHistory(result.history, result);

            if (result.reason === 'aborted') {
                setStatus(`Stopped after ${result.history.length} iteration(s).`);
            } else if (result.reason === 'stable') {
                setStatus(`Converged after ${result.history.length} iteration(s): best zone is stable.`);
            } else if (result.reason === 'repeat') {
                setStatus(`Converged after ${result.history.length} iteration(s): zone cycle detected.`);
            } else if (result.reason === 'max_iterations') {
                setStatus(`Stopped after reaching the max of ${maxIterations} iterations.`);
            } else {
                setStatus(`Stopped: ${result.reason}.`);
            }
        } catch (error) {
            console.error('[CombatSimUI] Ultimate Sim run failed:', error);
            setStatus(`Error: ${error.message || 'Unknown error'}`);
        } finally {
            this._usimRunning = false;
            runBtn.disabled = false;
            runBtn.style.opacity = '1';
            runBtn.style.cursor = 'pointer';
            stopBtn.style.display = 'none';
            progressContainer.style.display = 'none';
        }
    }

    /**
     * Render the Ultimate Sim iteration history table plus the top-5-zones and top-5-coffees
     * sortable tables for the most recent iteration.
     * @param {Array<Object>} history
     * @param {Object} [result]
     * @private
     */
    _renderUltimateHistory(history, result) {
        const container = this.panel?.querySelector('#mwi-csim-usim-results');
        if (!container) return;

        if (!history.length) {
            const label = this._usimPhaseLabel || 'Running...';
            container.innerHTML = `<div style="color:#aaa; font-size:12px; text-align:center; padding:20px 0;">${label}</div>`;
            return;
        }

        const rows = history
            .map((h) => {
                const foodLabel = h.food?.label || 'None';
                const foodSquaresHtml = (h.food?.combo || [])
                    .map((item) => this._buildResultSquareHtml(item.hrid))
                    .join('');
                const foodTriggerDesc = h.food ? describeFoodTriggers(h.food) : null;
                const coffeeLabel = h.coffee?.label || 'None';
                const coffeeSquaresHtml = (h.coffee?.combo || [])
                    .map((item) => this._buildResultSquareHtml(item.hrid))
                    .join('');
                const bestZoneName = h.bestZone?.zone?.name || '?';
                const bestTier = h.bestZone?.zone?.difficultyTier ?? '?';
                const xp = formatKMB(Math.round(h.bestZone?.xpPerHour || 0));
                const profit = formatKMB(Math.round(h.bestZone?.profitPerHour || 0));
                return `
                    <tr style="border-bottom:1px solid #1a1a1a;">
                        <td style="padding:4px 4px; font-size:11px; color:#ccc;">${h.iteration + 1}</td>
                        <td style="padding:4px 4px; font-size:11px; color:#ccc;">
                            ${foodSquaresHtml}
                            ${foodLabel}
                            ${foodTriggerDesc ? `<div style="font-size:10px; color:#888; font-weight:400;">${foodTriggerDesc}</div>` : ''}
                        </td>
                        <td style="padding:4px 4px; font-size:11px; color:#ccc;">${coffeeSquaresHtml}${coffeeLabel}</td>
                        <td style="padding:4px 4px; font-size:11px; color:${ACCENT}; font-weight:600;">${bestZoneName} (T${bestTier})</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:#999;">${xp}</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:#999;">${profit}</td>
                    </tr>
                `;
            })
            .join('');

        const finalNote =
            result && result.finalZone
                ? `<div style="margin:10px 0; padding:10px; background:rgba(76,175,80,0.08); border:1px solid rgba(76,175,80,0.3); border-radius:6px; color:#4caf50; font-weight:600; font-size:12px;">
                    Final zone: ${result.finalZone.zone.name} (Tier ${result.finalZone.zone.difficultyTier}) —
                    ${formatKMB(Math.round(result.finalZone.xpPerHour))} XP/hr,
                    ${formatKMB(Math.round(result.finalZone.profitPerHour))} coins/hr,
                    ${formatKMB(Math.round(result.finalZone.effXpPerHour))} eff. XP/hr
                   </div>`
                : '';

        container.innerHTML = `
            <table style="width:100%; border-collapse:collapse;">
                <thead>
                    <tr>
                        <th style="padding:3px 4px; font-size:10px; font-weight:600; color:#888; text-align:left; border-bottom:1px solid #333;">#</th>
                        <th style="padding:3px 4px; font-size:10px; font-weight:600; color:#888; text-align:left; border-bottom:1px solid #333;">Food</th>
                        <th style="padding:3px 4px; font-size:10px; font-weight:600; color:#888; text-align:left; border-bottom:1px solid #333;">Coffee</th>
                        <th style="padding:3px 4px; font-size:10px; font-weight:600; color:#888; text-align:left; border-bottom:1px solid #333;">Best Zone Found</th>
                        <th style="padding:3px 4px; font-size:10px; font-weight:600; color:#888; text-align:right; border-bottom:1px solid #333;">XP/hr</th>
                        <th style="padding:3px 4px; font-size:10px; font-weight:600; color:#888; text-align:right; border-bottom:1px solid #333;">Profit/hr</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
            ${finalNote}
            <div style="font-weight:700; font-size:12px; color:${ACCENT}; margin:12px 0 6px 0;">Top Zones (latest all-zones pass)</div>
            <div id="mwi-csim-usim-top-zones"></div>
            <div style="font-weight:700; font-size:12px; color:${ACCENT}; margin:12px 0 6px 0;">Top Foods (latest food pass)</div>
            <div id="mwi-csim-usim-top-foods"></div>
            <div style="font-weight:700; font-size:12px; color:${ACCENT}; margin:12px 0 6px 0;">Top Coffees (latest coffee pass)</div>
            <div id="mwi-csim-usim-top-coffees"></div>
        `;

        this._renderUsimTopZonesTable();
        this._renderUsimTopFoodsTable();
        this._renderUsimTopCoffeesTable();
    }

    /**
     * Render the sortable top-5-food-combos table from the last completed food pass.
     * @private
     */
    _renderUsimTopFoodsTable() {
        const container = this.panel?.querySelector('#mwi-csim-usim-top-foods');
        if (!container) return;

        const topFoods = this._usimLastTopFoods;
        if (!topFoods.length) {
            container.innerHTML = `<div style="color:#555; font-size:12px; text-align:center; padding:10px 0;">No food results yet.</div>`;
            return;
        }

        const cols = [
            { key: 'label', label: 'Food Combination' },
            { key: 'deathsPerHour', label: 'Deaths/hr' },
            { key: 'oomPercent', label: 'Mana OOM %' },
            { key: 'costPerHour', label: 'Cost/hr' },
        ];

        const sortCol = this._usimFoodSortCol;
        const sortAsc = this._usimFoodSortAsc;
        const sorted = [...topFoods].sort((a, b) => {
            const va = sortCol === 'label' ? a.label : a[sortCol];
            const vb = sortCol === 'label' ? b.label : b[sortCol];
            if (typeof va === 'string') return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
            return sortAsc ? va - vb : vb - va;
        });

        const headerCells = cols
            .map((col) => {
                const arrow = this._usimFoodSortCol === col.key ? (sortAsc ? ' ▲' : ' ▼') : '';
                const align = col.key === 'label' ? 'left' : 'right';
                return `<th data-sort-col="${col.key}" style="padding:3px 4px; font-size:10px; font-weight:600; color:#888; text-align:${align}; border-bottom:1px solid #333; cursor:pointer; user-select:none;">${col.label}${arrow}</th>`;
            })
            .join('');

        const bodyRows = sorted
            .map((r, i) => {
                const rowColor = i === 0 ? '#4caf50' : '#ccc';
                const rowWeight = i === 0 ? '700' : '400';
                const rowBg = i === 0 ? 'background:rgba(76,175,80,0.08);' : '';
                const triggerDesc = describeFoodTriggers(r);
                const squaresHtml = (r.combo || []).map((item) => this._buildResultSquareHtml(item.hrid)).join('');
                return `
                    <tr style="border-bottom:1px solid #1a1a1a; ${rowBg}">
                        <td style="padding:4px 4px; font-size:11px; color:${rowColor}; font-weight:${rowWeight};">
                            ${squaresHtml}
                            ${r.label}
                            ${triggerDesc ? `<div style="font-size:10px; color:#888; font-weight:400;">${triggerDesc}</div>` : ''}
                        </td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${r.deathsPerHour.toFixed(2)}</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${r.oomPercent.toFixed(1)}%</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${formatKMB(Math.round(r.costPerHour))}</td>
                    </tr>
                `;
            })
            .join('');

        container.innerHTML = `
            <table style="width:100%; border-collapse:collapse;">
                <thead><tr>${headerCells}</tr></thead>
                <tbody>${bodyRows}</tbody>
            </table>
        `;

        container.querySelectorAll('th[data-sort-col]').forEach((th) => {
            th.addEventListener('click', () => {
                const col = th.getAttribute('data-sort-col');
                if (this._usimFoodSortCol === col) {
                    this._usimFoodSortAsc = !this._usimFoodSortAsc;
                } else {
                    this._usimFoodSortCol = col;
                    this._usimFoodSortAsc = col === 'label';
                }
                this._renderUsimTopFoodsTable();
            });
        });
    }

    /**
     * Render the sortable top-5-zones table from the last completed all-zones pass.
     * @private
     */
    _renderUsimTopZonesTable() {
        const container = this.panel?.querySelector('#mwi-csim-usim-top-zones');
        if (!container) return;

        const topZones = this._usimLastTopZones;
        if (!topZones.length) {
            container.innerHTML = `<div style="color:#555; font-size:12px; text-align:center; padding:10px 0;">No zone results yet.</div>`;
            return;
        }

        const cols = [
            { key: 'zone', label: 'Zone' },
            { key: 'tier', label: 'Tier' },
            { key: 'xpPerHour', label: 'XP/hr' },
            { key: 'profitPerHour', label: 'Profit/hr' },
            { key: 'effXpPerHour', label: 'Eff. XP/hr' },
        ];

        const sortCol = this._usimTopSortCol;
        const sortAsc = this._usimTopSortAsc;
        const sorted = [...topZones].sort((a, b) => {
            const va = sortCol === 'zone' ? a.zone.name : sortCol === 'tier' ? a.zone.difficultyTier : a[sortCol];
            const vb = sortCol === 'zone' ? b.zone.name : sortCol === 'tier' ? b.zone.difficultyTier : b[sortCol];
            if (typeof va === 'string') return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
            return sortAsc ? va - vb : vb - va;
        });

        const headerCells = cols
            .map((col) => {
                const arrow = sortCol === col.key ? (sortAsc ? ' ▲' : ' ▼') : '';
                const align = col.key === 'zone' ? 'left' : 'right';
                return `<th data-sort-col="${col.key}" style="padding:3px 4px; font-size:10px; font-weight:600; color:#888; text-align:${align}; border-bottom:1px solid #333; cursor:pointer; user-select:none;">${col.label}${arrow}</th>`;
            })
            .join('');

        const bodyRows = sorted
            .map((r, i) => {
                const rowColor = i === 0 ? '#4caf50' : '#ccc';
                const rowWeight = i === 0 ? '700' : '400';
                const rowBg = i === 0 ? 'background:rgba(76,175,80,0.08);' : '';
                return `
                    <tr style="border-bottom:1px solid #1a1a1a; ${rowBg}">
                        <td style="padding:4px 4px; font-size:11px; color:${rowColor}; font-weight:${rowWeight};">${r.zone.name}${r.zone.isDungeon ? ' [D]' : ''}</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${r.zone.difficultyTier}</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${formatKMB(Math.round(r.xpPerHour))}</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${formatKMB(Math.round(r.profitPerHour))}</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${formatKMB(Math.round(r.effXpPerHour))}</td>
                    </tr>
                `;
            })
            .join('');

        container.innerHTML = `
            <table style="width:100%; border-collapse:collapse;">
                <thead><tr>${headerCells}</tr></thead>
                <tbody>${bodyRows}</tbody>
            </table>
        `;

        container.querySelectorAll('th[data-sort-col]').forEach((th) => {
            th.addEventListener('click', () => {
                const col = th.getAttribute('data-sort-col');
                if (this._usimTopSortCol === col) {
                    this._usimTopSortAsc = !this._usimTopSortAsc;
                } else {
                    this._usimTopSortCol = col;
                    this._usimTopSortAsc = col === 'zone';
                }
                this._renderUsimTopZonesTable();
            });
        });
    }

    /**
     * Render the sortable top-5-coffee-combos table from the last completed coffee pass.
     * @private
     */
    _renderUsimTopCoffeesTable() {
        const container = this.panel?.querySelector('#mwi-csim-usim-top-coffees');
        if (!container) return;

        const topCoffees = this._usimLastTopCoffees;
        if (!topCoffees.length) {
            container.innerHTML = `<div style="color:#555; font-size:12px; text-align:center; padding:10px 0;">No coffee results yet.</div>`;
            return;
        }

        const cols = [
            { key: 'label', label: 'Coffee' },
            { key: 'xpPerHour', label: 'XP/hr' },
            { key: 'profitPerHour', label: 'Profit/hr' },
            { key: 'mixedScore', label: 'Eff. XP/hr' },
        ];

        const sortCol = this._usimCoffeeSortCol === 'score' ? 'score' : this._usimCoffeeSortCol;
        const sortAsc = this._usimCoffeeSortAsc;
        const sorted = [...topCoffees].sort((a, b) => {
            const va = sortCol === 'label' ? a.label : a[sortCol];
            const vb = sortCol === 'label' ? b.label : b[sortCol];
            if (typeof va === 'string') return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
            return sortAsc ? va - vb : vb - va;
        });

        const headerCells = cols
            .map((col) => {
                const arrow = this._usimCoffeeSortCol === col.key ? (sortAsc ? ' ▲' : ' ▼') : '';
                const align = col.key === 'label' ? 'left' : 'right';
                return `<th data-sort-col="${col.key}" style="padding:3px 4px; font-size:10px; font-weight:600; color:#888; text-align:${align}; border-bottom:1px solid #333; cursor:pointer; user-select:none;">${col.label}${arrow}</th>`;
            })
            .join('');

        const bodyRows = sorted
            .map((r, i) => {
                const rowColor = i === 0 ? '#4caf50' : '#ccc';
                const rowWeight = i === 0 ? '700' : '400';
                const rowBg = i === 0 ? 'background:rgba(76,175,80,0.08);' : '';
                const squaresHtml = (r.combo || []).map((item) => this._buildResultSquareHtml(item.hrid)).join('');
                return `
                    <tr style="border-bottom:1px solid #1a1a1a; ${rowBg}">
                        <td style="padding:4px 4px; font-size:11px; color:${rowColor}; font-weight:${rowWeight};">${squaresHtml}${r.label}</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${formatKMB(Math.round(r.xpPerHour))}</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${formatKMB(Math.round(r.profitPerHour))}</td>
                        <td style="padding:4px 4px; font-size:11px; text-align:right; color:${rowColor}; font-weight:${rowWeight};">${formatKMB(Math.round(r.mixedScore))}</td>
                    </tr>
                `;
            })
            .join('');

        container.innerHTML = `
            <table style="width:100%; border-collapse:collapse;">
                <thead><tr>${headerCells}</tr></thead>
                <tbody>${bodyRows}</tbody>
            </table>
        `;

        container.querySelectorAll('th[data-sort-col]').forEach((th) => {
            th.addEventListener('click', () => {
                const col = th.getAttribute('data-sort-col');
                if (this._usimCoffeeSortCol === col) {
                    this._usimCoffeeSortAsc = !this._usimCoffeeSortAsc;
                } else {
                    this._usimCoffeeSortCol = col;
                    this._usimCoffeeSortAsc = col === 'label';
                }
                this._renderUsimTopCoffeesTable();
            });
        });
    }

    /**
     * Toggle panel visibility.
     */
    toggle() {
        if (!this.panel) return;
        const visible = this.panel.style.display !== 'none';
        this.panel.style.display = visible ? 'none' : 'flex';
        if (!visible) {
            bringPanelToFront(this.panel);
            this.populateZones();
            this._populateGenericZoneSelect('mwi-csim-optfood-zone', 'mwi-csim-optfood-tier');
            this._populateGenericZoneSelect('mwi-csim-optcoffee-zone', 'mwi-csim-optcoffee-tier');
            this._populateGenericZoneSelect('mwi-csim-usim-zone', 'mwi-csim-usim-tier', true);
            if (!this._editor.isInitialized()) {
                this._editor.initEditor();
            }
        }
    }

    /**
     * Remove the panel and clean up.
     */
    destroy() {
        if (this.elapsedTimer) {
            clearInterval(this.elapsedTimer);
            this.elapsedTimer = null;
        }
        cancelSimulation();
        cancelAllZonesSimulation();
        this._foodAborted = true;
        this._coffeeAborted = true;
        this._usimAborted = true;
        if (this._resultSquareCleanup) {
            this._resultSquareCleanup();
            this._resultSquareCleanup = null;
        }
        if (this.panel) {
            unregisterFloatingPanel(this.panel);
            this.panel.remove();
            this.panel = null;
        }
        this.isRunning = false;

        // Clear cached character data so next open loads fresh state
        if (this._editor) this._editor.reset();
        this._lastSimResult = null;
        this._lastSimHours = null;
        this._lastGameData = null;
        this._simHistory = [];
        this._comparisonIndex = null;
        this._comparisonBaseline = null;
        this._comparisonSlots = [];
        this._activeDetailIndex = null;
        this._allZonesResults = null;
        this._seekResults = null;
    }

    /**
     * Get the sell price for an item based on the global pricing mode.
     * @param {Object} priceData - { bid, ask } from marketAPI
     * @returns {number}
     * @private
     */
    _getSellPrice(priceData) {
        if (!priceData) return 0;
        const mode = config.getSettingValue('profitCalc_pricingMode', 'hybrid');
        // conservative/patientBuy → bid; hybrid/optimistic → ask
        if (mode === 'conservative' || mode === 'patientBuy') {
            return priceData.bid > 0 ? priceData.bid : 0;
        }
        return priceData.ask > 0 ? priceData.ask : 0;
    }

    /**
     * Get the buy price for an item based on the global pricing mode.
     * @param {Object} priceData - { bid, ask } from marketAPI
     * @returns {number}
     * @private
     */
    _getBuyPrice(priceData) {
        if (!priceData) return 0;
        const mode = config.getSettingValue('profitCalc_pricingMode', 'hybrid');
        // optimistic/patientBuy → bid; conservative/hybrid → ask
        if (mode === 'optimistic' || mode === 'patientBuy') {
            return priceData.bid > 0 ? priceData.bid : 0;
        }
        return priceData.ask > 0 ? priceData.ask : 0;
    }

    /**
     * Populate the player selector dropdown in the Upgrade tab.
     * @private
     */
    _populateUpgradePlayerSelector() {
        const select = this.panel?.querySelector('#mwi-csim-upgrade-player');
        if (!select) return;

        const playerInfo = this._editor?.getPlayerInfo() || [];
        select.innerHTML = '';
        playerInfo.forEach((p, i) => {
            const option = document.createElement('option');
            option.value = i;
            option.textContent = p.name || `Player ${i + 1}`;
            select.appendChild(option);
        });

        if (playerInfo.length === 0) {
            const option = document.createElement('option');
            option.value = 0;
            option.textContent = 'Player 1';
            select.appendChild(option);
        }
    }

    /**
     * Prefill the Level Goal target-level input placeholders with the player's current levels.
     * @private
     */
    _populateLevelTargetInputs() {
        const editedDTOs = this._editor?.getEditedDTOs();
        const selfHrid = this._editor?.getSelfHrid();
        let playerDTO = null;
        if (editedDTOs) {
            const dtos = Object.values(editedDTOs);
            playerDTO = dtos.find((p) => p.hrid === selfHrid) || dtos[0];
        }

        for (const { key } of COMBAT_SKILLS) {
            const input = this.panel?.querySelector(`#mwi-csim-lt-target-${key}`);
            if (!input) continue;
            const currentLevel = playerDTO?.[key + 'Level'];
            input.placeholder = currentLevel ? `Lv${currentLevel}+` : '—';
        }
    }

    /**
     * Classify a DTO's combat style from its equipped weapon's combat stats, for the
     * Progression tab's style filter. Falls back to 'all' (always shown) for unarmed/unknown
     * loadouts rather than guessing.
     * @param {Object} dto - Player DTO
     * @param {Object} gameData - Game data from buildGameDataPayload()
     * @returns {'melee'|'ranged'|'magic'|'all'}
     * @private
     */
    _classifyDtoStyle(dto, gameData) {
        const itemDetailMap = gameData?.itemDetailMap || {};
        const weaponSlots = ['/equipment_types/main_hand', '/equipment_types/two_hand'];

        for (const slot of weaponSlots) {
            const item = dto.equipment?.[slot];
            const stats = item?.hrid ? itemDetailMap[item.hrid]?.equipmentDetail?.combatStats : null;
            if (!stats) continue;

            const melee =
                (stats.stabDamage || 0) +
                (stats.slashDamage || 0) +
                (stats.smashDamage || 0) +
                (stats.stabAccuracy || 0) +
                (stats.slashAccuracy || 0) +
                (stats.smashAccuracy || 0);
            const ranged = (stats.rangedDamage || 0) + (stats.rangedAccuracy || 0);
            const magic =
                (stats.magicDamage || 0) +
                (stats.magicAccuracy || 0) +
                (stats.fireAmplify || 0) +
                (stats.natureAmplify || 0) +
                (stats.waterAmplify || 0);

            if (ranged > 0 && ranged >= melee && ranged >= magic) return 'ranged';
            if (magic > 0 && magic >= melee && magic >= ranged) return 'magic';
            if (melee > 0) return 'melee';
        }

        return 'all';
    }

    /**
     * Whether a build should be included under the given style filter — shared between the
     * checklist display and the actual run, so a stale-checked build from before a style switch
     * can never sneak into the simulation just because it's still ticked.
     * @param {Object} dto - Build's player DTO
     * @param {Object} gameData - Game data from buildGameDataPayload()
     * @param {string} styleFilter - 'all'|'melee'|'ranged'|'magic'
     * @returns {boolean}
     * @private
     */
    _buildMatchesStyleFilter(dto, gameData, styleFilter) {
        if (styleFilter === 'all') return true;
        const style = dto ? this._classifyDtoStyle(dto, gameData) : 'all';
        return style === 'all' || style === styleFilter;
    }

    /**
     * Expand every combat zone into one entry per difficulty tier — the Progression tab always
     * scans every zone (a zone's viability doesn't depend on combat style; only which saved
     * Builds are offered does), unlike the checklist-driven All Zones tab.
     * @returns {Array<{zoneHrid: string, difficultyTier: number, name: string}>}
     * @private
     */
    _getAllZonesExpanded() {
        const zones = getCombatZones();
        const expanded = [];
        for (const zone of zones) {
            for (let t = 0; t <= zone.maxDifficulty; t++) {
                expanded.push({ zoneHrid: zone.hrid, difficultyTier: t, name: zone.name });
            }
        }
        return expanded;
    }

    /**
     * Current cumulative XP per combat skill, keyed by full skill hrid (matches gear level
     * requirements and progression-planner.js's xpPerHrBySkill output).
     * @returns {Object<string, number>}
     * @private
     */
    _getCurrentSkillXp() {
        const combatSkillHrids = new Set(COMBAT_SKILLS.map(({ key }) => `/skills/${key}`));
        const skills = dataManager.getSkills() || [];
        const result = {};
        for (const skill of skills) {
            if (skill?.skillHrid && combatSkillHrids.has(skill.skillHrid)) {
                result[skill.skillHrid] = skill.experience || 0;
            }
        }
        return result;
    }

    /**
     * Current coin balance from inventory.
     * @returns {number}
     * @private
     */
    _getCurrentGold() {
        const inventory = dataManager.getInventory() || [];
        let gold = 0;
        for (const item of inventory) {
            if (item.itemHrid === '/items/coin') gold += item.count || 0;
        }
        return gold;
    }

    /**
     * Update the Progression tab's objective slider label.
     * @param {number|string} sliderValue - 0-100 (0 = pure gold, 100 = pure XP)
     * @private
     */
    _updateProgressionWeightLabel(sliderValue) {
        const label = this.panel?.querySelector('#mwi-csim-prog-weight-label');
        if (!label) return;
        const xpPct = Math.round(Number(sliderValue));
        label.textContent =
            xpPct === 0 ? '100% Gold' : xpPct === 100 ? '100% XP' : `${xpPct}% XP / ${100 - xpPct}% Gold`;
    }

    /**
     * Populate the Progression tab's build checklist from saved Builds, filtered by the
     * selected combat style. Preserves prior checkbox state across re-populates (e.g. after
     * switching the style filter) via this._progressionSelectedBuilds.
     * @private
     */
    async _populateProgressionBuilds() {
        await simBuilds.initialize();
        const container = this.panel?.querySelector('#mwi-csim-prog-builds');
        if (!container) return;

        const styleFilter = this.panel?.querySelector('#mwi-csim-prog-style')?.value || 'all';
        const gameData = buildGameDataPayload();
        const builds = simBuilds.list();

        if (builds.length === 0) {
            container.innerHTML =
                '<div style="color:#555; font-size:11px; font-style:italic;">No saved builds yet — save one from the Configure tab.</div>';
            return;
        }

        const rows = [];
        for (const build of builds) {
            const dto = simBuilds.get(build.name);
            if (!this._buildMatchesStyleFilter(dto, gameData, styleFilter)) continue;

            // A build defaults to checked the first time it's ever shown (e.g. right after
            // saving it, or the first time a style filter reveals it) — otherwise switching the
            // style filter would silently mean "use none of these" until manually re-checked.
            if (!this._progressionSeenBuilds.has(build.name)) {
                this._progressionSeenBuilds.add(build.name);
                this._progressionSelectedBuilds.add(build.name);
            }
            const checked = this._progressionSelectedBuilds.has(build.name) ? ' checked' : '';
            rows.push(`<label style="display:flex; align-items:center; gap:6px; font-size:12px; color:#ccc; cursor:pointer;">
                <input type="checkbox" class="mwi-csim-prog-build-cb" data-build="${build.name}"${checked}>
                ${build.name}
            </label>`);
        }

        container.innerHTML =
            rows.join('') ||
            '<div style="color:#555; font-size:11px; font-style:italic;">No saved builds match this style filter.</div>';

        container.querySelectorAll('.mwi-csim-prog-build-cb').forEach((cb) => {
            cb.addEventListener('change', () => {
                if (cb.checked) this._progressionSelectedBuilds.add(cb.dataset.build);
                else this._progressionSelectedBuilds.delete(cb.dataset.build);
            });
        });
    }

    /**
     * Run the Progression analysis: scan every saved (checked) Build across every zone (current
     * gear counts as items already in your bank — see runProgressionZoneSearch), then plan the climb for the chosen gold/XP
     * objective over the given hour budget.
     * @private
     */
    async _onProgressionRun() {
        if (this._progressionRunning) {
            this._progressionAborted = true;
            cancelAllZonesSimulation();
            cancelProgressionOptimization();
            return;
        }

        // The gear your character actually has on in the game — never whatever's loaded into the
        // Configure tab's editor, which may well be a saved build being tweaked. Its items count
        // as already in your bank; see runProgressionZoneSearch.
        const currentDTO = buildPlayerDTO();

        if (!currentDTO) {
            this._setStatus('No character data yet — wait for the game to finish loading, then try again.');
            return;
        }

        const targetHours = Math.max(1, parseFloat(this.panel?.querySelector('#mwi-csim-prog-hours')?.value) || 1000);
        const brewGoldPerHr = Math.max(0, parseFloat(this.panel?.querySelector('#mwi-csim-prog-brewgph')?.value) || 0);
        const objectiveWeight = Math.min(
            1,
            Math.max(0, (parseFloat(this.panel?.querySelector('#mwi-csim-prog-weight')?.value) || 0) / 100)
        );
        const styleFilter = this.panel?.querySelector('#mwi-csim-prog-style')?.value || 'all';
        const sellOldGear = this.panel?.querySelector('#mwi-csim-prog-sell-old')?.checked || false;
        const maxNodes = Math.max(
            1000,
            Math.floor(parseFloat(this.panel?.querySelector('#mwi-csim-prog-maxplans')?.value) || 100_000)
        );

        const gameData = buildGameDataPayload();
        if (!gameData) {
            this._setStatus('No game data available.');
            return;
        }

        // Re-check against the current style filter here too, not just at display time — a
        // build checked before switching styles must never sneak into the run just because its
        // (now-hidden) checkbox is still ticked.
        const builds = Array.from(this._progressionSelectedBuilds)
            .map((name) => {
                const dto = simBuilds.get(name);
                if (!dto || !this._buildMatchesStyleFilter(dto, gameData, styleFilter)) return null;
                dto.hrid = 'player1';
                return { name, dto };
            })
            .filter(Boolean);

        if (builds.length === 0) {
            this._setStatus(
                'No builds checked (matching the current style filter) — current gear is never simulated, so nothing will happen. Check a build to plan a gear climb.'
            );
        }

        const runDto = structuredClone(currentDTO);
        runDto.hrid = 'player1';
        const zones = this._getAllZonesExpanded();

        this._progressionRunning = true;
        this._progressionAborted = false;
        const runBtn = this.panel?.querySelector('#mwi-csim-prog-run');
        const stopBtn = this.panel?.querySelector('#mwi-csim-prog-stop');
        const progressEl = this.panel?.querySelector('#mwi-csim-prog-progress');
        const progressFill = this.panel?.querySelector('#mwi-csim-prog-progress-fill');
        const progressText = this.panel?.querySelector('#mwi-csim-prog-progress-text');
        if (runBtn) runBtn.style.display = 'none';
        if (stopBtn) stopBtn.style.display = 'inline-block';
        if (progressEl) progressEl.style.display = 'block';

        try {
            const stages = await runProgressionZoneSearch(
                {
                    currentDTO: runDto,
                    builds,
                    zones,
                    gameData,
                    options: { hours: 1, communityBuffs: getCommunityBuffs(), cache: this._progressionZoneCache },
                    sellOldGear,
                },
                (percent, label, cached) => {
                    if (progressFill) progressFill.style.width = `${percent}%`;
                    if (progressText) progressText.textContent = `${percent}% (${label}${cached ? ' — cached' : ''})`;
                }
            );

            if (this._progressionAborted) {
                this._setStatus('Progression analysis cancelled.');
                return;
            }

            const startingGold = this._getCurrentGold();
            const startingSkillXp = this._getCurrentSkillXp();

            // The exhaustive plan search runs in a worker with no time limit — show how far along
            // it is, how many plans it has checked and the best one found so far.
            const planStart = Date.now();
            const showPlanProgress = (progress) => {
                const percent = Math.min(100, Math.floor(progress.fraction * 100));
                const best =
                    progress.bestNetWorth === null
                        ? ''
                        : ` · best so far ${formatKMB(Math.round(progress.bestNetWorth))} (not counting brewing)` +
                          (objectiveWeight > 0 ? ` / ${formatKMB(Math.round(progress.bestXp))} xp` : '');
                const text =
                    `Planning ${percent}% · start ${progress.start}/${progress.starts} · ` +
                    `${formatKMB(progress.nodes)} plans checked${best}`;
                if (progressFill) progressFill.style.width = `${percent}%`;
                if (progressText) progressText.textContent = text;
                this._setStatus(`Searching for the best plan... ${formatElapsed((Date.now() - planStart) / 1000)}`);
            };
            showPlanProgress({ fraction: 0, start: 1, starts: 1, nodes: 0, bestNetWorth: null });

            const result = await runProgressionOptimization(
                stages,
                {
                    targetHours,
                    brewGoldPerHr,
                    startingGold,
                    startingSkillXp,
                    objectiveWeight,
                    relevantSkillHrids: STYLE_RELEVANT_SKILLS[styleFilter],
                    maxNodes,
                },
                showPlanProgress
            );
            if (!result || this._progressionAborted) {
                this._setStatus('Progression analysis cancelled.');
                return;
            }

            this._progressionLastResult = { stages, result, startingSkillXp };
            this._displayProgressionResults(result, startingSkillXp, stages.length <= 1, stages, startingGold);
            this._setStatus('Progression analysis complete.');
        } catch (error) {
            console.error('[CombatSimUI] Progression analysis failed:', error);
            this._setStatus(`Progression analysis error: ${error.message || 'Unknown error'}`);
        } finally {
            this._progressionRunning = false;
            if (runBtn) runBtn.style.display = 'inline-block';
            if (stopBtn) stopBtn.style.display = 'none';
            if (progressEl) progressEl.style.display = 'none';
        }
    }

    /**
     * Render the Progression tab's results: the recommended strategy's timeline plus a
     * comparison table of every candidate considered.
     * @param {{candidates: Array<Object>, recommended: Object|null}} result
     * @param {Object<string, number>} startingSkillXp
     * @param {boolean} [noBuildsSelected] - True when only "Current Gear" was simulated
     * @param {Array<Object>} [stages] - The stages the run was built from (for zone lookups)
     * @param {number} [startingGold=0] - Real banked gold the plan started from
     * @private
     */
    _displayProgressionResults(result, startingSkillXp, noBuildsSelected, stages = [], startingGold = 0) {
        const container = this.panel?.querySelector('#mwi-csim-prog-results');
        if (!container) return;

        if (!result.recommended) {
            container.innerHTML =
                '<div style="color:#f66; font-size:12px; text-align:center; padding:20px 0;">No viable strategy found — check that your selected builds actually earn combat XP/gold.</div>';
            return;
        }

        const skillLabel = (hrid) => hrid.split('/').pop();

        let warningHtml = '';
        if (noBuildsSelected) {
            warningHtml = `<div style="margin-bottom:10px; padding:8px 10px; background:rgba(244,67,54,0.1); border:1px solid rgba(244,67,54,0.3); border-radius:6px; color:#f66; font-size:12px;">
                No builds were checked, and current gear is never simulated here — check at least one build below and re-run.
            </div>`;
        } else if (!stages.some((s) => s.name !== 'Current Gear' && isStageEligible(s, startingSkillXp))) {
            // None of the checked builds are level-eligible at your real current levels, and
            // pre-brewing can never fix that (money can't buy a combat level). Checked directly
            // rather than inferred from every plan staying in Current Gear — a plan can also
            // stay there by choosing to brew out the whole horizon. Say so plainly instead of showing a
            // "recommended" strategy that quietly makes zero progress for the whole budget, and
            // show exactly which skill/level check is failing for each build so it's checkable
            // against what the character actually has equipped/leveled.
            let reqDetails = '';
            const listedBuilds = new Set();
            for (const stage of stages) {
                if (stage.name === 'Current Gear' || !stage.requiredLevels?.length) continue;
                // One line per build, not per zone it was simulated in
                if (listedBuilds.has(stage.buildName)) continue;
                listedBuilds.add(stage.buildName);
                const reqLines = stage.requiredLevels
                    .map((req) => {
                        const currentLevel = getLevelForXp(startingSkillXp[req.skillHrid] || 0);
                        const met = currentLevel >= req.level;
                        return `<span style="color:${met ? '#8c8' : '#f66'};">${skillLabel(req.skillHrid)} ${currentLevel}/${req.level}${met ? ' ✓' : ''}</span>`;
                    })
                    .join(', ');
                reqDetails += `<div style="margin-top:4px;">${stage.buildName}: ${reqLines}</div>`;
            }
            warningHtml = `<div style="margin-bottom:10px; padding:8px 10px; background:rgba(244,67,54,0.1); border:1px solid rgba(244,67,54,0.3); border-radius:6px; color:#f66; font-size:12px;">
                None of the checked builds are level-eligible at your current character's real levels, so no combat can happen at all in this plan (current gear is never simulated). Level up through your normal play first, or check a lower-requirement build, then re-run.
                ${reqDetails}
            </div>`;
        }
        const stageByName = new Map(stages.map((s) => [s.name, s]));
        const zoneLabel = (stageName) => {
            if (stageName === BREWING_STAGE_LABEL) return 'brewing (not fighting)';
            const stage = stageByName.get(stageName);
            if (stage?.name === 'Current Gear') return 'no combat — not simulated';
            const zone = stage?.zone;
            return zone ? `${zone.name} (T${zone.difficultyTier})` : 'unknown zone';
        };
        const { recommended } = result;
        // Net worth with its gold/gear split, or plain gold when gear isn't being valued
        // (sell-old-gear off → gear value is always 0). The slider scores it WITHOUT brewing
        // income (brewing only pays for gear), so that part is called out separately.
        const netWorthLabel = (candidate, goldLabel, netWorthTitle) => {
            const label =
                candidate.finalGearValue > 0
                    ? `${netWorthTitle}: ${formatKMB(Math.round(candidate.finalNetWorth))} (${formatKMB(Math.round(candidate.finalGold))} gold + ${formatKMB(Math.round(candidate.finalGearValue))} gear)`
                    : `${goldLabel}: ${formatKMB(Math.round(candidate.finalGold))}`;
            if (!(candidate.brewGold > 0)) return label;
            const withoutBrew = candidate.finalNetWorth - candidate.brewGold;
            return `${label} — ${formatKMB(Math.round(withoutBrew))} not counting ${formatKMB(Math.round(candidate.brewGold))} from brewing`;
        };
        const relevantSkillsActive = Boolean(
            STYLE_RELEVANT_SKILLS[this.panel?.querySelector('#mwi-csim-prog-style')?.value]
        );

        // Per-build scan summary. Every build was simulated in every zone and the plan picks the
        // zone as it goes, so each build lists only the zone(s) the recommended plan fights it in
        // (with that zone's rates, so an unexpectedly high number can be checked directly against
        // the zone in Configure) — or says it isn't used.
        if (stages.length > 0) {
            const usedStageNames = new Set((recommended.timeline || []).map((leg) => leg.stage));
            const builds = new Map();
            for (const stage of stages) {
                if (stage.name === 'Current Gear') continue; // never simulated — nothing real to show
                if (!builds.has(stage.buildName)) builds.set(stage.buildName, []);
                builds.get(stage.buildName).push(stage);
            }

            let stageHtml = `<div style="margin-bottom:10px; font-size:11px;">`;
            stageHtml += `<div style="color:#888; font-weight:700; margin-bottom:4px;">Build scan results (0.5h test sims in every zone — short, for ranking only) — starting gold: ${formatKMB(Math.round(startingGold))}</div>`;
            for (const [buildName, buildStages] of builds) {
                const { cost, cached } = buildStages[0];
                const costLabel = cost > 0 ? `, cost from prior build: ${formatKMB(Math.round(cost))}` : '';
                const cacheLabel = cached ? ' (cached)' : '';
                const used = buildStages.filter((stage) => usedStageNames.has(stage.name));
                if (used.length === 0) {
                    stageHtml += `<div style="display:flex; justify-content:space-between; padding:2px 0; color:#666;">`;
                    stageHtml += `<span>${buildName} — not used in this plan${cacheLabel}</span><span>${costLabel.replace(/^, /, '')}</span>`;
                    stageHtml += `</div>`;
                    continue;
                }
                for (const stage of used) {
                    const totalXpPerHr = Object.values(stage.xpPerHrBySkill || {}).reduce((sum, v) => sum + v, 0);
                    const goldColor = stage.goldPerHr < 0 ? '#f66' : '#aaa';
                    stageHtml += `<div style="display:flex; justify-content:space-between; padding:2px 0; color:#aaa;">`;
                    stageHtml += `<span>${buildName} — ${zoneLabel(stage.name)}${cacheLabel}</span>`;
                    stageHtml += `<span style="color:${goldColor};">${formatKMB(Math.round(stage.goldPerHr))}/hr gold</span>&nbsp;<span>${formatWithSeparator(Math.round(totalXpPerHr))}/hr xp${costLabel}</span>`;
                    stageHtml += `</div>`;
                }
            }
            stageHtml += `</div>`;
            warningHtml += stageHtml;
        }

        let html = `<div style="margin-bottom:12px; padding:10px; background:${ACCENT_BG}; border:1px solid ${ACCENT_BORDER}; border-radius:6px;">`;
        html += `<div style="color:${ACCENT}; font-weight:700; font-size:13px; margin-bottom:6px;">${recommended.label}</div>`;
        html += `<div style="font-size:12px; color:#ccc; line-height:1.6;">`;
        if (recommended.preBrewHours > 0) {
            html += `Brew for ${formatWithSeparator(Math.round(recommended.preBrewHours))}h, then fight for the rest.<br>`;
        }
        html += `Total: ${formatWithSeparator(Math.round(recommended.totalHours))}h &nbsp;|&nbsp; `;
        html += `${netWorthLabel(recommended, 'Final gold', 'Final net worth')} &nbsp;|&nbsp; `;
        html += `Total combat XP gained${relevantSkillsActive ? ' (relevant skills only)' : ''}: ${formatKMB(Math.round(recommended.totalXp))}`;
        html += `</div>`;

        const skillEntries = Object.entries(recommended.finalSkillXp || {}).filter(([, xp]) => xp > 0);
        if (skillEntries.length > 0) {
            html += `<div style="margin-top:8px; display:flex; flex-wrap:wrap; gap:10px; font-size:11px; color:#aaa;">`;
            for (const [skill, xp] of skillEntries) {
                const startingLevel = getLevelForXp(startingSkillXp[skill] || 0);
                const endingLevel = getLevelForXp(xp);
                const delta = endingLevel > startingLevel ? ` (was Lv${startingLevel})` : '';
                html += `<span>${skillLabel(skill)}: Lv${endingLevel}${delta}</span>`;
            }
            html += `</div>`;
        }

        if (recommended.timeline?.length) {
            html += `<div style="margin-top:8px; font-size:11px; color:#888;">`;
            html += recommended.timeline
                // Skip anything that would display as a "0h" phase (e.g. 5,219h–5,219h after rounding)
                .filter((leg) => Math.round(leg.endHour) > Math.round(leg.startHour))
                .map((leg) => {
                    const timeRange = `(${formatWithSeparator(Math.round(leg.startHour))}h–${formatWithSeparator(Math.round(leg.endHour))}h)`;
                    if (leg.stage === BREWING_STAGE_LABEL) {
                        return `${BREWING_STAGE_LABEL} ${timeRange}: ${leg.reason}`;
                    }
                    const buildName = stageByName.get(leg.stage)?.buildName ?? leg.stage;
                    return `${buildName} @ ${zoneLabel(leg.stage)} ${timeRange}: ${leg.reason}`;
                })
                .join('<br>');
            html += `</div>`;
        }
        html += `</div>`;

        html += `<div style="color:#888; font-weight:700; font-size:11px; margin-bottom:6px;">All strategies considered</div>`;
        html += `<div style="display:flex; flex-direction:column; gap:4px;">`;
        const sorted = [...result.candidates].sort((a, b) => b.score - a.score);
        for (const candidate of sorted) {
            const isRecommended = candidate === recommended;
            const rowStyle = isRecommended
                ? `border:1px solid ${ACCENT_BORDER}; background:${ACCENT_BG};`
                : 'border:1px solid #2a2a2a; background:rgba(255,255,255,0.02);';
            html += `<div style="padding:6px 8px; border-radius:4px; font-size:11px; ${rowStyle}">`;
            html += `<div style="color:${isRecommended ? ACCENT : '#ccc'}; font-weight:600;">${candidate.label}</div>`;
            html += `<div style="color:#888; margin-top:2px;">`;
            html += `Total ${formatWithSeparator(Math.round(candidate.totalHours))}h &nbsp;|&nbsp; `;
            html += `${netWorthLabel(candidate, 'Gold', 'Net worth')} &nbsp;|&nbsp; `;
            html += `XP ${formatKMB(Math.round(candidate.totalXp))}`;
            html += `</div></div>`;
        }
        html += `</div>`;

        container.innerHTML = warningHtml + html;
    }

    /**
     * Run the Level Goal analysis when Simulate is clicked: sim the configured zone/loadout
     * once, then extrapolate hours/kills needed to reach each entered target level from the
     * sim's measured XP/hr per skill.
     * @private
     */
    async _onLevelTargetRun() {
        if (this._levelTargetRunning) return;

        const zoneHrid = this.panel?.querySelector('#mwi-csim-zone')?.value;
        const difficultyTier = parseInt(this.panel?.querySelector('#mwi-csim-tier')?.value) || 0;
        const hours = Math.min(
            10000,
            Math.max(
                1,
                parseInt(this.panel?.querySelector('#mwi-csim-hours')?.value) ||
                    config.getSettingValue('combatSim_defaultHours', 100)
            )
        );

        if (!zoneHrid) {
            this._setStatus('Select a zone in Configure tab first.');
            return;
        }

        const targets = {};
        for (const { key } of COMBAT_SKILLS) {
            const input = this.panel?.querySelector(`#mwi-csim-lt-target-${key}`);
            const val = parseInt(input?.value);
            if (val > 0) targets[key] = Math.min(200, val);
        }

        if (Object.keys(targets).length === 0) {
            this._setStatus('Enter a target level for at least one skill.');
            return;
        }

        const { playerDTOs, baseIndex } = await this._getConfiguredPlayerDTOs();
        if (!playerDTOs.length) {
            this._setStatus('No character data available. Configure a simulation first.');
            return;
        }

        const communityBuffs = getCommunityBuffs();

        this._levelTargetRunning = true;
        this._levelTargetAborted = false;
        const runBtn = this.panel.querySelector('#mwi-csim-lt-run');
        const stopBtn = this.panel.querySelector('#mwi-csim-lt-stop');
        const progressEl = this.panel.querySelector('#mwi-csim-lt-progress');
        const progressFill = this.panel.querySelector('#mwi-csim-lt-progress-fill');
        const progressText = this.panel.querySelector('#mwi-csim-lt-progress-text');
        const resultsEl = this.panel.querySelector('#mwi-csim-lt-results');

        runBtn.style.display = 'none';
        stopBtn.style.display = 'inline-block';
        progressEl.style.display = 'block';
        resultsEl.innerHTML = '';

        try {
            const analysis = await runLevelTargetAnalysis(
                { playerDTOs, playerIndex: baseIndex, zoneHrid, difficultyTier, hours, communityBuffs, targets },
                (percent) => {
                    if (this._levelTargetAborted) return;
                    if (progressFill) progressFill.style.width = percent + '%';
                    if (progressText) progressText.textContent = percent + '%';
                }
            );

            if (this._levelTargetAborted) {
                this._setStatus('Cancelled.');
                return;
            }

            this._displayLevelTargetResults(analysis);
            this._setStatus(
                `Simulated ${analysis.simHours.toFixed(1)}h — ${analysis.encountersPerHour.toFixed(1)} kills/hr, ${analysis.deathsPerHour.toFixed(2)} deaths/hr.`
            );
        } catch (error) {
            if (!this._levelTargetAborted) {
                console.error('[CombatSimUI] Level target analysis failed:', error);
                this._setStatus(`Error: ${error.message}`);
            }
        } finally {
            this._levelTargetRunning = false;
            runBtn.style.display = '';
            stopBtn.style.display = 'none';
            progressEl.style.display = 'none';
        }
    }

    /**
     * Render Level Goal results as a table of hours/kills needed per targeted skill.
     * @param {Object} analysis - Return value of runLevelTargetAnalysis
     * @private
     */
    _displayLevelTargetResults(analysis) {
        const resultsEl = this.panel?.querySelector('#mwi-csim-lt-results');
        if (!resultsEl) return;

        const { skillResults } = analysis;
        if (!skillResults.length) {
            resultsEl.innerHTML = `<div style="color:#555; font-size:12px; text-align:center; padding:20px 0;">No target levels entered.</div>`;
            return;
        }

        const skillLabel = (key) => COMBAT_SKILLS.find((s) => s.key === key)?.label || key;

        const rows = skillResults
            .map((r) => {
                const label = skillLabel(r.skillKey);
                if (r.status === 'already-met') {
                    return `<tr>
                        <td style="padding:4px 8px;">${label}</td>
                        <td style="padding:4px 8px; text-align:center;">${r.currentLevel}</td>
                        <td style="padding:4px 8px; text-align:center;">${r.targetLevel}</td>
                        <td colspan="3" style="padding:4px 8px; color:#4caf50; text-align:center;">Already at or above target</td>
                    </tr>`;
                }
                if (r.status === 'invalid') {
                    return `<tr>
                        <td style="padding:4px 8px;">${label}</td>
                        <td style="padding:4px 8px; text-align:center;">${r.currentLevel}</td>
                        <td style="padding:4px 8px; text-align:center;">${r.targetLevel}</td>
                        <td colspan="3" style="padding:4px 8px; color:#f44336; text-align:center;">Invalid setup — no XP gained in this skill from this loadout/zone</td>
                    </tr>`;
                }
                return `<tr>
                    <td style="padding:4px 8px;">${label}</td>
                    <td style="padding:4px 8px; text-align:center;">${r.currentLevel}</td>
                    <td style="padding:4px 8px; text-align:center;">${r.targetLevel}</td>
                    <td style="padding:4px 8px; text-align:right;">${formatWithSeparator(Math.round(r.xpNeeded))}</td>
                    <td style="padding:4px 8px; text-align:right;">${r.hoursNeeded.toFixed(1)}h</td>
                    <td style="padding:4px 8px; text-align:right;">${r.killsNeeded != null ? formatWithSeparator(Math.ceil(r.killsNeeded)) : '—'}</td>
                </tr>`;
            })
            .join('');

        resultsEl.innerHTML = `
            <table style="width:100%; border-collapse:collapse; font-size:12px;">
                <thead>
                    <tr style="color:#888; border-bottom:1px solid #333;">
                        <th style="padding:4px 8px; text-align:left;">Skill</th>
                        <th style="padding:4px 8px;">Current</th>
                        <th style="padding:4px 8px;">Target</th>
                        <th style="padding:4px 8px; text-align:right;">XP Needed</th>
                        <th style="padding:4px 8px; text-align:right;">Est. Hours</th>
                        <th style="padding:4px 8px; text-align:right;">Est. Kills</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        `;
    }

    /**
     * Set default ability target level input to increment mode with value 5.
     * @private
     */
    _setDefaultAbilityTargetLevel() {
        const typeSelect = this.panel.querySelector('#mwi-csim-upgrade-level-type');
        const input = this.panel.querySelector('#mwi-csim-upgrade-target-level');
        if (!input) return;
        if (typeSelect) typeSelect.value = 'increment';
        input.value = '5';
        input.placeholder = '+5';
        input.title = 'Number of levels to add to each ability';
    }

    /**
     * Run upgrade analysis when Analyze button is clicked.
     * @private
     */
    async _onUpgradeAnalyze() {
        const zoneHrid = this.panel.querySelector('#mwi-csim-zone')?.value;
        const difficultyTier = parseInt(this.panel.querySelector('#mwi-csim-tier')?.value) || 0;
        const hours = Math.min(
            1000,
            Math.max(
                1,
                parseInt(this.panel.querySelector('#mwi-csim-upgrade-hours')?.value) ||
                    config.getSettingValue('combatSim_upgradeAdvisorHours', 2)
            )
        );
        const playerIndex = parseInt(this.panel.querySelector('#mwi-csim-upgrade-player')?.value) || 0;
        const upgradeMode = this.panel.querySelector('#mwi-csim-upgrade-mode')?.value || 'equipment';
        const abilityLevelType = this.panel.querySelector('#mwi-csim-upgrade-level-type')?.value || 'increment';
        const targetLevelInput = this.panel.querySelector('#mwi-csim-upgrade-target-level')?.value;
        // Budget mode takes millions with decimals; increment/target are integer levels
        // (floor any decimal the user typed, e.g. via scroll-wheel on the number input).
        const abilityTargetLevel =
            abilityLevelType === 'budget' ? 0 : Math.min(200, Math.floor(parseFloat(targetLevelInput)) || 0);
        const abilityLevelBudget =
            abilityLevelType === 'budget' && targetLevelInput && parseFloat(targetLevelInput) > 0
                ? parseFloat(targetLevelInput) * 1_000_000
                : null;
        const swapBudgetInput = this.panel.querySelector('#mwi-csim-upgrade-swap-budget')?.value;
        const abilitySwapBudget =
            swapBudgetInput && parseFloat(swapBudgetInput) > 0 ? parseFloat(swapBudgetInput) * 1_000_000 : null;
        const equipmentBudget =
            swapBudgetInput && parseFloat(swapBudgetInput) > 0 ? parseFloat(swapBudgetInput) * 1_000_000 : 1_000_000;
        const levelBoostInput = this.panel.querySelector('#mwi-csim-upgrade-level-boost')?.value;
        const equipmentLevelBoost = Math.max(0, Math.floor(parseFloat(levelBoostInput)) || 0);
        const abilityReorderEnabled =
            upgradeMode === 'ability_swap' && (this.panel.querySelector('#mwi-csim-upgrade-reorder')?.checked || false);
        const abilityOptimizePoolSize = parseInt(this.panel.querySelector('#mwi-csim-upgrade-depth')?.value) || 15;

        if (!zoneHrid) {
            this._setStatus('Select a zone in Configure tab first.');
            return;
        }

        const gameData = buildGameDataPayload();
        if (!gameData) {
            this._setStatus('No game data available.');
            return;
        }
        await this._ensureResultSquareAssets(gameData);

        // Get player DTOs (edited or live)
        let playerDTOs;
        const editedDTOs = this._editor?.getEditedDTOs();
        if (editedDTOs) {
            playerDTOs = Object.values(editedDTOs);
        } else {
            const result = await buildAllPlayerDTOs();
            playerDTOs = result.players;
        }

        if (!playerDTOs?.length || !playerDTOs[playerIndex]) {
            this._setStatus('No player data available. Configure a simulation first.');
            return;
        }

        // Show progress, hide results
        const progressEl = this.panel.querySelector('#mwi-csim-upgrade-progress');
        const resultsEl = this.panel.querySelector('#mwi-csim-upgrade-results');
        const runBtn = this.panel.querySelector('#mwi-csim-upgrade-run');
        const stopBtn = this.panel.querySelector('#mwi-csim-upgrade-stop');
        progressEl.style.display = 'block';
        resultsEl.innerHTML = '';
        runBtn.style.display = 'none';
        stopBtn.style.display = 'inline-block';
        this._upgradeAborted = false;

        const communityBuffs = getCommunityBuffs();

        try {
            const skipBackSlot = this.panel.querySelector('#mwi-csim-upgrade-skip-back')?.checked || false;
            const results = await runUpgradeAnalysis(
                {
                    playerDTOs,
                    playerIndex,
                    zoneHrid,
                    difficultyTier,
                    hours,
                    communityBuffs,
                    upgradeMode,
                    abilityLevelType,
                    abilityTargetLevel,
                    abilityLevelBudget,
                    abilitySwapBudget,
                    equipmentBudget,
                    equipmentLevelBoost,
                    skipBackSlot,
                    abilityReorderEnabled,
                    abilityOptimizePoolSize,
                },
                (() => {
                    const fill = this.panel.querySelector('#mwi-csim-upgrade-progress-fill');
                    const text = this.panel.querySelector('#mwi-csim-upgrade-progress-text');
                    return ({ current, total, description }) => {
                        if (this._upgradeAborted) return;
                        const pct = Math.round((current / total) * 100);
                        if (fill) fill.style.width = pct + '%';
                        if (text) text.textContent = `${current} / ${total}`;
                        this._setStatus(description);
                    };
                })(),
                { abortSignal: () => this._upgradeAborted }
            );

            if (this._upgradeAborted) {
                this._setStatus('Analysis cancelled.');
            } else {
                this._renderUpgradeResults(results);
                this._setStatus(`Analysis complete. ${results.results.length} upgrades evaluated.`);
            }
        } catch (error) {
            console.error('[CombatSimUI] Upgrade analysis failed:', error);
            this._setStatus('Analysis failed: ' + error.message);
        } finally {
            progressEl.style.display = 'none';
            runBtn.style.display = 'inline-block';
            stopBtn.style.display = 'none';
        }
    }

    /**
     * Render upgrade analysis results as a flat, sortable table.
     * @param {Object} results - { baseline, results: [{candidate, cost, metrics, deltas, goldPer}] }
     * @private
     */
    _renderUpgradeResults(results) {
        const container = this.panel.querySelector('#mwi-csim-upgrade-results');
        if (!container) return;

        if (!results.results.length) {
            container.innerHTML =
                '<div style="color:#888; text-align:center; padding:20px;">No upgrade candidates found. Ensure equipment is configured.</div>';
            return;
        }

        this._upgradeResults = results;
        this._displayUpgradeResults();
    }

    /**
     * @private
     */
    _displayUpgradeResults() {
        const results = this._upgradeResults;
        const container = this.panel.querySelector('#mwi-csim-upgrade-results');
        if (!container || !results) return;

        const baseline = results.baseline;

        const cols = [
            { key: 'description', label: 'Upgrade' },
            { key: 'cost', label: 'Cost' },
            { key: 'goldDps', label: 'Gold/0.1% DPS' },
            { key: 'goldXp', label: 'Gold/0.1% EXP' },
            { key: 'goldProfit', label: 'Gold/0.1% Profit' },
            { key: 'dps', label: 'DPS' },
            { key: 'dpsDeltaPct', label: 'DPS Δ%' },
            { key: 'xpPerHour', label: 'XP/hr' },
            { key: 'xpDeltaPct', label: 'XP/hr Δ%' },
            { key: 'profitPerHour', label: 'Profit/hr' },
            { key: 'profitDeltaPct', label: 'Profit/hr Δ%' },
            { key: 'encountersPerHour', label: 'EPH' },
            { key: 'deathsPerHour', label: 'DPH' },
        ];

        let rows = results.results.map((r) => {
            const candidate = r.candidate || {};
            const isAbility = (candidate.type || '').startsWith('ability');
            const addedSlots = candidate.addedSlots && Object.values(candidate.addedSlots);
            let squareHtml;
            if (candidate.reorderAbilities?.length) {
                squareHtml = candidate.reorderAbilities
                    .map((a) => this._buildResultSquareHtml(a.hrid, a.level || 0, true))
                    .join('');
            } else if (addedSlots?.length) {
                squareHtml = addedSlots
                    .map((slot) => this._buildResultSquareHtml(slot.hrid, slot.enhancementLevel || 0, false))
                    .join('');
            } else {
                squareHtml = this._buildResultSquareHtml(candidate.upgradeHrid, candidate.upgradeLevel || 0, isAbility);
            }
            return {
                description: r.candidate.description,
                squareHtml,
                cost: r.cost,
                goldDps: r.goldPer.dps,
                goldXp: r.goldPer.xp,
                goldProfit: r.goldPer.profit,
                dps: r.metrics.dps,
                dpsDeltaPct: r.deltas.dps,
                xpPerHour: r.metrics.xpPerHour,
                xpDeltaPct: r.deltas.xp,
                profitPerHour: r.metrics.profitPerHour,
                profitDeltaPct: r.deltas.profit,
                encountersPerHour: r.metrics.encountersPerHour,
                deathsPerHour: r.metrics.deathsPerHour,
            };
        });

        // Sort (default to best gold/0.1% DPS first when the user hasn't picked a column, so the
        // top-100 cap below keeps the most relevant rows instead of an arbitrary generation-order
        // slice).
        const sortCol = this._upgradeSortCol || 'goldDps';
        const sortAsc = this._upgradeSortCol ? this._upgradeSortAsc : true;
        rows.sort((a, b) => {
            const va = a[sortCol] ?? 0;
            const vb = b[sortCol] ?? 0;
            if (typeof va === 'string') return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
            if (va === Infinity && vb === Infinity) return 0;
            if (va === Infinity) return sortAsc ? 1 : -1;
            if (vb === Infinity) return sortAsc ? -1 : 1;
            return sortAsc ? va - vb : vb - va;
        });

        // Cap displayed rows — ability-optimize sweeps in particular can produce thousands of
        // candidates, and rendering an item/ability square per row for all of them badly lags
        // the results table. Only the top 50 (by the current sort) are shown.
        const MAX_UPGRADE_ROWS = 50;
        const truncated = rows.length > MAX_UPGRADE_ROWS;
        rows = rows.slice(0, MAX_UPGRADE_ROWS);

        // Best (lowest non-Infinity) value per gold/0.1% column, for highlighting
        const bestVals = {};
        for (const key of ['goldDps', 'goldXp', 'goldProfit']) {
            let best = Infinity;
            for (const row of rows) {
                if (row[key] < best) best = row[key];
            }
            bestVals[key] = best;
        }

        const thStyle =
            'padding:4px 6px; text-align:left; cursor:pointer; white-space:nowrap; border-bottom:1px solid #333; color:#888; font-weight:600; user-select:none;';
        const tdStyle = 'padding:4px 6px; border-bottom:1px solid #1a1a2e; white-space:nowrap;';
        const bestColor = '#4caf50';

        const headerCells = cols
            .map((col) => {
                const arrow = this._upgradeSortCol === col.key ? (this._upgradeSortAsc ? ' ▲' : ' ▼') : '';
                return `<th data-col="${col.key}" style="${thStyle}">${col.label}${arrow}</th>`;
            })
            .join('');

        const fmtGoldPer = (val) => (val === Infinity ? '—' : formatKMB(val));
        const fmtPct = (val) => (val >= 0 ? '+' : '') + val.toFixed(2) + '%';
        const deltaColor = (val) => (val > 0.05 ? '#4caf50' : val < -0.05 ? '#f44336' : '#888');

        const bodyRows = rows
            .map((row) => {
                const rowColor = row.dpsDeltaPct > 0 || row.profitDeltaPct > 0 ? '#e0e0e0' : '#888';
                const cells = cols
                    .map((col) => {
                        let display;
                        let style = tdStyle;
                        switch (col.key) {
                            case 'description':
                                display = `${row.squareHtml || ''}${row.description}`;
                                break;
                            case 'cost':
                                display = formatKMB(row.cost);
                                style += ' text-align:right; font-variant-numeric:tabular-nums;';
                                break;
                            case 'goldDps':
                            case 'goldXp':
                            case 'goldProfit':
                                display = fmtGoldPer(row[col.key]);
                                style += ' text-align:right; font-variant-numeric:tabular-nums;';
                                if (row[col.key] === bestVals[col.key] && bestVals[col.key] !== Infinity) {
                                    style += ` color:${bestColor}; font-weight:700;`;
                                }
                                break;
                            case 'dpsDeltaPct':
                            case 'xpDeltaPct':
                            case 'profitDeltaPct':
                                display = fmtPct(row[col.key]);
                                style += ` text-align:right; font-variant-numeric:tabular-nums; color:${deltaColor(row[col.key])};`;
                                break;
                            case 'encountersPerHour':
                            case 'deathsPerHour':
                                display = row[col.key].toFixed(1);
                                style += ' text-align:right; font-variant-numeric:tabular-nums;';
                                break;
                            default:
                                display = formatKMB(row[col.key]);
                                style += ' text-align:right; font-variant-numeric:tabular-nums;';
                        }
                        return `<td style="${style}">${display}</td>`;
                    })
                    .join('');
                return `<tr style="color:${rowColor};">${cells}</tr>`;
            })
            .join('');

        container.innerHTML = `
            <div style="overflow-x:auto;">
                <table style="width:100%; border-collapse:collapse; font-size:11px; min-width:900px;">
                    <thead><tr>${headerCells}</tr></thead>
                    <tbody>${bodyRows}</tbody>
                </table>
            </div>
            <div style="margin-top:6px; color:#666; font-size:10px;">
                Baseline: DPS ${formatKMB(baseline.dps)} | EXP ${formatKMB(baseline.xpPerHour)} | Profit ${formatKMB(baseline.profitPerHour)} | EPH ${baseline.encountersPerHour.toFixed(1)} | DPH ${baseline.deathsPerHour.toFixed(1)}
                ${truncated ? `<br>Showing top ${MAX_UPGRADE_ROWS} of ${results.results.length} candidates.` : ''}
            </div>
        `;

        container.querySelectorAll('th[data-col]').forEach((th) => {
            th.addEventListener('click', () => {
                const col = th.dataset.col;
                if (this._upgradeSortCol === col) {
                    this._upgradeSortAsc = !this._upgradeSortAsc;
                } else {
                    this._upgradeSortCol = col;
                    this._upgradeSortAsc = col === 'description';
                }
                this._displayUpgradeResults();
            });
        });
    }
}

const combatSimUI = new CombatSimUI();
export default combatSimUI;
