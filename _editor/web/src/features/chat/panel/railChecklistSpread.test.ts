import { spreadsChecklist, type SpreadReading } from "./railChecklistSpread";

// A 1000px rail with 240px to spare beside it, plan headroom 300px tall, the checklist's heading 50px.
const RAIL: Omit<SpreadReading, `rows`> = { chrome: 50, capacity: 300, rail: 1000, free: 300, extra: 240, spread: false };

it.each<[string, Pick<SpreadReading, `rows`> & Partial<SpreadReading>, boolean]>([
    [`one that fits beside plan headroom`, { rows: 600 }, false],
    [`one that no longer does`, { rows: 700 }, true],
    [`one shorter than half the rail, which keeps its whole height`, { rows: 400, capacity: 900 }, false],
    [`one with no width for a second column`, { rows: 1400, free: 239 }, false],
    // Spread until the list fits with room to spare, so rounding never toggles it.
    [`one a rounding away, not yet spread`, { rows: 648 }, false],
    [`one a rounding away, already spread`, { rows: 648, spread: true }, true],
    [`one with room to spare again`, { rows: 640, spread: true }, false],
])(`spreads a checklist over two columns: %s`, (_name, reading, spreads) => {
    expect(spreadsChecklist({ ...RAIL, ...reading })).toBe(spreads);
});
