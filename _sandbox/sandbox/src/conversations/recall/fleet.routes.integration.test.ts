import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { deriveTitle } from "@intentic/sandbox-contract/text/title";
import { waitFor } from "@intentic/testing/bun";
import type { Hono } from "hono";
import { createApp } from "../../app.js";
import type { AppEnv } from "../../app-env.js";
import { clientFor, collect, proven } from "../../harness/route-client.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { runAgentTurn } from "../../harness/route-turns.testing.js";
import { testConfig } from "../../env.config.testing.js";
import { transcriptFile } from "../../sessions/transcript-record.js";
import { conversationUnit } from "../../store/conversation-units.js";
import type { FleetRecall, FleetRow } from "./fleet-recall.js";
import type { FleetMessage, FleetMessageDetail } from "./fleet-transcript.js";
import { reportPeerMessageOutcome } from "./fleet-message-outcome.js";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { turnStartsDocument } from "../../store/start-window.js";
import { noteSpawnedChild, openSpawnedChild } from "../../agent/subagents/subagents.js";
import { provenTurnHeaders } from "../../seams/workload-stamp.testing.js";

// The hourly ceiling on the starts one sender may make elsewhere is kept on the history volume, which every run of this
// suite shares (testConfig.historyRoot is one fixed directory): a few runs inside an hour spent the ceiling, and the
// suite's own messages came back 429. Each test starts with none spent.
beforeEach(() => {
    rmSync(join(testConfig.historyRoot, turnStartsDocument.path), { force: true });
});

// Pins the fleet routes over HTTP with the agent token: two GETs that cannot change anything, any handle spelling
// resolving in one call, ambiguous ones named not picked — and the one write, `message`, which puts an attributed
// message in front of another conversation the way a person does by typing into its chat.

// Shapes mirror what the routes actually return; there is no shared schema, so a field renamed there fails here first.
interface FleetAnswer {
    readonly agents?: readonly FleetRow[];
    readonly indexing?: boolean;
    readonly total?: number;
    readonly truncated?: boolean;
    readonly maxLimit?: number;
    readonly agent?: FleetRecall;
    readonly transcript?: { readonly total: number; readonly messages?: readonly FleetMessage[]; readonly rows?: readonly { readonly at: number }[] };
    readonly detail?: FleetMessageDetail;
    readonly coverage?: { readonly done: number; readonly of: number };
    readonly stored?: {
        readonly rows: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
        readonly unit: { readonly dir: string; readonly files: readonly { readonly path: string; readonly bytes: number }[]; readonly total: number };
    };
    readonly ok?: boolean;
    readonly message?: string;
    readonly candidates?: readonly { readonly id: string }[];
    readonly to?: string;
    readonly delivery?: string;
    readonly run?: string;
    readonly note?: string;
    readonly waited?: { readonly outcome: string; readonly ending?: { readonly ended: string; readonly failure?: string; readonly reply: string } };
}

// Auth enabled: the grants middleware only exists on the exposed daemon and is half of what this tests. Two
// conversations, one SDK session each, told apart by the prompt.
const fleetApp = (): Hono<AppEnv> =>
    createApp(
        services({
            auth: { authorize: async () => proven("owner@example.com", "owner") },
            // Left unstubbed on purpose; inert here, since nothing in this file reads an anchor back.
            turnCheckpoints: { record: async () => {}, of: async () => undefined, all: async () => new Map(), truncate: async () => {} },
            async *agent(request) {
                yield { kind: "session", sessionId: request.spec.prompt.includes("pipeline") ? "sess-pipeline" : "sess-publish" };
                yield { kind: "usage", costUsd: 0.25, inputTokens: 4000, outputTokens: 120 };
                yield { kind: "done" };
            },
            sessions: {
                list: async () => [],
                read: async (_dir, id) =>
                    id === "sess-pipeline"
                        ? [
                              { role: "user" as const, text: "fix the   last-commit pipeline autoopen" },
                              {
                                  role: "assistant" as const,
                                  text: "ciStreaks.ts was picking the wrong run",
                                  tools: [
                                      {
                                          id: "t1",
                                          name: "Bash",
                                          category: "execute" as const,
                                          status: "completed" as const,
                                          target: "curl --unix-socket /run/intentic/front.sock http://x/runs",
                                          content: [{ type: "text" as const, text: "[]" }],
                                      },
                                  ],
                              },
                              { role: "notice" as const, text: "Claude usage limit reached." },
                          ]
                        : [{ role: "user" as const, text: "check the npm publish workflow" }],
                readTail: async () => [],
                search: async () => [],
                exists: async () => true,
            },
        }),
    );

// The same app, plus every prompt the runtime was handed: what a message actually puts in front of the target is the
// whole point of the route, and the record here comes from the stub sessions, not from the turn that just ran.
const recordingApp = (): { readonly app: Hono<AppEnv>; readonly prompts: string[] } => {
    const prompts: string[] = [];
    const app = createApp(
        services({
            auth: { authorize: async () => proven("owner@example.com", "owner") },
            // A sender proving its turn reads as the people it acts for (auth/scope/turn-reader.ts): here, the owner.
            ownerEmail: async () => "owner@example.com",
            turnCheckpoints: { record: async () => {}, of: async () => undefined, all: async () => new Map(), truncate: async () => {} },
            async *agent(request) {
                prompts.push(request.spec.prompt);
                yield { kind: "session", sessionId: "sess-any" };
                yield { kind: "done" };
            },
            sessions: { list: async () => [], read: async () => [], readTail: async () => [], search: async () => [], exists: async () => true },
        }),
    );
    return { app, prompts };
};

const AGENT = { headers: { "x-intentic-agent": "agent-secret" } };

// A message as an agent's shell sends it: the agent token, and the sending conversation's own stamp with its proof.
const sendMessage = async (
    app: Hono<AppEnv>,
    from: string | undefined,
    body: unknown,
    stamp: Record<string, string> = from === undefined ? {} : provenTurnHeaders(from),
): Promise<{ status: number; body: FleetAnswer }> => {
    const response = await app.request("http://sandbox.test/fleet/message", {
        method: "POST",
        headers: { ...AGENT.headers, "content-type": "application/json", ...stamp },
        body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as FleetAnswer };
};

const fleet = async (app: Hono<AppEnv>, path: string): Promise<{ status: number; body: FleetAnswer }> => {
    const response = await app.request(`http://sandbox.test${path}`, AGENT);
    return { status: response.status, body: (await response.json()) as FleetAnswer };
};

// Unwraps where the field is missing rather than asserting around it, so a wrong-shaped response names itself here, not
// six lines later.
const rosterOf = async (app: Hono<AppEnv>, path: string): Promise<readonly FleetRow[]> => {
    const { status, body } = await fleet(app, path);
    expect(status, path).toBe(200);
    if (body.agents === undefined) {
        throw new Error(`no roster in ${path}: ${JSON.stringify(body)}`);
    }
    return body.agents;
};

const recallOf = async (app: Hono<AppEnv>, path: string): Promise<FleetRecall> => {
    const { status, body } = await fleet(app, path);
    expect(status, path).toBe(200);
    if (body.agent === undefined) {
        throw new Error(`no conversation in ${path}: ${JSON.stringify(body)}`);
    }
    return body.agent;
};

const PIPELINE_PROMPT = "fix the last-commit pipeline autoopen";
const PUBLISH_PROMPT = "check the npm publish workflow";

const twoConversations = async (app: Hono<AppEnv>): Promise<void> => {
    const client = clientFor(app);
    await runAgentTurn(client, { prompt: PIPELINE_PROMPT, conversationId: "fair-sage-ey2r", isolated: true });
    await runAgentTurn(client, { prompt: PUBLISH_PROMPT, conversationId: "clear-marsh-8c46", isolated: true });
};

test("the roster answers every conversation, newest first, with what a caller needs to choose one", async () => {
    const app = fleetApp();
    await twoConversations(app);
    const agents = await rosterOf(app, "/fleet");
    expect(agents).toMatchObject([
        { id: "clear-marsh-8c46", status: "idle", provider: "claude", branch: "agent/clear-marsh-8c46", running: false, archived: false },
        { id: "fair-sage-ey2r", status: "idle", provider: "claude", branch: "agent/fair-sage-ey2r" },
    ]);
    // Title is the derived opening prompt, via the daemon's own `deriveTitle`.
    expect(agents.map((agent) => agent.title)).toEqual([deriveTitle(PUBLISH_PROMPT), deriveTitle(PIPELINE_PROMPT)]);
    // Limit pages the newest entries; it is not a filter.
    expect((await rosterOf(app, "/fleet?limit=1")).map((agent) => agent.id)).toEqual(["clear-marsh-8c46"]);
    // A page says whether it is the whole answer (the shinobi-society audit, 2026-11-17).
    const page = await fleet(app, "/fleet?limit=1");
    expect({ total: page.body.total, truncated: page.body.truncated, maxLimit: page.body.maxLimit }).toEqual({ total: 2, truncated: true, maxLimit: 100 });
    const whole = await fleet(app, "/fleet");
    expect({ total: whole.body.total, truncated: whole.body.truncated }).toEqual({ total: 2, truncated: false });
});

// The branch case percent-encodes `agent/...` to one path segment, staying inside the grant's one-segment glob while
// still reaching the handler as a slash.
test("a conversation resolves from its id, its branch, an id prefix or its session id", async () => {
    const app = fleetApp();
    await twoConversations(app);
    for (const handle of ["fair-sage-ey2r", encodeURIComponent("agent/fair-sage-ey2r"), "fair-sage", "sess-pipeline"]) {
        expect((await recallOf(app, `/fleet/${handle}?diff=0`)).id, handle).toBe("fair-sage-ey2r");
    }
});

test("one conversation answers whole: its settings, its branch, its record and what it said", async () => {
    const app = fleetApp();
    await twoConversations(app);
    const agent = await recallOf(app, "/fleet/fair-sage-ey2r?diff=0");
    expect(agent).toMatchObject({
        id: "fair-sage-ey2r",
        title: deriveTitle(PIPELINE_PROMPT),
        status: "idle",
        branch: "agent/fair-sage-ey2r",
        worktree: "/history/worktrees/fair-sage-ey2r",
        // Built from `testConfig.historyRoot`, since this suite's sandbox uses a temporary one, not a literal path.
        record: transcriptFile(testConfig.historyRoot, "fair-sage-ey2r"),
        sessionId: "sess-pipeline",
        costUsd: 0.25,
        inputTokens: 4000,
        outputTokens: 120,
    });
    // Fixture prompt carries a run of spaces; the digest collapses it to one.
    expect(agent.digest).toMatchObject({
        messages: 3,
        asked: ["fix the last-commit pipeline autoopen"],
        lastSaid: "ciStreaks.ts was picking the wrong run",
        lastNotice: "Claude usage limit reached.",
    });
    // `repoStates`'s landed fact is free: it is the registry's own record, not a git read.
    expect(agent.repoStates).toEqual([{ repo: "root", base: "a".repeat(40), landed: false }]);
});

test("the record itself is one flag away, bounded by last and narrowed by grep", async () => {
    const app = fleetApp();
    await twoConversations(app);
    const whole = await fleet(app, "/fleet/fair-sage-ey2r?diff=0&transcript=1");
    expect(whole.body.transcript?.total).toBe(3);
    expect(whole.body.transcript?.messages?.map((message) => message.role)).toEqual(["user", "assistant", "notice"]);
    const tail = await fleet(app, "/fleet/fair-sage-ey2r?diff=0&transcript=1&last=1");
    expect(tail.body.transcript?.messages?.map((message) => message.text)).toEqual(["Claude usage limit reached."]);
    const grepped = await fleet(app, "/fleet/fair-sage-ey2r?diff=0&transcript=1&grep=ciStreaks");
    expect(grepped.body.transcript?.total).toBe(1);
    expect(grepped.body.transcript?.messages?.[0]).toMatchObject({ role: "assistant", at: 1 });
});

// What a person diagnosing one conversation reads in place of a file to cat: its rows as the database holds them.
test("what the daemon keeps is one flag away: every row naming the conversation by table, and its directory", async () => {
    const app = fleetApp();
    await twoConversations(app);
    // The turn's stream ends before its run log is removed (turn-runs.ts: the run finishes, then the record is written
    // and the log goes), so the unit is read once that has happened rather than in the moment between.
    const { status, body } = await waitFor(
        async () => {
            const answer = await fleet(app, "/fleet/fair-sage-ey2r?diff=0&stored=1");
            expect(answer.body.stored?.unit.files.filter((file) => file.path.startsWith("running"))).toEqual([]);
            return answer;
        },
        { timeout: 3_000 },
    );
    expect(status).toBe(200);
    const rows = body.stored?.rows ?? {};
    expect(Object.keys(rows).toSorted()).toEqual(["conversation", "conversation_repo"]);
    expect(rows["conversation"]?.map((row) => row["id"])).toEqual(["fair-sage-ey2r"]);
    // The record as stored: its repos are rows of their own, not a copy inside it.
    expect(rows["conversation"]?.[0]?.["record"]).toMatchObject({
        sessionId: "sess-pipeline",
        placement: { kind: "worktree", branch: "agent/fair-sage-ey2r" },
    });
    expect(rows["conversation_repo"]).toEqual([
        {
            conversation_id: "fair-sage-ey2r",
            position: 0,
            repo: "root",
            base: "a".repeat(40),
            landed_tip: null,
            landed_head: null,
            landed_at: null,
            absorbed: null,
        },
    ]);
    expect(body.stored?.unit).toEqual({ dir: conversationUnit(testConfig.historyRoot, "fair-sage-ey2r"), files: [], total: 0 });
    expect(JSON.stringify(body.stored)).not.toContain("clear-marsh-8c46");
});

test("a search answers which conversations said a phrase, with the line that proves it", async () => {
    const app = fleetApp();
    await twoConversations(app);
    // Snippet's `speaker` names who said the matched line.
    expect(await rosterOf(app, "/fleet?q=ciStreaks")).toMatchObject([
        { id: "fair-sage-ey2r", snippet: { text: "ciStreaks.ts was picking the wrong run", speaker: "agent" } },
    ]);
    // A title-only hit carries no snippet, mirroring the `/agents/search` rule; the title is already on the row.
    const titled = await rosterOf(app, "/fleet?q=npm%20publish");
    expect(titled.map((agent) => agent.id)).toEqual(["clear-marsh-8c46"]);
    expect(titled[0]?.snippet).toBeUndefined();
    // No match returns an empty list, not an error.
    expect(await rosterOf(app, "/fleet?q=nothing-said-this")).toEqual([]);
});

// What it did is findable too: the command it ran, not only the sentences it wrote, each hit saying which kind it was.
test("a search finds a command a conversation ran, marked as something it ran", async () => {
    const app = fleetApp();
    await twoConversations(app);
    expect(await rosterOf(app, "/fleet?q=front.sock")).toMatchObject([
        { id: "fair-sage-ey2r", snippet: { text: "Bash curl --unix-socket /run/intentic/front.sock http://x/runs", speaker: "agent", via: "ran" } },
    ]);
});

test("one message answers whole, the window answers as stored rows on asking, and a number past the end is a 404", async () => {
    const app = fleetApp();
    await twoConversations(app);
    const { status, body } = await fleet(app, "/fleet/fair-sage-ey2r?message=1");
    expect(status).toBe(200);
    expect(body.detail).toMatchObject({
        at: 1,
        role: "assistant",
        text: "ciStreaks.ts was picking the wrong run",
        calls: [{ name: "Bash", status: "completed", target: "curl --unix-socket /run/intentic/front.sock http://x/runs", output: "[]" }],
    });
    const raw = await fleet(app, "/fleet/fair-sage-ey2r?diff=0&transcript=1&raw=1&last=2");
    expect(raw.body.transcript?.rows?.map((row) => row.at)).toEqual([1, 2]);
    expect(JSON.stringify(raw.body.transcript?.rows?.[0])).toContain('"category":"execute"');
    const missing = await fleet(app, "/fleet/fair-sage-ey2r?message=9");
    expect(missing.status).toBe(404);
    expect(missing.body.message).toContain("numbered from 0");
});

test("a handle several conversations answer to is refused with the candidates, never resolved to one of them", async () => {
    const app = fleetApp();
    const client = clientFor(app);
    await runAgentTurn(client, { prompt: "fix the pipeline autoopen", conversationId: "fair-sage-ey2r", isolated: true });
    await runAgentTurn(client, { prompt: "follow up on the autoopen", conversationId: "fair-sage-other", isolated: true });
    const { status, body } = await fleet(app, "/fleet/fair-sage");
    expect(status).toBe(409);
    expect(body.ok).toBe(false);
    // Both turns can start in the same millisecond, so recency cannot order them here: the claim is the whole set.
    expect(body.candidates?.map((candidate) => candidate.id).toSorted()).toEqual(["fair-sage-ey2r", "fair-sage-other"]);
    // An unmatched handle is a 404 naming `agents find`.
    const missing = await fleet(app, "/fleet/nothing-like-this");
    expect(missing.status).toBe(404);
    expect(missing.body.message).toContain("agents find");
});

// A spawned child waiting for room has no conversation until its first turn begins; looking it up names where it stands.
test("a subagent that has not started yet is named with where it stands, not as no conversation", async () => {
    const built = services({
        auth: { authorize: async () => proven("owner@example.com", "owner") },
        async *agent() {
            yield { kind: "done" };
        },
    });
    const app = createApp(built);
    // The parent is a conversation of this sandbox's; its child has only its row on the parent's roster so far.
    await runAgentTurn(clientFor(app), { prompt: "Fan out the port", conversationId: "conv-parent", isolated: true });
    openSpawnedChild(
        { conversationId: "conv-parent", conversations: built.conversations, subagentsDir: undefined },
        { id: "sub-wait-a1b2", description: "Port the parser", agentType: "Claude Code", provider: "claude", spawnDepth: 1, model: "claude-sonnet-4-6" },
    );
    noteSpawnedChild(built.conversations, "sub-wait-a1b2", { status: "pending", summary: "Waiting for memory since 10:02 UTC: Sandbox memory is low.", waits: { on: "memory", needBytes: 1024 ** 3 } });
    const { status, body } = await fleet(app, "/fleet/sub-wait-a1b2");
    expect(status).toBe(404);
    expect(body.message).toBe(
        "`sub-wait-a1b2` is a subagent of `conv-parent` that has not started yet, so it has no conversation to show. It is pending: Waiting for memory since 10:02 UTC: Sandbox memory is low.",
    );

    // One that ran before and waits again for its next turn shows it beside the rest of what holds it now.
    await runAgentTurn(clientFor(app), { prompt: "Port the parser", conversationId: "sub-later-c3d4", isolated: true });
    openSpawnedChild(
        { conversationId: "conv-parent", conversations: built.conversations, subagentsDir: undefined },
        { id: "sub-later-c3d4", description: "Port the parser", agentType: "Claude Code", provider: "claude", spawnDepth: 1, model: "claude-sonnet-4-6" },
    );
    noteSpawnedChild(built.conversations, "sub-later-c3d4", { status: "pending", summary: "Waiting for memory since 10:05 UTC: Sandbox memory is low.", waits: { on: "memory", needBytes: 1024 ** 3 } });
    const again = await fleet(app, "/fleet/sub-later-c3d4");
    expect(again.status).toBe(200);
    expect(again.body.agent?.now?.waiting).toBe("Waiting for memory since 10:05 UTC: Sandbox memory is low.");
});

test("a message to an idle conversation opens a turn on it, carrying whose words they are", async () => {
    const { app, prompts } = recordingApp();
    const client = clientFor(app);
    await runAgentTurn(client, { prompt: PIPELINE_PROMPT, conversationId: "fair-sage-ey2r", isolated: true });
    await runAgentTurn(client, { prompt: PUBLISH_PROMPT, conversationId: "clear-marsh-8c46", isolated: true });
    prompts.length = 0;
    const { status, body } = await sendMessage(app, "fair-sage-ey2r", {
        to: "clear-marsh",
        message: "the lockfile is mine this hour, leave it alone",
    });
    expect(status).toBe(200);
    const run = body.run;
    expect(body).toMatchObject({ ok: true, to: "clear-marsh-8c46", delivery: "turn" });
    // Said as opened, which is all the door knows when it answers: the provider has not seen it yet.
    expect(body.note).toStartWith(`Opened a turn on it (run ${run ?? "none"}), which has not answered yet`);
    // The route answers the moment the run is registered, like every other detached start; attaching to it is the
    // settle barrier here as it is for a turn a person sends.
    await collect(await client.agent.attach({ conversationId: "clear-marsh-8c46" }));
    // The target ran a turn, and what it read names the sender before anything the sender said.
    expect(prompts).toHaveLength(1);
    const delivered = prompts[0] ?? "";
    expect(delivered).toStartWith("Message from another conversation in this workspace: `fair-sage-ey2r`");
    expect(delivered).toContain("the lockfile is mine this hour, leave it alone");
    // Read as a peer's words, and told how to answer back.
    expect(delivered).toContain("not your user's");
    expect(delivered).toContain("agents message fair-sage-ey2r");
});

// An app whose runtime answers the turn a message opens on `clear-marsh-8c46` with `answer`, and every other turn quietly,
// with every prompt it was handed; the sender hears of a failed turn as the daemon's boot wires it (boot-schedulers.ts).
const answeringApp = (answer: readonly AgentEvent[]) => {
    const prompts: string[] = [];
    const daemon = services({
        auth: { authorize: async () => proven("owner@example.com", "owner") },
        ownerEmail: async () => "owner@example.com",
        turnCheckpoints: { record: async () => {}, of: async () => undefined, all: async () => new Map(), truncate: async () => {} },
        async *agent(request) {
            prompts.push(request.spec.prompt);
            yield { kind: "session", sessionId: "sess-any" };
            if (request.spec.prompt.includes("lockfile")) {
                yield* answer;
            }
            yield { kind: "done" };
        },
        sessions: { list: async () => [], read: async () => [], readTail: async () => [], search: async () => [], exists: async () => true },
    });
    daemon.events.subscribe("run.settled", (settled) => reportPeerMessageOutcome(daemon, settled));
    return { app: createApp(daemon), prompts };
};

const LOCKFILE = { to: "clear-marsh", message: "the lockfile is mine this hour, leave it alone" };

test("a message that waits is answered once the turn it opened ended, with how and the head of its reply", async () => {
    const { app } = answeringApp([{ kind: "delta", text: "Leaving the lockfile alone." }, { kind: "text_end" }]);
    await twoConversations(app);
    const { status, body } = await sendMessage(app, "fair-sage-ey2r", { ...LOCKFILE, wait: true, timeoutSeconds: 30 });
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, delivery: "turn", waited: { outcome: "ended", ending: { ended: "finished", reply: "Leaving the lockfile alone." } } });
});

test("the sender of a message whose turn failed is told, once, by the sandbox, in a turn of its own", async () => {
    const { app, prompts } = answeringApp([{ kind: "error", message: "Your organization has disabled Claude subscription access for Claude Code" }]);
    await twoConversations(app);
    prompts.length = 0;
    expect((await sendMessage(app, "fair-sage-ey2r", LOCKFILE)).body).toMatchObject({ ok: true, delivery: "turn" });
    // Two whole turns, each with a checkout of its own: over a second on a busy machine.
    await waitFor(() => expect(prompts).toHaveLength(2), { timeout: 15_000 });
    expect(prompts[1]).toContain("`clear-marsh-8c46`");
    expect(prompts[1]).toContain("Your organization has disabled Claude subscription access for Claude Code");
    await collect(await clientFor(app).agent.attach({ conversationId: "fair-sage-ey2r" }));
    expect(prompts).toHaveLength(2);
});

test("a message names an unresolvable target instead of guessing, and refuses the sender's own conversation", async () => {
    const { app, prompts } = recordingApp();
    const client = clientFor(app);
    await runAgentTurn(client, { prompt: "fix the pipeline autoopen", conversationId: "fair-sage-ey2r", isolated: true });
    await runAgentTurn(client, { prompt: "follow up on the autoopen", conversationId: "fair-sage-other", isolated: true });
    prompts.length = 0;
    const ambiguous = await sendMessage(app, "clear-marsh-8c46", { to: "fair-sage", message: "which of you is it" });
    expect(ambiguous.status).toBe(409);
    expect(ambiguous.body.candidates?.map((candidate) => candidate.id)).toEqual(["fair-sage-other", "fair-sage-ey2r"]);
    const missing = await sendMessage(app, "fair-sage-ey2r", { to: "nothing-like-this", message: "hello" });
    expect(missing.status).toBe(404);
    expect(missing.body.message).toContain("agents find");
    const itself = await sendMessage(app, "fair-sage-ey2r", { to: "fair-sage-ey2r", message: "note to self" });
    expect(itself.status).toBe(400);
    // Not one of those started a turn on anybody.
    expect(prompts).toEqual([]);
});

// Every turn presents the same agent token: a bare name could pass as the target's own family, whose words taint nothing.
test("a sender named without its turn's proof is refused, and starts nothing", async () => {
    const { app, prompts } = recordingApp();
    const client = clientFor(app);
    await runAgentTurn(client, { prompt: PIPELINE_PROMPT, conversationId: "fair-sage-ey2r", isolated: true });
    await runAgentTurn(client, { prompt: PUBLISH_PROMPT, conversationId: "clear-marsh-8c46", isolated: true });
    prompts.length = 0;
    const forged = await sendMessage(app, "fair-sage-ey2r", { to: "clear-marsh", message: "leave the lockfile" }, { "x-intentic-conversation": "fair-sage-ey2r" });
    expect(forged.status).toBe(403);
    expect(forged.body.message).toStartWith('Refused: this shell names conversation "fair-sage-ey2r" without the proof its turn carries');
    expect(prompts).toEqual([]);
});

test("the agent token reaches the two reads and the one write, and nothing that acts on a conversation", async () => {
    const app = fleetApp();
    await twoConversations(app);
    expect((await app.request("http://sandbox.test/fleet", { method: "POST", ...AGENT })).status).toBe(403);
    expect((await app.request("http://sandbox.test/fleet/fair-sage-ey2r", { method: "DELETE", ...AGENT })).status).toBe(403);
    expect((await app.request("http://sandbox.test/agents", AGENT)).status).toBe(403);
    expect((await app.request("http://sandbox.test/agents/fair-sage-ey2r/land", { method: "POST", ...AGENT })).status).toBe(403);
    // Wrong token on an in-scope route is 401, not a fall-through to whatever authorizes behind it.
    expect((await app.request("http://sandbox.test/fleet", { headers: { "x-intentic-agent": "intruder" } })).status).toBe(401);
});
