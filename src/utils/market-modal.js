/**
 * Market Modal Utility
 * Shared helpers for reading and filling the game's marketplace listing modals
 */

import { setReactInputValue } from './react-input.js';

const PRICE_ROW_SELECTOR = 'div[class*="MarketplacePanel_priceInputs"]';
const QUANTITY_ROW_SELECTOR = 'div[class*="MarketplacePanel_quantityInputs"]';
const RENDER_DELAY_MS = 80;

/**
 * Find a button by exact text within a container.
 * @param {HTMLElement|null} container
 * @param {string} text
 * @returns {HTMLButtonElement|null}
 */
function findButton(container, text) {
    if (!container) return null;
    return Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent.trim() === text) || null;
}

/**
 * Find a button in the price row (e.g. '-', '+', or 'Min' when the item has a tradable range).
 * @param {HTMLElement} modal
 * @param {string} text
 * @returns {HTMLButtonElement|null}
 */
export function findPriceButton(modal, text) {
    return findButton(modal.querySelector(PRICE_ROW_SELECTOR), text);
}

/**
 * Find a button in the quantity row (e.g. '1', 'Max', 'All').
 * @param {HTMLElement} modal
 * @param {string} text
 * @returns {HTMLButtonElement|null}
 */
export function findQuantityButton(modal, text) {
    return findButton(modal.querySelector(QUANTITY_ROW_SELECTOR), text);
}

/**
 * Read the quantity currently entered in the modal.
 * @param {HTMLElement} modal
 * @returns {number} Quantity, or 0 if it can't be read
 */
export function readQuantity(modal) {
    const value = modal.querySelector(`${QUANTITY_ROW_SELECTOR} input`)?.value || '';
    return parseInt(value.replace(/\D/g, ''), 10) || 0;
}

/**
 * Find the highest price at which a quantity sells completely into existing buy orders.
 * If the buy orders can't cover the quantity, returns the lowest one.
 * @param {Array<{price: number, quantity: number}>|null|undefined} bids - Buy orders, best price first
 * @param {number} quantity
 * @returns {number|null} Price, or null if there are no buy orders
 */
export function getInstantSellPrice(bids, quantity) {
    let covered = 0;
    let price = null;
    for (const bid of bids || []) {
        price = bid.price;
        covered += bid.quantity;
        if (covered >= quantity) break;
    }
    return price;
}

/**
 * Type an exact price into the modal. The price is plain text until clicked, which swaps in an
 * input that is committed with Enter.
 * @param {HTMLElement} modal
 * @param {number} price
 * @param {(ms: number) => Promise<void>} wait - Delay function, so callers can use their timer registry
 * @returns {Promise<boolean>} True if the modal now shows the price
 */
export async function setListingPrice(modal, price, wait) {
    const priceRow = modal.querySelector(PRICE_ROW_SELECTOR);
    if (!priceRow) return false;

    priceRow.querySelector('[class*="MarketplacePanel_priceDisplay"]')?.click();
    await wait(RENDER_DELAY_MS);

    const input = priceRow.querySelector('input');
    if (!input) return false;

    setReactInputValue(input, String(price), { focus: false });
    await wait(RENDER_DELAY_MS);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await wait(RENDER_DELAY_MS);

    const shown = priceRow.querySelector('[class*="MarketplacePanel_priceDisplay"]')?.textContent || '';
    return parseInt(shown.replace(/\D/g, ''), 10) === price;
}
