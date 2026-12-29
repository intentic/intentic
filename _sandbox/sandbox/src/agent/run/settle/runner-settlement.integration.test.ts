import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import type { ConversationWorktree } from "../../../conversations/worktrees/worktrees.js";
import { testConfig } from "../../../env.config.testing.js";
import { collect } from "../../../harness/route-client.testing.js";
import { gitOut, realCheckout } from "../../../harness/route-fakes.testing.js";
import { recordingTurnStores, services } from "../../../harness/route-services.testing.js";
import type { RunnerClient } from "../../../runners/runner-peer.js";
import { lentToRunner } from "../../../runners/ownership/account-holds.js";
import { COMMAND_RUNS_FILE } from "../../../logs/log-files.js";
import type { CommandRunLine } from "../../../logs/command-runs-log.js";
import { logsRoot } from "../../../seams/logs-root.js";
import type { ConversationTurn } from "../../../seams/turn-starter.js";
import { recordProviderSuccess } from "../../../usage/serviceability/provider-health.js";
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
const parent = async (id: string, extra: Parameters<typeof services>[0] = {}) => {
    const made = await realCheckout(id);
    const historyRoot = await mkdtemp(join(tmpdir(), "runner-settle-history-"));
    tempDirs.push(made.root, historyRoot);
    const recorded = recordingTurnStores();
    const overlaps: { id: string; path: string }[] = [];
    const s = services({
        ...recorded.overrides,
        config: { ...testConfig, historyRoot },
        git: { sync: async () => ({ status: "current" }) },
        agentWorktrees: made.worktrees,
        runners: unstubbed<Services["runners"]>("runners", { enrolled: async () => true }),
        inFlight: unstubbed<Services["inFlight"]>("inFlight", {
            edited: (conversation, path) => {
                overlaps.push({ id: conversation, path });
                return undefined;
            },
        }),
        ...extra,
    });
    return { s, writes: recorded.writes, historyRoot, overlaps };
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
    const { s, writes, historyRoot, heard, overlaps } = await settled("runner-settled", frames);

    expect(overlaps).toContainEqual({ id: "runner-settled", path: "app.ts" });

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

/* A RUNNER'S FAILED TURN IS DECIDED HERE AS A LOCAL ONE IS (runner-failure.ts): held, filed and carried on by this
   sandbox, on what it knows, whatever the runner said it would do. */

const RESETS_AT = Math.floor(Date.now() / 1000) + 3_600;
const session: AgentEvent = { kind: "session", sessionId: "s-r", account: "lent" };
const worked: AgentEvent = { kind: "delta", text: "working" };

afterEach(() => {
    // The outage breaker is one clock per provider for the whole process.
    recordProviderSuccess("claude");
});

// One runner turn that failed: the frame passed on, what the conversation holds after it, what was filed, and the runs
// ended on the runner. `lent` is the account whose token the credential door lent it, as it does before the turn's first request.
const failedThere = async (
    conversationId: string,
    frames: readonly AgentEvent[],
    asked: Partial<ConversationTurn> = {},
    { settings = {}, lent = "lent" }: { readonly settings?: object; readonly lent?: string } = {},
) => {
    lentToRunner("r-1", lent, "token-lent");
    const interrupted: string[] = [];
    const made = await parent(conversationId, {
        sandboxSettings: { get: async () => SandboxSettingsSchema.parse({ workspaceMap: false, ...settings }) },
        runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", {
            client: () =>
                unstubbed<RunnerClient>("runner", {
                    estimateTrim: async () => ({ estimate: { tokens: 100_000, cleared: 20, overhead: 20_000 } }),
                    interrupt: async (ended: { readonly conversationId: string }) => {
                        interrupted.push(ended.conversationId);
                        return { ok: true };
                    },
                }),
        }),
    });
    const turn = async (relays: readonly AgentEvent[], input: Partial<ConversationTurn>): Promise<AgentEvent[]> => {
        relayed = relays;
        delivered = {};
        return collect(streamAgent(made.s, { prompt: "go", conversationId, placement: { kind: "runner", id: "r-1" }, ...input }, undefined));
    };
    const heard = await turn([...frames, { kind: "done" }], asked);
    const held = () => made.s.conversations.state(conversationId)?.resume.held;
    return { ...made, turn, held, interrupted, error: heard.find((frame) => frame.kind === "error") };
};

const limited: AgentEvent = { kind: "error", code: "rate_limit", message: "Claude usage limit reached.", account: "lent" };
const spent: AgentEvent = { kind: "rate_limit_info", status: "rejected", resetsAt: RESETS_AT, account: "lent" };

// 2026-12-27, bunny-qqdm: six chats met one account's limit in the same minute, and the one on a runner alone was left with
// nothing booked, nothing held and nothing filed.
test("a runner turn that met a spent allowance is booked for its reset, and the refusal is filed here", async () => {
    const { error, held, writes } = await failedThere("runner-limit", [session, worked, spent, limited], { model: "opus" }, { settings: { turnBreaks: { limit: "resend" } } });

    expect(error).toMatchObject({ code: "rate_limit", account: "lent", resetsAt: RESETS_AT, autoResume: "scheduled", nextAt: RESETS_AT, held: { ran: true } });
    expect(held()).toMatchObject({ reason: "limit", ran: true, sessionId: "s-r", reopensAt: RESETS_AT, input: { prompt: "go", conversationId: "runner-limit" } });
    expect(writes.providerRefusals).toMatchObject([{ provider: "claude", refusal: { kind: "limit", account: "lent", resetsAt: RESETS_AT } }]);
    expect(writes.headroomRefreshes).toContainEqual({ scope: { providers: ["claude"], account: "lent" }, maxAgeMs: 0 });
    expect(writes.usage).toMatchObject([{ outcome: "error", errorCode: "rate_limit", account: "lent" }]);
});

test("it is held for a press where the answer to a spent allowance is to wait", async () => {
    const { error, held } = await failedThere("runner-limit-wait", [session, spent, limited], {}, { settings: { turnBreaks: { limit: "wait" } } });
    expect(error).toMatchObject({ autoResume: "available", held: { ran: false } });
    expect(error).not.toHaveProperty("nextAt");
    expect(held()).toMatchObject({ reason: "limit", ran: false });
});

test("a limit that was the first thing the runner's runtime said is held and settled all the same", async () => {
    const { held, writes } = await failedThere("runner-limit-first", [{ ...limited, resetsAt: RESETS_AT, held: { ran: false } }]);
    expect(held()).toMatchObject({ reason: "limit", reopensAt: RESETS_AT });
    expect(writes.activity.map((row) => row.type)).toStrictEqual(["turn.started", "turn.error", "turn.completed"]);
});

// The session file is measured and trimmed on the runner. A summary is written from the conversation's record, which no
// runner holds: a session opened there on one would open on nothing.
test("its held turn offers to trim the session where it lives, and no summary though a model is set for one", async () => {
    const { error, held } = await failedThere("runner-limit-ways", [session, worked, { kind: "context_usage", tokens: 400_000, contextWindow: 1_000_000 }, spent, limited], {}, {
        settings: { modelSetups: [{ id: "small", name: "Small", pins: [{ provider: "claude", model: "haiku" }] }], roleSetups: { "handoff-summary": "small" } },
    });
    expect(error).toMatchObject({ held: { ran: true, contextTokens: 400_000 } });
    expect(held()?.handoff).toMatchObject({ suggested: "trim", basis: "size", carry: { tokens: 400_000 }, trim: { tokens: 100_000, cleared: 20 } });
    expect(held()?.handoff?.summary).toBeUndefined();
});

test("new words take the held turn's place, so it is not sent again beside them, and carry the words no model read", async () => {
    const speaker = { kind: "person", email: "ada@example.com" } as const;
    const { held, turn, s } = await failedThere("runner-superseded", [session, spent, limited], { prompt: "first", actor: "ada@example.com", speaker });
    expect(held()).toMatchObject({ reason: "limit", ran: false });

    await turn([session, spent, limited, { kind: "done" }], { prompt: "second", actor: "ada@example.com", speaker });
    expect(held()?.input.prompt).toBe("first\n\nsecond");

    await turn([session, worked, { kind: "done" }], { prompt: "third", actor: "ada@example.com", speaker });
    expect(s.conversations.state("runner-superseded")?.resume.held).toBeUndefined();
});

test("an outage a runner met is retried by this sandbox, whatever the runner had booked for itself", async () => {
    const { error, held } = await failedThere(
        "runner-outage",
        [session, worked, { kind: "error", code: "provider-outage", message: "the provider is down", autoResume: "scheduled", nextAt: 5, retries: { made: 4, max: 5 }, held: { ran: true } }],
        {},
        { settings: { turnBreaks: { outage: "retry" } } },
    );
    expect(error).toMatchObject({ autoResume: "scheduled", retries: { made: 0 } });
    expect(error).not.toMatchObject({ nextAt: 5 });
    expect(held()).toMatchObject({ reason: "outage", ran: true });
});

test("a runtime that died on the runner climbs this conversation's own stop ladder", async () => {
    const died: AgentEvent = { kind: "error", message: "The CLI died.", held: { ran: true }, autoResume: "available" };
    const { error, held } = await failedThere("runner-died", [session, worked, died], {}, { settings: { turnBreaks: { stopped: "retry" } } });
    expect(error).toMatchObject({ message: "The CLI died.", autoResume: "scheduled", nextAt: expect.any(Number), retries: { made: 0 } });
    expect(held()).toMatchObject({ reason: "stopped", ran: true });
});

// The room its hold would wait for is the runner's, and nothing here sees it come free.
test("a runtime memory killed on the runner waits for a press, in the runner's words", async () => {
    const killed: AgentEvent = { kind: "error", message: "The CLI was killed (SIGKILL). It ran out of memory.", held: { ran: true, memoryKill: true }, autoResume: "available" };
    const { error, held } = await failedThere("runner-killed", [session, worked, killed], {}, { settings: { turnBreaks: { stopped: "retry" } } });
    expect(error).toMatchObject({ message: "The CLI was killed (SIGKILL). It ran out of memory.", autoResume: "available", held: { ran: true, pressOnly: true } });
    expect(held()).toMatchObject({ reason: "stopped", pressOnly: true });
    expect(held()?.memoryKill).toBeUndefined();
});

// Nothing says the turn is over there: a rung of the ladder would send it again beside itself.
test("the relay's own word that it stopped following a turn holds nothing and books nothing", async () => {
    const lost: AgentEvent = { kind: "error", message: 'The runner "r-1" keeps dropping this turn\'s stream as soon as it is opened, so this turn stops following it.' };
    const { error, held, writes } = await failedThere("runner-lost", [session, worked, lost], {}, { settings: { turnBreaks: { stopped: "retry" } } });
    expect(error).toStrictEqual(lost);
    expect(held()).toBeUndefined();
    expect(writes.usage).toMatchObject([{ outcome: "error" }]);
});

const refusedToken: AgentEvent = { kind: "error", code: "claude-token-refused", account: "lent", message: "Failed to authenticate: OAuth token revoked.", autoResume: "available" };

// 2026-12-08 (sub-noodle-tkpu): the refused run stayed up on the runner for fifteen silent minutes, and the re-run waits
// for it to be over.
test("a borrowed Claude token refused on the runner is held for a re-mint, and the run it came from is ended there", async () => {
    const { error, held, interrupted } = await failedThere("runner-token", [session, worked, refusedToken]);
    expect(error).toMatchObject({ autoResume: "scheduled" });
    expect(held()).toMatchObject({ reason: "auth", ran: true, sessionId: "s-r", remint: { account: "lent", refusedToken: "token-lent" } });
    expect(interrupted).toStrictEqual(["runner-token"]);
});

test("the re-mint's own re-run is held for another only where it was refused after it ran", async () => {
    const atOnce = await failedThere("runner-token-again", [session, refusedToken], { resume: "auth" });
    expect(atOnce.error).not.toHaveProperty("autoResume");
    expect(atOnce.held()).toBeUndefined();
    expect(atOnce.interrupted).toStrictEqual([]);
    const later = await failedThere("runner-token-later", [session, worked, refusedToken], { resume: "auth" });
    expect(later.held()).toMatchObject({ reason: "auth", ran: true });
});

const switchedOff: AgentEvent = { kind: "error", code: "claude-not-entitled", account: "lent", message: "Your organization has disabled Claude Code." };

test("a lent account the runner found switched off is marked here", async () => {
    const { writes } = await failedThere("runner-seat", [session, switchedOff]);
    expect(writes.seatsRefused).toStrictEqual([{ account: "lent", reason: "Your organization has disabled Claude Code." }]);
});

// Its credential door out of reach, a runner falls back to a sign-in of its own, which this sandbox does not hold.
test("a failure on a sign-in of the runner's own files and holds nothing here", async () => {
    const own = (event: AgentEvent): AgentEvent => ({ ...event, account: "runner-own" }) as AgentEvent;
    const seat = await failedThere("runner-own-seat", [own(session), own(switchedOff)]);
    expect([seat.writes.seatsRefused, seat.writes.providerRefusals]).toStrictEqual([[], []]);
    const limit = await failedThere("runner-own-limit", [own(session), { ...own(limited), autoResume: "scheduled", nextAt: 5 } as AgentEvent]);
    expect(limit.writes.providerRefusals).toStrictEqual([]);
    expect(limit.held()).toBeUndefined();
    expect(limit.error).toMatchObject({ autoResume: "available" });
    expect(limit.error).not.toHaveProperty("nextAt");
});

// Filed here it is the only record: the runner's own ledger stays on its machine.
test("a cold session the runner trimmed is on this sandbox's ledger row, and one it could not trim is not", async () => {
    const trimmed = await failedThere("runner-trimmed", [session, { kind: "handoff", mode: "trim", cleared: 12, from: 240_000, tokens: 90_000 }, worked]);
    expect(trimmed.writes.usage).toMatchObject([{ outcome: "ok", coldTrimmed: 12 }]);
    const whole = await failedThere("runner-untrimmed", [session, { kind: "handoff", mode: "trim", fellBack: true }, worked]);
    expect(whole.writes.usage[0]).not.toHaveProperty("coldTrimmed");
});
