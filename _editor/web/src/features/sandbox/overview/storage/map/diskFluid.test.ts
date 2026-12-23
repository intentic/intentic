import { fluidBand, fluidBubbles, type FluidRoom, fluidShape } from "./diskFluid";

// The liquid a tile holds stands as high as the share of it that can go, and its drift has no seam.

const room = (over: Partial<FluidRoom> = {}): FluidRoom => ({ width: 200, height: 160, share: 0.25, rem: 16, phase: 0.3, words: 96, ...over });

// The points the line passes through: where it starts, and where each curve of it ends.
const points = (path: string): readonly (readonly [number, number])[] => {
    const start = /^M(\S+) (\S+?)C/.exec(path);
    const ends = [...path.matchAll(/C\S+ \S+ \S+ \S+ (\S+) ([\d.-]+)/g)];
    return [[Number(start?.[1]), Number(start?.[2])], ...ends.map((end) => [Number(end[1]), Number(end[2])] as const)];
};
const mean = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0) / values.length;

describe(`fluidShape`, () => {
    it(`stands as high as the share, its near and far edges swinging about that level`, () => {
        const { level, outline, surface } = fluidShape(room());
        expect(level).toBe(120);
        // One whole period: the swell's rises and falls cancel.
        const near = mean(points(surface).slice(0, 8).map(([, y]) => y));
        const far = mean(points(outline.slice(outline.indexOf(`Z`) + 1)).slice(0, 8).map(([, y]) => y));
        expect(near).toBeGreaterThan(level);
        expect(far).toBeLessThan(level);
        expect((near + far) / 2).toBeCloseTo(level, 0);
    });

    it(`repeats after a period, and is drawn a period past the tile, so sliding it by one shows no seam`, () => {
        const { period, surface } = fluidShape(room());
        const drawn = points(surface);
        expect(drawn.at(-1)?.[0]).toBeGreaterThanOrEqual(200 + period - 0.1);
        expect(drawn.slice(8).map(([, y]) => y)).toEqual(drawn.slice(0, -8).map(([, y]) => y));
    });

    it(`stays inside the tile, full to the brim and nearly empty`, () => {
        for (const share of [1, 0.001]) {
            const { level, outline } = fluidShape(room({ share }));
            const heights = [...outline.matchAll(/C\S+ \S+ \S+ \S+ \S+ ([\d.-]+)/g)].map((end) => Number(end[1]));
            expect(level).toBeGreaterThan(0);
            expect(Math.max(...heights)).toBeLessThanOrEqual(160);
            expect(Math.min(...heights)).toBeGreaterThan(-4);
        }
    });

    it(`never draws less than can be seen`, () => {
        expect(160 - fluidShape(room({ share: 0.001 })).level).toBeCloseTo(4.8);
    });
});

describe(`fluidBand`, () => {
    it(`holds every height the surface passes over`, () => {
        for (const share of [0.02, 0.25, 0.9, 1]) {
            const { from, to } = fluidBand(room({ share }));
            const heights = [...fluidShape(room({ share })).outline.matchAll(/C\S+ \S+ \S+ \S+ \S+ ([\d.-]+)/g)].map((end) => Number(end[1]));
            expect(Math.min(...heights)).toBeGreaterThanOrEqual(from - 0.1);
            expect(Math.max(...heights)).toBeLessThanOrEqual(to + 0.1);
        }
    });
});

describe(`fluidBubbles`, () => {
    it(`keeps every bubble between the words and the tile's edge`, () => {
        const bubbles = fluidBubbles(room({ share: 0.6 }));
        expect(bubbles.length).toBeGreaterThan(1);
        for (const { left, size, rise, into } of bubbles) {
            expect(left).toBeGreaterThan(96);
            expect(left + size).toBeLessThan(200);
            expect(into).toBeLessThan(rise);
        }
    });

    it(`has none in a shallow liquid, nor where the words leave no room`, () => {
        expect(fluidBubbles(room({ share: 0.1 }))).toEqual([]);
        expect(fluidBubbles(room({ share: 1, words: 190 }))).toEqual([]);
    });
});
