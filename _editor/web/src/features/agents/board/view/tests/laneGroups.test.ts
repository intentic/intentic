import { ref, shallowRef } from "vue";
import { type FleetLane, NO_ATTENTION } from "../../../../../models/agent-status/agentStatus-lanes";
import { ANY_MOMENT } from "../../../../../models/fleet/board/activePhase";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { fleetAgent, idsOf } from "../../../../../testing/fleetAgent";
import { type BesideCards, draftsUnderAttention, type FoldKey, isRoutine, readFolds, useLaneGroups, writeFolds } from "../laneGroups";

const card = (id: string): FleetAgent => fleetAgent(id, { status: `running`, startedAt: 1 });
const booked = (id: string, at: number): FleetAgent => fleetAgent(id, { status: `idle`, next: { kind: `send`, at, count: 1 } });
const draft = (id: string): FleetAgent => fleetAgent(id, { status: `draft` });
const run = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => fleetAgent(id, { origin: { automationId: id, provider: `watch` }, ...over });

const boardOf = (lanes: Partial<Record<FleetLane, FleetAgent[]>>, folded: FoldKey[] = [], beside: { next?: BesideCards; asking?: number; wait?: number; settled?: number } = {}) => {
    const filtering = ref(false);
    const archive = ref(false);
    const selected = ref<string | undefined>(undefined);
    const folds = shallowRef<ReadonlySet<FoldKey>>(new Set(folded));
    const groups = useLaneGroups({ cardsFor: (lane) => lanes[lane] ?? [], filtering, selected, folds, archive, next: ref(beside.next ?? { count: 0, goesAt: Number.POSITIVE_INFINITY }), asking: ref(beside.asking ?? 0), wait: ref(beside.wait ?? 0), settled: ref(beside.settled ?? 0), trayFor: () => undefined });
    const drawn = (lane: FleetLane) => groups.groupsFor(lane).map((group) => [group.key, group.headed, group.folded, idsOf(group.shown)]);
    return { ...groups, drawn, filtering, archive, selected };
};

describe(`the Active lane's groups`, () => {
    it(`stand under heads however few they hold, Working never`, () => {
        expect(boardOf({ active: [draft(`d`), card(`r`), booked(`b`, 9)] }).drawn(`active`)).toEqual([
            [`working`, false, false, [`r`]],
            [`next`, true, false, [`b`]],
            [`draft`, true, false, [`d`]],
        ]);
        expect(boardOf({ active: [draft(`d`)] }).drawn(`active`)).toEqual([[`draft`, true, false, [`d`]]]);
    });

    it(`never folds Working, which has no head to unfold it from`, () => {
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

describe(`work done in batches`, () => {
    const besides = (board: ReturnType<typeof boardOf>, lane: FleetLane) => board.groupsFor(lane).map((group) => [group.key, group.beside, group.goesAt]);
    const NEVER = Number.POSITIVE_INFINITY;

    it(`waits up next, with the cards that do or alone, and says when the first of them goes`, () => {
        const next = { count: 2, goesAt: 200 };
        expect(besides(boardOf({ active: [card(`r`), booked(`b`, 300), draft(`d`)] }, [], { next }), `active`)).toEqual([[`working`, 0, NEVER], [`next`, 2, 200], [`draft`, 0, NEVER]]);
        expect(besides(boardOf({ active: [card(`r`), draft(`d`)] }, [], { next }), `active`)).toEqual([[`working`, 0, NEVER], [`next`, 2, 200], [`draft`, 0, NEVER]]);
        expect(besides(boardOf({}, [], { next }), `active`)).toEqual([[`next`, 2, 200]]);
    });

    it(`asks under the agents that stand still, over the drafts`, () => {
        const board = boardOf({ attention: [card(`x`), draft(`d`)] }, [], { asking: 1 });
        expect(besides(board, `attention`)).toEqual([[`lane`, 1, NEVER], [`draft`, 0, NEVER]]);
    });

    it(`leaves what can wait under all of that, on a panel of its own that nobody waits on`, () => {
        const board = boardOf({ attention: [card(`x`), draft(`d`)] }, [`wait`], { asking: 1, wait: 3 });
        expect(board.groupsFor(`attention`).map(({ key, beside, headed, folded }) => [key, beside, headed, folded])).toEqual([
            [`lane`, 1, false, false],
            [`wait`, 3, true, true],
            [`draft`, 0, true, false],
        ]);
        expect([board.quietUnder(`attention`), boardOf({}, [], { wait: 3 }).quietUnder(`attention`)]).toEqual([2, 1]);
        // A query's matches are one list, the findings among them.
        board.filtering.value = true;
        expect(board.drawn(`attention`).map(([key]) => key)).toEqual([`lane`]);
    });

    it(`is no match of a query`, () => {
        const board = boardOf({ active: [card(`r`)] }, [], { next: { count: 1, goesAt: 200 } });
        board.filtering.value = true;
        expect(besides(board, `active`)).toEqual([[`working`, 0, NEVER]]);
    });
});

describe(`drafts under Attention`, () => {
    const lanes = { attention: [card(`asks`)], active: [card(`r`), booked(`b`, 9), draft(`d1`), draft(`d2`)], finished: [] };

    it(`leave Active for Attention's foot, under what asks something, and fold there as they did`, () => {
        const placed = draftsUnderAttention(lanes, new Map());
        const board = boardOf(placed, [`draft`]);
        expect(board.drawn(`attention`)).toEqual([
            [`lane`, false, false, [`asks`]],
            [`draft`, true, true, []],
        ]);
        expect(board.drawn(`active`).map(([key]) => key)).toEqual([`working`, `next`]);
        expect([board.quietUnder(`attention`), board.quietUnder(`active`)]).toEqual([2, 0]);
        board.selected.value = `d2`;
        expect(idsOf(board.paneOrder.value)).toEqual([`asks`, `d2`, `r`, `b`]);
        // Under a query a draft is a match like any other.
        board.filtering.value = true;
        expect([board.drawn(`attention`), board.quietUnder(`attention`)]).toEqual([[[`lane`, false, false, [`asks`, `d1`, `d2`]]], 0]);
    });

    it(`stay where a child works under them, and leave a board without drafts the very lanes it had`, () => {
        const working = new Map([[`d1`, { phase: `working` as const, startedAt: 1, goesAt: Number.POSITIVE_INFINITY }]]);
        expect(idsOf(draftsUnderAttention(lanes, working).active)).toEqual([`r`, `b`, `d1`]);
        const none = { ...lanes, active: [card(`r`)] };
        expect(draftsUnderAttention(none, new Map())).toBe(none);
    });
});

describe(`what was done on a person's yes`, () => {
    it(`is the last panel of Finished, which nobody waits on, and no match of a query`, () => {
        const board = boardOf({ finished: [fleetAgent(`a`), run(`x-studio`)] }, [`settled`], { settled: 12 });
        expect(board.groupsFor(`finished`).map(({ key, beside, headed, folded }) => [key, beside, headed, folded])).toEqual([
            [`lane`, 0, false, false],
            [`routines`, 0, true, false],
            [`settled`, 12, true, true],
        ]);
        expect(board.quietUnder(`finished`)).toBe(1);
        expect(boardOf({}, [], { settled: 1 }).groupsFor(`finished`).map(({ key }) => key)).toEqual([`lane`, `settled`]);
        board.filtering.value = true;
        expect(board.drawn(`finished`).map(([key]) => key)).toEqual([`lane`]);
    });
});

describe(`Finished's routines`, () => {
    it(`stand at the lane's foot under a head that folds them, but not under a query or in the archive`, () => {
        const job = fleetAgent(`job`, { extension: { id: `acme.docs`, job: `docs` } });
        const finished = [fleetAgent(`a`), run(`x-studio`), fleetAgent(`b`), job];
        const whole = [[`lane` as const, false, false, idsOf(finished)]];
        expect(boardOf({ finished }).drawn(`finished`)).toEqual([
            [`lane`, false, false, [`a`, `b`]],
            [`routines`, true, false, [`job`, `x-studio`]],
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

    it(`start folded with what can wait, for a reader who folded other groups before too, and each stays open once opened`, () => {
        expect([...readFolds(undefined)]).toEqual([`wait`, `routines`, `settled`]);
        expect([...readFolds(`draft`)]).toEqual([`draft`, `wait`, `routines`, `settled`]);
        // What was kept before there was anything that can wait.
        expect([...readFolds(`draft,routines:open`)]).toEqual([`draft`, `wait`, `settled`]);
        expect([...readFolds(writeFolds(new Set([`draft`])))]).toEqual([`draft`]);
        expect([...readFolds(writeFolds(new Set([`routines`])))]).toEqual([`routines`]);
        expect([...readFolds(writeFolds(new Set([`wait`])))]).toEqual([`wait`]);
    });

    it(`keep their alphabetical places when another run changes Finished's activity order`, () => {
        const recent = run(`zeta`, { updatedAt: 300 });
        const older = run(`Alpha`, { updatedAt: 100 });
        expect(idsOf(boardOf({ finished: [recent, older] }).groupsFor(`finished`)[1]!.cards)).toEqual([`Alpha`, `zeta`]);

        const rerun = { ...older, updatedAt: 400 };
        expect(idsOf(boardOf({ finished: [recent, rerun] }).groupsFor(`finished`)[1]!.cards)).toEqual([`Alpha`, `zeta`]);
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
