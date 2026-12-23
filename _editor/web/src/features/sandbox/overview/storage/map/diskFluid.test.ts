import { fluidBand, fluidPath, type FluidRoom } from "./diskFluid";

// The fill of a tile stands as high as the share of it that can go, and its wave never leaves the tile.

const room = (over: Partial<FluidRoom> = {}): FluidRoom => ({ width: 288, height: 160, share: 0.25, rem: 16, phase: 0.3, ...over });

// The heights the edge passes through at the joints of its curves.
const heights = (path: string): readonly number[] => [...path.matchAll(/C\S+ \S+ \S+ \S+ \S+ ([\d.-]+)/g)].map((end) => Number(end[1]));

describe(`fluidPath`, () => {
    it(`stands as high as the share, its wave swinging about that level`, () => {
        // Two whole waves across, so their rises and falls cancel.
        const edge = heights(fluidPath(room()));
        expect(edge).toHaveLength(16);
        expect(edge.reduce((total, y) => total + y, 0) / edge.length).toBeCloseTo(120, 1);
        expect(new Set(edge).size).toBeGreaterThan(4);
    });

    it(`stays inside the tile and inside its band, from nearly empty to full`, () => {
        for (const share of [0.001, 0.02, 0.5, 1]) {
            const edge = heights(fluidPath(room({ share })));
            const { from, to } = fluidBand(room({ share }));
            expect(from).toBeGreaterThanOrEqual(0);
            expect(to).toBeLessThan(160);
            expect(Math.min(...edge)).toBeGreaterThanOrEqual(from - 0.1);
            expect(Math.max(...edge)).toBeLessThanOrEqual(to + 0.1);
        }
    });

    it(`starts each tile at its own place along the wave`, () => {
        expect(fluidPath(room({ phase: 0 }))).not.toBe(fluidPath(room({ phase: 0.5 })));
    });
});
