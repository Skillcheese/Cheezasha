import { describe, test, expect, vi, beforeAll, afterAll } from 'vitest';
import * as mathjs from 'mathjs';

import { calculateEnhancement } from './enhancement-calculator.js';

const PARAMS = {
    enhancingLevel: 100,
    toolBonus: 5,
    speedBonus: 10,
    itemLevel: 80,
    targetLevel: 8,
    protectFrom: 4,
    blessedTea: true,
    guzzlingBonus: 1.1,
};

describe('calculateEnhancement cache', () => {
    const inv = vi.fn(mathjs.inv);

    beforeAll(() => {
        vi.stubGlobal('math', { ...mathjs, inv });
    });

    afterAll(() => {
        vi.unstubAllGlobals();
    });

    test('reuses the result for equal inputs, and callers cannot change it', () => {
        const first = calculateEnhancement(PARAMS);
        const expected = structuredClone(first);
        first.attempts = -1;
        first.visitCounts[0] = -1;
        first.successRates[0].actualRate = -1;

        expect(calculateEnhancement({ ...PARAMS })).toEqual(expected);
        expect(inv).toHaveBeenCalledTimes(1);
    });

    test('distinguishes every input', () => {
        inv.mockClear();
        const changes = {
            enhancingLevel: 101,
            toolBonus: 6,
            speedBonus: 11,
            itemLevel: 81,
            targetLevel: 9,
            startLevel: 1,
            protectFrom: 5,
            blessedTea: false,
            guzzlingBonus: 1.2,
        };
        for (const [name, value] of Object.entries(changes)) {
            calculateEnhancement({ ...PARAMS, [name]: value });
        }
        expect(inv).toHaveBeenCalledTimes(Object.keys(changes).length);
    });

    test('still rejects invalid input', () => {
        expect(() => calculateEnhancement({ ...PARAMS, targetLevel: 21 })).toThrow();
    });
});
