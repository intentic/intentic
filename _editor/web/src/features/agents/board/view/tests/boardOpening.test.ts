import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { type App, createApp, defineComponent, h, nextTick, type Ref, ref, watchSyncEffect } from "vue";
import type { FleetLane } from "../../../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { regionsOut } from "../../../../../../../ui/src/components/feedback/regionsOut";
import { useBoardOpening } from "../boardOpening";
import type { LaneGroup } from "../laneGroups";

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
});

const LANES: readonly FleetLane[] = [`attention`, `active`, `finished`];
type Counts = Record<FleetLane, readonly number[]>;

const groupsOf = (lane: FleetLane, sizes: readonly number[]): readonly LaneGroup[] =>
    sizes.map((size, at) => {
        const cards = Array.from({ length: size }, (_unused, card) => ({ id: `${lane}-${at}-${card}` }) as FleetAgent);
        return { key: at === 0 ? `lane` : `routines`, cards, shown: cards, headed: at > 0, folded: false, goesAt: 0, beside: 0 };
    });

// Each lane as groups of so many cards.
const mountBoard = (counts: Counts, awaited = false) => {
    const waiting = ref(awaited);
    const sandbox: Ref<string | undefined> = ref(`one`);
    const covered = ref(false);
    const board = ref<HTMLElement>();
    let opening!: ReturnType<typeof useBoardOpening>;
    // The cards drawn in each lane, a group at a time, after `covered` where the cover stands.
    const drawn = (): string =>
        `${covered.value ? `covered ` : ``}${LANES.map((lane) =>
            opening
                .groupsFor(lane)
                .map((group) => group.shown.length)
                .join(`+`),
        ).join(`/`)}`;
    const seen: string[] = [];
    app = createApp(
        defineComponent(() => {
            opening = useBoardOpening({ groupsFor: (lane) => groupsOf(lane, counts[lane]), waiting, sandbox, board, covered });
            watchSyncEffect(() => {
                const now = drawn();
                if (now !== seen.at(-1)) {
                    seen.push(now);
                }
            });
            return () => h(`div`, { ref: board }, drawn());
        }),
    );
    app.mount(document.createElement(`div`));
    return { opening, waiting, sandbox, covered, board, seen, drawn };
};

it(`is put together under the cover, a lane at a time, and seen only whole`, async () => {
    const board = mountBoard({ attention: [7], active: [2, 4], finished: [9, 2] });
    expect(board.drawn()).toBe(`covered //`);
    await waitFor(() => expect(board.opening.opened.value).toBe(true));
    expect(board.seen).toEqual([`covered //`, `covered 7//`, `covered 7/2+4/`, `covered 7/2+4/9+2`, `7/2+4/9+2`]);
});

// The page left would otherwise turn into the board's ground, and the board come up on it as a second change.
it(`is waited for by a turn onto it until it is whole`, async () => {
    const before = regionsOut();
    const isOut = (): boolean => [...regionsOut()].some((region) => !before.has(region));
    const board = mountBoard({ attention: [7], active: [2], finished: [9] });
    await nextTick();
    expect([board.covered.value, isOut()]).toEqual([true, true]);
    await waitFor(() => expect(isOut()).toBe(false));
    expect(board.drawn()).toBe(`7/2/9`);
});

it(`draws a board of a few cards at once, and has it measured before it is seen`, async () => {
    const board = mountBoard({ attention: [1], active: [1], finished: [2] });
    expect(board.drawn()).toBe(`covered 1/1/2`);
    await waitFor(() => expect(board.drawn()).toBe(`1/1/2`));
});

it(`leaves the cover on for a roster that answers in a moment`, async () => {
    const board = mountBoard({ attention: [6], active: [], finished: [6] }, true);
    await nextTick();
    board.waiting.value = false;
    await waitFor(() => expect(board.opening.opened.value).toBe(true));
    expect(board.seen.filter((now) => !now.startsWith(`covered`))).toEqual([`6//6`]);
});

it(`shows the placeholders of a roster that takes longer, then every card in one step and no second cover`, async () => {
    const board = mountBoard({ attention: [6], active: [], finished: [6] }, true);
    await waitFor(() => expect(board.covered.value).toBe(false));
    expect(board.opening.opened.value).toBe(false);
    board.waiting.value = false;
    await waitFor(() => expect(board.opening.opened.value).toBe(true));
    expect(board.seen).toEqual([`covered //`, `//`, `6//6`]);
});

it(`opens another sandbox's board as a board of its own`, async () => {
    const board = mountBoard({ attention: [6], active: [], finished: [6] });
    await waitFor(() => expect(board.opening.opened.value).toBe(true));
    board.sandbox.value = `two`;
    await nextTick();
    expect([board.drawn(), board.opening.opened.value]).toEqual([`covered //`, false]);
    await waitFor(() => expect(board.drawn()).toBe(`6//6`));
});

it(`has what was moving under the cover arrive before it is seen, and leaves a loop turning`, async () => {
    const board = mountBoard({ attention: [6], active: [], finished: [] });
    const motion = (endTime: number) => ({ effect: { getComputedTiming: () => ({ endTime }) }, finish: jest.fn() });
    const slide = motion(180);
    const spinner = motion(Number.POSITIVE_INFINITY);
    // SAFETY: the opening reads only when an animation ends, and finishes it.
    board.board.value!.getAnimations = () => [slide, spinner] as unknown as Animation[];
    await waitFor(() => expect(board.covered.value).toBe(false));
    expect([slide.finish.mock.calls.length, spinner.finish.mock.calls.length]).toEqual([1, 0]);
});

it(`has every card there for the one about to be scrolled to`, async () => {
    const board = mountBoard({ attention: [6], active: [20], finished: [9] });
    await board.opening.finish();
    expect(board.drawn()).toBe(`covered 6/20/9`);
});
