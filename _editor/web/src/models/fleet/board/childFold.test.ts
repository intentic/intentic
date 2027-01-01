import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { childAgent as child, fleetAgent as card, idsOf as ids } from "../../../testing/fleetAgent";
import { NO_ATTENTION } from "../../agent-status/agentStatus-lanes";
import { type FleetAgent, laneGroups } from "../useAgents-fleet";
import { cardKey, FINISHED_FOLD, foldChildren, reportsTo, startersIn, steadyFold, trayCount, type TrayState, trayOf, trayRows } from "./childFold";

// Who rides under whom is the contract's rule (models/board/places.test.ts); pinned here is what the board makes of it:
// the lanes and trays the riders are dealt to, and what a tray draws.

const working = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => card(id, { status: `running`, startedAt: 1_000, ...over });
const limited = (id: string, parent: string, over: Partial<FleetAgent> = {}): FleetAgent =>
    child(id, parent, { status: `error`, failureCode: `rate_limit`, provider: `codex`, ...over });
const asking = { status: `awaiting`, attention: { ...NO_ATTENTION, permission: true } } as const;
const question = { status: `awaiting`, attention: { ...NO_ATTENTION, question: true } } as const;
const folded = (...fleet: FleetAgent[]) => foldChildren(laneGroups(fleet));
const session = (id: string, over: Partial<SubagentSession> = {}): SubagentSession => ({
    id, kind: `subagent`, conversationId: `p`, status: `running`, startedAt: 1_000, activityAt: 1_000, ...over,
});
// What the board draws: the ids in each lane, and who calls the reader through the first card.
const drawn = (...fleet: FleetAgent[]) => {
    const { lanes, calls, children } = folded(...fleet);
    return { lanes: [ids(lanes.attention), ids(lanes.active), ids(lanes.finished)], calls: ids(calls.get(`p`)), under: ids(children.get(`p`)) };
};

describe(`a family on the board`, () => {
    it(`hangs its children under the card that started them, working ones first, then settled ones newest first`, () => {
        const fleet = [
            working(`p`),
            child(`old`, `p`, { updatedAt: 2_000 }),
            working(`late`, { startedBy: `agent:p`, startedAt: 9_000 }),
            child(`new`, `p`, { updatedAt: 8_000 }),
            working(`mid`, { startedBy: `agent:p`, startedAt: 3_000 }),
            child(`leaf`, `mid`, { updatedAt: 1_000 }),
        ];
        expect(drawn(...fleet)).toEqual({ lanes: [[], [`p`], []], calls: [], under: [`late`, `mid`, `new`, `old`, `leaf`] });
        expect(folded(...fleet).hosts.get(`leaf`)?.id).toBe(`p`);
    });

    it.each<[string, FleetAgent[], ReturnType<typeof drawn>]>([
        [`stays quiet for children stopped under a parent still at work`, [working(`p`), limited(`a`, `p`), child(`q`, `p`, question)], { lanes: [[], [`p`], []], calls: [], under: [`a`, `q`] }],
        [`asks for a child only the reader can answer, however busy the parent`, [working(`p`), child(`a`, `p`, asking)], { lanes: [[`p`], [], []], calls: [`a`], under: [`a`] }],
        [`hands over a stop nobody has heard`, [card(`p`), limited(`a`, `p`)], { lanes: [[`p`], [], []], calls: [`a`], under: [`a`] }],
        [`is finished once the parent moved past its children's stops`, [card(`p`, { updatedAt: 9_000 }), limited(`a`, `p`)], { lanes: [[], [], [`p`]], calls: [], under: [`a`] }],
        [`is Active for a pause booked to run again`, [card(`p`, { updatedAt: 9_000 }), limited(`a`, `p`, { next: { kind: `rerun`, at: 5_000 } })], { lanes: [[], [`p`], []], calls: [], under: [`a`] }],
        // Sixteen finished children of one orchestrator once stood in Finished asking for Land now (2026-12-22).
        [`keeps work its parent takes under the parent`, [card(`p`), child(`a`, `p`, { status: `ready` })], { lanes: [[], [], [`p`]], calls: [], under: [`a`] }],
        [`leaves the owner's land a card`, [card(`p`, { runner: `rog` }), child(`a`, `p`, { status: `ready` })], { lanes: [[], [], [`a`, `p`]], calls: [], under: [] }],
        [`leaves a card to work a person took out, not to what an agent did`, [
            card(`p`),
            child(`a`, `p`, { landedPresence: { landed: 3, present: 0 } }),
            child(`b`, `p`, { landedPresence: { landed: 3, present: 0, removedBy: { kind: `agent`, id: `p` } } }),
        ], { lanes: [[], [], [`a`, `p`]], calls: [], under: [`b`] }],
        [`calls through its card for a review a person opened that the sandbox refused`, [working(`p`), child(`a`, `p`, { status: `failed`, unsent: true, fresh: { of: `p`, kind: `review`, at: 0 } })], { lanes: [[`p`], [], []], calls: [`a`], under: [`a`] }],
    ])(`%s`, (_name, fleet, board) => {
        expect(drawn(...fleet)).toEqual(board);
    });

    it(`puts a lifted card where its lane's own order would: Attention by the newest call, Active by when its work started`, () => {
        const lanes = folded(
            card(`other`, { status: `error`, updatedAt: 5_000 }),
            card(`late`),
            child(`late-ask`, `late`, { ...asking, updatedAt: 9_000 }),
            card(`early`),
            child(`early-ask`, `early`, { ...asking, updatedAt: 2_000 }),
            working(`mid`, { startedAt: 5_000 }),
            card(`lifted`, { startedAt: 9_000 }),
            working(`kid`, { startedBy: `agent:lifted`, startedAt: 2_000 }),
        ).lanes;
        expect([ids(lanes.attention), ids(lanes.active)]).toEqual([[`late`, `other`, `early`], [`mid`, `lifted`]]);
    });

    it(`stacks an automation's runs on its latest, and lets an extension's failure call through a later run`, () => {
        const run = (id: string, updatedAt: number, over: Partial<FleetAgent> = {}) => card(id, { origin: { automationId: `x`, provider: `schedule` }, updatedAt, ...over });
        const runs = folded(run(`r1`, 1_000, { status: `error` }), run(`r3`, 3_000), run(`r2`, 2_000), child(`helper`, `r1`));
        expect([ids(runs.lanes.finished), ids(runs.children.get(`r3`)), runs.calls.size]).toEqual([[`r3`], [`r1`, `r2`, `helper`], 0]);
        const scan = { extension: { id: `acme.city-twin`, job: `signs` } };
        const scans = folded(card(`s1`, { ...scan, status: `error` }), card(`s2`, { ...scan, updatedAt: 2_000 }));
        expect([ids(scans.lanes.attention), ids(scans.calls.get(`s2`))]).toEqual([[`s2`], [`s1`]]);
    });

    it(`reads a parent's id in its child's own box, so two boxes' same-named conversations never cross`, () => {
        const fold = folded(working(`p`, { sandboxId: `box-a` }), child(`c`, `p`, { sandboxId: `box-b` }), child(`d`, `p`, { sandboxId: `box-a` }));
        expect(ids(fold.lanes.finished)).toEqual([`c`]);
        expect(ids(fold.children.get(cardKey({ id: `p`, sandboxId: `box-a` })))).toEqual([`d`]);
    });
});

// A board redraws the lanes and trays whose lists are new, so a list whose cards stand still must be the last one.
it(`keeps the last answer's lists wherever the same cards stand in the same order`, () => {
    const [parent, asks] = [working(`p`), child(`asks`, `p`, asking)];
    const first = folded(parent, asks, child(`c1`, `p`), card(`other`));
    expect(steadyFold(first, folded(parent, asks, first.children.get(`p`)![1]!, first.lanes.finished[0]!))).toBe(first);
    const next = steadyFold(first, folded(parent, asks, first.children.get(`p`)![1]!, card(`other`, { updatedAt: 5_000 })));
    expect([next.children === first.children, next.lanes.attention === first.lanes.attention, next.lanes.finished === first.lanes.finished]).toEqual([true, true, false]);
    const grown = steadyFold(first, folded(parent, asks, child(`c1`, `p`), child(`c2`, `p`), card(`other`)));
    expect([grown.children.get(`p`) === first.children.get(`p`), grown.calls === first.calls]).toEqual([false, true]);
    const alone = laneGroups([working(`a`), card(`b`)]);
    expect(foldChildren(alone).lanes).toBe(alone);
});

describe(`what a tray draws`, () => {
    const [w1, w2, s1, s2] = [working(`w1`), working(`w2`), card(`s1`, { updatedAt: 9_000 }), card(`s2`, { updatedAt: 8_000 })];
    const brood = [w1, w2, s1, s2];
    const at = (over: Partial<TrayState> = {}): TrayState => ({
        opened: new Set(), asking: true, filtering: false, matches: () => true, matchesSubagent: () => true, selected: undefined, news: () => false, ...over,
    });
    const rows = (...asked: Parameters<typeof trayOf>) => ids(trayRows(trayOf(...asked)));

    it(`folds settled children behind a count, but never one alone, the ringed one, work its parent has not taken, or an ending not read`, () => {
        expect(trayOf(brood, at())).toMatchObject({ lead: [w1, w2], folded: 2, open: false, tail: [] });
        expect(rows(brood, at({ opened: new Set([FINISHED_FOLD]) }))).toEqual([`w1`, `w2`, `s1`, `s2`]);
        expect(trayOf([w1, s1], at())).toMatchObject({ folded: 0, tail: [s1] });
        expect(rows(brood, at({ selected: `s2` }))).toEqual([`w1`, `w2`, `s2`]);
        expect(rows([s1, child(`held`, `p`, { status: `ready` }), s2], at())).toEqual([`held`]);
        expect(trayOf(brood, at({ news: (agent) => agent.id === `s2` }))).toMatchObject({ folded: 2, open: false, tail: [s2] });
    });

    it(`leads with a child asking what only the reader can give, and never asks from the archive`, () => {
        const asks = child(`asks`, `p`, asking);
        expect(ids(trayOf([w1, asks], at())?.asks)).toEqual([`asks`]);
        expect(trayOf([w1, asks], at({ asking: false }))?.asks).toEqual([]);
    });

    it(`draws children stopped on one thing as one row, a spent allowance by its provider, shut until opened`, () => {
        const stopped = [
            child(`q`, `p`, question),
            child(`e1`, `p`, { status: `error` }),
            child(`e2`, `p`, { status: `error` }),
            ...[`c0`, `c1`].map((id) => limited(id, `p`)),
            limited(`k`, `p`, { provider: `kimi` }),
        ];
        expect(trayOf(stopped, at())?.groups.map((group) => [group.key, ids(group.members), ids(group.shown)])).toEqual([
            [`limit:codex`, [`c0`, `c1`], []],
            [`limit:kimi`, [`k`], [`k`]],
            [`error`, [`e1`, `e2`], []],
            [`question`, [`q`], [`q`]],
        ]);
        expect(rows(stopped, at({ opened: new Set([`error`]), selected: `c1` }))).toEqual([`c1`, `k`, `e1`, `e2`, `q`]);
    });

    it(`deals a filter's matches through the normal folds, keeps asks inside the tray, and pins exact id matches`, () => {
        const query = at({ filtering: true, matches: (agent) => agent.id.endsWith(`1`), matchesSubagent: (found) => found.id === `late` });
        const mixed = trayOf(brood, query, [session(`late`), session(`early`)]);
        expect([ids(mixed?.asks), ids(mixed?.lead), ids(mixed?.tail), mixed?.folded]).toEqual([[], [`w1`, `late`], [`s1`], 0]);
        expect(trayOf(brood, at({ filtering: true, matches: () => false }))).toBeUndefined();
        expect(trayOf(undefined, at())).toBeUndefined();

        const many = [child(`ready`, `p`, { status: `ready`, updatedAt: 9_000 }), s1, s2];
        const shut = trayOf(many, at({ filtering: true, news: (agent) => agent.id === `s1` }));
        expect([shut?.folded, shut?.open, ids(shut?.tail)]).toEqual([3, false, []]);
        const pinned = trayOf(many, at({ filtering: true, exact: (agent) => agent.id === `s2` }));
        expect([pinned?.folded, ids(pinned?.tail)]).toEqual([3, [`s2`]]);

        const asks = child(`asks`, `p`, asking);
        const withAsk = trayOf([w1, asks], at({ filtering: true }));
        expect([ids(withAsk?.asks), ids(withAsk?.lead)]).toEqual([[], [`asks`, `w1`]]);
    });

    it(`deals in-process subagents into the same rows by the same clocks, and leaves them out of a range's walk`, () => {
        const roster = [
            session(`late`, { startedAt: 2_000 }),
            session(`early`, { startedAt: 500 }),
            session(`oldest`, { status: `failed`, endedAt: 7_000 }),
            session(`newest`, { status: `completed`, endedAt: 9_500 }),
        ];
        const tray = trayOf(brood, at({ opened: new Set([FINISHED_FOLD]) }), roster);
        expect([ids(tray?.lead), ids(tray?.tail)]).toEqual([[`late`, `w1`, `w2`, `early`], [`newest`, `s1`, `s2`, `oldest`]]);
        expect(ids(trayRows(tray))).toEqual([`w1`, `w2`, `s1`, `s2`]);
    });

    // 2026-11-24: an orchestrator's tray drew the agents its slices had started as if it had started them.
    describe(`of agents its riders started`, () => {
        const by = (id: string, starter: string, over: Partial<FleetAgent> = {}): FleetAgent => working(id, { startedBy: `agent:${starter}`, ...over });
        // Each drawn line as [row, depth, starter, says "via"].
        const lines = (tray: ReturnType<typeof trayOf>) => [...(tray?.lines ?? [])].map(([id, line]) => [id, line.depth, line.starter.id, line.via]);

        it(`nests a row under its starter's in the same section, and names a starter whose row is elsewhere`, () => {
            const riders = [by(`a1`, `a`), by(`b1`, `b`), by(`a`, `root`), child(`b`, `root`), child(`b2`, `b`), child(`leaf`, `a`, asking)];
            const shut = trayOf(riders, at({ selected: `b2` }));
            expect([ids(shut?.asks), ids(shut?.lead), ids(shut?.tail)]).toEqual([[`leaf`], [`b1`, `a`, `a1`], [`b2`]]);
            expect(lines(shut)).toEqual([[`leaf`, 0, `a`, true], [`b1`, 0, `b`, true], [`a1`, 1, `a`, false], [`b2`, 0, `b`, true]]);
            const opened = trayOf(riders, at({ opened: new Set([FINISHED_FOLD]) }));
            expect([ids(opened?.tail), lines(opened).at(-1)]).toEqual([[`b`, `b2`], [`b2`, 1, `b`, false]]);
        });

        it(`steps in twice at most, and draws rows naming each other as starters once each`, () => {
            const chain = trayOf([by(`a`, `root`), by(`b`, `a`), by(`c`, `b`), by(`d`, `c`)], at());
            expect(lines(chain)).toEqual([[`b`, 1, `a`, false], [`c`, 2, `b`, false], [`d`, 2, `c`, true]]);
            expect(ids(trayOf([by(`x`, `y`), by(`y`, `x`)], at())?.lead)).toEqual([`x`, `y`]);
        });

        it(`names whom a stop group reports to: the card, and each slice in its own box that started some of it`, () => {
            const spent = [limited(`x`, `root`), limited(`x1`, `x`), limited(`far`, `x`, { sandboxId: `box-b` }), limited(`x2`, `x`)];
            expect(ids(reportsTo(spent, startersIn(spent), working(`root`)))).toEqual([`root`, `x`]);
        });
    });
});

it(`counts a family's agents, only those at work as running`, () => {
    const waits = [
        limited(`held`, `p`, { next: { kind: `rerun`, at: 9_000 } }),
        child(`watch`, `p`, { awaitingWake: true }),
        child(`boss`, `p`, { subagents: { running: 2, total: 2 } }),
        child(`draft`, `p`, { status: `draft` }),
        child(`landing`, `p`, { status: `landing` }),
        child(`stopping`, `p`, { status: `stopping` }),
    ];
    expect(trayCount([...waits, working(`w`)], [session(`queued`, { status: `pending` }), session(`s`)])).toEqual({ total: 9, running: 2 });
    expect(trayCount([])).toBeUndefined();
});
