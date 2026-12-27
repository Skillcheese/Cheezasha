/**
 * DOM Write Helpers
 * Skip attribute/style writes that would not change anything. Even an identical write
 * can invalidate styles and wake up mutation observers, for every inventory tile.
 */

/**
 * Set a data attribute only if its value changes
 * @param {HTMLElement} elem - Element to update
 * @param {string} key - Dataset key
 * @param {string|number} value - New value
 */
export function setDatasetValue(elem, key, value) {
    const text = String(value);
    if (elem.dataset[key] !== text) {
        elem.dataset[key] = text;
    }
}

/**
 * Set the CSS order only if it changes
 * @param {HTMLElement} elem - Element to update
 * @param {string|number} order - New order ('' clears it)
 */
export function setStyleOrder(elem, order) {
    const text = String(order);
    if (elem.style.order !== text) {
        elem.style.order = text;
    }
}
