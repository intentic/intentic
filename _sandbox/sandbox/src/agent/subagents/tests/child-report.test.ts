import { agentWordsOf, agentWordsRow } from "@intentic/sandbox-contract/events/agent-words";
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

    it("carries the result a child spawned with a schema handed back, and says why where it handed none", async () => {
        const read: [string, string][] = [];
        const handed = doorsOf();
        await reportChildTurn(
            {
                ...handed.deps,
                resultOf: (childId, closing) => {
                    read.push([childId, closing]);
                    return { json: '{\n  "tests": 12\n}' };
                },
            },
            settledOf(),
        );
        expect(read).toEqual([["sub-1", "Ported all 12 tests; they pass."]]);
        expect(handed.started[0]?.prompt).toContain('Ported all 12 tests; they pass.\n\nResult (it matches the schema you gave it):\n```json\n{\n  "tests": 12\n}\n```');

        const missing = doorsOf();
        await reportChildTurn({ ...missing.deps, resultOf: () => ({ missing: "It ended without calling its result tool." }) }, settledOf({ conversationId: "sub-1" }));
        expect(missing.started[0]?.prompt).toContain("Result: none. It ended without calling its result tool. Ask it for one with send.");
    });

    it("says of a failed or stopped turn that it did not finish, so only a value already handed in goes with the report", async () => {
        const finished: boolean[] = [];
        const resultOf = (_child: string, _closing: string, whole: boolean): { json: string } => {
            finished.push(whole);
            return { json: '{"tests": 12}' };
        };
        const failed = doorsOf();
        await reportChildTurn({ ...failed.deps, resultOf }, settledOf({ failure: "Provider refused." }));
        await reportChildTurn({ ...doorsOf().deps, resultOf }, settledOf({ stopped: true }));
        expect(finished).toEqual([false, false]);
        expect(failed.started[0]?.prompt).toContain('The turn failed: Provider refused.\n\nResult (it matches the schema you gave it):\n```json\n{"tests": 12}\n```');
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

    it("says a child failed, and on what", async () => {
        const doors = doorsOf();
        await reportChildTurn(doors.deps, settledOf({ failure: "usage limit reached", closing: "Halfway through." }));
        const prompt = doors.started[0]?.prompt ?? "";
        expect(agentWordsOf(prompt)).toMatchObject({ failed: true });
        expect(prompt).toContain("Halfway through.");
        expect(prompt).toContain("The turn failed: usage limit reached");
    });

    // Told only "failed", a parent hands the task to another agent while the sandbox re-runs it: the same work twice.
    it("says with a failure that the sandbox runs the same turn again by itself, and when", async () => {
        const doors = doorsOf();
        await reportChildTurn(
            doors.deps,
            settledOf({ failure: "You've hit your usage limit.", closing: "Halfway through.", rerun: { at: Date.UTC(2026, 8, 26, 15, 38) / 1000 } }),
        );
        // The re-run leads, so the parent reads that the child is paused, not finished, before it reads the failure.
        expect(doors.started[0]?.prompt).toContain(
            "Paused, not finished. The sandbox runs this same turn again by itself at 15:38 UTC, and its report reaches you when that ends: do not send it the task again or give the task to another agent meanwhile. To have it not run again, cancel it (the cancel tool, or `agents cancel sub-1`), then decide yourself.\n\nHalfway through.\n\nThe turn failed: You've hit your usage limit.",
        );
    });

    it("carries the head of a long answer and says where the rest is", async () => {
        const doors = doorsOf();
        await reportChildTurn(doors.deps, settledOf({ closing: `${"a".repeat(4_000)}TAIL` }));
        const prompt = doors.started[0]?.prompt ?? "";
        expect(prompt).not.toContain("TAIL");
        // Names the door that hands over the rest, rather than a chat the parent would have to go and read.
        expect(prompt).toContain('… (cut here: wait(target: "sub-1") returns its whole report)');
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
        expect(doors.started[0]?.prompt).toContain(
            "Paused, not finished. The sandbox runs this same turn again by itself shortly, and its report reaches you when that ends: do not send it the task again or give the task to another agent meanwhile. To have it not run again, cancel it (the cancel tool, or `agents cancel sub-1`), then decide yourself.\n\nPorted all 12 tests; they pass.\n\nThe turn failed: Failed to authenticate: OAuth token revoked.",
        );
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

    it("stays quiet for a turn a person started in the child's own chat", async () => {
        const doors = doorsOf();
        await reportChildTurn(doors.deps, settledOf({ actor: "owner@example.com" }));
        expect(doors.started).toEqual([]);
    });

    // A daemon-started turn (a watch's wake, a resumed turn) is still the child's work for its parent.
    it("reports a turn the daemon started on the child", async () => {
        const doors = doorsOf();
        await reportChildTurn(doors.deps, settledOf({ actor: undefined }));
        expect(doors.started).toHaveLength(1);
    });

    // A review or test a person opened on the parent's work hangs under it like a child: they opened it so the work could
    // land, so its findings go to the parent to fix, from the person's own turn in its chat as from one the sandbox re-ran.
    it.each([
        ["review", "Report from a code review opened on your work: `sub-1` (\"Code review\") finished.", "Code review"],
        ["test", "Report from a test pass opened on your work: `sub-1` (\"Code review\") finished.", "Test pass"],
    ] as const)("reports a %s a person opened on the parent's work to it, whoever started its turn", async (kind, opening, who) => {
        const doors = doorsOf({ entries: { "sub-1": { title: "Code review", fresh: { of: "parent-1", kind } } } });
        await reportChildTurn(doors.deps, settledOf({ actor: "owner@example.com" }));
        await reportChildTurn(doors.deps, settledOf({ actor: undefined, run: "run-2" }));
        expect(doors.started.map((started) => started.conversationId)).toEqual(["parent-1", "parent-1"]);
        const prompt = doors.started[0]?.prompt ?? "";
        expect(prompt.split("\n", 1)[0]).toBe(opening);
        expect(prompt).toContain("Ported all 12 tests; they pass.");
        expect(prompt).toContain("fix every finding it left open that holds");
        expect(prompt).not.toContain("subagents tools");
        expect(agentWordsOf(prompt)).toMatchObject({ kind: "child", from: "sub-1", review: kind });
        expect(agentWordsRow(prompt)?.text).toBe(`${who} "Code review" (sub-1) finished.`);
    });

    it("stays quiet for a person's own ask on the parent's work, and for a review whose origin is gone", async () => {
        const ask = doorsOf({ entries: { "sub-1": { title: "My question", fresh: { of: "parent-1", kind: "ask" } } } });
        await reportChildTurn(ask.deps, settledOf({ actor: "owner@example.com" }));
        expect(ask.started).toEqual([]);
        const orphan = doorsOf({ entries: { "sub-1": { title: "Code review", fresh: { of: "gone-1", kind: "review" } } } });
        await reportChildTurn(orphan.deps, settledOf({ actor: "owner@example.com" }));
        expect(orphan.started).toEqual([]);
    });

    it("stays quiet for a conversation nobody spawned, and for a parent filed away", async () => {
        const unspawned = doorsOf({ entries: { "sub-1": { title: "Started by a person" } } });
        await reportChildTurn(unspawned.deps, settledOf({ actor: undefined }));
        expect(unspawned.started).toEqual([]);
        const archived = doorsOf({ parentArchived: true });
        await reportChildTurn(archived.deps, settledOf());
        expect(archived.started).toEqual([]);
    });
});
