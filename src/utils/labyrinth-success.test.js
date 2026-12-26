import { describe, expect, test } from 'vitest';
import { calculateLabyrinthSuccessChance } from './labyrinth-success.js';

describe('calculateLabyrinthSuccessChance', () => {
    test('is 70% at equal level with no bonuses', () => {
        expect(calculateLabyrinthSuccessChance(100, 100, 0)).toBeCloseTo(0.7);
    });

    test('adds challenge success inside the multiplier', () => {
        expect(calculateLabyrinthSuccessChance(100, 100, 0.14)).toBeCloseTo(0.798);
    });

    test('gives +0.5% per level above and -1% per level below', () => {
        expect(calculateLabyrinthSuccessChance(120, 100, 0)).toBeCloseTo(0.77);
        expect(calculateLabyrinthSuccessChance(80, 100, 0)).toBeCloseTo(0.56);
    });

    test('never drops below 5% or exceeds 100%', () => {
        expect(calculateLabyrinthSuccessChance(1, 300, 0)).toBe(0.05);
        expect(calculateLabyrinthSuccessChance(300, 1, 0.5)).toBe(1);
    });
});
