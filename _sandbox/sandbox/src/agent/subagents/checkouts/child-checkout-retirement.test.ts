import { createHoldingsIndex, type Share } from "../../../conversations/actor/conversation-holdings.js";
import { ROSTER } from "../../../conversations/actor/subagent-roster.js";
import { isolatedAgent } from "../../../conversations/registry/agents-store.testing.js";
import type { ChildRecord } from "../children.js";
import { CHILDREN } from "../child-records.js";
import { drivenTurn } from "../child-spec.js";
import { retireIdleChildCheckouts } from "./child-checkout-retirement.js";

const NOW = 10_000_000;
const shares = new Map<string, Share>();
const holdings = createHoldingsIndex((holder, create) => {
    let share = shares.get(holder);
    if (share === undefined && create) {
        share = new Map();
        shares.set(holder, share);
    }
    return share;
}).holdings;
afterEach(() => {
    holdings(CHILDREN).clear();
    holdings(ROSTER).clear();
    shares.clear();
});
const makeKid = (overrides: Partial<ChildRecord> = {}): ChildRecord =>
    // SAFETY: the retirement tests exercise only the fields it reads; all other child state is irrelevant here.
    ({
        spec: { prompt: "task", provider: "claude", model: "sonnet" },
        depth: 1,
        startedAt: 0,
        turn: undefined,
        messageHeld: false,
        ...overrides,
    }) as ChildRecord;

const servicesFor = (ids: readonly string[], overrides: { readonly standing?: Record<string, string>; readonly running?: readonly string[] } = {}) => {
    for (const [index, id] of ids.entries()) {
        holdings(CHILDREN).hold("parent", id, makeKid());
        // SAFETY: this fixture supplies the roster fields used by the sweep; no turn methods are called.
        holdings(ROSTER).hold("parent", id, { id, kind: "spawned", conversationId: "parent", status: "completed", startedAt: 0, endedAt: NOW - (ids.length - index) * 10_000, activityAt: NOW, turn: {} } as never);
    }
    const retired: string[] = [];
    const entries = new Map(ids.map((id) => [id, isolatedAgent([{ repo: "root", base: "a".repeat(40) }], { id })]));
    // SAFETY: each exercised service method is supplied and every omitted method is outside the tested retirement path.
    const services = {
        conversations: {
            holdings,
            running: (id: string) => overrides.running?.includes(id) ?? false,
            // Nothing holds it: the retire's lease is granted.
            send: () => ({ reply: true }),
            state: () => undefined,
            withLandLock: async <T>(_id: string, task: () => Promise<T>) => task(),
        },
        agents: {
            list: () => ids.map((id) => ({ id, queue: { items: [] } })),
            get: (id: string) => (ids.includes(id) ? { id, queue: { items: [] } } : undefined),
            entry: (id: string) => entries.get(id),
            standingOf: (id: string) => overrides.standing?.[id] ?? "idle",
        },
        agentWorktrees: {
            presence: async (id: string) => (retired.includes(id) ? "restorable" : "present"),
            retire: async (id: string) => void retired.push(id),
        },
        logger: { warn: () => undefined },
    } as never;
    return { services, retired };
};

describe("idle child checkout retirement", () => {
    it("waits through the grace, then retires oldest idle children first", async () => {
        const { services, retired } = servicesFor(["older", "newer"]);
        expect(await retireIdleChildCheckouts(services, { now: NOW, graceMs: 30_000 })).toBe(0);
        expect(retired).toEqual([]);
        expect(await retireIdleChildCheckouts(services, { now: NOW + 10_000, graceMs: 30_000 })).toBe(1);
        expect(await retireIdleChildCheckouts(services, { now: NOW + 20_000, graceMs: 30_000 })).toBe(1);
        expect(retired).toEqual(["older", "newer"]);
    });

    it("leaves a live, waiting, asking, running, or unlanded child checkout alone", async () => {
        const { services, retired } = servicesFor(["live", "waiting", "asking", "running", "unlanded", "eligible"], { running: ["running"], standing: { unlanded: "ready" } });
        holdings(CHILDREN).get("live")!.turn = drivenTurn(true);
        holdings(CHILDREN).get("waiting")!.startHold = { kind: "seat", order: 1 };
        holdings(CHILDREN).get("asking")!.messageHeld = true;
        expect(await retireIdleChildCheckouts(services, { now: NOW, graceMs: 0 })).toBe(1);
        expect(retired).toEqual(["eligible"]);
    });

    it("stops as soon as the disk has enough space", async () => {
        const { services, retired } = servicesFor(["oldest", "next"]);
        expect(
            await retireIdleChildCheckouts(services, {
                now: NOW,
                graceMs: 0,
                enough: async () => retired.length > 0,
            }),
        ).toBe(1);
        expect(retired).toEqual(["oldest"]);
    });
});
