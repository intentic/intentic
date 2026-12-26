import { agentWordsOf } from "@intentic/sandbox-contract/events/agent-words";
import { pino } from "pino";
import { childActor } from "../../../auth/principal.js";
import { opt } from "../../../opt.js";
import type { DomainEventMap } from "../../../seams/domain-events.js";
import { type FakeTurns, fakeTurns } from "../../../seams/turn-starter.testing.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { type ChildReportDeps, reportChildTurn } from "../child-report.js";
import { haltConversation, liftHalt } from "../../../conversations/actor/conversation-halt.js";
import { openSpawnedChild, resetSubagents, settleSpawnedChild, waitForSubagent } from "../subagents.js";

// A child's ending reaches its parent once, and only when it is the parent's news.

const logger = pino({ level: "silent" });

// One fleet's actors, which hold the children and the waits every report reads.
const actors = memoryFleet().conversations;

interface Doors extends FakeTurns {
    readonly deps: ChildReportDeps;
}

const doorsOf = (
    over: {
        live?: boolean;
        busy?: number;
        parentArchived?: boolean;
        entries?: Record<string, { startedBy?: string; title?: string; fresh?: { of: string; kind: "review" | "test" | "ask" } }>;
        killNote?: ChildReportDeps["killNote"];
        landingOf?: ChildReportDeps["landingOf"];
    } = {},
): Doors => {
    const entries: Record<string, { startedBy?: string; title?: string; fresh?: { of: string; kind: "review" | "test" | "ask" } }> = {
        "parent-1": { title: "Refactor the parser" },
        "sub-1": { startedBy: childActor("parent-1"), title: "Port the tests" },
        ...over.entries,
    };
    // The parent filed away is the admission's to turn the report from, as it turns every word nobody sent.
    const turns = fakeTurns({ live: over.live === true, archived: over.parentArchived === true, ...opt("busy", over.busy) });
    return Object.assign(turns, {
        deps: {
            doors: { turns: turns.turns },
            logger,
            conversations: actors,
            entryOf: (conversationId: string) => entries[conversationId],
            profileOf: (conversationId: string) => (entries[conversationId] === undefined ? undefined : { agent: "claude", model: "opus" }),
            killNote: over.killNote ?? (async () => undefined),
            landingOf: over.landingOf ?? (() => undefined),
        },
    });
};

const settledOf = (over: Partial<DomainEventMap["run.settled"]> = {}): DomainEventMap["run.settled"] => ({
    conversationId: "sub-1",
    run: "run-1",
    actor: childActor("parent-1"),
    speaker: { kind: "agent", conversationId: "parent-1" },
    failure: undefined,
    closing: "Ported all 12 tests; they pass.",
    ...over,
});

describe("a spawned child's report", () => {
    beforeEach(() => resetSubagents(actors));

    it("carries the result a child spawned with a schema handed back, asked of a failed or stopped turn as one that did not finish", async () => {
        const asked: [string, boolean][] = [];
        const doors = doorsOf();
        const deps: ChildReportDeps = { ...doors.deps, resultOf: (_child, closing, whole) => {
            asked.push([closing, whole]);
            return { json: '{"tests": 12}' };
        } };
        await reportChildTurn(deps, settledOf());
        await reportChildTurn(deps, settledOf({ failure: "Provider refused." }));
        await reportChildTurn(deps, settledOf({ stopped: true }));
        expect(asked.map(([, whole]) => whole)).toEqual([true, false, false]);
        expect(doors.started[0]?.prompt).toContain('```json\n{"tests": 12}\n```');
        expect(doors.started[1]?.prompt).toContain("The turn failed: Provider refused.");
        expect(doors.started[1]?.prompt).toContain('```json\n{"tests": 12}\n```');
        const missing = doorsOf();
        await reportChildTurn({ ...missing.deps, resultOf: () => ({ missing: "It ended without calling its result tool." }) }, settledOf());
        expect(missing.started[0]?.prompt).toContain("It ended without calling its result tool.");
    });

    it("tells the parent a killed child can be continued, in place of a bare failure", async () => {
        const asked: [string, string][] = [];
        const doors = doorsOf({
            killNote: async (childId, failure) => {
                asked.push([childId, failure]);
                return "Killed when the sandbox ran out of memory. Its session is intact.";
            },
        });
        await reportChildTurn(doors.deps, settledOf({ failure: "Claude Code process terminated by signal SIGKILL", closing: "Halfway through." }));
        expect(asked).toEqual([["sub-1", "Claude Code process terminated by signal SIGKILL"]]);
        expect(doors.started[0]?.prompt).toContain("Halfway through.\n\nKilled when the sandbox ran out of memory. Its session is intact.");
        expect(doors.started[0]?.prompt).not.toContain("The turn failed");
    });

    it("wakes a parent whose turn is over with the child's own answer, drawn as the child's", async () => {
        const doors = doorsOf();
        await reportChildTurn(doors.deps, settledOf());
        expect(doors.started).toHaveLength(1);
        const wake = doors.started[0];
        expect(wake).toMatchObject({ conversationId: "parent-1", agent: "claude", model: "opus" });
        expect(agentWordsOf(wake?.prompt ?? "")).toMatchObject({ kind: "child", from: "sub-1", title: "Port the tests" });
        expect(wake?.prompt).toContain("Ported all 12 tests; they pass.");
    });

    it("lands in a parent's live turn in the sandbox's voice", async () => {
        const doors = doorsOf({ live: true });
        await reportChildTurn(doors.deps, settledOf());
        expect(doors.steers).toMatchObject([{ voice: "sandbox" }]);
        expect(doors.started).toEqual([]);
    });

    // Told only "failed", a parent hands the task to another agent while the sandbox re-runs it: the same work twice.
    it("says with a failure that the sandbox runs the same turn again by itself, and when", async () => {
        const doors = doorsOf();
        await reportChildTurn(
            doors.deps,
            settledOf({ failure: "You've hit your usage limit.", closing: "Halfway through.", rerun: { at: Date.UTC(2026, 8, 26, 15, 38) / 1000 } }),
        );
        // The re-run leads, so the parent reads that the child is paused, not finished, before it reads the failure.
        expect(doors.started[0]?.prompt).toMatch(/Paused, not finished\. .*at 15:38 UTC/u);
    });

    it("stays quiet when a parked wait of the parent's already took the ending", async () => {
        openSpawnedChild(
            { conversationId: "parent-1", conversations: actors, subagentsDir: undefined },
            { id: "sub-1", description: "port" },
        );
        const parked = waitForSubagent(actors, "parent-1", { target: "sub-1", until: ["finished"], timeoutMs: 5_000 });
        settleSpawnedChild(actors, "sub-1", { status: "completed", report: "done" });
        await parked;
        const doors = doorsOf();
        await reportChildTurn(doors.deps, settledOf());
        expect(doors.started).toEqual([]);
    });

    // The other direction of the rule above: a report the parent already read is not handed over again by its next wait.
    it("a report said into the parent's turn is not returned again by the parent's next wait", async () => {
        openSpawnedChild(
            { conversationId: "parent-1", conversations: actors, subagentsDir: undefined },
            { id: "sub-1", description: "port" },
        );
        settleSpawnedChild(actors, "sub-1", { status: "completed", report: "done" });
        const doors = doorsOf({ live: true });
        await reportChildTurn(doors.deps, settledOf());
        expect(doors.steers).toHaveLength(1);
        await expect(waitForSubagent(actors, "parent-1", { until: ["finished"], timeoutMs: 1_000 })).resolves.toEqual({
            outcome: "unknown-target",
            matched: expect.objectContaining({ id: "sub-1", status: "completed" }),
        });
    });

    it("a report still queued behind a turn that takes no words is left to the parent's wait, which has not read it", async () => {
        openSpawnedChild(
            { conversationId: "parent-1", conversations: actors, subagentsDir: undefined },
            { id: "sub-1", description: "port" },
        );
        settleSpawnedChild(actors, "sub-1", { status: "completed", report: "done" });
        const doors = doorsOf({ busy: 1 });
        await reportChildTurn(doors.deps, settledOf());
        expect(doors.queued).toHaveLength(1);
        await expect(waitForSubagent(actors, "parent-1", { until: ["finished"], timeoutMs: 1_000 })).resolves.toEqual({
            outcome: "finished",
            matched: expect.objectContaining({ id: "sub-1", status: "completed" }),
        });
    });

    // 2026-10-17: a child its parent cancelled reached the parent as having finished.
    it("says a child that was stopped was stopped, not that it finished", async () => {
        const doors = doorsOf();
        await reportChildTurn(doors.deps, settledOf({ stopped: true }));
        expect((doors.started[0]?.prompt ?? "").split("\n", 1)[0]).toMatch(/was stopped\.$/u);
    });

    // 2026-11-24: each sign-in renewal told an orchestrator its slice had failed, and a second later that it was working again.
    it("reads a refused sign-in the sandbox renews and re-runs by itself as a pause, not a failure", async () => {
        const fleet = memoryFleet();
        await fleet.conversations.send("sub-1", { kind: "turn-held", held: { input: { conversationId: "sub-1", prompt: "Port the tests" }, reason: "auth", ran: true } }).settled;
        const doors = doorsOf();
        await reportChildTurn({ ...doors.deps, conversations: fleet.conversations }, settledOf({ failure: "Failed to authenticate: OAuth token revoked." }));
        expect(doors.started[0]?.prompt).toContain("Paused, not finished.");
    });

    // 2026-11-24: a slice whose subagent its orchestrator cancelled from above was woken by that subagent's stopped ending.
    it("starts no turn on a resting parent for a child a cancel stopped, which it did not ask to hear", async () => {
        haltConversation(actors, "sub-1", "agent");
        try {
            const resting = doorsOf();
            await reportChildTurn(resting.deps, settledOf({ stopped: true }));
            expect(resting.started).toEqual([]);
        } finally {
            liftHalt(actors, "sub-1");
        }
    });

    // A review or test a person opened on the parent's work hangs under it like a child: its findings go to the parent to
    // fix, from the person's own turn in its chat as from one the sandbox re-ran.
    it.each(["review", "test"] as const)("reports a %s a person opened on the parent's work to it, whoever started its turn", async (kind) => {
        const doors = doorsOf({ entries: { "sub-1": { title: "Code review", fresh: { of: "parent-1", kind } } } });
        await reportChildTurn(doors.deps, settledOf({ actor: "owner@example.com" }));
        await reportChildTurn(doors.deps, settledOf({ actor: undefined, run: "run-2" }));
        expect(doors.started.map((started) => started.conversationId)).toEqual(["parent-1", "parent-1"]);
        expect(agentWordsOf(doors.started[0]?.prompt ?? "")).toMatchObject({ kind: "child", from: "sub-1", review: kind });
    });

    const PERSON = "owner@example.com";

    // 2026-12-25: a message from another conversation woke a finished child, whose land then clashed with its parent's
    // checkout: its chat said the parent was told, nobody had told it, and the clash went to the owner's board instead.
    it.each([PERSON, childActor("another-1")])("tells the parent of a clash a turn %s started left on its checkout, and nothing else of that turn", async (actor) => {
        const doors = doorsOf({ landingOf: () => "Its changes clash with the edits in your checkout." });
        const deps: ChildReportDeps = { ...doors.deps, clashes: (id) => id === "sub-1" };
        await reportChildTurn(deps, settledOf({ actor }));
        expect(doors.started.map((started) => started.conversationId)).toEqual(["parent-1"]);
        const prompt = doors.started[0]?.prompt ?? "";
        expect(prompt).toContain("Its changes clash with the edits in your checkout.");
        expect(prompt).toContain("You did not start this turn");
        expect(prompt).not.toContain("Ported all 12 tests");
        // One that failed or was stopped landed nothing: the clash still on the record is an older one.
        await reportChildTurn(deps, settledOf({ actor, run: "run-2", failure: "Provider refused." }));
        await reportChildTurn(deps, settledOf({ actor, run: "run-3", stopped: true }));
        expect(doors.started).toHaveLength(1);
    });

    it.each<[string, Parameters<typeof doorsOf>[0], string | undefined, number]>([
        // A daemon-started turn (a watch's wake, a resumed turn) is still the child's work for its parent.
        ["a turn the daemon started on the child", {}, undefined, 1],
        ["a turn a person started in the child's own chat", {}, PERSON, 0],
        ["a person's own ask on the parent's work", { entries: { "sub-1": { fresh: { of: "parent-1", kind: "ask" } } } }, PERSON, 0],
        ["a review whose origin is gone", { entries: { "sub-1": { fresh: { of: "gone-1", kind: "review" } } } }, PERSON, 0],
        ["a conversation nobody spawned", { entries: { "sub-1": { title: "Started by a person" } } }, undefined, 0],
        ["a child whose parent is filed away", { parentArchived: true }, childActor("parent-1"), 0],
    ])("on %s, wakes the parent as often as it is its news", async (_what, over, actor, wakes) => {
        const doors = doorsOf(over);
        await reportChildTurn(doors.deps, settledOf({ actor }));
        expect(doors.started).toHaveLength(wakes);
    });
});
