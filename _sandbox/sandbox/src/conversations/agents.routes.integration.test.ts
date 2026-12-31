import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { unstubbed } from "@intentic/testing";
import { waitFor, SETTLES } from "@intentic/testing/bun";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TranscriptRow, TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { createApp } from "../app.js";
import type { Services } from "../composition.js";
import { toolCardOf, toolChildrenOf, transcriptPageOf } from "../sessions/agent-transcript.js";
import { clientFor, collect, errorCode } from "../harness/route-client.testing.js";
import { fakeHistory } from "../harness/route-fakes.testing.js";
import { fakeServiceProcesses } from "../processes/processes-slice.testing.js";
import { codexConnectedProxy, services, withTranslator } from "../harness/route-services.testing.js";
import { runAgentTurn } from "../harness/route-turns.testing.js";
import { underLeases } from "./land/land-target.js";
import { extensionProcessKey } from "../capabilities/extension-dirs.js";

// Agents routes tests, driven over the daemon's HTTP surface as the browser drives it. Fakes and client are shared from
// route-services.testing.ts and its siblings.

// A daemon's record as `rowsOf` holds it, read by production's own window rules, so no test can pass a shape the daemon
// later disagrees with; `append` puts settled and placed rows into `records` where one is kept.
const transcriptsOver = (rowsOf: (id: string) => TranscriptRow[], records?: Map<string, TranscriptRow[]>): Services["transcripts"] => ({
    read: async (agent) => rowsOf(agent.id),
    rows: async (agent) => rowsOf(agent.id),
    fork: async () => {},
    append: async (agent, messages) => void records?.set(agent.id, [...rowsOf(agent.id), ...messages]),
    page: async (agent, window = {}) => transcriptPageOf(rowsOf(agent.id), window),
    toolChildren: async (agent, toolId) => toolChildrenOf(rowsOf(agent.id), toolId),
    toolCard: async (agent, toolId) => toolCardOf(rowsOf(agent.id), toolId),
    lastSaid: async (agent) => rowsOf(agent.id).findLast((row) => row.role === "assistant")?.text,
    count: async (agent) => rowsOf(agent.id).length,
    truncate: async () => 0,
    migrate: async () => {},
    sweep: async () => {},
});

const recorded = () => {
    const records = new Map<string, TranscriptRow[]>();
    return { records, transcripts: transcriptsOver((id) => records.get(id) ?? [], records) };
};

const quietAgent = async function* (): AsyncGenerator<AgentEvent> {
    yield { kind: "done" };
};

// A turn that says it is running (`writing`) and stays so until `release`.
const heldAgent = (last: readonly AgentEvent[] = []) => {
    const gate = Promise.withResolvers<void>();
    const writing = Promise.withResolvers<void>();
    return {
        release: gate.resolve,
        writing: writing.promise,
        async *agent(): AsyncGenerator<AgentEvent> {
            writing.resolve();
            await gate.promise;
            yield* last;
            yield { kind: "done" };
        },
    };
};

// Several turns of the event loop: long enough for anything that is going to happen without waiting to have happened.
const quiet = async (): Promise<void> => {
    for (let turn = 0; turn < 50; turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
    }
};

test("an isolated turn runs in the conversation worktree, leads with the worktree frame, skips the main-tree snapshots, and registers the agent", async () => {
    let seen: { cwd?: string } | undefined;
    let snapshots = 0;
    const client = clientFor(
        createApp(
            services({
                async *agent(request) {
                    seen = request.spec;
                    yield { kind: "session", sessionId: "sess-iso" };
                    yield { kind: "usage", costUsd: 0.5, inputTokens: 10, outputTokens: 5 };
                    yield { kind: "done" };
                },
                history: fakeHistory({
                    snapshot: async () => {
                        snapshots++;
                        return undefined;
                    },
                }),
            }),
        ),
    );
    const { facts } = await runAgentTurn(client, { prompt: "fix it", conversationId: "conv1", isolated: true });
    // `unenforced: true`: the sandbox can't build the namespace; the redirect still works and the operator is told.
    expect(facts[0]).toEqual({ kind: "worktree", branch: "agent/conv1", base: "aaaaaaa", unenforced: true });
    expect(seen?.cwd).toBe("/history/worktrees/conv1");
    expect(snapshots).toBe(0);
    const { agents } = await client.agents.list();
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({ id: "conv1", status: "idle", branch: "agent/conv1", costUsd: 0.5, sessionId: "sess-iso" });
    // `absorbed` is always present, even at 0, so a client can tell no changes from no data (AgentChangesSchema).
    const review = await client.agents.diff({ id: "conv1" });
    expect(review).toMatchObject({ absorbed: 0 });
    // The verdict alone is the review's own, field for field: the resolve press reads this instead of the whole review.
    expect(await client.agents.conflicts({ id: "conv1" })).toEqual(review.conflicts === undefined ? {} : { conflicts: review.conflicts });
});

test("a workspace turn follows the same registry lifecycle without inventing a branch", async () => {
    let cwd: string | undefined;
    const snapshots: string[] = [];
    const spend: Parameters<Services["usage"]["record"]>[0][] = [];
    const client = clientFor(
        createApp(
            services({
                async *agent(request) {
                    cwd = request.spec.cwd;
                    yield { kind: "session", sessionId: "sess-workspace" };
                    yield { kind: "usage", costUsd: 0.25, inputTokens: 8, outputTokens: 3 };
                    yield { kind: "done" };
                },
                history: fakeHistory({
                    snapshot: async (trigger) => {
                        snapshots.push(trigger);
                        return undefined;
                    },
                }),
                usage: { record: async (entry) => void spend.push(entry) },
            }),
        ),
    );

    const { facts } = await runAgentTurn(client, { prompt: "fix tests in intentic", conversationId: "workspace-conv" });
    expect(facts.some((fact) => fact.kind === "worktree")).toBe(false);
    expect(cwd).toBe("/work");
    expect(snapshots).toEqual(["user", "turn"]);
    expect((await client.agents.list()).agents).toMatchObject([{ id: "workspace-conv", status: "idle", sessionId: "sess-workspace", costUsd: 0.25 }]);
    expect((await client.agents.list()).agents[0]).not.toHaveProperty("branch");
    await waitFor(() => expect(spend).toMatchObject([{ conversationId: "workspace-conv" }]), SETTLES);
    // Branch-only actions (diff, autoLand, land, discard) reject a workspace conversation explicitly, not silently.
    expect(await errorCode(client.agents.diff({ id: "workspace-conv" }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.agents.conflicts({ id: "workspace-conv" }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.agents.autoLand({ id: "workspace-conv", autoLand: false }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.agents.land({ id: "workspace-conv" }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.agents.discard({ id: "workspace-conv" }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.agents.includeScratch({ id: "workspace-conv", repo: "root", paths: [".trun/"] }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.agents.deleteScratch({ id: "workspace-conv", repo: "root", paths: [".trun/"] }))).toBe("BAD_REQUEST");
});

// Ignored outputs are copied into the owner's tree, so a named path is judged before anything is read: one that leaves
// the repository is refused outright, and one that cannot be an output (hidden, like `.env`) is refused as stale.
test("copying ignored outputs refuses a workspace conversation, a foreign repo, a path that leaves the repository and a hidden file", async () => {
    const client = clientFor(createApp(services()));
    await runAgentTurn(client, { prompt: "fix it", conversationId: "conv1", isolated: true });
    await runAgentTurn(client, { prompt: "fix it", conversationId: "workspace-conv" });

    expect(await errorCode(client.agents.copyIgnored({ id: "workspace-conv", repo: "root", paths: ["out/film.mp4"] }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.agents.copyIgnored({ id: "conv1", repo: "elsewhere", paths: ["out/film.mp4"] }))).toBe("NOT_FOUND");
    expect(await errorCode(client.agents.copyIgnored({ id: "conv1", repo: "root", paths: ["../escape.txt"] }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.agents.copyIgnored({ id: "conv1", repo: "root", paths: [".env"] }))).toBe("CONFLICT");
});

test("including scratch stages it in the conversation's copy; a checkout of its own, a foreign repo and a path that is not scratch now are refused", async () => {
    const staged: string[] = [];
    const daemon = services({
        git: {
            ...services().git,
            scratchOf: async () => [
                { path: ".trun/", reason: "hidden", files: 2, bytes: 40 },
                { path: "vendor/lib/", reason: "checkout" },
            ],
            stagePaths: async (dir, paths) => {
                staged.push(`${dir} ${paths.join(",")}`);
            },
        },
    });
    const client = clientFor(createApp(daemon));
    await runAgentTurn(client, { prompt: "fix it", conversationId: "conv1", isolated: true });

    expect(await client.agents.includeScratch({ id: "conv1", repo: "root", paths: [".trun/"] })).toEqual({ ok: true });
    expect(await errorCode(client.agents.includeScratch({ id: "conv1", repo: "root", paths: ["vendor/lib/"] }))).toBe("BAD_REQUEST");
    // Scratch is named exactly as the review listed it: a repo outside the composition or a path that is no longer
    // scratch never reaches a file.
    expect(await errorCode(client.agents.includeScratch({ id: "conv1", repo: "elsewhere", paths: [".trun/"] }))).toBe("NOT_FOUND");
    expect(await errorCode(client.agents.includeScratch({ id: "conv1", repo: "root", paths: ["src/"] }))).toBe("CONFLICT");
    expect(await errorCode(client.agents.deleteScratch({ id: "conv1", repo: "root", paths: ["src/"] }))).toBe("CONFLICT");
    expect(staged).toEqual([`${daemon.agentWorktrees.worktreeDir("conv1", "root")} .trun/`]);
});

// A subagent's work goes into its parent's checkout with the parent's card saying nothing of it (underLeases), so the
// guard is the queue: the scratch is read and removed only once that land is through.
test("scratch waits for a subagent's land into the same copy, and is judged after it", async () => {
    const seen: string[] = [];
    const daemon = services({
        git: {
            ...services().git,
            scratchOf: async () => {
                seen.push("scratch read");
                return [{ path: ".trun/", reason: "hidden", files: 2, bytes: 40 }];
            },
            stagePaths: async () => {
                seen.push("staged");
            },
        },
    });
    const client = clientFor(createApp(daemon));
    await runAgentTurn(client, { prompt: "fix it", conversationId: "conv1", isolated: true });
    seen.length = 0;

    const landed = Promise.withResolvers<void>();
    const childLand = underLeases(daemon.conversations, "sub-1", "conv1", async () => {
        await landed.promise;
        seen.push("child landed");
    });
    const included = client.agents.includeScratch({ id: "conv1", repo: "root", paths: [".trun/"] });
    await quiet();
    expect(seen).toEqual([]);
    landed.resolve();
    await childLand;
    expect(await included).toEqual({ ok: true });
    expect(seen).toEqual(["child landed", "scratch read", "staged"]);
});

test("a thrown workspace turn settles its surfaced card as an error", async () => {
    const client = clientFor(
        createApp(
            services({
                // Rejects before yielding any frame, as if the adapter died outright (an outage, a missing binary).
                async *agent() {
                    yield await Promise.reject(new Error("adapter crashed"));
                },
            }),
        ),
    );

    // The repo-sync note lands on the user's row, not as a fact, so the error frame is all this turn reports.
    const { facts } = await runAgentTurn(client, { prompt: "do it", conversationId: "workspace-error" });
    expect(facts).toEqual([{ kind: "error", message: "adapter crashed" }]);
    // `failure` carries the message for a turn that produced nothing else, so a card need not read the transcript.
    expect((await client.agents.list()).agents[0]).toMatchObject({ id: "workspace-error", status: "error", failure: "adapter crashed" });
    expect((await client.agents.list()).agents[0]).not.toHaveProperty("branch");
});

test("an existing conversation keeps its registered placement when a later client sends stale isolation", async () => {
    const cwds: string[] = [];
    const client = clientFor(
        createApp(
            services({
                async *agent(request) {
                    cwds.push(request.spec.cwd);
                    yield { kind: "done" };
                },
            }),
        ),
    );

    await runAgentTurn(client, { prompt: "first", conversationId: "placed" });
    const { facts: second } = await runAgentTurn(client, { prompt: "second", conversationId: "placed", isolated: true });
    expect(second.some((fact) => fact.kind === "worktree")).toBe(false);
    expect(cwds).toEqual(["/work", "/work"]);
    expect((await client.agents.list()).agents[0]).not.toHaveProperty("branch");
});

test("an isolated turn that dies on a provider gate still releases the conversation mutex", async () => {
    // No stored account and no env fallback: the gate errors before the adapter ever runs.
    const client = clientFor(
        createApp(
            services({
                claudeStore: { read: async () => undefined, write: async () => {}, clear: async () => {}, list: async () => [] },
            }),
        ),
    );
    const { facts: first } = await runAgentTurn(client, { prompt: "hi", conversationId: "conv1", isolated: true });
    expect(first.some((fact) => fact.kind === "error" && fact.message.includes("No Claude account"))).toBe(true);
    // A gate failure must not leave the agent stuck running; a retry hits the same gate, not agent-busy.
    const { facts: second } = await runAgentTurn(client, { prompt: "hi", conversationId: "conv1", isolated: true });
    expect(second.some((fact) => fact.kind === "error" && fact.code === "agent-busy")).toBe(false);
    const { agents } = await client.agents.list();
    expect(agents[0]?.status).not.toBe("running");
});

// Title is the sanitized first prompt, so a title hit and a prompt hit are one rule; search also covers the archive,
// not just the live roster.
test("agents.search matches titles and later lines, across the archive", async () => {
    // An isolated turn's namespace maps its worktree to /work, so session reads are scoped to the workspace root.
    const scopedTo: string[] = [];
    const app = createApp(
        services({
            async *agent(request) {
                yield { kind: "session", sessionId: request.spec.prompt.includes("login") ? "sess-1" : "sess-2" };
                yield { kind: "done" };
            },
            sessions: {
                list: async () => [],
                read: async (dir, id) => {
                    scopedTo.push(dir);
                    return id === "sess-1"
                        ? [
                              { role: "user" as const, text: "restored words" },
                              { role: "assistant" as const, text: "landAgent lives in laneDrop.ts" },
                          ]
                        : [];
                },
                readTail: async () => [],
                search: async () => [],
                exists: async () => true,
            },
        }),
    );
    const client = clientFor(app);
    await runAgentTurn(client, { prompt: "fix the login bug", conversationId: "conv1", isolated: true });
    await runAgentTurn(client, { prompt: "tidy the readme", conversationId: "conv2", isolated: true });

    // `toEqual`, not `toMatchObject`: `ending`'s absence is asserted, since this turn finished without a hold.
    expect(await client.agents.transcript({ id: "conv1" })).toEqual({
        sessionId: "sess-1",
        provider: "claude",
        harness: "native",
        account: "default",
        // Named by position: the fake's rows carry no ids of their own, as a record from before ids would not.
        messages: [
            { role: "user", text: "restored words", rowId: "@0" },
            { role: "assistant", text: "landAgent lives in laneDrop.ts", rowId: "@1" },
        ],
        // from: 0, more: false because a two-row conversation fits entirely inside the page window.
        from: 0,
        more: false,
        through: 2,
    });
    // Every read must scope to the workspace root; an isolated turn's worktree maps to /work here.
    expect([...new Set(scopedTo)]).toEqual(["/work"]);
    // Unknown id must answer exactly 404: the browser reads that status as no such card (`replayStoredSession`).
    await expect(client.agents.transcript({ id: "nope" })).rejects.toThrow();
    expect((await app.request("/agents/nope/transcript")).status).toBe(404);

    // Later words are absent from the title and the transcript fake; only the routed-prompt index carries them.
    await runAgentTurn(client, { prompt: "also tidy the changelog", conversationId: "conv2", isolated: true });

    // Queries under two characters are refused: shorter matches everything and the scan is pure cost.
    expect(await errorCode(client.agents.search({ query: "a" }))).toBe("BAD_REQUEST");

    // A title hit reports no snippet: the card already shows the match.
    expect(await client.agents.search({ query: "login" })).toEqual({ matches: [{ id: "conv1" }], scanned: 2, indexing: false });
    // Title is the first prompt, so this hit also needs no transcript.
    expect(await client.agents.search({ query: "readme" })).toEqual({ matches: [{ id: "conv2" }], scanned: 2, indexing: false });
    // A hit in a later line reports the snippet and which side of the chat said it.
    expect(await client.agents.search({ query: "changelog" })).toMatchObject({
        matches: [{ id: "conv2", snippet: { text: "also tidy the changelog", speaker: "user" } }],
    });
    // Agent replies are matchable too, read from the transcript since the routed-prompt index holds only user text.
    expect(await client.agents.search({ query: "lanedrop" })).toMatchObject({
        matches: [{ id: "conv1", snippet: { text: "landAgent lives in laneDrop.ts", speaker: "agent" } }],
    });

    // `caseSensitive` applies the query as typed, to the transcript and the title alike, as one rule.
    expect(await client.agents.search({ query: "landAgent", caseSensitive: "true" })).toMatchObject({
        matches: [{ id: "conv1", snippet: { text: "landAgent lives in laneDrop.ts", speaker: "agent" } }],
    });
    expect(await client.agents.search({ query: "landagent", caseSensitive: "true" })).toEqual({ matches: [], scanned: 2, indexing: false });
    expect(await client.agents.search({ query: "Login", caseSensitive: "true" })).toEqual({ matches: [], scanned: 2, indexing: false });

    // Archived agents drop off the roster but must still be found by search.
    await client.agents.archive({ ids: ["conv1"] });
    expect((await client.agents.list()).agents.map((agent) => agent.id)).toEqual(["conv2"]);
    expect(await client.agents.search({ query: "login" })).toEqual({ matches: [{ id: "conv1" }], scanned: 2, indexing: false });

    expect(await client.agents.search({ query: "nothing here" })).toEqual({ matches: [], scanned: 2, indexing: false });
});

// Reports the live hold, not the summary flag, since the two can diverge across a daemon restart, so a window that never
// saw the turn end can offer the press. `ran` is false where the turn produced nothing worth resuming onto; a missing
// `resetsAt` or `scheduled` is meaningful, since the client branches on key presence.
test.each<[string, readonly AgentEvent[], unknown]>([
    // Costs ride beside `ran` when the daemon measured them (limit-way.ts).
    [
        "a spent allowance",
        [{ kind: "error", code: "rate_limit", message: "Claude usage limit reached. Send again once it resets." }],
        { reason: "limit", held: expect.objectContaining({ ran: false }) },
    ],
    // An uncoded error is a crash, an unresponsive agent, a watchdog: the press re-runs it.
    ["an uncoded error", [{ kind: "error", message: "Google turn timed out waiting for OpenCode." }], { reason: "stopped", held: { ran: false } }],
    [
        "the safety classifier",
        [
            { kind: "delta", text: "Reading the parser first." },
            {
                kind: "error",
                code: "safeguard-flagged",
                message: "API Error: Opus 5.5's safeguards flagged this message.",
                refusal: { category: "reasoning_extraction", resumeAt: "entry-7" },
            },
        ],
        { reason: "flagged", held: { ran: true } },
    ],
])("the transcript reports a turn stopped by %s as a held ending", async (_, frames, ending) => {
    const client = clientFor(
        createApp(
            services({
                async *agent() {
                    yield { kind: "session", sessionId: "sess-held" };
                    yield* frames;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    await runAgentTurn(client, { prompt: "rewrite the reconcile engine", conversationId: "conv-held" });
    const answered: unknown = (await client.agents.transcript({ id: "conv-held" })).ending;
    expect(answered).toStrictEqual(ending);
});

// A quote is a message read off the disk, and a common word is in most of what was ever filed.
test("agents.search quotes what the board shows and the newest filed matches, and names and counts the rest", async () => {
    const client = clientFor(
        createApp(
            services({
                async *agent(request) {
                    yield { kind: "session", sessionId: `session-${["oldest", "older", "newer", "live"].find((id) => request.spec.prompt.includes(id))}` };
                    yield { kind: "done" };
                },
                sessions: {
                    list: async () => [],
                    read: async (_dir, id) => [{ role: "assistant" as const, text: `the rail, said in ${id}` }],
                    readTail: async () => [],
                    search: async () => [],
                    exists: async () => true,
                },
            }),
        ),
    );
    for (const id of ["oldest", "older", "newer", "live"]) {
        await runAgentTurn(client, { prompt: id, conversationId: id, isolated: true });
    }
    await client.agents.archive({ ids: ["oldest", "older", "newer"] });
    const said = async (quotes?: number) =>
        Object.fromEntries((await client.agents.search({ query: "rail", ...(quotes === undefined ? {} : { quotes }) })).matches.map(({ id, snippet }) => [id, [snippet?.text, snippet?.messages]]));
    const whole = (id: string) => [`the rail, said in session-${id}`, 1];
    expect(await said()).toEqual({ oldest: whole("oldest"), older: whole("older"), newer: whole("newer"), live: whole("live") });
    expect(await said(1)).toEqual({ oldest: ["", 1], older: ["", 1], newer: whole("newer"), live: whole("live") });
});

test("agents.search reads the daemon transcript for a provider with no SDK prompt store", async () => {
    const codexSearchTranscript = (id: string): TranscriptRow[] =>
        id === "codex-search"
            ? [
                  { role: "user" as const, text: "open the codex task" },
                  { role: "assistant" as const, text: "I mentioned an assistant-needle" },
                  { role: "user" as const, text: "find durable-transcript-needle" },
              ]
            : [];
    const app = createApp(
        services({
            config: withTranslator,
            cliProxy: codexConnectedProxy,
            async *codexAgent() {
                yield { kind: "done" };
            },
            // Native Codex has no Claude SDK session; the daemon transcript is the provider-neutral search source here.
            transcripts: transcriptsOver(codexSearchTranscript),
            sessions: {
                list: async () => [],
                read: async () => [],
                readTail: async () => [],
                search: async () => [],
                exists: async () => true,
            },
        }),
    );
    const client = clientFor(app);
    await runAgentTurn(client, { prompt: "open the codex task", title: "Codex task", agent: "codex", conversationId: "codex-search" });

    expect(await client.agents.search({ query: "durable-transcript-needle" })).toMatchObject({
        matches: [{ id: "codex-search", snippet: { text: "find durable-transcript-needle", speaker: "user" } }],
    });
    // Agent-authored lines are searchable too, and report themselves as the agent's.
    expect(await client.agents.search({ query: "assistant-needle" })).toMatchObject({
        matches: [{ id: "codex-search", snippet: { text: "I mentioned an assistant-needle", speaker: "agent" } }],
    });
});

// A land only reads the checkout: the guard asks whether anyone is mid-sentence, not whether a turn is alive. `landed:
// false` here means the guard passed; these fakes point main at a directory that doesn't exist.
test("a mid-write land is refused, and with `force` it goes through, leaving the running turn's bookkeeping to the turn", async () => {
    const held = heldAgent([{ kind: "usage", costUsd: 0.25, inputTokens: 4, outputTokens: 2 }]);
    const client = clientFor(createApp(services({ agent: held.agent })));
    await client.agent.run({ prompt: "a long edit", conversationId: "conv1", isolated: true });
    // `run` answers before the pre-turn rebase is done, and that rebase holds the land lease: a press then is refused
    // as a second land. The body running means the rebase let go.
    await held.writing;
    // Parked with nothing raised: still writing, the one state the guard refuses.
    expect(await errorCode(client.agents.land({ id: "conv1" }))).toBe("CONFLICT");
    expect(await client.agents.land({ id: "conv1", force: true })).toMatchObject({ landed: false });
    expect((await client.agents.list()).agents[0]?.status).toBe("running");
    held.release();
    await collect(await client.agent.attach({ conversationId: "conv1" }));
    // The turn still settles itself afterward: usage flushed, mutex released, status updated.
    const { agents } = await client.agents.list();
    expect(agents[0]).toMatchObject({ id: "conv1", costUsd: 0.25 });
    expect(agents[0]?.status).not.toBe("running");
});

test("a turn parked on a question lands without a force: it is waiting for the user, not writing", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const client = clientFor(
        createApp(
            services({
                async *agent() {
                    yield {
                        kind: "question",
                        requestId: "q1",
                        questions: [{ question: "which one?", header: "Pick", multiSelect: false, options: [] }],
                    };
                    await gate;
                    yield { kind: "done" };
                },
            }),
        ),
    );
    await client.agent.run({ prompt: "ask me something", conversationId: "conv1", isolated: true });
    // Waits for the park to reach the registry via the relay, using SETTLES to avoid a flaky wait wedging later tests.
    await waitFor(async () => expect((await client.agents.list()).agents[0]?.status).toBe("awaiting"), SETTLES);
    // Landing without `force` succeeds, not refused, while parked on a question: only the user can resolve it.
    expect(await client.agents.land({ id: "conv1" })).toMatchObject({ landed: false });
    release?.();
    await collect(await client.agent.attach({ conversationId: "conv1" }));
});

// What a turn is still writing is not settled enough to take out, and a list that says otherwise by now is not guessed at.
test("undo waits for the turn, and refuses an update that is no longer there", async () => {
    const held = heldAgent();
    const client = clientFor(createApp(services({ agent: held.agent })));
    await client.agent.run({ prompt: "a long edit", conversationId: "conv1", isolated: true });
    await held.writing;
    expect(await errorCode(client.agents.undo({ id: "conv1", updates: ["gone"] }))).toBe("CONFLICT");
    held.release();
    await collect(await client.agent.attach({ conversationId: "conv1" }));
    expect(await client.agents.landedUpdates({ id: "conv1" })).toEqual({ updates: [] });
    expect(await errorCode(client.agents.undo({ id: "conv1", updates: ["gone"] }))).toBe("CONFLICT");
    expect(await errorCode(client.agents.landedUpdates({ id: "nobody" }))).toBe("NOT_FOUND");
});

// A pressed land that breaks answers the press with its error, as before, and now also stays on the card: before, the
// card went on reading Ready (or Finished) as if nothing had been tried.
test("a pressed land that breaks is kept on the card, not only answered to the press", async () => {
    let broken = false;
    const base = services();
    const client = clientFor(
        createApp(
            services({
                agentWorktrees: { ...base.agentWorktrees, relink: async (id, repos) => (broken ? ["root"] : base.agentWorktrees.relink(id, repos)) },
                agent: quietAgent,
            }),
        ),
    );
    await client.agent.run({ prompt: "an edit", conversationId: "conv1", isolated: true });
    await collect(await client.agent.attach({ conversationId: "conv1" }));
    broken = true;
    expect(await errorCode(client.agents.land({ id: "conv1" }))).toBe("INTERNAL_SERVER_ERROR");
    expect((await client.agents.get({ id: "conv1" })).landFailure).toEqual({
        reason: expect.stringContaining("lost its link"),
        code: "unlinked",
        at: expect.any(Number),
    });
});

test("archive answers with what it refused and why, and leaves those agents on the board", async () => {
    const daemon = services({
        agentWorktrees: {
            ...services().agentWorktrees,
            retire: async (id) => {
                if (id === "conv1") {
                    throw new Error("fatal: not a git repository: /work/vendor/.git/worktrees/vendor\n");
                }
            },
        },
    });
    const client = clientFor(createApp(daemon));
    await runAgentTurn(client, { prompt: "fix it", conversationId: "conv1", isolated: true });
    await runAgentTurn(client, { prompt: "and this", conversationId: "conv2", isolated: true });

    const answer = await client.agents.archive({ ids: ["conv1", "conv2"] });

    expect(answer.moved.map((agent) => agent.id)).toEqual(["conv2"]);
    // Reason is trimmed to one line, not git's full paragraph: this is what the board prints.
    expect(answer.failed).toEqual([{ id: "conv1", reason: "fatal: not a git repository: /work/vendor/.git/worktrees/vendor" }]);
    expect((await client.agents.list()).agents.map((agent) => agent.id)).toEqual(["conv1"]);
});

// The next turn reading the planted line as its own prior words is this feature's real contract; the transcript looking
// right alone is not.
test("agents.place appends the user's words as the agent's, retires the session, and the next turn reads them as its own", async () => {
    const { transcripts } = recorded();
    const requests: { prompt: string; sessionId?: string }[] = [];
    const client = clientFor(
        createApp(
            services({
                async *agent(request) {
                    requests.push({
                        prompt: request.spec.prompt,
                        ...(request.spec.sessionId === undefined ? {} : { sessionId: request.spec.sessionId }),
                    });
                    yield { kind: "session", sessionId: "sess-live" };
                    yield { kind: "done" };
                },
                transcripts,
            }),
        ),
    );
    await runAgentTurn(client, { prompt: "map the login flow", conversationId: "conv1", isolated: true });
    expect((await client.agents.list()).agents[0]).toMatchObject({ id: "conv1", sessionId: "sess-live" });

    const placed = "I checked the tests and they pass.";
    const answered = await client.agents.place({ id: "conv1", text: placed });
    expect(answered).toEqual({ ok: true, rowId: expect.stringMatching(/^[0-9a-z]{12}$/u) });

    // Newest row is the placed line, marked, exactly what the transcript route serves any reopening tab, under the id
    // the place answered, so the window that placed it holds the same row.
    expect((await client.agents.transcript({ id: "conv1" })).messages.at(-1)).toEqual({
        role: "assistant",
        text: placed,
        placed: true,
        rowId: answered.rowId,
    });
    // Only the session pointer is gone; the record above is what the conversation reads back as.
    expect((await client.agents.list()).agents[0]).not.toHaveProperty("sessionId");

    await runAgentTurn(client, { prompt: "carry on", conversationId: "conv1", isolated: true });
    const next = requests.at(-1);
    expect(next?.sessionId).toBeUndefined();
    // Session resumes nothing, so the fresh call is seeded from the record: the planted line reaches the model as the
    // agent's own prior words, with the human-facing mark stripped out.
    expect(next?.prompt).toContain(`Assistant: ${placed}`);
    expect(next?.prompt).not.toContain("placed");

    // Unknown id has no transcript to place into.
    expect(await errorCode(client.agents.place({ id: "ghost", text: "boo" }))).toBe("NOT_FOUND");
});

// A page counts a delegation's calls rather than carrying them, so `toolChildren` is the way back to them, and the only
// one an archived conversation has. `subagentTranscript` reads the same card as a transcript of its own where the runtime
// left no roster record and no file.
test("a delegation's calls and its subagent's transcript are read off its card", async () => {
    const { records, transcripts } = recorded();
    const child: TranscriptTool = { id: "call_child", name: "Grep", category: "search", status: "completed", target: "createCheckoutSession" };
    const client = clientFor(createApp(services({ agent: quietAgent, transcripts })));
    await runAgentTurn(client, { prompt: "delegate it", conversationId: "conv1", isolated: true });
    const card: TranscriptTool = {
        id: "call_agent",
        name: "Agent",
        category: "other",
        status: "completed",
        target: "Find every caller",
        content: [{ type: "text", text: "Two callers." }],
        children: [child],
    };
    records.set("conv1", [
        { role: "user", text: "delegate it" },
        { role: "assistant", text: "done", tools: [card] },
    ]);

    const paged = (await client.agents.transcript({ id: "conv1" })).messages.at(-1)?.tools?.[0];
    expect([paged?.nested, paged?.children]).toEqual([1, undefined]);
    expect(await client.agents.toolChildren({ id: "conv1", toolId: "call_agent" })).toEqual({ children: [child] });
    expect(await client.agents.subagentTranscript({ id: "conv1", subagentId: "call_agent" })).toEqual({
        messages: [
            { role: "user", text: "Find every caller" },
            { role: "assistant", text: "Two callers.", tools: [child] },
        ],
    });
    // Nothing recorded under that id answers empty, not an error; an unknown conversation is one.
    expect(await client.agents.toolChildren({ id: "conv1", toolId: "call_missing" })).toEqual({ children: [] });
    expect(await client.agents.subagentTranscript({ id: "conv1", subagentId: "call_missing" })).toEqual({ messages: [] });
    expect(await errorCode(client.agents.toolChildren({ id: "ghost", toolId: "call_agent" }))).toBe("NOT_FOUND");
    expect(await errorCode(client.agents.subagentTranscript({ id: "ghost", subagentId: "call_agent" }))).toBe("NOT_FOUND");
});

// A channel conversation delivers the placed line through the provider's gateway before appending; a failed delivery
// refuses the place. Tests run against real extension manifests, matching production.

// Shared in-memory record and one-frame turn for the channel-place tests; `ports` seeds the fake supervisor so a test
// controls whether the discord gateway is running.
const channelPlaceHarness = (ports: Record<string, number>, activity?: unknown[]) => {
    const { records, transcripts } = recorded();
    const client = clientFor(
        createApp(
            services({
                async *agent() {
                    yield { kind: "session", sessionId: "sess-live" };
                    yield { kind: "done" };
                },
                transcripts,
                serviceProcesses: fakeServiceProcesses(ports),
                ...(activity !== undefined
                    ? {
                          activity: unstubbed<Services["activity"]>("activity", {
                              append: async (event) => void activity.push(event),
                              list: async () => [],
                          }),
                      }
                    : {}),
            }),
        ),
    );
    return { client, records };
};

// Local stand-in for a gateway's loopback: records every /deliver body and answers as configured.
const fakeGateway = async (answer: { status: number; body: string }): Promise<{ port: number; deliveries: unknown[]; close: () => void }> => {
    const deliveries: unknown[] = [];
    const server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk: Buffer) => (raw += chunk.toString()));
        req.on("end", () => {
            if (req.method === "POST" && req.url === "/deliver") {
                deliveries.push({ path: req.url, body: JSON.parse(raw || "{}") });
                res.writeHead(answer.status, { "content-type": "text/plain" });
                res.end(answer.body);
                return;
            }
            res.writeHead(200, { "content-type": "text/plain" });
            res.end("ok");
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { port: (server.address() as AddressInfo).port, deliveries, close: () => server.close() };
};

test("agents.place in a channel conversation delivers the line to the provider's gateway, then appends and logs the send", async () => {
    const gateway = await fakeGateway({ status: 200, body: "ok" });
    const activity: unknown[] = [];
    try {
        const { client } = channelPlaceHarness({ [extensionProcessKey("intentic.discord", "gateway")]: gateway.port }, activity);
        await runAgentTurn(client, {
            prompt: "answer the mention",
            conversationId: "conv1",
            isolated: true,
            origin: { automationId: "auto", provider: "discord", channelId: "123" },
        });
        const answered = await client.agents.place({ id: "conv1", text: "On it. checking now." });
        expect(answered).toEqual({ ok: true, rowId: expect.stringMatching(/^[0-9a-z]{12}$/u) });
        expect(gateway.deliveries).toEqual([{ path: "/deliver", body: { channelId: "123", text: "On it. checking now." } }]);
        expect((await client.agents.transcript({ id: "conv1" })).messages.at(-1)).toEqual({
            role: "assistant",
            text: "On it. checking now.",
            placed: true,
            rowId: answered.rowId,
        });
        // Same activity row shape an ordinary agent send would produce.
        await waitFor(
            () =>
                expect(activity.filter((event) => (event as { type?: string }).type === "message.send")).toMatchObject([
                    { provider: "discord", direction: "out", channelId: "123", content: "On it. checking now.", conversationId: "conv1" },
                ]),
            SETTLES,
        );
    } finally {
        gateway.close();
    }
});

test("agents.place refuses a channel conversation whose gateway is down or refuses, in the gateway's words, leaving the record untouched", async () => {
    const refusal = "no connected Discord bot can post in this channel";
    const gateway = await fakeGateway({ status: 500, body: refusal });
    try {
        for (const [ports, message] of [
            [{}, undefined],
            [{ [extensionProcessKey("intentic.discord", "gateway")]: gateway.port }, refusal],
        ] as const) {
            const { client, records } = channelPlaceHarness(ports);
            await runAgentTurn(client, {
                prompt: "answer the mention",
                conversationId: "conv1",
                isolated: true,
                origin: { automationId: "auto", provider: "discord", channelId: "123" },
            });
            await expect(client.agents.place({ id: "conv1", text: "planted" })).rejects.toMatchObject({
                code: "BAD_GATEWAY",
                ...(message === undefined ? {} : { message }),
            });
            // Nothing appended and the session pointer kept: the conversation is unchanged by the failed attempt.
            expect((records.get("conv1") ?? []).some((row) => row.placed === true)).toBe(false);
            expect((await client.agents.list()).agents[0]).toMatchObject({ sessionId: "sess-live" });
        }
    } finally {
        gateway.close();
    }
});

// Same refusal shape as land/discard: place takes the turn's own mutex.
test("agents.place is refused while the agent's turn is running", async () => {
    const held = heldAgent();
    const client = clientFor(createApp(services({ agent: held.agent })));
    await client.agent.run({ prompt: "a long think", conversationId: "conv1", isolated: true });
    expect(await errorCode(client.agents.place({ id: "conv1", text: "planted" }))).toBe("CONFLICT");
    held.release();
    await collect(await client.agent.attach({ conversationId: "conv1" }));
});

// A reader keeps a cursor (`through`, and the id of the row before it) and asks only for what the record gained since;
// a record that no longer runs through the cursor answers its latest page, said not to carry on.
test("agents.transcript reads forward from a reader's cursor, and says what runs now", async () => {
    const record: TranscriptRow[] = Array.from({ length: 60 }, (_, index) =>
        index % 2 === 0 ? { role: "user", text: `ask ${index / 2}` } : { role: "assistant", text: `answer ${(index - 1) / 2}` },
    );
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let gated = false;
    const client = clientFor(
        createApp(
            services({
                async *agent() {
                    if (gated) {
                        await gate;
                    }
                    yield { kind: "done" };
                },
                transcripts: transcriptsOver(() => record),
            }),
        ),
    );
    await runAgentTurn(client, { prompt: "seed the registry", conversationId: "conv1" });

    // An editor that never reads forward sees today's page, with the cursor beside it and nothing said to run.
    const latest = await client.agents.transcript({ id: "conv1" });
    expect(latest).toMatchObject({ from: 20, more: true, through: 60 });
    expect(latest).not.toHaveProperty("continuous");
    expect(latest).not.toHaveProperty("live");
    // A page walked back ends where the next one starts.
    expect(await client.agents.transcript({ id: "conv1", before: 20 })).toMatchObject({ from: 0, through: 20 });

    record.push({ role: "user", text: "ask 30" }, { role: "assistant", text: "answer 30" });
    const afterRow = latest.messages.at(-1)?.rowId;
    expect(afterRow).toBe("@59");
    const gained = await client.agents.transcript({ id: "conv1", after: 60, afterRow });
    expect(gained).toMatchObject({ from: 60, through: 62, more: true, continuous: true });
    expect(gained.messages.map(({ text }) => text)).toEqual(["ask 30", "answer 30"]);
    // A cursor whose row is no longer there (a rewind since) gets the latest page, to replace what it holds.
    const rewound = await client.agents.transcript({ id: "conv1", after: 60, afterRow: "a-row-it-never-had" });
    expect(rewound).toMatchObject({ from: 22, through: 62, continuous: false });
    expect(rewound.messages).toHaveLength(40);
    // `before` is paging back, whatever `after` says.
    expect(await client.agents.transcript({ id: "conv1", before: 20, after: 60, afterRow })).not.toHaveProperty("continuous");

    // While a turn runs, every answer names it: the record does not hold its rows yet, and its stream does.
    gated = true;
    const { run } = await client.agent.run({ prompt: "a long think", conversationId: "conv1" });
    expect((await client.agents.transcript({ id: "conv1", after: 62, afterRow: "@61" })).live).toBe(run);
    release?.();
    await collect(await client.agent.attach({ conversationId: "conv1" }));
    expect(await client.agents.transcript({ id: "conv1" })).not.toHaveProperty("live");
});

// The queue sends its next message a moment after a turn ends; a reader that watched the turn end asks for the one
// after it and is answered once it starts, rather than asking again on a timer.
test("agent.attach after a run it watched end opens on the next run, once it starts", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let gated = false;
    const client = clientFor(
        createApp(
            services({
                async *agent() {
                    if (gated) {
                        await gate;
                    }
                    yield { kind: "done" };
                },
            }),
        ),
    );
    await runAgentTurn(client, { prompt: "first", conversationId: "conv1", isolated: true });
    const [ended] = await collect(await client.agent.attach({ conversationId: "conv1" }));
    const first = ended?.kind === "attached" ? ended.run : undefined;
    expect(first).toEqual(expect.any(String));

    const following = client.agent.attach({ conversationId: "conv1", after: first });
    await quiet();
    gated = true;
    const { run: second } = await client.agent.run({ prompt: "second", conversationId: "conv1", isolated: true });
    const stream = await following;
    const head = await stream.next();
    expect(head.value).toMatchObject({ kind: "attached", run: second });
    expect(second).not.toBe(first);
    release?.();
    await collect(stream);
    // Asked after a run that is not the newest, it opens on the newest at once.
    expect((await collect(await client.agent.attach({ conversationId: "conv1", after: "an-older-run" })))[0]).toMatchObject({ run: second });
});

// A daemon whose every checkout removal waits for `letGo`, over one settled conversation.
const deleting = async () => {
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const base = services({ agent: quietAgent });
    const daemon = services({
        agent: quietAgent,
        agentWorktrees: {
            ...base.agentWorktrees,
            remove: async () => {
                reached.resolve();
                await gate.promise;
            },
        },
        workflowRuns: { ...base.workflowRuns, list: async () => [] },
    });
    const client = clientFor(createApp(daemon));
    await runAgentTurn(client, { prompt: "fix it", conversationId: "conv1", isolated: true });
    return { client, daemon, reached: reached.promise, letGo: gate.resolve };
};

// Words sent into a conversation on its way out were queued and went with it, and a restore put its card back for the
// moment it had left.
test.each(["discard", "purge"] as const)("while a conversation is being deleted (%s), a message, a restore and a Continue are each told so", async (press) => {
    const { client, daemon, reached, letGo } = await deleting();
    if (press === "purge") {
        await client.agents.archive({ ids: ["conv1"] });
    }
    const going = press === "purge" ? client.agents.purge() : client.agents.discard({ id: "conv1" });
    await reached;

    const told = expect.objectContaining({ code: "CONFLICT", message: "this conversation is being deleted, and cannot be brought back" });
    await expect(client.agent.run({ prompt: "one more thing", conversationId: "conv1" })).rejects.toEqual(told);
    await expect(client.agents.unarchive({ ids: ["conv1"] })).rejects.toEqual(told);
    await expect(client.agent.resume({ conversationId: "conv1" })).rejects.toEqual(told);
    // Said by whoever does not come through a route: an agent, a wake.
    expect(await daemon.turns.say({ voice: "sandbox", turn: { conversationId: "conv1", prompt: "a job ended" } })).toEqual({
        why: "this conversation is being deleted, and cannot be brought back",
    });
    letGo();
    await going;

    expect(await errorCode(client.agents.unarchive({ ids: ["conv1"] }))).toBe("NOT_FOUND");
    expect((await client.agents.list()).agents).toEqual([]);
});

test("the archive goes out as the JSON it is, compressed for a browser, and as what moved to whoever names the copy they hold", async () => {
    const app = createApp(services());
    const client = clientFor(app);
    // Enough of them that the answer is worth compressing.
    const filed = ["conv-a", "conv-b", "conv-c", "conv-d"];
    for (const conversationId of [...filed, "conv-e"]) {
        await runAgentTurn(client, { prompt: `Look at ${conversationId}`, conversationId });
    }
    await client.agents.archive({ ids: filed });
    const sent = await app.request("/agents/archived", { headers: { "accept-encoding": "gzip", "x-forwarded-for": "10.0.0.1" } });
    expect([sent.headers.get("content-type"), sent.headers.get("content-encoding")]).toEqual(["application/json", "gzip"]);

    const whole = await client.agents.archived();
    expect([whole.agents.map((card) => card.id), whole.since, whole.held]).toEqual([filed, undefined, []]);
    await client.agents.archive({ ids: ["conv-e"] });
    await client.agents.unarchive({ ids: ["conv-a"] });
    const moved = await client.agents.archived({ since: whole.tag });
    expect([moved.agents.map((card) => card.id), moved.gone, moved.since]).toEqual([["conv-e"], ["conv-a"], whole.tag]);
    expect((await client.agents.archived({ only: "ids" })).ids?.toSorted()).toEqual(["conv-b", "conv-c", "conv-d", "conv-e"]);
});
