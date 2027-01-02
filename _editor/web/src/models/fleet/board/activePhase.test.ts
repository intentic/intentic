import { childAgent, fleetAgent as card, idsOf } from "../../../testing/fleetAgent";
import { NO_ATTENTION } from "../../agent-status/agentStatus-lanes";
import { type FleetAgent, laneGroups } from "../useAgents-fleet";
import { activeGroups, ownReading } from "./activePhase";
import { cardKey, foldChildren, steadyFold } from "./childFold";

// A twenty-card lane sorted by "drafts, then turn start" interleaved a draft, a running turn, a message booked for 3am and
// another running turn, and read as no order at all (2026-10-26).
const running = (startedAt: number): Partial<FleetAgent> => ({ status: `running`, startedAt });
const booked = (at: number): Partial<FleetAgent> => ({ status: `idle`, next: { kind: `send`, at, count: 1 } });
const resend = (at: number): Partial<FleetAgent> => ({ status: `error`, failureCode: `rate_limit`, next: { kind: `rerun`, at } });
const room = (updatedAt: number): Partial<FleetAgent> => ({ updatedAt, next: { kind: `room` } });
const land = (updatedAt: number): Partial<FleetAgent> => ({ updatedAt, next: { kind: `land`, after: `other`, count: 1 } });
const draft = (draftAt: number): Partial<FleetAgent> => ({ status: `draft`, updatedAt: 0, draftAt });

it(`orders Active: working newest started first, then what goes by itself as a timetable, then drafts newest first`, () => {
    const cards: Record<string, Partial<FleetAgent>> = {
        "draft-old": draft(10),
        "land-old": land(100),
        late: booked(9_000),
        "draft-new": draft(30),
        "room-new": room(300),
        // A turn's clock never moves while it streams, and one in flight is working whatever is booked behind it.
        "run-old": { ...booked(1), ...running(100), updatedAt: 99_000 },
        watch: { awaitingWake: true, watches: [{ id: `w`, note: `ci`, intervalSeconds: 60, deadlineAt: 5_000 }] },
        "room-old": room(100),
        soon: resend(2_000),
        // Held for an internet connection, dated from when that dropped: no instant says when it goes.
        offline: { status: `error`, updatedAt: 200, next: { kind: `rerun`, at: 1, offline: true } },
        "run-new": running(300),
        "land-new": land(300),
    };
    const lane = laneGroups(Object.entries(cards).map(([id, over]) => card(id, over))).active;
    expect(activeGroups(lane).map((group) => [group.phase, idsOf(group.cards)])).toEqual([
        [`working`, [`run-new`, `run-old`]],
        [`next`, [`room-old`, `room-new`, `soon`, `watch`, `late`, `land-new`, `offline`, `land-old`]],
        [`draft`, [`draft-new`, `draft-old`]],
    ]);
});

describe(`a family's place in Active`, () => {
    const fold = (parent: Partial<FleetAgent>, ...children: Partial<FleetAgent>[]) =>
        foldChildren(laneGroups([card(`p`, { updatedAt: 500, ...parent }), ...children.map((over, at) => childAgent(`c${at}`, `p`, over)), card(`b`, booked(5_000)), card(`r`, running(100))]));

    it(`is its most urgent work: working while any child works, else up next at the child's re-run`, () => {
        const held = fold({}, resend(9_000));
        const reading = (agent: FleetAgent) => held.families.get(cardKey(agent)) ?? ownReading(agent);
        expect(activeGroups(held.lanes.active, (agent) => reading(agent).phase).map((group) => idsOf(group.cards))).toEqual([[`r`], [`b`, `p`]]);
        expect(idsOf(fold({}, resend(9_000), running(300)).lanes.active)).toEqual([`p`, `r`, `b`]);
        expect(fold(booked(9_000), running(300)).families.get(`p`)).toEqual({ phase: `working`, startedAt: 300, goesAt: 9_000 });
    });

    it(`keeps a watched parent up next when its child stops, and counts only live turns when work resumes`, () => {
        const parent: Partial<FleetAgent> = {
            ...resend(9_000),
            awaitingWake: true,
            watches: [{ id: `w`, note: `ci`, intervalSeconds: 60, deadlineAt: 6_000 }],
        };
        const stopped: Partial<FleetAgent> = { status: `error`, failureCode: `rate_limit`, updatedAt: 600 };
        const waiting = steadyFold(fold(parent, running(300)), fold(parent, stopped));
        expect(waiting.families.get(`p`)).toEqual({ phase: `next`, startedAt: Infinity, goesAt: 6_000 });
        const asking = { ...running(700), attention: { ...NO_ATTENTION, question: true } };
        expect(fold(parent, stopped, asking).families.get(`p`)).toEqual({ phase: `working`, startedAt: 700, goesAt: 6_000 });
    });

    it(`moves when a child runs into a spent allowance, though no card did`, () => {
        const after = steadyFold(fold({}, running(300)), fold({}, resend(9_000)));
        expect(after.families.get(`p`)?.phase).toBe(`next`);
    });
});
