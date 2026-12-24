import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { fleetAgent as card } from "../../../../../testing/fleetAgent";
import { type BoardPicture, FLIPS, flickerWatch, WINDOW_MS } from "../laneFlicker";

const picture = (active: readonly FleetAgent[], layout = `three`): BoardPicture => ({ layout, lanes: { attention: [], active, finished: [] } });

const watching = () => {
    let clock = 0;
    const reports: Record<string, string | number>[] = [];
    const hear = flickerWatch(
        (fields) => reports.push(fields),
        () => clock,
    );
    return { reports, hear, tick: (ms: number) => (clock += ms) };
};

it(`reports a board flipping between two orders, once, with each moved card's facts in both`, () => {
    const { reports, hear, tick } = watching();
    const typed = card(`mine`, { status: `draft`, unsent: true, draftAt: 5_000 });
    const empty = card(`mine`, { status: `draft` });
    const other = card(`other`, { status: `draft`, draftAt: 3_000 });
    for (let flip = 0; flip < FLIPS * 3; flip++) {
        hear(flip % 2 === 0 ? picture([typed, other]) : picture([other, empty]));
        tick(16);
    }
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ flips: FLIPS, moved: `mine,other`, layout: `three`, card0: `mine` });
    expect(reports[0]?.[`card0A`]).toContain(`draft=5000`);
    expect(reports[0]?.[`card0B`]).toContain(`draft=-`);
});

it(`stays quiet for a board that moves on, or flips back only now and then`, () => {
    const { reports, hear, tick } = watching();
    const [a, b, c] = [card(`a`), card(`b`), card(`c`)];
    // Three different pictures, each drawn many times: re-renders of one picture are not flips.
    for (const shown of [picture([a, b, c]), picture([b, a, c]), picture([c, b, a])]) {
        hear(shown);
        hear(shown);
        tick(10);
    }
    // Two pictures alternating, but slower than the window: a real back and forth, not a flicker.
    for (let flip = 0; flip < FLIPS * 2; flip++) {
        hear(flip % 2 === 0 ? picture([a, b]) : picture([b, a]));
        tick(WINDOW_MS / 2);
    }
    expect(reports).toEqual([]);
});

it(`reports a layout, a ring or a tray flipping under unchanged lanes, quoting both`, () => {
    const { reports, hear, tick } = watching();
    const parent = card(`parent`, { status: `running` });
    const child = card(`child`, { status: `running` });
    const tray = { asks: [], lead: [child], groups: [], folded: 0, open: false, tail: [], lines: new Map() };
    for (let flip = 0; flip <= FLIPS; flip++) {
        const open = flip % 2 === 0;
        hear({ ...picture([parent], open ? `three` : `paired`), ring: open ? `parent` : `other`, trays: () => (open ? tray : undefined) });
        tick(16);
    }
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ moved: ``, layoutA: `three`, layoutB: `paired`, ringA: `parent`, ringB: `other`, traysA: `parent[child]`, traysB: `` });
});
