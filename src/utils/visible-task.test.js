import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createVisibleTask } from './visible-task.js';

describe('createVisibleTask', () => {
    let page;
    const setHidden = (hidden) => {
        page.hidden = hidden;
        page.dispatchEvent(new Event('visibilitychange'));
        vi.runAllTimers();
    };

    beforeEach(() => {
        vi.useFakeTimers();
        page = new EventTarget();
        page.hidden = false;
        vi.stubGlobal('document', page);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('runs immediately while the tab is visible', () => {
        const work = vi.fn();
        createVisibleTask(work).run();
        expect(work).toHaveBeenCalledTimes(1);
    });

    it('runs once after the tab is shown again, however often it was requested', () => {
        const work = vi.fn();
        const task = createVisibleTask(work);
        setHidden(true);
        task.run();
        task.run();
        expect(work).not.toHaveBeenCalled();
        expect(task.isPending()).toBe(true);

        setHidden(false);
        expect(work).toHaveBeenCalledTimes(1);
        expect(task.isPending()).toBe(false);

        setHidden(true);
        setHidden(false);
        expect(work).toHaveBeenCalledTimes(1);
    });

    it('drops held back work when cancelled', () => {
        const work = vi.fn();
        const task = createVisibleTask(work);
        setHidden(true);
        task.run();
        task.cancel();
        setHidden(false);
        expect(work).not.toHaveBeenCalled();
    });
});
