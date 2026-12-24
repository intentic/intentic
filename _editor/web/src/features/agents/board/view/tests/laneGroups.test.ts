import { ref, shallowRef } from "vue";
import { type FleetLane, NO_ATTENTION } from "../../../../../models/agent-status/agentStatus-lanes";
import { type ActivePhase, ANY_MOMENT } from "../../../../../models/fleet/board/activePhase";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { type FoldKey, HEADS_FROM, isRoutine, readFolds, useLaneGroups } from "../laneGroups";

// Pins how the Active lane is drawn once it holds more than one kind of conversation: a head per group once the lane is
// long enough to want folding, a fold the reader keeps (with its head), never a fold under a query, the ringed card kept
// in sight under a fold, and a Shift+click range that walks only what is drawn.

const card = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => ({
    id,
    title: `agent ${id}`,
    status: `running`,
    startedAt: 1,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1,
    attention: NO_ATTENTION,
    open: false,
    unread: false,
    unsent: false,
    ...over,
});
const booked = (id: string, at: number): FleetAgent => card(id, { status: `idle`, next: { kind: `send`, at, count: 1 } });
const draft = (id: string): FleetAgent => card(id, { status: `draft`, updatedAt: 0 });

const boardOf = (lanes: Partial<Record<FleetLane, FleetAgent[]>>, folded: ActivePhase[] = []) => {
    const filtering = ref(false);
    const selected = ref<string | undefined>(undefined);
    const folds = shallowRef<ReadonlySet<ActivePhase>>(new Set(folded));
    const groups = useLaneGroups({ cardsFor: (lane) => lanes[lane] ?? [], filtering, selected, folds, trayFor: () => undefined });
    return { ...groups, filtering, selected };
};
const ids = (agents: readonly FleetAgent[]): string[] => agents.map((agent) => agent.id);

describe(`the Active lane's groups`, () => {
    it(`heads each waiting kind once a long lane holds more than one, drawing all but work in flight as rows`, () => {
        const running = Array.from({ length: HEADS_FROM - 2 }, (_, at) => card(`r${at}`));
        const { groupsFor } = boardOf({ active: [...running, booked(`b`, 9), draft(`d`)] });
        expect(groupsFor(`active`).map((group) => [group.key, group.headed, group.rows, ids(group.shown)])).toEqual([
            [`working`, false, false, ids(running)],
            [`next`, true, true, [`b`]],
            [`draft`, true, true, [`d`]],
        ]);
    });

    it(`leaves a short lane unheaded, still in its groups' order and still drawing what waits as rows`, () => {
        const { groupsFor } = boardOf({ active: [draft(`d`), card(`r`), booked(`b`, 9)] });
        expect(groupsFor(`active`).map((group) => [group.key, group.headed, group.foldable, group.rows, ids(group.shown)])).toEqual([
            [`working`, false, false, false, [`r`]],
            [`next`, false, false, true, [`b`]],
            [`draft`, false, false, true, [`d`]],
        ]);
    });

    it(`keeps the heads of a short lane whose group the reader folded, so what they put away stays away`, () => {
        const { groupsFor } = boardOf({ active: [card(`r`), draft(`d`)] }, [`draft`]);
        expect(groupsFor(`active`).map((group) => [group.key, group.headed, group.folded, ids(group.shown)])).toEqual([
            [`working`, false, false, [`r`]],
            [`draft`, true, true, []],
        ]);
    });

    it(`never folds Working, which has no head to unfold it from, even under a fold this browser kept`, () => {
        const { groupsFor } = boardOf({ active: [card(`r`), draft(`d`)] }, [`working`]);
        expect(groupsFor(`active`).map((group) => [group.key, group.headed, group.foldable, group.folded, ids(group.shown)])).toEqual([
            [`working`, false, false, false, [`r`]],
            [`draft`, false, false, false, [`d`]],
        ]);
    });

    it(`draws a lane of one kind, and every other lane, as one run with no head`, () => {
        const { groupsFor } = boardOf({ active: [card(`r1`), card(`r2`)], finished: [card(`f`, { status: `landed` })] });
        expect(groupsFor(`active`).map((group) => [group.key, group.headed, group.foldable])).toEqual([[`working`, false, false]]);
        expect(groupsFor(`finished`).map((group) => [group.key, group.headed, ids(group.shown)])).toEqual([[`lane`, false, [`f`]]]);
    });

    it(`folds a group to its head, which counts it and names when its first card goes`, () => {
        const { groupsFor } = boardOf({ active: [card(`r`), booked(`late`, 900), booked(`soon`, 300)] }, [`next`]);
        const next = groupsFor(`active`)[1];
        expect([next?.folded, ids(next?.shown ?? []), next?.cards.length, next?.goesAt]).toEqual([true, [], 2, 300]);
    });

    it(`names a memory hold under the fold as due now, ahead of any booked time`, () => {
        const held = card(`held`, { status: `idle`, next: { kind: `room` } });
        const { groupsFor } = boardOf({ active: [card(`r`), booked(`soon`, 300), held] }, [`next`]);
        expect(groupsFor(`active`)[1]?.goesAt).toBe(ANY_MOMENT);
    });

    it(`keeps the card wearing the ring in sight under its fold`, () => {
        const { groupsFor, selected } = boardOf({ active: [card(`r`), booked(`a`, 9), booked(`b`, 10)] }, [`next`]);
        selected.value = `b`;
        expect(ids(groupsFor(`active`)[1]?.shown ?? [])).toEqual([`b`]);
    });

    it(`draws one run with no head under a query, in the order the lane hands over, whatever is folded`, () => {
        const { groupsFor, filtering } = boardOf({ active: [booked(`b`, 9), card(`r`)] }, [`next`]);
        filtering.value = true;
        expect(groupsFor(`active`).map((group) => [group.headed, group.rows, group.folded, ids(group.shown)])).toEqual([[false, false, false, [`b`, `r`]]]);
    });

    it(`walks a Shift+click range through what is drawn, not through a folded group`, () => {
        const { paneOrder } = boardOf({ attention: [card(`x`, { status: `awaiting` })], active: [card(`r`), booked(`b`, 9), draft(`d`)] }, [`next`]);
        expect(ids(paneOrder.value)).toEqual([`x`, `r`, `d`]);
    });

    it(`reads a stored fold back, dropping a name that is not a group's`, () => {
        expect([...readFolds(`next,bogus,draft`)]).toEqual([`next`, `draft`]);
        expect([...readFolds(undefined)]).toEqual([]);
    });
});

describe(`Finished's routines`, () => {
    const run = (id: string, over: Partial<FleetAgent> = {}): FleetAgent =>
        card(id, { status: `landed`, origin: { automationId: id, provider: `watch` }, ...over });
    const own = (id: string): FleetAgent => card(id, { status: `landed` });

    it(`stands an automation's or an extension's quiet runs at the lane's foot as rows, under a head, the lane's order kept`, () => {
        const job = card(`job`, { status: `idle`, extension: { id: `acme.docs`, job: `docs` } });
        const { groupsFor } = boardOf({ finished: [own(`a`), run(`x-studio`), own(`b`), job, run(`x-publish`)] });
        expect(groupsFor(`finished`).map((group) => [group.key, group.headed, group.rows, ids(group.shown)])).toEqual([
            [`lane`, false, false, [`a`, `b`]],
            [`routines`, true, true, [`x-studio`, `job`, `x-publish`]],
        ]);
    });

    it(`keeps a run that asks something a card in the lane's own order`, () => {
        const asking = [
            run(`ready`, { status: `ready` }),
            run(`broke`, { status: `error`, failure: `The model refused the request.` }),
            run(`words`, { unsent: true }),
            run(`conflict`, { attention: { ...NO_ATTENTION, conflict: true } }),
        ];
        expect(asking.filter(isRoutine).map((agent) => agent.id)).toEqual([]);
        expect(isRoutine(run(`quiet`))).toBe(true);
    });

    it(`never takes a person's card, nor a child another agent started, for a routine`, () => {
        expect(isRoutine(own(`mine`))).toBe(false);
        expect(isRoutine(run(`child`, { startedBy: `agent:parent-1` }))).toBe(false);
    });

    it(`draws one run with no head while the lane holds no routine, and never splits the archive's page`, () => {
        expect(boardOf({ finished: [own(`a`)] }).groupsFor(`finished`).map((group) => group.key)).toEqual([`lane`]);
        const archive = ref(true);
        const groups = useLaneGroups({ cardsFor: () => [own(`a`), run(`x`)], filtering: ref(false), selected: ref(undefined), archive, trayFor: () => undefined });
        expect(groups.groupsFor(`finished`).map((group) => [group.key, ids(group.shown)])).toEqual([[`lane`, [`a`, `x`]]]);
    });

    it(`folds the routines to their head, keeping the one wearing the ring; under a query they are cards among the rest`, () => {
        const folds = shallowRef<ReadonlySet<FoldKey>>(new Set([`routines`]));
        const filtering = ref(false);
        const selected = ref<string | undefined>(undefined);
        const groups = useLaneGroups({ cardsFor: () => [own(`a`), run(`x`), run(`y`)], filtering, selected, folds, trayFor: () => undefined });
        const routines = () => groups.groupsFor(`finished`)[1];
        expect([routines()?.folded, ids(routines()?.shown ?? []), routines()?.cards.length]).toEqual([true, [], 2]);
        selected.value = `y`;
        expect(ids(routines()?.shown ?? [])).toEqual([`y`]);
        filtering.value = true;
        expect(groups.groupsFor(`finished`).map((group) => [group.key, group.rows, ids(group.shown)])).toEqual([[`lane`, false, [`a`, `x`, `y`]]]);
    });

    it(`reads a stored routines fold back with Active's`, () => {
        expect([...readFolds(`next,routines`)]).toEqual([`next`, `routines`]);
    });
});
