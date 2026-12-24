import { ref, shallowRef } from "vue";
import { type FleetLane, NO_ATTENTION } from "../../../../../models/agent-status/agentStatus-lanes";
import { ANY_MOMENT } from "../../../../../models/fleet/board/activePhase";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { fleetAgent, idsOf } from "../../../../../testing/fleetAgent";
import { type FoldKey, HEADS_FROM, isRoutine, useLaneGroups } from "../laneGroups";

const card = (id: string): FleetAgent => fleetAgent(id, { status: `running`, startedAt: 1 });
const booked = (id: string, at: number): FleetAgent => fleetAgent(id, { status: `idle`, next: { kind: `send`, at, count: 1 } });
const draft = (id: string): FleetAgent => fleetAgent(id, { status: `draft` });
const run = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => fleetAgent(id, { origin: { automationId: id, provider: `watch` }, ...over });

const boardOf = (lanes: Partial<Record<FleetLane, FleetAgent[]>>, folded: FoldKey[] = []) => {
    const filtering = ref(false);
    const archive = ref(false);
    const selected = ref<string | undefined>(undefined);
    const folds = shallowRef<ReadonlySet<FoldKey>>(new Set(folded));
    const groups = useLaneGroups({ cardsFor: (lane) => lanes[lane] ?? [], filtering, selected, folds, archive, trayFor: () => undefined });
    const drawn = (lane: FleetLane) => groups.groupsFor(lane).map((group) => [group.key, group.headed, group.folded, idsOf(group.shown)]);
    return { ...groups, drawn, filtering, archive, selected };
};

describe(`the Active lane's groups`, () => {
    it(`takes heads once a long lane holds more than one kind, Working never`, () => {
        const running = Array.from({ length: HEADS_FROM - 2 }, (_, at) => card(`r${at}`));
        expect(boardOf({ active: [draft(`d`), ...running, booked(`b`, 9)] }).drawn(`active`)).toEqual([
            [`working`, false, false, idsOf(running)],
            [`next`, true, false, [`b`]],
            [`draft`, true, false, [`d`]],
        ]);
        expect(boardOf({ active: [draft(`d`), card(`r`)] }).drawn(`active`)).toEqual([
            [`working`, false, false, [`r`]],
            [`draft`, false, false, [`d`]],
        ]);
    });

    // A lane shrinking under a fold sprang what the reader had put away back open.
    it(`keeps a short lane's fold and its head, and never folds Working, which has no head to unfold it from`, () => {
        expect(boardOf({ active: [card(`r`), draft(`d`)] }, [`working`, `draft`]).drawn(`active`)).toEqual([
            [`working`, false, false, [`r`]],
            [`draft`, true, true, []],
        ]);
    });

    it(`names when a folded group's first card goes, a memory hold being due now`, () => {
        const goesAt = (...next: FleetAgent[]) => boardOf({ active: [card(`r`), ...next] }, [`next`]).groupsFor(`active`)[1]?.goesAt;
        expect(goesAt(booked(`late`, 900), booked(`soon`, 300))).toBe(300);
        expect(goesAt(booked(`soon`, 300), fleetAgent(`held`, { status: `idle`, next: { kind: `room` } }))).toBe(ANY_MOMENT);
    });

    it(`keeps the ringed card in sight under its fold, and walks a range only through what is drawn`, () => {
        const { selected, paneOrder } = boardOf({ attention: [card(`x`)], active: [card(`r`), booked(`a`, 9), booked(`b`, 10), draft(`d`)] }, [`next`]);
        expect(idsOf(paneOrder.value)).toEqual([`x`, `r`, `d`]);
        selected.value = `b`;
        expect(idsOf(paneOrder.value)).toEqual([`x`, `r`, `b`, `d`]);
    });

    it(`draws one run in the lane's own order under a query, whatever is folded`, () => {
        const { drawn, filtering } = boardOf({ active: [booked(`b`, 9), card(`r`)] }, [`next`]);
        filtering.value = true;
        expect(drawn(`active`)).toEqual([[`working`, false, false, [`b`, `r`]]]);
    });
});

describe(`Finished's routines`, () => {
    it(`stand at the lane's foot under a head that folds them, but not under a query or in the archive`, () => {
        const job = fleetAgent(`job`, { extension: { id: `acme.docs`, job: `docs` } });
        const finished = [fleetAgent(`a`), run(`x-studio`), fleetAgent(`b`), job];
        const whole = [[`lane` as const, false, false, idsOf(finished)]];
        expect(boardOf({ finished }).drawn(`finished`)).toEqual([
            [`lane`, false, false, [`a`, `b`]],
            [`routines`, true, false, [`x-studio`, `job`]],
        ]);
        const board = boardOf({ finished }, [`routines`]);
        board.selected.value = `job`;
        expect(board.drawn(`finished`)[1]).toEqual([`routines`, true, true, [`job`]]);
        board.filtering.value = true;
        expect(board.drawn(`finished`)).toEqual(whole);
        board.filtering.value = false;
        board.archive.value = true;
        expect(board.drawn(`finished`)).toEqual(whole);
    });

    it.each<[string, FleetAgent]>([
        [`with work to land`, run(`ready`, { status: `ready` })],
        [`that failed`, run(`broke`, { status: `error`, failure: `The model refused the request.` })],
        [`with words not sent`, run(`words`, { unsent: true })],
        [`whose land conflicts`, run(`conflict`, { attention: { ...NO_ATTENTION, conflict: true } })],
        [`another agent started`, run(`child`, { startedBy: `agent:parent-1` })],
    ])(`leave a run %s a card in the lane's own order`, (_what, asking) => {
        expect([isRoutine(asking), isRoutine(run(`quiet`))]).toEqual([false, true]);
    });
});
