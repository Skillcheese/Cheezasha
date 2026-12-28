/**
 * Shared Instance
 * Production builds bundle a copy of a module into every library that imports it, so a module that
 * keeps state would keep it once per library: one copy gets initialized or updated, and the others
 * silently stay empty. Creating that state through this helper makes all copies use the same one.
 */

const ROOT_KEY = '__cheezashaShared';

/**
 * Get the instance shared by all libraries, creating it on first use.
 * @template T
 * @param {string} name - Unique name of the instance
 * @param {() => T} create - Creates the instance
 * @returns {T}
 */
export function sharedInstance(name, create) {
    const instances = (globalThis[ROOT_KEY] ??= {});
    return (instances[name] ??= create());
}
