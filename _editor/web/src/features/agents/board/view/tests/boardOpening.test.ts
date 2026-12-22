import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { type App, createApp, defineComponent, h, nextTick, ref, watch } from "vue";
import type { FleetLane } from "../../../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { useBoardOpening } from "../boardOpening";
import type { LaneGroup } from "../laneGroups";

// Pins how the board deals its cards as it opens: none in the press's own render, then a few of what needs the reader, then
// Finished whole, then the rest; a lane under one still being dealt says so, and a card about to be scrolled to is there.

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
});

const LANES: readonly FleetLane[] = [`attention`, `active`, `finished`];
type Counts = Record<FleetLane, readonly number[]>;

// Each lane as groups of so many cards.
const mountBoard = (counts: Counts, awaited = false) => {
    const waiting = ref(awaited);
    const groupsFor = (lane: FleetLane): readonly LaneGroup[] =>
        counts[lane].map((size, at) => {
            const cards = Array.from({ length: size }, (_unused, card) => ({ id: `${lane}-${at}-${card}` }) as FleetAgent);
            return {
                key: at === 0 ? `lane` : `routines`,
                cards,
                shown: cards,
                headed: at > 0,
                rows: false,
                foldable: false,
                folded: false,
                goesAt: 0,
            };
        });
    let opening!: ReturnType<typeof useBoardOpening>;
    const seen: string[] = [];
    // The cards drawn in each lane, a group at a time.
    const drawn = (): string =>
        LANES.map((lane) =>
            opening
                .groupsFor(lane)
                .map((group) => group.shown.length)
                .join(`+`),
        ).join(`/`);
    app = createApp(
        defineComponent(() => {
            opening = useBoardOpening({ groupsFor, waiting });
            watch(opening.key, () => seen.push(drawn()), { immediate: true, flush: `sync` });
            return () => h(`div`, drawn());
        }),
    );
    app.mount(document.createElement(`div`));
    return { opening, waiting, seen, drawn };
};

it(`draws the lanes empty, then what needs the reader, then Finished whole, then the rest`, async () => {
    const board = mountBoard({ attention: [7], active: [2, 4], finished: [9, 2] });
    expect(board.drawn()).toBe(`//`);
    expect(board.opening.opening()).toBe(true);
    await waitFor(() => expect(board.opening.opening()).toBe(false));
    expect(board.seen).toEqual([`//`, `5//`, `5//9+2`, `7/2+1/9+2`, `7/2+4/9+2`]);
});

it(`says which lanes are whole, so one under another waits for it`, async () => {
    const board = mountBoard({ attention: [7], active: [3], finished: [1] });
    const whole: string[] = [];
    app?.runWithContext(() => watch(board.opening.key, () => whole.push(LANES.filter(board.opening.isWhole).join(`,`)), { flush: `sync` }));
    await waitFor(() => expect(board.opening.opening()).toBe(false));
    expect(whole).toEqual([``, `finished`, `attention,active,finished`]);
});

it(`draws a board of a few cards at once`, () => {
    const board = mountBoard({ attention: [1], active: [1], finished: [2] });
    expect([board.drawn(), board.opening.opening()]).toEqual([`1/1/2`, false]);
});

it(`starts when the roster is read, not before`, async () => {
    const board = mountBoard({ attention: [6], active: [], finished: [6] }, true);
    expect(board.opening.opening()).toBe(false);
    board.waiting.value = false;
    await nextTick();
    expect(board.drawn()).toBe(`//`);
    await waitFor(() => expect(board.drawn()).toBe(`6//6`));
});

it(`has every card there for the one about to be scrolled to`, async () => {
    const board = mountBoard({ attention: [6], active: [20], finished: [9] });
    await board.opening.finish();
    expect([board.drawn(), board.opening.opening()]).toEqual([`6/20/9`, false]);
});
