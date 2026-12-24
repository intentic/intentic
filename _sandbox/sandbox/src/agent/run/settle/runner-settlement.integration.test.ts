import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import type { ConversationWorktree } from "../../../conversations/worktrees/worktrees.js";
import { testConfig } from "../../../env.config.testing.js";
import { collect } from "../../../harness/route-client.testing.js";
import { gitOut, realCheckout } from "../../../harness/route-fakes.testing.js";
import { recordingTurnStores, services } from "../../../harness/route-services.testing.js";
import { COMMAND_RUNS_FILE } from "../../../logs/log-files.js";
import type { CommandRunLine } from "../../../logs/command-runs-log.js";
import { logsRoot } from "../../../seams/logs-root.js";
import { streamAgent } from "../stream-agent.js";

// A runner turn settled on the parent: the parent's own path (streamAgent through the runner placement), with only the
// runner's end replaced by the frames a runner relays, so every record lands in the parent's stores as a local turn's.

// What the runner relays for the turn under test; the dispatch below hands it over as the relay would. `delivered` is
// what the runner's branch brings into the mirror, which the dispatch delivers before it relays the turn's `done`.
let relayed: readonly AgentEvent[] = [];
let delivered: Readonly<Record<string, string>> = {};
jest.doMock("../placement/runner-child-note.js", () => ({
    async *dispatchToRunner (_services: unknown, _input: unknown, _runner: unknown, worktree: ConversationWorktree): AsyncGenerator<AgentEvent> {
        for (const frame of relayed) {
            if (frame.kind === "done") {
                await deliver(worktree.cwd);
            }
            yield frame;
        }
    },
}));

// The runner's commit of what its turn left, landed in the mirror as advanceMirror leaves it.
const deliver = async (mirror: string): Promise<void> => {
    if (Object.keys(delivered).length === 0) {
        return;
    }
    for (const [path, text] of Object.entries(delivered)) {
        await mkdir(join(mirror, path, ".."), { recursive: true });
        await writeFile(join(mirror, path), text);
    }
    await gitOut(mirror, "add", "-A");
    await gitOut(mirror, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "runner: what the turn left");
};

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

// The parent's services, every turn record caught, its history (where the command record goes) in a folder of its own.
const parent = async (id: string) => {
    const made = await realCheckout(id);
    const historyRoot = await mkdtemp(join(tmpdir(), "runner-settle-history-"));
    tempDirs.push(made.root, historyRoot);
    const recorded = recordingTurnStores();
    const s = services({
        ...recorded.overrides,
        config: { ...testConfig, historyRoot },
        git: { sync: async () => ({ status: "current" }) },
        agentWorktrees: made.worktrees,
        runners: unstubbed<Services["runners"]>("runners", { enrolled: async () => true }),
    });
    return { s, writes: recorded.writes, historyRoot };
};

// The parent's side of one runner turn relaying `frames`, over what the runner's branch delivers.
const settled = async (conversationId: string, frames: readonly AgentEvent[], delivers: Readonly<Record<string, string>> = {}) => {
    const made = await parent(conversationId);
    relayed = frames;
    delivered = delivers;
    const heard = await collect(streamAgent(made.s, { prompt: "go", conversationId, placement: { kind: "runner", id: "r-1" } }, undefined));
    return { ...made, heard };
};

// A runner's whole turn as it relays it: attributed to the account this sandbox lent, a command that failed, an edit
// proved by a check after it, a push, the allowance it read, and its bill.
const runnerTurn = (root: string): AgentEvent[] => [
    { kind: "session", sessionId: "s-remote", account: "lent" },
    { kind: "init", model: "claude-opus-4-1" },
    { kind: "plan", text: "edit, then test", requestId: "p-1" },
    { kind: "delta", text: "on it" },
    { kind: "tool_call", id: "x", name: "Bash", category: "execute", status: "in_progress", target: "cargo build" },
    { kind: "tool_call_update", id: "x", status: "failed", exitCode: 101, content: [{ type: "text", text: "error[E0425]: cannot find value `x`\n--- [exit 101, 1s]" }] },
    { kind: "tool_call", id: "e", name: "Edit", category: "edit", status: "completed", locations: [{ path: join(root, "app.ts") }] },
    { kind: "tool_call", id: "t", name: "Bash", category: "execute", status: "in_progress", target: "pnpm test" },
    { kind: "tool_call_update", id: "t", status: "completed", content: [{ type: "text", text: "--- [exit 0, 1s]" }] },
    { kind: "tool_call", id: "g", name: "Bash", category: "execute", status: "in_progress", target: "git push origin agent/feature" },
    { kind: "tool_call_update", id: "g", status: "completed", content: [{ type: "text", text: "--- [exit 0, 1s]" }] },
    {
        kind: "allowance_usage",
        account: "lent",
        groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 0.4, resetsAt: 2_000_000 }]),
    },
    { kind: "usage", account: "lent", costUsd: 0.25, inputTokens: 1_000, outputTokens: 200, numTurns: 3, durationMs: 4_000 },
    { kind: "done" },
];

test("a runner turn lands its ledger row, activity rows, command record, proof, reach and allowance re-read on the parent", async () => {
    const frames = runnerTurn(WORKSPACE_ROOT);
    const { s, writes, historyRoot, heard } = await settled("runner-settled", frames);

    // The relay is passed on whole: settling it changes no frame.
    expect(heard.slice(-frames.length)).toStrictEqual(frames);
    expect(writes.usage).toHaveLength(1);
    expect(writes.usage[0]).toMatchObject({
        provider: "claude",
        account: "lent",
        model: "claude-opus-4-1",
        harness: "native",
        runtime: "claude-code",
        outcome: "ok",
        conversationId: "runner-settled",
        sessionId: "s-remote",
        turns: 3,
        inputTokens: 1_000,
        outputTokens: 200,
        costUsd: 0.25,
        durationMs: 4_000,
        verification: "verified",
        check: "pnpm test",
        filesEdited: 1,
    });
    const turnId = writes.usage[0]?.turnId;
    expect(turnId).toEqual(expect.any(String));
    // One turn's rows, joined by its id and stamped with the lent account.
    expect(writes.activity.map((row) => row.type)).toStrictEqual(["turn.started", "turn.plan", "turn.completed"]);
    expect(writes.activity.every((row) => row.turnId === turnId && row.account === "lent" && row.conversationId === "runner-settled")).toBe(true);
    // The allowance the runner read is filed under the lent account, and the turn's settle re-reads that account.
    expect(writes.headroomRecords).toMatchObject([
        { provider: "claude", account: "lent", usage: { groups: [{ id: "plan", windows: [{ id: "plan:5h", utilization: 0.4 }] }] } },
    ]);
    expect(writes.headroomRefreshes).toContainEqual({ scope: { providers: ["claude"], account: "lent" }, maxAgeMs: 10_000 });
    // The answer settles what the lent account was refused before it.
    expect(writes.refusalsCleared).toContainEqual(expect.objectContaining({ provider: "claude", account: "lent", model: "claude-opus-4-1" }));
    // Proof and reach on the parent's card.
    expect(s.agents.entry("runner-settled")?.proof).toMatchObject({ verification: "verified", check: "pnpm test" });
    expect(s.agents.entry("runner-settled")?.reach).toMatchObject({ published: [{ remote: "origin", branch: "agent/feature" }] });
    // The command record: the failure, then the turn's line.
    // SAFETY: every line of the record is one appendCommandRuns wrote, which writes only CommandRunLine values.
    const lines = (await readFile(join(logsRoot(historyRoot), COMMAND_RUNS_FILE), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as CommandRunLine);
    expect(lines).toMatchObject([
        { kind: "failure", conversationId: "runner-settled", turnId, program: "cargo build", exit: 101, runtime: "claude-code", model: "claude-opus-4-1" },
        { kind: "turn", conversationId: "runner-settled", turnId, failed: 1, ran: { "git push": 1, "pnpm test": 1 } },
    ]);
});

// The runner ran nothing (offline, its sync failed, the link dropped as the turn was sent), and only the relay spoke: no
// record of a turn, so the turn that does run instead is the only one on the books.
test("a turn the runner never took settles nothing on the parent", async () => {
    const { s, writes } = await settled("runner-never-ran", [
        { kind: "agent_status", key: "runner-link", text: "Reconnecting to the runner…" },
        { kind: "agent_notice", level: "warning", text: "The runner's link dropped." },
        { kind: "agent_status", key: "runner-link", text: null },
        { kind: "error", message: "The turn never reached the runner. Nothing ran there." },
        { kind: "done" },
    ]);

    expect([writes.usage, writes.activity, writes.headroomRefreshes]).toStrictEqual([[], [], []]);
    expect(s.agents.entry("runner-never-ran")?.proof).toBeUndefined();
});

// A failure's hold is decided where the runner's frame arrives (remote-failure.ts); the settle holds nothing and does
// not reset the stop ladder, while the ledger still files the failed turn.
test("a runner turn that failed is filed as an error, with the hold left to the relay", async () => {
    const { writes } = await settled("runner-failed", [
        { kind: "session", sessionId: "s-f", account: "lent" },
        { kind: "delta", text: "starting" },
        { kind: "error", code: "provider-outage", message: "the provider is down" },
        { kind: "done" },
    ]);

    expect(writes.usage).toMatchObject([{ outcome: "error", errorCode: "provider-outage", account: "lent", conversationId: "runner-failed" }]);
    expect(writes.activity.map((row) => row.type)).toStrictEqual(["turn.started", "turn.error", "turn.completed"]);
});

// A runner turn cut before its result (the runner restarted, its Docker engine died, it never came back) relays no
// usage frame: what its requests counted, relayed as they counted it, is what it is booked at (runner-spend.ts).
test("a runner turn cut before its result books what its requests counted, on its ledger row and its conversation's totals", async () => {
    const { s, writes, heard } = await settled("runner-cut", [
        { kind: "session", sessionId: "s-cut", account: "lent" },
        { kind: "delta", text: "working" },
        { kind: "spend", stream: "s1", inputTokens: 46, outputTokens: 2_500, cacheReadTokens: 180_000, cacheCreationTokens: 6_000 },
        { kind: "error", message: "The runner no longer holds this turn: it restarted while the link was down." },
        { kind: "done" },
    ]);

    // Said ahead of the turn's end, as a local stream's owed frame is.
    const counted = { inputTokens: 46, outputTokens: 2_500, cacheReadTokens: 180_000, cacheCreationTokens: 6_000 };
    expect(heard.slice(-2)).toStrictEqual([{ kind: "usage", account: "lent", ...counted }, { kind: "done" }]);
    // Unpriced, since nothing priced it before the result that never came.
    expect(writes.usage).toMatchObject([{ outcome: "error", account: "lent", turns: 1, ...counted, costUsd: 0, costKnown: false }]);
    expect(s.agents.entry("runner-cut")?.totals).toMatchObject({ inputTokens: 46, outputTokens: 2_500 });
});

// A turn that edits only by shell: no edit call names the file, and the runner's delivered branch is what says it.
const shell = (id: string, target: string): AgentEvent[] => [
    { kind: "tool_call", id, name: "Bash", category: "execute", status: "in_progress", target },
    { kind: "tool_call_update", id, status: "completed", content: [{ type: "text", text: "--- [exit 0, 1s]" }] },
];
const WROTE = shell("s", "sed -i s/one/two/ src/parse.ts");
const DELIVERED = { "src/parse.ts": "two\n" };

test.each([
    ["proven by the check that ran last", [...WROTE, ...shell("t", "pnpm test")], DELIVERED, { filesEdited: 1, verification: "verified", check: "pnpm test" }],
    ["unproven when no check ran after the command that could have written it", WROTE, DELIVERED, { filesEdited: 1, verification: "unproven" }],
    // A runner that delivered nothing before the stream ended moves no head: the edit calls alone speak.
    ["not edited when the runner delivered nothing", WROTE, {}, { filesEdited: 0, verification: "no-code" }],
] as const)("a file a runner turn wrote through the shell reads as %s", async (_as, commands, delivers, row) => {
    const { writes } = await settled("runner-shell", [{ kind: "session", sessionId: "s-sh", account: "lent" }, { kind: "delta", text: "rewriting" }, ...commands, { kind: "done" }], delivers);
    expect(writes.usage).toMatchObject([row]);
});
