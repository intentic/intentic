import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { SteeringQueue } from "../../agent/checkpoints/agent-steering.js";
import { createCodexAgent } from "./codex-agent.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { fakeCodexProcess } from "./codex-app-server.testing.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { forgetNamespaceEntry, registerMountEntry } from "../../workload/namespace-entry.js";
import { rootExecution } from "../../workload/agent-execution.testing.js";
import { z } from "zod";
import { CODEX_INPUT_LIMIT, CodexRpcError } from "./turn/codex-steering.js";
import { requiredMcpMissing } from "./startup/required-mcp.js";
import {
    type AppServerNotification,
    type CodexAppServerConnector,
    type CodexEvent,
    type CodexTurn,
    createCodexAppServerRunner,
    stdioConnector,
} from "./codex-app-server.js";

interface RequestCall {
    readonly method: string;
    readonly params: unknown;
}

// What the fake app-server sends, in order: a notification, a server request answered via answered, or a barrier
// promise the stream waits on before continuing (so a mid-turn steer lands before the frames after it).
type Incoming = AppServerNotification | { readonly request: string; readonly params: unknown } | { readonly await: Promise<unknown> };

interface FakeAppServerOptions {
    // What skills/list answers with: the SkillMetadata array of the one cwd entry. Left out, the build refuses the method.
    readonly skills?: readonly unknown[];
    // Turns that refuse every steer as no longer running; others take them once started.
    readonly refuseSteersInto?: readonly string[];
    // The turn id turn/steer reports the message landed on. Defaults to the turn it was aimed at.
    readonly steeredTurnId?: string;
    // What mcpServerStatus/list reports for the server asked about, one answer per ask, the last repeating.
    readonly mcpStatus?: readonly string[];
    // The startup states Codex then reports for that server (mcpServer/startupStatus/updated), in order: told to
    // watchers right after the first status answer, or before it, as Codex may send one while the ask is in flight.
    readonly mcpStartup?: readonly string[];
    readonly mcpStartupBeforeAnswer?: boolean;
    // The thread the startup reports name; the turn's own unless a test says otherwise.
    readonly mcpStartupThread?: string;
}

const InputParamsSchema = z.object({ input: z.array(z.object({ text: z.string().optional() }).loose()).optional(), expectedTurnId: z.string().optional() }).loose();

// Codex's own check on turn/start and turn/steer (turn_processor.rs, 0.172), made before anything about the turn: the text
// items of the request's whole input, summed, against its cap.
const refuseTooLarge = (params: unknown): void => {
    const actual = (InputParamsSchema.parse(params).input ?? []).reduce((sum, item) => sum + (item.text?.length ?? 0), 0);
    if (actual > CODEX_INPUT_LIMIT) {
        throw new CodexRpcError(`Input exceeds the maximum length of ${CODEX_INPUT_LIMIT} characters.`, -32602, {
            input_error_code: "input_too_large",
            max_chars: CODEX_INPUT_LIMIT,
            actual_chars: actual,
        });
    }
};

const fakeAppServer = (incoming: readonly Incoming[], options: FakeAppServerOptions = {}) => {
    const requests: RequestCall[] = [];
    const answered: unknown[] = [];
    let closed = false;
    let active = false;
    let starts = 0;
    const accepted: unknown[] = [];
    const watchers = new Set<(notification: AppServerNotification) => void>();
    const reportStartup = (): void => {
        for (const status of options.mcpStartup ?? []) {
            for (const watcher of watchers) {
                watcher({ method: "mcpServer/startupStatus/updated", params: { threadId: options.mcpStartupThread ?? "thr-new", name: "gate", status } });
            }
        }
    };
    const connector: CodexAppServerConnector = async () => ({
        request: async (method, params) => {
            requests.push({ method, params });
            if (method === "initialize") {
                return { userAgent: "fake" };
            }
            if (method === "thread/start") {
                return { thread: { id: "thr-new" } };
            }
            if (method === "thread/resume") {
                return { thread: { id: "thr-resumed" } };
            }
            if (method === "skills/list" && options.skills !== undefined) {
                return { data: [{ cwd: "/workspace/repo", errors: [], skills: options.skills }] };
            }
            if (method === "turn/start" || method === "review/start") {
                refuseTooLarge(params);
                starts += 1;
                return { turn: { id: `turn-${starts}` } };
            }
            if (method === "mcpServerStatus/list") {
                const asked = requests.filter((call) => call.method === method).length;
                const status = options.mcpStatus?.[Math.min(asked, options.mcpStatus.length) - 1];
                if (asked === 1) {
                    if (options.mcpStartupBeforeAnswer === true) {
                        reportStartup();
                    } else {
                        setImmediate(reportStartup);
                    }
                }
                return { data: [{ name: "gate", runtimeStatus: status ?? null }] };
            }
            if (method === "turn/steer") {
                refuseTooLarge(params);
                const expected = InputParamsSchema.parse(params).expectedTurnId;
                if (!active || options.refuseSteersInto?.includes(expected ?? "")) {
                    throw new Error("no active turn to steer");
                }
                accepted.push(params);
                return { turnId: options.steeredTurnId ?? expected };
            }
            throw new Error(`unstubbed app-server request ${method}`);
        },
        notify: () => undefined,
        watch: (listener) => {
            watchers.add(listener);
            return () => {
                watchers.delete(listener);
            };
        },
        messages: (async function* () {
            for (const message of incoming) {
                if ("await" in message) {
                    await message.await;
                    continue;
                }
                if ("request" in message) {
                    yield { kind: "request", method: message.request, params: message.params, respond: (result) => answered.push(result) };
                    continue;
                }
                if (message.method === "turn/started") {
                    active = true;
                }
                yield { kind: "notification", ...message };
            }
        })(),
        close: () => {
            closed = true;
        },
    });
    const sent = (method: string): readonly unknown[] => requests.filter((call) => call.method === method).map((call) => call.params);
    return { connector, requests, sent, answered, accepted, closed: () => closed, watching: () => watchers.size };
};

const TRANSLATOR_CONFIG: NonNullable<CodexTurn["config"]> = {
    "model_providers.translator": {
        name: "translator",
        base_url: "http://127.0.0.1:8788/v1",
        wire_api: "responses",
        env_key: "CODEX_API_KEY",
        http_headers: { "x-openai-actor-authorization": "intentic" },
        supports_websockets: false,
    },
};

const turn = (over: Partial<CodexTurn> = {}): CodexTurn => ({
    prompt: "draw a crocodile",
    images: ["/workspace/reference.png"],
    env: { CODEX_HOME: "/codex" },
    modelProvider: "translator",
    config: TRANSLATOR_CONFIG,
    options: {
        workingDirectory: "/workspace/repo",
        sandboxMode: "danger-full-access",
        approvalPolicy: "never",
        model: "gpt-5.6-sol",
        modelReasoningEffort: "low",
    },
    signal: new AbortController().signal,
    ...over,
});

// Messages of the run's own first turn, in its own thread.
const own = <P extends object>(params: P) => ({ threadId: "thr-new", turnId: "turn-1", ...params });
const item = (value: object, phase = "completed"): Incoming => ({ method: `item/${phase}`, params: own({ item: value }) });
const started = (id = "turn-1"): Incoming => ({ method: "turn/started", params: { threadId: "thr-new", turn: { id } } });
const ended = (id = "turn-1", status = "completed", error: object | null = null): Incoming => ({
    method: "turn/completed",
    params: { threadId: "thr-new", turn: { id, status, error } },
});
const COMPLETED = ended();
const text = (words: string) => ({ type: "text", text: words, text_elements: [] });
const IMAGE = { type: "localImage", path: "/workspace/reference.png" };

// Runs one turn against `incoming`, letting `onEvent` answer what it is asked as it comes.
const run = async (
    incoming: readonly Incoming[],
    { onEvent, ...options }: FakeAppServerOptions & { readonly onEvent?: (event: CodexEvent) => void } = {},
    over: Partial<CodexTurn> = {},
) => {
    const appServer = fakeAppServer(incoming, options);
    const events: CodexEvent[] = [];
    for await (const event of createCodexAppServerRunner(appServer.connector)(turn(over))) {
        events.push(event);
        onEvent?.(event);
    }
    return { ...appServer, events };
};

// Codex's own reviewer, published beside the thread's skills.
const REVIEW_ROW = expect.objectContaining({ name: "review", path: "" });

test("a turn's wire inputs keep translator configuration but never the daemon namespace reference", async () => {
    const namespace = registerMountEntry(62004);
    try {
        const { events, requests, closed } = await run([started(), COMPLETED], {}, { namespace: { pid: namespace.pid, cwd: WORKSPACE_ROOT, namespace } });
        // A build that refuses skills/list costs the turn nothing but its skills.
        expect(events).toEqual([
            { type: "thread.started", thread_id: "thr-new" },
            { type: "commands", skills: [REVIEW_ROW] },
            { type: "turn.started" },
            { type: "turn.completed" },
        ]);
        expect(requests.slice(1)).toEqual([
            {
                method: "thread/start",
                params: {
                    model: "gpt-5.6-sol",
                    modelProvider: "translator",
                    cwd: "/workspace/repo",
                    approvalPolicy: "never",
                    sandbox: "danger-full-access",
                    config: TRANSLATOR_CONFIG,
                },
            },
            { method: "skills/list", params: { cwds: ["/workspace/repo"], forceReload: false } },
            {
                method: "turn/start",
                params: {
                    threadId: "thr-new",
                    input: [text("draw a crocodile"), IMAGE],
                    cwd: "/workspace/repo",
                    approvalPolicy: "never",
                    sandboxPolicy: { type: "dangerFullAccess" },
                    model: "gpt-5.6-sol",
                    effort: "low",
                },
            },
        ]);
        expect(closed()).toBe(true);
    } finally {
        forgetNamespaceEntry(namespace);
    }
});

test("instructions, a fast tier and a collaboration mode ride the thread and turn requests", async () => {
    const { sent } = await run([COMPLETED], {}, {
        instructions: { base: "You write release notes.", developer: "Be brief." },
        options: { ...turn().options, serviceTier: "priority", collaborationMode: "plan" },
    });
    expect(sent("thread/start")).toMatchObject([{ baseInstructions: "You write release notes.", developerInstructions: "Be brief.", serviceTier: "priority" }]);
    // The mode's settings outrank the turn's own model and effort, so both ride inside it as picked.
    expect(sent("turn/start")).toMatchObject([
        { serviceTier: "priority", collaborationMode: { mode: "plan", settings: { model: "gpt-5.6-sol", reasoning_effort: "low", developer_instructions: null } } },
    ]);
});

test("resumes an existing thread without emitting a duplicate session event", async () => {
    const { events, sent } = await run([{ method: "turn/completed", params: { threadId: "thr-resumed", turn: { id: "turn-1", status: "completed", error: null } } }], {}, { sessionId: "thr-old" });
    expect(events).toEqual([{ type: "commands", skills: [REVIEW_ROW] }, { type: "turn.completed" }]);
    expect(sent("thread/resume")).toMatchObject([{ threadId: "thr-old" }]);
});

// What Codex sends for each kind of item, and the item the turn reads it as.
test.each<[object, object]>([
    [
        { type: "imageGeneration", id: "i", status: "completed", revisedPrompt: "a green crocodile", result: "cG5n", savedPath: "/codex/generated_images/thr-new/ig-1.png" },
        { type: "image_generation", status: "completed", revised_prompt: "a green crocodile", result: "cG5n", saved_path: "/codex/generated_images/thr-new/ig-1.png" },
    ],
    [
        { type: "fileChange", id: "i", changes: [{ path: "/workspace/src/app.ts", kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@" }], status: "completed" },
        { type: "file_change", changes: [{ path: "/workspace/src/app.ts", kind: "update", diff: "@@ -1 +1 @@" }], status: "completed" },
    ],
    [{ type: "reasoning", id: "i", summary: ["first", "second"] }, { type: "reasoning", text: "first\nsecond" }],
    [
        { type: "commandExecution", id: "i", command: "pnpm test", aggregatedOutput: "passed", exitCode: 0, status: "completed" },
        { type: "command_execution", command: "pnpm test", aggregated_output: "passed", exit_code: 0, status: "completed" },
    ],
    [
        { type: "mcpToolCall", id: "i", server: "docs", tool: "search", status: "completed", result: { content: [{ type: "text", text: "result" }] }, error: null },
        { type: "mcp_tool_call", server: "docs", tool: "search", status: "completed", result: { content: [{ type: "text", text: "result" }] } },
    ],
    [{ type: "webSearch", id: "i", query: "crocodile" }, { type: "web_search", query: "crocodile" }],
    [{ type: "contextCompaction", id: "i" }, { type: "context_compaction" }],
    [{ type: "plan", id: "i", text: "1. Add the route." }, { type: "plan", text: "1. Add the route." }],
])("reads Codex's item %j", async (sent, read) => {
    const { events } = await run([item(sent), COMPLETED]);
    expect<unknown[]>(events).toContainEqual({ type: "item.completed", item: { id: "i", ...read } });
});

test("a plan update is a to-do list, and a warning is no error: the turn carries on after it", async () => {
    const { events } = await run([
        { method: "turn/plan/updated", params: own({ explanation: null, plan: [{ step: "draw", status: "completed" }] }) },
        { method: "warning", params: { threadId: "thr-new", message: "fallback metadata" } },
        COMPLETED,
    ]);
    expect(events.slice(2)).toEqual([
        { type: "item.updated", item: { id: "plan-turn-1", type: "todo_list", items: [{ text: "draw", completed: true }] } },
        { type: "warning", message: "fallback metadata" },
        { type: "turn.completed" },
    ]);
});

test("rejects malformed fields on a known app-server item", async () => {
    const appServer = fakeAppServer([item({ type: "agentMessage", id: "m1", text: 42 })]);
    await expect(Array.fromAsync(createCodexAppServerRunner(appServer.connector)(turn()))).rejects.toThrow("invalid agentMessage.text");
    expect(appServer.closed()).toBe(true);
});

// Codex's own subagents run in threads of their own on the turn's connection; the spawn call names the thread only as it
// completes, and the thread may already have begun. Everything it sends reads as the spawn call's subagent, and its
// commands answer to the same rules its parent's do rather than being waved through.
test("a subagent's thread reads under the spawn call that started it, and its commands are asked about", async () => {
    const spawn = (status: string, receiverThreadIds: readonly string[], agentsStates: object) => ({
        id: "spawn-1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        status,
        senderThreadId: "thr-new",
        receiverThreadIds,
        prompt: "Port the purge job\nRetire rows past 30 days.",
        model: "gpt-5.6-luna",
        reasoningEffort: null,
        agentsStates,
    });
    const child = <P extends object>(params: P) => ({ threadId: "thr-child", turnId: "turn-c1", ...params });
    const { events, answered } = await run([
        item(spawn("inProgress", [], {}), "started"),
        { method: "item/started", params: child({ item: { id: "cmd-c1", type: "commandExecution", command: "rg purge", status: "inProgress", aggregatedOutput: "" } }) },
        item(spawn("completed", ["thr-child"], { "thr-child": { status: "pendingInit", message: null } })),
        { request: "item/commandExecution/requestApproval", params: child({ command: "rm -rf dist", cwd: `${WORKSPACE_ROOT}/app` }) },
        { method: "item/completed", params: child({ item: { id: "msg-c1", type: "agentMessage", text: "Ported." } }) },
        {
            method: "thread/tokenUsage/updated",
            params: child({ tokenUsage: { total: { inputTokens: 500, cachedInputTokens: 300, cacheWriteInputTokens: 100, outputTokens: 50 } } }),
        },
        { method: "turn/completed", params: { threadId: "thr-child", turn: { id: "turn-c1", status: "completed" } } },
        COMPLETED,
    ]);
    const read = events.flatMap((event): readonly unknown[] => {
        if (event.type === "item.started" || event.type === "item.completed") {
            return [`${event.type} ${event.item.type} ${event.item.id} under ${event.parent ?? "the turn"}`];
        }
        if (event.type === "command_approval.requested") {
            // Where Codex will run it rides along, so the gate places an install by it.
            return [`asked about ${event.command} in ${event.cwd ?? "the turn's cwd"}`];
        }
        return event.type === "subagent.usage" || event.type === "subagent.ended" ? [event] : [];
    });
    expect(read).toEqual([
        "item.started collab_agent_tool_call spawn-1 under the turn",
        "item.completed collab_agent_tool_call spawn-1 under the turn",
        "item.started command_execution cmd-c1 under spawn-1",
        "asked about rm -rf dist in /work/app",
        "item.completed agent_message msg-c1 under spawn-1",
        // Cached and cache-written input are counted apart from the uncached input they arrive inside of.
        { type: "subagent.usage", parent: "spawn-1", input: 100, output: 50, cacheRead: 300, cacheCreation: 100 },
        expect.objectContaining({ type: "subagent.ended", parent: "spawn-1", status: "completed" }),
    ]);
    // Asked, not waved through: nothing answered the subagent's command before the card did.
    expect(answered).toEqual([]);
    expect(events.find((event) => event.type === "item.completed" && event.item.type === "collab_agent_tool_call")).toMatchObject({
        item: {
            tool: "spawnAgent",
            status: "completed",
            prompt: "Port the purge job\nRetire rows past 30 days.",
            model: "gpt-5.6-luna",
            receivers: ["thr-child"],
            states: { "thr-child": { status: "pendingInit" } },
        },
    });
});

const LAST_USAGE = { totalTokens: 41_000, inputTokens: 40_000, cachedInputTokens: 30_000, cacheWriteInputTokens: 0, outputTokens: 1_000, reasoningOutputTokens: 200 };

test("maps failed and interrupted app-server turns to terminal failures, with Codex's type and what the turn spent", async () => {
    const interrupted = await run([ended("turn-1", "interrupted")]);
    expect(interrupted.events.at(-1)).toEqual({ type: "turn.failed", error: { message: "Codex turn was interrupted" } });

    const { events } = await run([
        {
            method: "error",
            params: own({
                willRetry: true,
                error: { message: "Reconnecting... 1/5", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } }, additionalDetails: null },
            }),
        },
        { method: "thread/tokenUsage/updated", params: own({ tokenUsage: { total: LAST_USAGE, last: LAST_USAGE, modelContextWindow: null } }) },
        ended("turn-1", "failed", { message: "usage limit reached", codexErrorInfo: "usageLimitExceeded", additionalDetails: null }),
    ]);
    expect(events.slice(2)).toEqual([
        { type: "error", message: "Reconnecting... 1/5", willRetry: true, info: { kind: "responseStreamDisconnected", httpStatus: 502 } },
        {
            type: "turn.failed",
            error: { message: "usage limit reached", info: { kind: "usageLimitExceeded" } },
            usage: { input_tokens: 40_000, cached_input_tokens: 30_000, cache_write_input_tokens: 0, output_tokens: 1_000, reasoning_output_tokens: 200 },
        },
    ]);
});

test("live text, context fill and a reroute are read for this turn only", async () => {
    const delta = (method: string, extra: object = {}): Incoming => ({ method, params: own({ itemId: "i1", delta: "hi", ...extra }) });
    const { events } = await run([
        delta("item/agentMessage/delta"),
        delta("item/reasoning/summaryTextDelta", { summaryIndex: 1 }),
        delta("item/commandExecution/outputDelta"),
        delta("item/agentMessage/delta", { turnId: "turn-other" }),
        // Raw reasoning is left out: the completed item shows the summary only.
        delta("item/reasoning/textDelta", { contentIndex: 0 }),
        { method: "thread/tokenUsage/updated", params: own({ tokenUsage: { total: LAST_USAGE, last: LAST_USAGE, modelContextWindow: 272_000 } }) },
        { method: "model/rerouted", params: own({ fromModel: "gpt-6-sol", toModel: "gpt-5.5", reason: "highRiskCyberActivity" }) },
        COMPLETED,
    ]);
    expect(events.filter((event) => event.type === "item.delta")).toEqual([
        { type: "item.delta", item_id: "i1", channel: "message", text: "hi" },
        { type: "item.delta", item_id: "i1", channel: "reasoning", text: "hi", part: 1 },
        { type: "item.delta", item_id: "i1", channel: "output", text: "hi" },
    ]);
    expect(events).toContainEqual({ type: "context", tokens: 41_000, window: 272_000 });
    expect(events).toContainEqual({ type: "model.rerouted", from: "gpt-6-sol", to: "gpt-5.5", reason: "highRiskCyberActivity" });
});

const SKILLS = [
    {
        name: "release",
        description: "The whole release runbook, written for a model to read in full.",
        shortDescription: "legacy blurb",
        interface: { shortDescription: "Cut a release" },
        path: "/workspace/repo/.codex/skills/release",
        enabled: true,
        scope: "repo",
    },
    { name: "retired", description: "switched off in config", path: "/workspace/repo/.codex/skills/retired", enabled: false, scope: "user" },
];
const RELEASE = { type: "skill", name: "release", path: "/workspace/repo/.codex/skills/release" };
const NOTES = "## Where this turn's files live\n\nUse relative paths.\n\n---\n\n";

// Every worktree turn carries a note in front of the words, so a name read from the prompt's start never resolved.
test.each<[string, readonly object[]]>([
    ["/release patch please", [RELEASE, text("patch please"), IMAGE]],
    [`${NOTES}/release patch please`, [RELEASE, text(`${NOTES}patch please`), IMAGE]],
    ["/etc/hosts is stale — fix it", [text("/etc/hosts is stale — fix it"), IMAGE]],
])("publishes the thread's enabled skills, and sends %j with the skill it picks", async (prompt, input) => {
    const { events, sent } = await run([COMPLETED], { skills: SKILLS }, { prompt });
    // The one-line blurb wins over the body, and the disabled skill is not offered at all.
    expect(events).toContainEqual({
        type: "commands",
        skills: [{ name: "release", description: "Cut a release", path: "/workspace/repo/.codex/skills/release" }, REVIEW_ROW],
    });
    expect(sent("turn/start")).toMatchObject([{ input }]);
});

// Codex's reviewer is its own request, not a prompt: the thread reviews, and its items stream as any turn's.
test.each<[string, object]>([
    ["/review", { type: "uncommittedChanges" }],
    ["/review branch main", { type: "baseBranch", branch: "main" }],
    ["/review 4f7c1416ec", { type: "commit", sha: "4f7c1416ec", title: null }],
    ["/review the retry loop in the uploader", { type: "custom", instructions: "the retry loop in the uploader" }],
])("%s starts Codex's reviewer on the thread, aimed at what its words name", async (words, target) => {
    const { sent } = await run([COMPLETED], { skills: SKILLS }, { prompt: `${NOTES}${words}` });
    expect(sent("review/start")).toEqual([{ threadId: "thr-new", target, delivery: "inline" }]);
    expect(sent("turn/start")).toEqual([]);
});

test("a thread skill named review keeps the name, and is sent as that skill", async () => {
    const { events, sent } = await run([COMPLETED], { skills: [{ ...SKILLS[0], name: "review", interface: undefined, shortDescription: "House review" }] }, { prompt: "/review" });
    expect(events).toContainEqual({ type: "commands", skills: [{ name: "review", description: "House review", path: "/workspace/repo/.codex/skills/release" }] });
    expect(sent("review/start")).toEqual([]);
});

// path-literals: content, the file a Codex finding names as its rendered review carries it
const REVIEW_TEXT = [
    "The retry path can lose an upload.",
    "",
    "Full review comments:",
    "",
    "- [P1] Retry drops the last chunk — /workspace/repo/src/upload.ts:40-44",
    "  The loop exits before the final flush.",
    "  A 3-chunk file uploads 2.",
    "- Timeout is never cleared — /workspace/repo/src/upload.ts:12",
].join("\n");

test("a review's end is the reviewer's word on the bubble and its findings on one card", async () => {
    const { events } = await run([item({ type: "exitedReviewMode", id: "rv1", review: REVIEW_TEXT }), COMPLETED], { skills: SKILLS }, { prompt: "/review" });
    expect(events).toContainEqual({ type: "item.completed", item: { id: "rv1", type: "agent_message", text: "The retry path can lose an upload." } });
    expect(events).toContainEqual({
        type: "frame",
        frame: {
            kind: "review",
            review: {
                id: "review-rv1",
                source: "codex",
                findings: [
                    {
                        file: "/workspace/repo/src/upload.ts",
                        line: 40,
                        endLine: 44,
                        summary: "Retry drops the last chunk",
                        priority: 1,
                        body: "The loop exits before the final flush.\nA 3-chunk file uploads 2.",
                    },
                    { file: "/workspace/repo/src/upload.ts", line: 12, summary: "Timeout is never cleared" },
                ],
            },
        },
    });
});

// A steering channel that yields `texts` and resolves `queued` once every one of them has been taken by the run.
const steeringOf = (...texts: readonly string[]) => {
    const taken = Promise.withResolvers<undefined>();
    const steering = (async function* () {
        yield* texts;
        taken.resolve(undefined);
    })();
    return { steering, queued: { await: taken.promise } };
};

test("a steering message waits for the turn to start, reaches it, and the run follows the turn it landed on", async () => {
    const { steering, queued } = steeringOf("use fetch instead");
    const { events, accepted } = await run(
        [
            // Codex refuses a steer until its turn has started.
            { await: new Promise<void>((resolve) => setImmediate(resolve)) },
            started(),
            queued,
            // The turn the steer replaced completes as interrupted; that must NOT end this run.
            ended("turn-1", "interrupted"),
            { method: "item/completed", params: own({ turnId: "turn-2", item: { type: "agentMessage", id: "m1", text: "Using fetch." } }) },
            ended("turn-2"),
        ],
        { steeredTurnId: "turn-2" },
        { steering },
    );
    expect(events.slice(2)).toEqual([
        { type: "turn.started" },
        { type: "item.completed", item: { id: "m1", type: "agent_message", text: "Using fetch." } },
        { type: "turn.completed" },
    ]);
    expect(accepted).toEqual([{ threadId: "thr-new", expectedTurnId: "turn-1", input: [text("use fetch instead")] }]);
});

const half = CODEX_INPUT_LIMIT / 2 + 1;

test.each<[string, { readonly steers: readonly string[]; readonly refused?: boolean; readonly steered: readonly string[]; readonly followUp?: readonly string[]; readonly undelivered?: string }]>([
    ["refused as too late becomes the next turn's input on the same thread", { steers: ["too late"], refused: true, steered: [], followUp: ["too late"] }],
    [
        "over Codex's cap is dropped with a notice, and the next still reaches the same turn",
        { steers: ["x".repeat(CODEX_INPUT_LIMIT + 1), "use fetch instead"], steered: ["use fetch instead"], undelivered: "1,048,577" },
    ],
    [
        "over Codex's cap is left out of the follow-up turn with a notice, and the held ones beside it still go",
        { steers: ["first", "x".repeat(CODEX_INPUT_LIMIT + 5), "second"], refused: true, steered: [], followUp: ["first", "second"], undelivered: "1,048,581" },
    ],
    [
        "that fits Codex's cap only apart from the first held one steers into the follow-up the first started",
        { steers: ["a".repeat(half), "b".repeat(half)], refused: true, steered: ["b".repeat(half)], followUp: ["a".repeat(half)] },
    ],
])("a message sent mid-turn %s", async (_what, { steers, refused = false, steered, followUp, undelivered }) => {
    const { steering, queued } = steeringOf(...steers);
    const { events, sent, accepted } = await run(
        [started(), queued, COMPLETED, ...(followUp === undefined ? [] : [started("turn-2"), ended("turn-2")])],
        { refuseSteersInto: refused ? ["turn-1"] : [] },
        { steering },
    );
    expect(events.at(-1)).toEqual({ type: "turn.completed" });
    expect(events.filter((event) => event.type === "warning")).toEqual(
        undelivered === undefined
            ? []
            : [
                  {
                      type: "warning",
                      message: `A message sent while this turn ran did not reach Codex: "${"x".repeat(60)}…" is ${undelivered} characters long, past the 1,048,576 Codex takes in one message. Send it again shorter, or save it to a file and point to the file.`,
                  },
              ],
    );
    expect(accepted).toEqual(steered.map((words) => ({ threadId: "thr-new", expectedTurnId: refused ? "turn-2" : "turn-1", input: [text(words)] })));
    expect(sent("turn/start").slice(1)).toEqual(followUp === undefined ? [] : [expect.objectContaining({ threadId: "thr-new", input: followUp.map(text) })]);
});

test("final completion refuses a steer while terminal usage is still being consumed", async () => {
    const steering = new SteeringQueue();
    const appServer = fakeAppServer([started(), { method: "thread/tokenUsage/updated", params: own({ tokenUsage: { last: LAST_USAGE } }) }, COMPLETED]);
    const agent = createCodexAgent({ codexHome: "/codex", runner: createCodexAppServerRunner(appServer.connector) });
    const admitted: boolean[] = [];
    const execution = rootExecution({ localCwd: WORKSPACE_ROOT });
    try {
        for await (const event of agent({
            execution: execution.context,
            spec: { prompt: "hello", cwd: WORKSPACE_ROOT, steering },
            policy: {},
            tools: {},
            credential: { kind: "container" },
            hooks: { cards: parkedCards(memoryFleet().conversations) },
            signal: new AbortController().signal,
        })) {
            if (event.kind === "usage") {
                admitted.push(steering.push("too late"));
            }
        }
    } finally {
        execution.release();
        steering.close();
    }
    expect(admitted).toEqual([false]);
    expect(steering.delivered).toBe(0);
});

describe("the stdio connection", () => {
    const connect = async (process: ReturnType<typeof fakeCodexProcess>, over: Partial<CodexTurn> = {}) =>
        stdioConnector(
            async () => "codex",
            () => process.child,
        )(turn(over));

    test("a JSON-RPC error keeps its code and data, so a refusal is read by its fields", async () => {
        const data = { input_error_code: "input_too_large", max_chars: CODEX_INPUT_LIMIT, actual_chars: CODEX_INPUT_LIMIT + 1 };
        const connection = await connect(fakeCodexProcess(() => ({ error: { code: -32602, message: "Input exceeds the maximum length of 1048576 characters.", data } })));
        const refusal: unknown = await connection.request("turn/steer", { threadId: "thr-new" }).catch((error: unknown) => error);
        connection.close();
        expect(refusal).toBeInstanceOf(CodexRpcError);
        expect(refusal).toMatchObject({ message: "Input exceeds the maximum length of 1048576 characters.", code: -32602, data });
    });

    test("entry uses the issued namespace reference and refuses stale or reconstructed descriptors before spawn", async () => {
        const reference = registerMountEntry(62005);
        const process = fakeCodexProcess();
        const spawn = jest.fn(() => process.child);
        const connector = stdioConnector(async () => "/usr/local/bin/codex", spawn);
        const namespace = { pid: reference.pid, cwd: `${WORKSPACE_ROOT}/project`, namespace: reference };
        (await connector(turn({ namespace, spawnDepth: 2 }))).close();
        expect(spawn).toHaveBeenCalledWith(
            "nsenter",
            [
                "--mount=/proc/62005/ns/mnt",
                "--wdns=/work/project",
                "--",
                "env",
                "-u",
                "PWD",
                "-u",
                "OLDPWD",
                "/usr/local/bin/codex",
                "app-server",
                "--stdio",
                "-c",
                'model_provider="translator"',
                "-c",
                'model_providers.translator={ "name" = "translator", "base_url" = "http://127.0.0.1:8788/v1", "wire_api" = "responses", "env_key" = "CODEX_API_KEY", "http_headers" = { "x-openai-actor-authorization" = "intentic" }, "supports_websockets" = false }',
            ],
            { CODEX_HOME: "/codex" },
            2,
        );
        forgetNamespaceEntry(reference);
        const replacement = registerMountEntry(reference.pid);
        try {
            for (const stale of [namespace, { ...namespace, namespace: { ...replacement } }]) {
                await expect(connector(turn({ namespace: stale }))).rejects.toThrow("namespace anchor 62005 reference is not registered");
            }
            expect(spawn).toHaveBeenCalledTimes(1);
        } finally {
            forgetNamespaceEntry(replacement);
        }
    });

    describe("ending the app-server", () => {
        beforeEach(() => jest.useFakeTimers());
        afterEach(() => jest.useRealTimers());

        test.each([
            ["kills one that ignores the interrupt", false, 1],
            ["leaves one that settles its interrupted turn alone", true, 0],
        ])("a stopped turn is interrupted by name, never as its subagent's, and %s", async (_what, settles, kills) => {
            const process = fakeCodexProcess();
            const controller = new AbortController();
            const connection = await connect(process, { signal: controller.signal });
            const messages = connection.messages[Symbol.asyncIterator]();
            const say = async (method: string, threadId: string, params: { readonly id: string; readonly status?: string }): Promise<void> => {
                process.notify(method, { threadId, turn: { ...params } });
                await messages.next();
            };
            await connection.request("turn/start", { threadId: "thr-new" });
            await say("turn/started", "thr-new", { id: "turn-1" });
            await say("turn/started", "thr-child", { id: "child-turn" });
            controller.abort();
            expect(process.requests.filter((call) => call.method === "turn/interrupt")).toEqual([
                { method: "turn/interrupt", params: { threadId: "thr-new", turnId: "turn-1" } },
            ]);
            expect(process.kills()).toBe(0);
            if (settles) {
                await say("turn/completed", "thr-new", { id: "turn-1", status: "interrupted" });
            }
            await advanceTimersByTimeAsync(3000);
            expect(process.kills()).toBe(kills);
            connection.close();
        });

        test("one still running ten seconds after its turn closed it is killed, not left behind", async () => {
            const process = fakeCodexProcess();
            (await connect(process)).close();
            await advanceTimersByTimeAsync(9_999);
            expect(process.kills()).toBe(0);
            await advanceTimersByTimeAsync(1);
            expect(process.kills()).toBe(1);
        });
    });
});

test("a question of this turn's is handed over with its options and answered with the picks; another turn's is answered empty", async () => {
    const options = [
        { label: "Google", description: "SSO through the connected account" },
        { label: "Email", description: "A code sent to the address" },
    ];
    const signIn = { id: "q1", header: "Auth", question: "Which sign-in should the route accept?" };
    const key = { id: "q2", header: "Key", question: "Paste the API key" };
    const asking = (params: object): Incoming => ({ request: "item/tool/requestUserInput", params: own({ itemId: "ask-1", isBlocking: true, ...params }) });
    const asked: unknown[] = [];
    const { answered } = await run(
        [
            asking({ turnId: "turn-other", questions: [] }),
            asking({ questions: [{ ...signIn, options, isOther: false, isSecret: false }, { ...key, options: null, isOther: true, isSecret: true }] }),
            COMPLETED,
        ],
        {
            onEvent: (event) => {
                if (event.type === "user_input.requested") {
                    asked.push(event.questions);
                    event.respond({ q1: ["Google"], q2: ["refused"] });
                }
            },
        },
    );
    // An open question arrives with no options, and the secret flag travels so the card seam can refuse it.
    expect(asked).toEqual([[{ ...signIn, options, secret: false }, { ...key, options: [], secret: true }]]);
    expect(answered).toEqual([{ answers: {} }, { answers: { q1: { answers: ["Google"] }, q2: { answers: ["refused"] } } }]);
});

// Codex asks before every MCP tool that isn't annotated read-only, which is most of the browser's. Answering anything
// but accept (a method-not-found included) reaches the model as "user rejected MCP tool call".
test.each<[string, object, object]>([
    [
        "takes the session-wide yes to a tool call where it is offered",
        { mode: "form", _meta: { codex_approval_kind: "mcp_tool_call", persist: ["session", "always"] } },
        { action: "accept", content: null, _meta: { persist: "session" } },
    ],
    // `always` alone would amend the owner's config from inside a turn, so the reply carries no persistence at all.
    [
        "accepts a tool call once where only an everlasting yes is offered",
        { mode: "form", _meta: { codex_approval_kind: "mcp_tool_call", persist: "always" } },
        { action: "accept", content: null, _meta: null },
    ],
    [
        "declines a server's own question, since nothing here can render one",
        { turnId: null, mode: "url", _meta: null, url: "https://github.com/login/device", elicitationId: "github-auth-123" },
        { action: "decline", content: null, _meta: null },
    ],
])("an MCP elicitation: %s", async (_what, params, answer) => {
    const { answered } = await run([{ request: "mcpServer/elicitation/request", params: own({ serverName: "browser", message: "Allow it?", ...params }) }, COMPLETED]);
    expect(answered).toEqual([answer]);
});

test("a patch's approval is handed over by its item, and the answer travels back as Codex's decision", async () => {
    const asking = (params: object): Incoming => ({ request: "item/fileChange/requestApproval", params: own({ startedAtMs: 1, ...params }) });
    const { answered } = await run([asking({ itemId: "f1", reason: "writes outside the root" }), asking({ turnId: "turn-other", itemId: "f2" }), COMPLETED], {
        onEvent: (event) => {
            if (event.type === "file_change_approval.requested") {
                expect(event).toMatchObject({ item_id: "f1", reason: "writes outside the root" });
                event.respond(true, true);
            }
        },
    });
    // This turn's patch gets the remembered yes it was given; another turn's, the standing one.
    expect(answered).toEqual([{ decision: "acceptForSession" }, { decision: "accept" }]);
});

test("a command's approval names its item and whether a subagent asks, and its remembered yes is sent only where offered", async () => {
    const asking = (params: object): Incoming => ({ request: "item/commandExecution/requestApproval", params: own({ startedAtMs: 1, command: "pnpm build", ...params }) });
    const asked: unknown[] = [];
    const { answered } = await run(
        [asking({ itemId: "c1", availableDecisions: ["accept", "decline"] }), asking({ threadId: "thr-child", itemId: "c2", availableDecisions: null }), COMPLETED],
        {
            onEvent: (event) => {
                if (event.type === "command_approval.requested") {
                    asked.push({ item: event.item_id, subagent: event.subagent });
                    event.respond(true, true);
                }
            },
        },
    );
    expect(asked).toEqual([
        { item: "c1", subagent: undefined },
        { item: "c2", subagent: true },
    ]);
    expect(answered).toEqual([{ decision: "accept" }, { decision: "acceptForSession" }]);
});

test("a widening of the sandbox is granted whole, by its network half, or not at all, for the turn only", async () => {
    const permissions = { network: { enabled: true }, fileSystem: { write: ["/tmp"] } };
    const asking: Incoming = { request: "item/permissions/requestApproval", params: own({ itemId: "p1", startedAtMs: 1, cwd: "/w", reason: null, environmentId: null, permissions }) };
    const grants = (["all", "network", "none"] as const).values();
    const { answered } = await run([asking, asking, asking, COMPLETED], {
        onEvent: (event) => {
            if (event.type === "permissions_approval.requested") {
                expect(event.writes).toBe(true);
                event.respond(grants.next().value ?? "none");
            }
        },
    });
    expect(answered).toEqual([
        { permissions, scope: "turn" },
        { permissions: { network: { enabled: true } }, scope: "turn" },
        { permissions: {}, scope: "turn" },
    ]);
});

// The hooks' gate (codex-hooks.ts): Codex calls a hook's server without waiting for it, so the turn waits instead.
describe("a server the turn requires", () => {
    const GATE = { requiredMcp: ["gate"] };

    // Asked once: a server still starting is waited on through the startup Codex reports, never by asking again.
    test.each<[string, FakeAppServerOptions]>([
        ["connected", { mcpStatus: ["connected"] }],
        ["reported ready after the status answer", { mcpStatus: ["starting"], mcpStartup: ["starting", "ready"] }],
        ["reported ready while the status ask is in flight", { mcpStatus: ["starting"], mcpStartup: ["starting", "ready"], mcpStartupBeforeAnswer: true }],
    ])("is waited for before the turn starts: %s", async (_how, options) => {
        const { requests, sent, watching } = await run([COMPLETED], options, GATE);
        const methods = requests.map((call) => call.method);
        expect(sent("mcpServerStatus/list")).toHaveLength(1);
        expect(methods.indexOf("mcpServerStatus/list")).toBeLessThan(methods.indexOf("turn/start"));
        expect(watching()).toBe(0);
    });

    test.each<[string, FakeAppServerOptions]>([
        ["answers failed", { mcpStatus: ["failed"] }],
        ["is reported failed as it starts", { mcpStatus: ["starting"], mcpStartup: ["failed"] }],
    ])("stops the turn before it starts when it %s", async (_how, options) => {
        const appServer = fakeAppServer([COMPLETED], options);
        await expect(Array.fromAsync(createCodexAppServerRunner(appServer.connector)(turn(GATE)))).rejects.toThrow(requiredMcpMissing("gate", "failed"));
        expect(appServer.sent("turn/start")).toEqual([]);
    });

    // Asked once more at the deadline, in case it connected unreported, as on a Codex that sends no startup reports.
    test.each<[string, FakeAppServerOptions, string | undefined]>([
        // Another thread's server turning ready is not this turn's.
        ["stops the turn if it is still starting", { mcpStatus: ["starting"], mcpStartup: ["ready"], mcpStartupThread: "thr-other", mcpStartupBeforeAnswer: true }, requiredMcpMissing("gate", "starting")],
        ["lets it start if it connected unreported", { mcpStatus: ["starting", "connected"] }, undefined],
    ])("that never reports ready on the turn's own thread, thirty seconds on, %s", async (_how, options, failure) => {
        jest.useFakeTimers();
        try {
            const appServer = fakeAppServer([COMPLETED], options);
            const outcome = Array.fromAsync(createCodexAppServerRunner(appServer.connector)(turn(GATE))).then(
                () => undefined,
                (error: unknown) => (error instanceof Error ? error.message : String(error)),
            );
            await advanceTimersByTimeAsync(29_999);
            expect(appServer.sent("mcpServerStatus/list")).toHaveLength(1);
            expect(appServer.sent("turn/start")).toEqual([]);
            await advanceTimersByTimeAsync(1);
            expect(await outcome).toBe(failure);
            expect(appServer.sent("mcpServerStatus/list")).toHaveLength(2);
            expect(appServer.sent("turn/start")).toHaveLength(failure === undefined ? 1 : 0);
        } finally {
            jest.useRealTimers();
        }
    });
});

test("a hook of the turn's own that failed is reported with the call it was about; a subagent's or a finished one is not", async () => {
    const hook = (threadId: string, status: string): Incoming => ({
        method: "hook/completed",
        params: own({
            threadId,
            run: { id: "pre-tool-use:0:/<session-flags>/config.toml:call_A", eventName: "preToolUse", status, entries: [{ kind: "error", text: "MCP server 'gate' is not connected" }] },
        }),
    });
    const { events } = await run([hook("thr-new", "failed"), hook("thr-new", "completed"), hook("thr-other", "failed"), COMPLETED]);
    expect(events.filter((event) => event.type === "hook.failed")).toEqual([
        { type: "hook.failed", event: "preToolUse", id: "call_A", message: "MCP server 'gate' is not connected" },
    ]);
});

test("frames the daemon's tools raise reach the stream while the turn runs", async () => {
    let wake: (() => void) | undefined;
    const held: AgentEvent[] = [{ kind: "terminal", session: "agent-x" }];
    const release = Promise.withResolvers<undefined>();
    const { events } = await run(
        [started(), { await: release.promise }, COMPLETED],
        {
            onEvent: (event) => {
                if (event.type === "turn.started") {
                    held.push({ kind: "terminal", session: "agent-y" });
                    wake?.();
                } else if (event.type === "frame" && event.frame.kind === "terminal" && event.frame.session === "agent-y") {
                    // Only now may the turn go on to its end: the frame came while it ran.
                    release.resolve(undefined);
                }
            },
        },
        {
            frames: {
                take: () => held.splice(0),
                watch: (next) => {
                    wake = next;
                    return () => {
                        wake = undefined;
                    };
                },
            },
        },
    );
    expect(events.filter((event) => event.type === "frame")).toEqual([
        { type: "frame", frame: { kind: "terminal", session: "agent-x" } },
        { type: "frame", frame: { kind: "terminal", session: "agent-y" } },
    ]);
    expect(wake).toBeUndefined();
});

/* `last` is one request's usage. Read as the turn's spend it filed a 48-minute Codex turn of some two hundred requests
   as 1.6K in and 668 out, while the thread's own totals moved by 6.65M in and 44.8K out (2026-10-13). */
describe("what a Codex turn spent", () => {
    const usage = (inputTokens: number, cachedInputTokens: number, outputTokens: number) => ({
        totalTokens: inputTokens + outputTokens,
        inputTokens,
        cachedInputTokens,
        outputTokens,
        cacheWriteInputTokens: 0,
        reasoningOutputTokens: 0,
    });
    const first = { total: usage(1_500, 400, 150), last: usage(500, 400, 50) };

    it.each<[string, readonly object[], readonly [number, number, number]]>([
        [
            // The thread had already spent 1,000 in and 100 out on earlier turns; this turn makes three requests.
            "is every request of the turn: how far the thread's total moved since just before its first",
            [first, { total: usage(2_200, 1_000, 210), last: usage(700, 600, 60) }, { total: usage(3_000, 1_700, 300), last: usage(800, 700, 90) }],
            [2_000, 1_700, 200],
        ],
        ["counts a repeated update of the same total once", [first, first], [500, 400, 50]],
        ["adds each request's own usage where Codex sends no total", [{ last: usage(500, 400, 50) }, { last: usage(700, 600, 60) }], [1_200, 1_000, 110]],
    ])("%s", async (_what, updates, [input, cached, output]) => {
        const { events } = await run([
            ...updates.map((tokenUsage): Incoming => ({ method: "thread/tokenUsage/updated", params: own({ tokenUsage: { ...tokenUsage, modelContextWindow: null } }) })),
            COMPLETED,
        ]);
        expect(events.at(-1)).toEqual({
            type: "turn.completed",
            usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0 },
        });
    });
});
