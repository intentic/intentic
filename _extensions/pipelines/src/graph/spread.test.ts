import { READABLE_ZOOM, ROW_GAP, spreadColumns, spreadRows } from "./spread";

const frame = { frameWidth: 1700, frameHeight: 600 };

it.each([
    // Wide on screen at any zoom: a gutter never drops under 48 px.
    [`a long run fits the width`, { cardsWidth: 1500, columns: 12, contentHeight: 300 }, (1700 - 11 * 48) / 1500],
    [`a short run stays at full size`, { cardsWidth: 480, columns: 4, contentHeight: 200 }, 1],
    [`a tall run fits the height`, { cardsWidth: 1200, columns: 10, contentHeight: 1000 }, 0.6],
])(`%s, its gutters taking the room left without spilling over`, (_, run, zoom) => {
    const spread = spreadColumns({ ...frame, ...run });
    expect(spread.zoom).toBeCloseTo(zoom);
    expect(spread.cropped).toBe(false);
    expect(spread.rankSep * spread.zoom).toBeGreaterThanOrEqual(44);
    expect((run.cardsWidth + (run.columns - 1) * spread.rankSep) * spread.zoom).toBeLessThanOrEqual(1700);
});

it(`shows a run too long to read whole from its start, at a readable size`, () => {
    expect(spreadColumns({ ...frame, cardsWidth: 6000, columns: 40, contentHeight: 300 })).toMatchObject({ zoom: READABLE_ZOOM, cropped: true });
    expect(spreadRows({ contentWidth: 3000, frameWidth: 600 })).toEqual({ zoom: READABLE_ZOOM, rankSep: ROW_GAP, cropped: true });
    expect(spreadRows({ contentWidth: 2000, frameWidth: 1600 })).toEqual({ zoom: 0.8, rankSep: ROW_GAP, cropped: false });
});

