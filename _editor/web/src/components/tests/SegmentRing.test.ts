import "@intentic/testing/dom";
import { SegmentRing } from "@intentic/ui";
import { mounting } from "../../testing/mounting";

/* The kit's segmented ring, from its consumer. What is asserted is the dash geometry, because it fails silently: a
   pattern whose total misses the circumference repeats onto the unlit rim as ghost ticks nobody can read as wrong. */

const SIZE = 28;
const STROKE = 1.5;
// The arc rides the middle of the stroke, so the radius is inset by half of it.
const CIRCUMFERENCE = 2 * Math.PI * ((SIZE - STROKE) / 2);

const mount = mounting();

const total = (pattern: readonly number[]): number => pattern.reduce((sum, part) => sum + part, 0);
const inked = (pattern: readonly number[]): number => total(pattern.filter((_, at) => at % 2 === 0));
const holes = (pattern: readonly number[]): number => total(pattern) - inked(pattern);

const ring = (segments: number, filled: number, extra: { active?: number; seal?: `closed` } = {}) => {
    const svg = mount(SegmentRing, { segments, filled, size: SIZE, stroke: STROKE, ...extra });
    // [dash, gap, dash, gap, …] as drawn; the odd entries are the holes.
    const dashes = (part: string): number[] =>
        (svg.querySelector(`[data-part="${part}"]`)?.getAttribute(`stroke-dasharray`)?.split(` `) ?? []).map(Number);
    return { track: dashes(`track`), arc: dashes(`lit`), hand: dashes(`active`) };
};

it.each([
    [5, 1, 1],
    [5, 2, 2],
    [5, 5, 5],
    [3, 9, 3],
])(`cuts the rim into %i slots and lights %i done as %i of them, closing the circle once`, (segments, filled, lit) => {
    const { track, arc } = ring(segments, filled);
    expect(total(track) * segments).toBeCloseTo(CIRCUMFERENCE, 6);
    expect(total(arc)).toBeCloseTo(CIRCUMFERENCE, 6);
    expect(inked(arc)).toBeCloseTo(inked(track) * lit, 6);
});

// A zero-length arc would still show as a dot under a round cap.
it(`draws no lit circle before the first item is done`, () => {
    expect(ring(5, 0).arc).toEqual([]);
});

// Thirty slots leave too little for a tick and a hole both: the proportion stays honest, only the counting is gone.
it(`closes the gaps rather than drawing ticks too small to count, or one notch with no neighbour`, () => {
    expect(holes(ring(12, 3).track)).toBeGreaterThan(0);
    expect(holes(ring(1, 1).track)).toBe(0);
    const { track, arc } = ring(30, 10);
    expect(holes(track)).toBe(0);
    expect(inked(arc)).toBeCloseTo(CIRCUMFERENCE / 3, 6);
});

it(`draws the items in hand right after the done ones, never more than are left`, () => {
    const { track, hand } = ring(5, 2, { active: 1 });
    expect(total(hand)).toBeCloseTo(CIRCUMFERENCE, 6);
    expect(inked(hand)).toBeCloseTo(inked(track), 6);
    expect(hand[1]).toBeCloseTo((CIRCUMFERENCE / 5) * 2, 6);
    const over = ring(3, 2, { active: 4 });
    expect(inked(over.hand)).toBeCloseTo(inked(over.track), 6);
});

// The seal is not a segment: the ticks stay one per item and share what its notch leaves of the rim.
it(`keeps one tick per item beside the seal, with a notch for its bead`, () => {
    const { track, arc } = ring(5, 5, { seal: `closed` });
    expect(track.filter((_, at) => at % 2 === 0)).toHaveLength(5);
    expect(total(track)).toBeCloseTo(CIRCUMFERENCE, 6);
    expect(total(arc)).toBeCloseTo(CIRCUMFERENCE, 6);
    expect(holes(ring(1, 1, { seal: `closed` }).track)).toBeGreaterThan(0);
});
