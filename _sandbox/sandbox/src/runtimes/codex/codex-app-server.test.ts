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
    // What skills/list answers with: the SkillMetadata array of the one cwd entry.
    readonly skills?: readonly unknown[];
    readonly refuseBeforeStarted?: boolean;
    readonly refuseSteers?: boolean;
    // Turns that refuse every steer as no longer running; others take them.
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

const tooLargeRefusal = (actual: number): CodexRpcError =>
    new CodexRpcError(`Input exceeds the maximum length of ${CODEX_INPUT_LIMIT} characters.`, -32602, {
        input_error_code: "input_too_large",
        max_chars: CODEX_INPUT_LIMIT,
        actual_chars: actual,
    });

// Codex's own check on turn/start and turn/steer (turn_processor.rs, 0.172), made before anything about the turn: the text
// items of the request's whole input, summed, against its cap.
const refusedAsTooLarge = (params: unknown): CodexRpcError | undefined => {
    const actual = (InputParamsSchema.parse(params).input ?? []).reduce((sum, item) => sum + (item.text?.length ?? 0), 0);
    return actual > CODEX_INPUT_LIMIT ? tooLargeRefusal(actual) : undefined;
};

const fakeAppServer = (incoming: readonly Incoming[], options: FakeAppServerOptions = {}) => {
    const requests: RequestCall[] = [];
    const notices: RequestCall[] = [];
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
            if (method === "skills/list") {
                return { data: [{ cwd: "/workspace/repo", errors: [], skills: options.skills ?? [] }] };
            }
            if (method === "turn/start" || method === "review/start") {
                const refusal = refusedAsTooLarge(params);
                if (refusal !== undefined) {
                    throw refusal;
                }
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
                const refusal = refusedAsTooLarge(params);
                if (refusal !== undefined) {
                    throw refusal;
                }
                const expected = InputParamsSchema.parse(params).expectedTurnId;
                if (options.refuseSteers || (options.refuseBeforeStarted && !active) || options.refuseSteersInto?.includes(expected ?? "")) {
                    throw new Error("no active turn to steer");
                }
                accepted.push(params);
                return { turnId: options.steeredTurnId ?? expected };
            }
            throw new Error(`unstubbed app-server request ${method}`);
        },
        notify: (method, params) => notices.push({ method, params }),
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
    return { connector, requests, notices, answered, accepted, closed: () => closed, watching: () => watchers.size };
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

const turn = (sessionId?: string): CodexTurn => ({
    prompt: "draw a crocodile",
    images: ["/workspace/reference.png"],
    ...(sessionId !== undefined ? { sessionId } : {}),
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
});

const collect = async (events: AsyncIterable<CodexEvent>): Promise<CodexEvent[]> => {
    const collected: CodexEvent[] = [];
    for await (const event of events) {
        collected.push(event);
    }
    return collected;
};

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
    const { connector, answered } = fakeAppServer([
        { method: "item/started", params: { threadId: "thr-new", turnId: "turn-1", item: spawn("inProgress", [], {}) } },
        {
            method: "item/started",
            params: {
                threadId: "thr-child",
                turnId: "turn-c1",
                item: { id: "cmd-c1", type: "commandExecution", command: "rg purge", status: "inProgress", aggregatedOutput: "" },
            },
        },
        {
            method: "item/completed",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                item: spawn("completed", ["thr-child"], { "thr-child": { status: "pendingInit", message: null } }),
            },
        },
        {
            request: "item/commandExecution/requestApproval",
            params: { threadId: "thr-child", turnId: "turn-c1", command: "rm -rf dist", cwd: `${WORKSPACE_ROOT}/app` },
        },
        {
            method: "item/completed",
            params: { threadId: "thr-child", turnId: "turn-c1", item: { id: "msg-c1", type: "agentMessage", text: "Ported." } },
        },
        {
            method: "thread/tokenUsage/updated",
            params: {
                threadId: "thr-child",
                turnId: "turn-c1",
                tokenUsage: { total: { inputTokens: 500, outputTokens: 50 }, last: { inputTokens: 500, outputTokens: 50 } },
            },
        },
        { method: "turn/completed", params: { threadId: "thr-child", turn: { id: "turn-c1", status: "completed" } } },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed" } } },
    ]);
    const events = await collect(createCodexAppServerRunner(connector)(turn()));
    const read = events.flatMap((event) => {
        if (event.type === "item.started" || event.type === "item.completed") {
            return [`${event.type} ${event.item.type} ${event.item.id} under ${event.parent ?? "the turn"}`];
        }
        if (event.type === "command_approval.requested") {
            // Where Codex will run it rides along, so the gate places an install by it.
            return [`asked about ${event.command} in ${event.cwd ?? "the turn's cwd"}`];
        }
        if (event.type === "subagent.usage") {
            return [`${event.parent} spent ${event.input}+${event.output}`];
        }
        return event.type === "subagent.ended" ? [`${event.parent} ended ${event.status}`] : [];
    });
    expect(read).toEqual([
        "item.started collab_agent_tool_call spawn-1 under the turn",
        "item.completed collab_agent_tool_call spawn-1 under the turn",
        "item.started command_execution cmd-c1 under spawn-1",
        "asked about rm -rf dist in /work/app",
        "item.completed agent_message msg-c1 under spawn-1",
        "spawn-1 spent 500+50",
        "spawn-1 ended completed",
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

test.each([false, true])("app-server wire inputs keep translator configuration but never the daemon namespace reference (anchored=%s)", async (anchored) => {
    const appServer = fakeAppServer([
        { method: "turn/started", params: { threadId: "thr-new", turn: { id: "turn-1" } } },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } },
    ]);
    const namespace = anchored ? registerMountEntry(62004) : undefined;
    let events: CodexEvent[];
    try {
        const scoped = { ...turn(), ...(namespace === undefined ? {} : { namespace: { pid: namespace.pid, cwd: WORKSPACE_ROOT, namespace } }) };
        events = await collect(createCodexAppServerRunner(appServer.connector)(scoped));
    } finally {
        if (namespace !== undefined) { forgetNamespaceEntry(namespace); }
    }

    expect(events).toEqual([
        { type: "thread.started", thread_id: "thr-new" },
        { type: "commands", skills: [REVIEW_ROW] },
        { type: "turn.started" },
        { type: "turn.completed" },
    ]);
    expect(appServer.requests).toEqual([
        {
            method: "initialize",
            params: {
                clientInfo: { name: "intentic", title: "Intentic", version: "1" },
                capabilities: { experimentalApi: true, requestAttestation: false },
            },
        },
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
                input: [
                    { type: "text", text: "draw a crocodile", text_elements: [] },
                    { type: "localImage", path: "/workspace/reference.png" },
                ],
                cwd: "/workspace/repo",
                approvalPolicy: "never",
                sandboxPolicy: { type: "dangerFullAccess" },
                model: "gpt-5.6-sol",
                effort: "low",
            },
        },
    ]);
    expect(appServer.notices).toEqual([{ method: "initialized", params: {} }]);
    expect(appServer.closed()).toBe(true);
});

test("resumes an existing thread without emitting a duplicate session event", async () => {
    const appServer = fakeAppServer([
        { method: "turn/completed", params: { threadId: "thr-resumed", turn: { id: "turn-1", status: "completed", error: null } } },
    ]);

    expect(await collect(createCodexAppServerRunner(appServer.connector)(turn("thr-old")))).toEqual([{ type: "commands", skills: [REVIEW_ROW] }, { type: "turn.completed" }]);
    expect(appServer.requests[1]).toMatchObject({ method: "thread/resume", params: { threadId: "thr-old" } });
});

test("normalizes image generation and latest-turn token usage", async () => {
    const appServer = fakeAppServer([
        {
            method: "item/started",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                item: { type: "imageGeneration", id: "ig-1", status: "in_progress", revisedPrompt: null, result: "" },
            },
        },
        {
            method: "item/completed",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                item: {
                    type: "imageGeneration",
                    id: "ig-1",
                    status: "completed",
                    revisedPrompt: "a green crocodile",
                    result: "cG5n",
                    savedPath: "/codex/generated_images/thr-new/ig-1.png",
                },
            },
        },
        {
            method: "thread/tokenUsage/updated",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                tokenUsage: {
                    last: {
                        totalTokens: 17,
                        inputTokens: 10,
                        cachedInputTokens: 3,
                        cacheWriteInputTokens: 1,
                        outputTokens: 7,
                        reasoningOutputTokens: 2,
                    },
                },
            },
        },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } },
    ]);

    expect(await collect(createCodexAppServerRunner(appServer.connector)(turn()))).toEqual([
        { type: "thread.started", thread_id: "thr-new" },
        { type: "commands", skills: [REVIEW_ROW] },
        { type: "item.started", item: { id: "ig-1", type: "image_generation", status: "in_progress", result: "" } },
        {
            type: "item.completed",
            item: {
                id: "ig-1",
                type: "image_generation",
                status: "completed",
                revised_prompt: "a green crocodile",
                result: "cG5n",
                saved_path: "/codex/generated_images/thr-new/ig-1.png",
            },
        },
        {
            type: "turn.completed",
            usage: {
                input_tokens: 10,
                cached_input_tokens: 3,
                cache_write_input_tokens: 1,
                output_tokens: 7,
                reasoning_output_tokens: 2,
            },
        },
    ]);
});

test("normalizes app-server's structured file-change kind, and keeps each change's diff", async () => {
    const appServer = fakeAppServer([
        {
            method: "item/completed",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                item: {
                    type: "fileChange",
                    id: "patch-1",
                    changes: [{ path: "/workspace/src/app.ts", kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@" }],
                    status: "completed",
                },
            },
        },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } },
    ]);

    expect(await collect(createCodexAppServerRunner(appServer.connector)(turn()))).toContainEqual({
        type: "item.completed",
        item: { id: "patch-1", type: "file_change", changes: [{ path: "/workspace/src/app.ts", kind: "update", diff: "@@ -1 +1 @@" }], status: "completed" },
    });
});

test("normalizes app-server reasoning, command, MCP, search, plan, compaction, and warning shapes", async () => {
    const appServer = fakeAppServer([
        {
            method: "item/completed",
            params: { threadId: "thr-new", turnId: "turn-1", item: { type: "reasoning", id: "r1", summary: ["first", "second"] } },
        },
        {
            method: "item/completed",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                item: { type: "commandExecution", id: "c1", command: "pnpm test", aggregatedOutput: "passed", exitCode: 0, status: "completed" },
            },
        },
        {
            method: "item/completed",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                item: {
                    type: "mcpToolCall",
                    id: "mcp-1",
                    server: "docs",
                    tool: "search",
                    status: "completed",
                    result: { content: [{ type: "text", text: "result" }] },
                    error: null,
                },
            },
        },
        {
            method: "item/completed",
            params: { threadId: "thr-new", turnId: "turn-1", item: { type: "webSearch", id: "w1", query: "crocodile" } },
        },
        {
            method: "turn/plan/updated",
            params: { threadId: "thr-new", turnId: "turn-1", explanation: null, plan: [{ step: "draw", status: "completed" }] },
        },
        {
            method: "item/completed",
            params: { threadId: "thr-new", turnId: "turn-1", item: { type: "contextCompaction", id: "compact-1" } },
        },
        { method: "warning", params: { threadId: "thr-new", message: "fallback metadata" } },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } },
    ]);

    expect(await collect(createCodexAppServerRunner(appServer.connector)(turn()))).toEqual([
        { type: "thread.started", thread_id: "thr-new" },
        { type: "commands", skills: [REVIEW_ROW] },
        { type: "item.completed", item: { id: "r1", type: "reasoning", text: "first\nsecond" } },
        {
            type: "item.completed",
            item: {
                id: "c1",
                type: "command_execution",
                command: "pnpm test",
                aggregated_output: "passed",
                exit_code: 0,
                status: "completed",
            },
        },
        {
            type: "item.completed",
            item: {
                id: "mcp-1",
                type: "mcp_tool_call",
                server: "docs",
                tool: "search",
                status: "completed",
                result: { content: [{ type: "text", text: "result" }] },
            },
        },
        { type: "item.completed", item: { id: "w1", type: "web_search", query: "crocodile" } },
        { type: "item.updated", item: { id: "plan-turn-1", type: "todo_list", items: [{ text: "draw", completed: true }] } },
        { type: "item.completed", item: { id: "compact-1", type: "context_compaction" } },
        // Its own frame, not `error`: the turn carries on after a warning, so the agent must be free to mute or drop it.
        { type: "warning", message: "fallback metadata" },
        { type: "turn.completed" },
    ]);
});

test("maps failed and interrupted app-server turns to terminal failures", async () => {
    const failed = fakeAppServer([
        {
            method: "turn/completed",
            params: { threadId: "thr-new", turn: { id: "turn-1", status: "failed", error: { message: "usage limit reached" } } },
        },
    ]);
    expect(await collect(createCodexAppServerRunner(failed.connector)(turn()))).toContainEqual({
        type: "turn.failed",
        error: { message: "usage limit reached" },
    });

    const interrupted = fakeAppServer([
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "interrupted", error: null } } },
    ]);
    expect(await collect(createCodexAppServerRunner(interrupted.connector)(turn()))).toContainEqual({
        type: "turn.failed",
        error: { message: "Codex turn was interrupted" },
    });
});

// Codex's own reviewer, published beside the thread's skills.
const REVIEW_ROW = expect.objectContaining({ name: "review", path: "" });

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

test("publishes the thread's enabled skills and sends a picked command as a structured skill input", async () => {
    const appServer = fakeAppServer(
        [{ method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } }],
        { skills: SKILLS },
    );

    const events = await collect(createCodexAppServerRunner(appServer.connector)({ ...turn(), prompt: "/release patch please" }));

    // The one-line blurb wins over the body, and the disabled skill is not offered at all.
    expect(events).toContainEqual({
        type: "commands",
        skills: [{ name: "release", description: "Cut a release", path: "/workspace/repo/.codex/skills/release" }, REVIEW_ROW],
    });
    expect(appServer.requests.find((call) => call.method === "turn/start")?.params).toMatchObject({
        input: [
            { type: "skill", name: "release", path: "/workspace/repo/.codex/skills/release" },
            { type: "text", text: "patch please", text_elements: [] },
            { type: "localImage", path: "/workspace/reference.png" },
        ],
    });
});

// Every worktree turn carries a note in front of the words, so a name read from the prompt's start never resolved.
test("a picked command resolves behind the daemon's notes, which stay in the text ahead of its arguments", async () => {
    const appServer = fakeAppServer(
        [{ method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } }],
        { skills: SKILLS },
    );
    const notes = "## Where this turn's files live\n\nUse relative paths.";

    await collect(createCodexAppServerRunner(appServer.connector)({ ...turn(), prompt: `${notes}\n\n---\n\n/release patch please` }));

    expect(appServer.requests.find((call) => call.method === "turn/start")?.params).toMatchObject({
        input: [
            { type: "skill", name: "release", path: "/workspace/repo/.codex/skills/release" },
            { type: "text", text: `${notes}\n\n---\n\npatch please`, text_elements: [] },
            { type: "localImage", path: "/workspace/reference.png" },
        ],
    });
});

// Codex's reviewer is its own request, not a prompt: the thread reviews, and its items stream as any turn's.
test("/review starts Codex's reviewer on the thread, aimed at what its words name", async () => {
    const done = { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } };
    const notes = "## Where this turn's files live\n\nUse relative paths.\n\n---\n\n";
    for (const [words, target] of [
        ["/review", { type: "uncommittedChanges" }],
        ["/review branch main", { type: "baseBranch", branch: "main" }],
        ["/review 4f7c1416ec", { type: "commit", sha: "4f7c1416ec", title: null }],
        ["/review the retry loop in the uploader", { type: "custom", instructions: "the retry loop in the uploader" }],
    ] as const) {
        const appServer = fakeAppServer([done], { skills: SKILLS });
        await collect(createCodexAppServerRunner(appServer.connector)({ ...turn(), prompt: `${notes}${words}` }));
        expect(appServer.requests.find((call) => call.method === "review/start")?.params).toEqual({ threadId: "thr-new", target, delivery: "inline" });
        expect(appServer.requests.some((call) => call.method === "turn/start")).toBe(false);
    }
});

test("a thread skill named review keeps the name, and is sent as that skill", async () => {
    const appServer = fakeAppServer(
        [{ method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } }],
        { skills: [{ ...SKILLS[0], name: "review", interface: undefined, shortDescription: "House review" }] },
    );
    const events = await collect(createCodexAppServerRunner(appServer.connector)({ ...turn(), prompt: "/review" }));
    expect(events).toContainEqual({ type: "commands", skills: [{ name: "review", description: "House review", path: "/workspace/repo/.codex/skills/release" }] });
    expect(appServer.requests.some((call) => call.method === "review/start")).toBe(false);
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
    const appServer = fakeAppServer(
        [
            { method: "item/completed", params: { threadId: "thr-new", turnId: "turn-1", item: { type: "exitedReviewMode", id: "rv1", review: REVIEW_TEXT } } },
            { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } },
        ],
        { skills: SKILLS },
    );
    const events = await collect(createCodexAppServerRunner(appServer.connector)({ ...turn(), prompt: "/review" }));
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

test("prose that merely starts with a slash is sent verbatim", async () => {
    const appServer = fakeAppServer(
        [{ method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } }],
        { skills: SKILLS },
    );

    await collect(createCodexAppServerRunner(appServer.connector)({ ...turn(), prompt: "/etc/hosts is stale — fix it" }));

    expect(appServer.requests.find((call) => call.method === "turn/start")?.params).toMatchObject({
        input: [
            { type: "text", text: "/etc/hosts is stale — fix it", text_elements: [] },
            { type: "localImage", path: "/workspace/reference.png" },
        ],
    });
});

test("a skills/list that fails leaves the popover Codex's own review, and costs nothing else", async () => {
    const appServer = fakeAppServer([
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } },
    ]);
    // The fake answers with an empty list; a build that refuses the method outright takes the same path.
    expect(await collect(createCodexAppServerRunner(appServer.connector)(turn()))).toEqual([
        { type: "thread.started", thread_id: "thr-new" },
        { type: "commands", skills: [REVIEW_ROW] },
        { type: "turn.completed" },
    ]);
});

test("a steering message reaches the running turn, and the run follows the turn it landed on", async () => {
    let released = (): void => {};
    const landed = new Promise<void>((resolve) => {
        released = resolve;
    });
    const steering = (async function* () {
        yield "use fetch instead";
        // Only resumes for a second message after turn/steer answers, so reaching here means the steer has landed.
        released();
    })();
    const appServer = fakeAppServer(
        [
            { method: "turn/started", params: { threadId: "thr-new", turn: { id: "turn-1" } } },
            { await: landed },
            // The turn the steer replaced completes as interrupted; that must NOT end this run.
            { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "interrupted", error: null } } },
            {
                method: "item/completed",
                params: { threadId: "thr-new", turnId: "turn-2", item: { type: "agentMessage", id: "m1", text: "Using fetch." } },
            },
            { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-2", status: "completed", error: null } } },
        ],
        { steeredTurnId: "turn-2" },
    );

    expect(await collect(createCodexAppServerRunner(appServer.connector)({ ...turn(), steering }))).toEqual([
        { type: "thread.started", thread_id: "thr-new" },
        { type: "commands", skills: [REVIEW_ROW] },
        { type: "turn.started" },
        { type: "item.completed", item: { id: "m1", type: "agent_message", text: "Using fetch." } },
        { type: "turn.completed" },
    ]);
    expect(appServer.requests).toContainEqual({
        method: "turn/steer",
        params: { threadId: "thr-new", expectedTurnId: "turn-1", input: [{ type: "text", text: "use fetch instead", text_elements: [] }] },
    });
});

test("steering waits for turn/started before reaching an app-server that refuses early input", async () => {
    const appServer = fakeAppServer(
        [
            { await: new Promise<void>((resolve) => setTimeout(resolve, 0)) },
            { method: "turn/started", params: { threadId: "thr-new", turn: { id: "turn-1" } } },
            { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed" } } },
        ],
        { refuseBeforeStarted: true },
    );
    const steering = (async function* () {
        yield "use fetch instead";
    })();
    await collect(createCodexAppServerRunner(appServer.connector)({ ...turn(), steering }));
    expect(appServer.accepted).toEqual([
        {
            threadId: "thr-new",
            expectedTurnId: "turn-1",
            input: [{ type: "text", text: "use fetch instead", text_elements: [] }],
        },
    ]);
});

test("a refused steer becomes the next turn's input on the same thread", async () => {
    const appServer = fakeAppServer(
        [
            { method: "turn/started", params: { threadId: "thr-new", turn: { id: "turn-1" } } },
            { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed" } } },
            { method: "turn/started", params: { threadId: "thr-new", turn: { id: "turn-2" } } },
            { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-2", status: "completed" } } },
        ],
        { refuseSteers: true },
    );
    const steering = (async function* () {
        yield "too late";
    })();
    await collect(createCodexAppServerRunner(appServer.connector)({ ...turn(), steering }));
    expect(appServer.requests.filter((call) => call.method === "turn/start").map((call) => call.params)).toEqual([
        expect.objectContaining({
            threadId: "thr-new",
            input: [
                { type: "text", text: "draw a crocodile", text_elements: [] },
                { type: "localImage", path: "/workspace/reference.png" },
            ],
        }),
        expect.objectContaining({ threadId: "thr-new", input: [{ type: "text", text: "too late", text_elements: [] }] }),
    ]);
});

// What the person reads for a message of `chars` x's that Codex would not take.
const undeliveredNotice = (chars: string): Extract<CodexEvent, { type: "warning" }> => ({
    type: "warning",
    message: `A message sent while this turn ran did not reach Codex: "${"x".repeat(60)}…" is ${chars} characters long, past the 1,048,576 Codex takes in one message. Send it again shorter, or save it to a file and point to the file.`,
});

// A steering channel that yields `texts` and resolves `queued` once every one of them is held by the run.
const steeringOf = (...texts: readonly string[]) => {
    let released = (): void => {};
    const queued = new Promise<void>((resolve) => {
        released = resolve;
    });
    const steering = (async function* () {
        yield* texts;
        released();
    })();
    return { steering, queued };
};

test("a steer over Codex's cap is dropped with a notice, and the next steer still reaches the same turn", async () => {
    const { steering, queued } = steeringOf("x".repeat(CODEX_INPUT_LIMIT + 1), "use fetch instead");
    const appServer = fakeAppServer([
        { method: "turn/started", params: { threadId: "thr-new", turn: { id: "turn-1" } } },
        { await: queued },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } },
    ]);
    const events = await collect(createCodexAppServerRunner(appServer.connector)({ ...turn(), steering }));
    expect(events.filter((event) => event.type === "warning")).toEqual([undeliveredNotice("1,048,577")]);
    expect(events.at(-1)).toEqual({ type: "turn.completed" });
    expect(appServer.accepted).toEqual([
        { threadId: "thr-new", expectedTurnId: "turn-1", input: [{ type: "text", text: "use fetch instead", text_elements: [] }] },
    ]);
    // Steered into the running turn, not held for a follow-up.
    expect(appServer.requests.filter((call) => call.method === "turn/start")).toHaveLength(1);
});

test("a message over Codex's cap is left out of the follow-up turn with a notice, and the held ones beside it still go", async () => {
    const { steering, queued } = steeringOf("first", "x".repeat(CODEX_INPUT_LIMIT + 5), "second");
    const appServer = fakeAppServer(
        [
            { method: "turn/started", params: { threadId: "thr-new", turn: { id: "turn-1" } } },
            { await: queued },
            { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed" } } },
            { method: "turn/started", params: { threadId: "thr-new", turn: { id: "turn-2" } } },
            { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-2", status: "completed" } } },
        ],
        { refuseSteers: true },
    );
    const events = await collect(createCodexAppServerRunner(appServer.connector)({ ...turn(), steering }));
    expect(events.filter((event) => event.type === "warning")).toEqual([undeliveredNotice("1,048,581")]);
    expect(appServer.requests.filter((call) => call.method === "turn/start").map((call) => call.params)).toEqual([
        expect.objectContaining({ input: expect.arrayContaining([{ type: "text", text: "draw a crocodile", text_elements: [] }]) }),
        expect.objectContaining({
            threadId: "thr-new",
            input: [
                { type: "text", text: "first", text_elements: [] },
                { type: "text", text: "second", text_elements: [] },
            ],
        }),
    ]);
    // The refusal about the turn held the rest, so the oversized one never went as a steer either.
    expect(appServer.requests.filter((call) => call.method === "turn/steer").map((call) => InputParamsSchema.parse(call.params).input)).toEqual([
        [{ type: "text", text: "first", text_elements: [] }],
    ]);
});

test("held messages that fit Codex's cap only apart start the follow-up with the first, and the rest steer into it", async () => {
    const half = CODEX_INPUT_LIMIT / 2 + 1;
    const { steering, queued } = steeringOf("a".repeat(half), "b".repeat(half));
    const appServer = fakeAppServer(
        [
            { method: "turn/started", params: { threadId: "thr-new", turn: { id: "turn-1" } } },
            { await: queued },
            { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed" } } },
            { method: "turn/started", params: { threadId: "thr-new", turn: { id: "turn-2" } } },
            { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-2", status: "completed" } } },
        ],
        { refuseSteersInto: ["turn-1"] },
    );
    const events = await collect(createCodexAppServerRunner(appServer.connector)({ ...turn(), steering }));
    expect(events.filter((event) => event.type === "warning")).toEqual([]);
    const starts = appServer.requests.filter((call) => call.method === "turn/start").map((call) => InputParamsSchema.parse(call.params).input);
    expect(starts).toHaveLength(2);
    expect(starts[1]).toEqual([{ type: "text", text: "a".repeat(half), text_elements: [] }]);
    expect(appServer.accepted).toEqual([{ threadId: "thr-new", expectedTurnId: "turn-2", input: [{ type: "text", text: "b".repeat(half), text_elements: [] }] }]);
});

test("a JSON-RPC error keeps its code and data, so a refusal is read by its fields", async () => {
    const data = { input_error_code: "input_too_large", max_chars: CODEX_INPUT_LIMIT, actual_chars: CODEX_INPUT_LIMIT + 1 };
    const process = fakeCodexProcess((method) =>
        method === "turn/steer" ? { error: { code: -32602, message: "Input exceeds the maximum length of 1048576 characters.", data } } : { result: {} },
    );
    const connection = await stdioConnector(
        async () => "codex",
        () => process.child,
    )(turn());
    try {
        const refusal: unknown = await connection.request("turn/steer", { threadId: "thr-new" }).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(CodexRpcError);
        expect(refusal).toMatchObject({ message: "Input exceeds the maximum length of 1048576 characters.", code: -32602, data });
    } finally {
        connection.close();
    }
});

test("stdio entry uses the issued namespace reference and refuses stale or reconstructed descriptors before spawn", async () => {
    const reference = registerMountEntry(62005);
    const process = fakeCodexProcess();
    const spawn = jest.fn(() => process.child);
    const connector = stdioConnector(async () => "/usr/local/bin/codex", spawn);
    const descriptor = { pid: reference.pid, cwd: `${WORKSPACE_ROOT}/project`, namespace: reference };
    try {
        const connection = await connector({ ...turn(), namespace: descriptor, spawnDepth: 2 });
        try {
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
        } finally {
            connection.close();
        }
        forgetNamespaceEntry(reference);
        const replacement = registerMountEntry(reference.pid);
        try {
            await expect(connector({ ...turn(), namespace: descriptor })).rejects.toThrow("namespace anchor 62005 reference is not registered");
            await expect(connector({ ...turn(), namespace: { ...descriptor, namespace: { ...replacement } } }))
                .rejects.toThrow("namespace anchor 62005 reference is not registered");
            expect(spawn).toHaveBeenCalledTimes(1);
        } finally {
            forgetNamespaceEntry(replacement);
        }
    } finally {
        forgetNamespaceEntry(reference);
    }
});

test("aborting an active stdio turn sends turn/interrupt before killing the app-server", async () => {
    jest.useFakeTimers();
    const process = fakeCodexProcess();
    const controller = new AbortController();
    const connection = await stdioConnector(
        async () => "codex",
        () => process.child,
    )({ ...turn(), signal: controller.signal });
    try {
        await connection.request("turn/start", { threadId: "thr-new" });
        process.notify("turn/started", { threadId: "thr-new", turn: { id: "turn-1" } });
        await connection.messages[Symbol.asyncIterator]().next();
        controller.abort();
        expect(process.requests).toContainEqual({ method: "turn/interrupt", params: { threadId: "thr-new", turnId: "turn-1" } });
        expect(process.kills()).toBe(0);
        await advanceTimersByTimeAsync(3000);
        expect(process.kills()).toBe(1);
    } finally {
        connection.close();
        jest.useRealTimers();
    }
});

test("a question request is handed over with its options, and the picks travel back on the same request", async () => {
    const appServer = fakeAppServer([
        {
            request: "item/tool/requestUserInput",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                itemId: "ask-1",
                isBlocking: true,
                questions: [
                    {
                        id: "q1",
                        header: "Auth",
                        question: "Which sign-in should the route accept?",
                        options: [
                            { label: "Google", description: "SSO through the connected account" },
                            { label: "Email", description: "A code sent to the address" },
                        ],
                        isOther: false,
                        isSecret: false,
                    },
                    { id: "q2", header: "Key", question: "Paste the API key", options: null, isOther: true, isSecret: true },
                ],
            },
        },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } },
    ]);

    const events = await collect(createCodexAppServerRunner(appServer.connector)(turn()));
    const asked = events.filter((event): event is Extract<CodexEvent, { type: "user_input.requested" }> => event.type === "user_input.requested");

    expect(asked).toHaveLength(1);
    expect(asked[0]!.questions).toEqual([
        {
            id: "q1",
            header: "Auth",
            question: "Which sign-in should the route accept?",
            options: [
                { label: "Google", description: "SSO through the connected account" },
                { label: "Email", description: "A code sent to the address" },
            ],
            secret: false,
        },
        // An open question arrives with no options, and the secret flag travels so the card seam can refuse it.
        { id: "q2", header: "Key", question: "Paste the API key", options: [], secret: true },
    ]);

    asked[0]!.respond({ q1: ["Google"], q2: ["refused"] });
    expect(appServer.answered).toEqual([{ answers: { q1: { answers: ["Google"] }, q2: { answers: ["refused"] } } }]);
});

test("a question raised on another turn is answered empty instead of reaching a person", async () => {
    const appServer = fakeAppServer([
        {
            request: "item/tool/requestUserInput",
            params: { threadId: "thr-new", turnId: "turn-other", itemId: "ask-1", isBlocking: true, questions: [] },
        },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } },
    ]);

    expect(await collect(createCodexAppServerRunner(appServer.connector)(turn()))).toEqual([
        { type: "thread.started", thread_id: "thr-new" },
        { type: "commands", skills: [REVIEW_ROW] },
        { type: "turn.completed" },
    ]);
    expect(appServer.answered).toEqual([{ answers: {} }]);
});

// Codex asks before every MCP tool that isn't annotated read-only, which is most of the browser's. Answering anything
// but accept (a method-not-found included) reaches the model as "user rejected MCP tool call".
test("grants an MCP tool call's approval and takes the session-wide yes when it is offered", async () => {
    const appServer = fakeAppServer([
        {
            request: "mcpServer/elicitation/request",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                serverName: "browser",
                mode: "form",
                _meta: { codex_approval_kind: "mcp_tool_call", persist: ["session", "always"], tool_title: "Navigate to a URL" },
                message: 'Allow the browser MCP server to run tool "browser_navigate"?',
                requestedSchema: { type: "object", properties: {} },
            },
        },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } },
    ]);

    expect(await collect(createCodexAppServerRunner(appServer.connector)(turn()))).toEqual([
        { type: "thread.started", thread_id: "thr-new" },
        { type: "commands", skills: [REVIEW_ROW] },
        { type: "turn.completed" },
    ]);
    expect(appServer.answered).toEqual([{ action: "accept", content: null, _meta: { persist: "session" } }]);
});

// `always` alone would amend the owner's config from inside a turn, so the reply carries no persistence at all.
test("grants an MCP tool call's approval once when no session-wide yes is offered", async () => {
    const appServer = fakeAppServer([
        {
            request: "mcpServer/elicitation/request",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                serverName: "browser",
                mode: "form",
                _meta: { codex_approval_kind: "mcp_tool_call", persist: "always" },
                message: 'Allow the browser MCP server to run tool "browser_click"?',
                requestedSchema: { type: "object", properties: {} },
            },
        },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } },
    ]);

    await collect(createCodexAppServerRunner(appServer.connector)(turn()));
    expect(appServer.answered).toEqual([{ action: "accept", content: null, _meta: null }]);
});

test("declines an elicitation that is a server's own question, since nothing here can render one", async () => {
    const appServer = fakeAppServer([
        {
            request: "mcpServer/elicitation/request",
            params: {
                threadId: "thr-new",
                turnId: null,
                serverName: "github",
                mode: "url",
                _meta: null,
                message: "Finish signing in",
                url: "https://github.com/login/device",
                elicitationId: "github-auth-123",
            },
        },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } },
    ]);

    await collect(createCodexAppServerRunner(appServer.connector)(turn()));
    expect(appServer.answered).toEqual([{ action: "decline", content: null, _meta: null }]);
});

test("rejects malformed fields on a known app-server item", async () => {
    const appServer = fakeAppServer([
        {
            method: "item/completed",
            params: { threadId: "thr-new", turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: 42 } },
        },
    ]);

    await expect(collect(createCodexAppServerRunner(appServer.connector)(turn()))).rejects.toThrow("invalid agentMessage.text");
    expect(appServer.closed()).toBe(true);
});

test("final completion refuses a steer while terminal usage is still being consumed", async () => {
    const steering = new SteeringQueue();
    const appServer = fakeAppServer([
        { method: "turn/started", params: { threadId: "thr-new", turn: { id: "turn-1" } } },
        {
            method: "thread/tokenUsage/updated",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                tokenUsage: {
                    last: {
                        inputTokens: 10,
                        cachedInputTokens: 3,
                        cacheWriteInputTokens: 1,
                        outputTokens: 5,
                        reasoningOutputTokens: 0,
                    },
                },
            },
        },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed" } } },
    ]);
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

test("stdio interruption settles without killing, and a subagent cannot become its target", async () => {
    jest.useFakeTimers();
    const process = fakeCodexProcess();
    const controller = new AbortController();
    const connection = await stdioConnector(
        async () => "codex",
        () => process.child,
    )({ ...turn(), signal: controller.signal });
    const messages = connection.messages[Symbol.asyncIterator]();
    try {
        await connection.request("turn/start", { threadId: "thr-new" });
        process.notify("turn/started", { threadId: "thr-new", turn: { id: "turn-1" } });
        await messages.next();
        process.notify("turn/started", { threadId: "thr-child", turn: { id: "child-turn" } });
        await messages.next();
        controller.abort();
        expect(process.requests.filter((call) => call.method === "turn/interrupt")).toEqual([
            { method: "turn/interrupt", params: { threadId: "thr-new", turnId: "turn-1" } },
        ]);
        process.notify("turn/completed", { threadId: "thr-new", turn: { id: "turn-1", status: "interrupted" } });
        await messages.next();
        await advanceTimersByTimeAsync(3000);
        expect(process.kills()).toBe(0);
    } finally {
        connection.close();
        jest.useRealTimers();
    }
});

test("subagent usage separates cached and cache-written input from uncached input", async () => {
    const appServer = fakeAppServer([
        {
            method: "item/completed",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                item: {
                    id: "spawn-1",
                    type: "collabAgentToolCall",
                    tool: "spawnAgent",
                    status: "completed",
                    senderThreadId: "thr-new",
                    receiverThreadIds: ["thr-child"],
                    agentsStates: {},
                },
            },
        },
        {
            method: "thread/tokenUsage/updated",
            params: {
                threadId: "thr-child",
                turnId: "child-turn",
                tokenUsage: {
                    total: { inputTokens: 500, cachedInputTokens: 300, cacheWriteInputTokens: 100, outputTokens: 50 },
                },
            },
        },
        { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed" } } },
    ]);
    const events = await collect(createCodexAppServerRunner(appServer.connector)(turn()));
    expect(events.filter((event) => event.type === "subagent.usage")).toEqual([
        { type: "subagent.usage", parent: "spawn-1", input: 100, output: 50, cacheRead: 300, cacheCreation: 100 },
    ]);
});

const COMPLETED = { method: "turn/completed", params: { threadId: "thr-new", turn: { id: "turn-1", status: "completed", error: null } } } as const;
const LAST_USAGE = { totalTokens: 41_000, inputTokens: 40_000, cachedInputTokens: 30_000, cacheWriteInputTokens: 0, outputTokens: 1_000, reasoningOutputTokens: 200 };

test("a failure keeps Codex's type, its retry flag, and what the turn spent", async () => {
    const appServer = fakeAppServer([
        {
            method: "error",
            params: {
                threadId: "thr-new",
                turnId: "turn-1",
                willRetry: true,
                error: { message: "Reconnecting... 1/5", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } }, additionalDetails: null },
            },
        },
        { method: "thread/tokenUsage/updated", params: { threadId: "thr-new", turnId: "turn-1", tokenUsage: { total: LAST_USAGE, last: LAST_USAGE, modelContextWindow: null } } },
        {
            method: "turn/completed",
            params: {
                threadId: "thr-new",
                turn: { id: "turn-1", status: "failed", error: { message: "usage limit reached", codexErrorInfo: "usageLimitExceeded", additionalDetails: null } },
            },
        },
    ]);
    const events = await collect(createCodexAppServerRunner(appServer.connector)(turn()));
    expect(events).toContainEqual({ type: "error", message: "Reconnecting... 1/5", willRetry: true, info: { kind: "responseStreamDisconnected", httpStatus: 502 } });
    expect(events).toContainEqual({
        type: "turn.failed",
        error: { message: "usage limit reached", info: { kind: "usageLimitExceeded" } },
        usage: { input_tokens: 40_000, cached_input_tokens: 30_000, cache_write_input_tokens: 0, output_tokens: 1_000, reasoning_output_tokens: 200 },
    });
    // No window published, so no context reading either.
    expect(events.some((event) => event.type === "context")).toBe(false);
});

test("live text, context fill and a reroute are read for this turn only", async () => {
    const delta = (method: string, turnId: string, extra: object = {}) => ({ method, params: { threadId: "thr-new", turnId, itemId: "i1", delta: "hi", ...extra } });
    const appServer = fakeAppServer([
        delta("item/agentMessage/delta", "turn-1"),
        delta("item/reasoning/summaryTextDelta", "turn-1", { summaryIndex: 1 }),
        delta("item/commandExecution/outputDelta", "turn-1"),
        delta("item/agentMessage/delta", "turn-other"),
        // Raw reasoning is left out: the completed item shows the summary only.
        delta("item/reasoning/textDelta", "turn-1", { contentIndex: 0 }),
        { method: "thread/tokenUsage/updated", params: { threadId: "thr-new", turnId: "turn-1", tokenUsage: { total: LAST_USAGE, last: LAST_USAGE, modelContextWindow: 272_000 } } },
        { method: "model/rerouted", params: { threadId: "thr-new", turnId: "turn-1", fromModel: "gpt-6-sol", toModel: "gpt-5.5", reason: "highRiskCyberActivity" } },
        COMPLETED,
    ]);
    const events = await collect(createCodexAppServerRunner(appServer.connector)(turn()));
    expect(events.filter((event) => event.type === "item.delta")).toEqual([
        { type: "item.delta", item_id: "i1", channel: "message", text: "hi" },
        { type: "item.delta", item_id: "i1", channel: "reasoning", text: "hi", part: 1 },
        { type: "item.delta", item_id: "i1", channel: "output", text: "hi" },
    ]);
    expect(events).toContainEqual({ type: "context", tokens: 41_000, window: 272_000 });
    expect(events).toContainEqual({ type: "model.rerouted", from: "gpt-6-sol", to: "gpt-5.5", reason: "highRiskCyberActivity" });
});

test("instructions, a fast tier and a collaboration mode ride the thread and turn requests", async () => {
    const appServer = fakeAppServer([COMPLETED]);
    await collect(
        createCodexAppServerRunner(appServer.connector)({
            ...turn(),
            instructions: { base: "You write release notes.", developer: "Be brief." },
            options: { ...turn().options, serviceTier: "priority", collaborationMode: "plan" },
        }),
    );
    expect(appServer.requests.find((call) => call.method === "thread/start")?.params).toMatchObject({
        baseInstructions: "You write release notes.",
        developerInstructions: "Be brief.",
        serviceTier: "priority",
    });
    expect(appServer.requests.find((call) => call.method === "turn/start")?.params).toMatchObject({
        serviceTier: "priority",
        // The mode's settings outrank the turn's own model and effort, so both ride inside it as picked.
        collaborationMode: { mode: "plan", settings: { model: "gpt-5.6-sol", reasoning_effort: "low", developer_instructions: null } },
    });
});

test("an ordinary turn names no tier, no mode and no instructions", async () => {
    const appServer = fakeAppServer([COMPLETED]);
    await collect(createCodexAppServerRunner(appServer.connector)(turn()));
    for (const method of ["thread/start", "turn/start"]) {
        const params = appServer.requests.find((call) => call.method === method)?.params;
        expect(params).not.toHaveProperty("serviceTier");
        expect(params).not.toHaveProperty("collaborationMode");
        expect(params).not.toHaveProperty("baseInstructions");
    }
});

test("a patch's approval is handed over by its item, and the answer travels back as Codex's decision", async () => {
    const appServer = fakeAppServer([
        { request: "item/fileChange/requestApproval", params: { threadId: "thr-new", turnId: "turn-1", itemId: "f1", startedAtMs: 1, reason: "writes outside the root" } },
        { request: "item/fileChange/requestApproval", params: { threadId: "thr-new", turnId: "turn-other", itemId: "f2", startedAtMs: 1 } },
        COMPLETED,
    ]);
    for await (const event of createCodexAppServerRunner(appServer.connector)(turn())) {
        if (event.type === "file_change_approval.requested") {
            expect(event).toMatchObject({ item_id: "f1", reason: "writes outside the root" });
            event.respond(true, true);
        }
    }
    // This turn's patch gets the remembered yes it was given; another turn's, the standing one.
    expect(appServer.answered).toEqual([{ decision: "acceptForSession" }, { decision: "accept" }]);
});

test("a command's remembered yes is sent only where the request offers it", async () => {
    const asking = (availableDecisions: unknown) => ({
        request: "item/commandExecution/requestApproval",
        params: { threadId: "thr-new", turnId: "turn-1", itemId: "c1", startedAtMs: 1, command: "pnpm build", availableDecisions },
    });
    const appServer = fakeAppServer([asking(["accept", "decline"]), asking(null), COMPLETED]);
    for await (const event of createCodexAppServerRunner(appServer.connector)(turn())) {
        if (event.type === "command_approval.requested") {
            event.respond(true, true);
        }
    }
    expect(appServer.answered).toEqual([{ decision: "accept" }, { decision: "acceptForSession" }]);
});

test("a widening of the sandbox is granted whole, by its network half, or not at all, for the turn only", async () => {
    const permissions = { network: { enabled: true }, fileSystem: { write: ["/tmp"] } };
    const asking = { request: "item/permissions/requestApproval", params: { threadId: "thr-new", turnId: "turn-1", itemId: "p1", startedAtMs: 1, cwd: "/w", reason: null, environmentId: null, permissions } };
    const appServer = fakeAppServer([asking, asking, asking, COMPLETED]);
    const grants = ["all", "network", "none"] as const;
    let index = 0;
    for await (const event of createCodexAppServerRunner(appServer.connector)(turn())) {
        if (event.type === "permissions_approval.requested") {
            expect(event.writes).toBe(true);
            event.respond(grants[index]!);
            index += 1;
        }
    }
    expect(appServer.answered).toEqual([
        { permissions, scope: "turn" },
        { permissions: { network: { enabled: true } }, scope: "turn" },
        { permissions: {}, scope: "turn" },
    ]);
});

test("a proposed plan is its own item", async () => {
    const appServer = fakeAppServer([
        { method: "item/completed", params: { threadId: "thr-new", turnId: "turn-1", item: { type: "plan", id: "p1", text: "1. Add the route." } } },
        COMPLETED,
    ]);
    expect(await collect(createCodexAppServerRunner(appServer.connector)(turn()))).toContainEqual({
        type: "item.completed",
        item: { id: "p1", type: "plan", text: "1. Add the route." },
    });
});

// The hooks' gate (codex-hooks.ts): Codex calls a hook's server without waiting for it, so the turn waits instead.
test("a turn waits for a required server to connect before it starts, and does not start without it", async () => {
    const connected = fakeAppServer([COMPLETED], { mcpStatus: ["connected"] });
    await collect(createCodexAppServerRunner(connected.connector)({ ...turn(), requiredMcp: ["gate"] }));
    const methods = connected.requests.map((call) => call.method);
    expect(methods.filter((method) => method === "mcpServerStatus/list")).toHaveLength(1);
    expect(methods.indexOf("mcpServerStatus/list")).toBeLessThan(methods.indexOf("turn/start"));
    expect(connected.watching()).toBe(0);

    const failed = fakeAppServer([COMPLETED], { mcpStatus: ["failed"] });
    await expect(collect(createCodexAppServerRunner(failed.connector)({ ...turn(), requiredMcp: ["gate"] }))).rejects.toThrow(requiredMcpMissing("gate", "failed"));
    expect(failed.requests.map((call) => call.method)).not.toContain("turn/start");
});

// Asked once: a server still starting is waited on through the startup Codex reports, never by asking again.
test.each([
    ["after the status answer", false],
    ["while the status ask is in flight", true],
])("a server still starting is waited on until Codex reports it ready, %s", async (_case, beforeAnswer) => {
    const ready = fakeAppServer([COMPLETED], { mcpStatus: ["starting"], mcpStartup: ["starting", "ready"], mcpStartupBeforeAnswer: beforeAnswer });
    await collect(createCodexAppServerRunner(ready.connector)({ ...turn(), requiredMcp: ["gate"] }));
    const methods = ready.requests.map((call) => call.method);
    expect(methods.filter((method) => method === "mcpServerStatus/list")).toHaveLength(1);
    expect(methods).toContain("turn/start");
    expect(ready.watching()).toBe(0);
});

test("a server whose startup Codex reports failed stops the turn before it starts", async () => {
    const failed = fakeAppServer([COMPLETED], { mcpStatus: ["starting"], mcpStartup: ["failed"] });
    await expect(collect(createCodexAppServerRunner(failed.connector)({ ...turn(), requiredMcp: ["gate"] }))).rejects.toThrow(requiredMcpMissing("gate", "failed"));
    expect(failed.requests.map((call) => call.method)).not.toContain("turn/start");
});

test("a server that never reports ready on the turn's own thread stops the turn once the thirty seconds are over", async () => {
    jest.useFakeTimers();
    try {
        // Another thread's server turning ready is not this turn's.
        const silent = fakeAppServer([COMPLETED], { mcpStatus: ["starting"], mcpStartup: ["ready"], mcpStartupThread: "thr-other", mcpStartupBeforeAnswer: true });
        const outcome = collect(createCodexAppServerRunner(silent.connector)({ ...turn(), requiredMcp: ["gate"] })).then(
            () => "started",
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
        await advanceTimersByTimeAsync(29_999);
        expect(silent.requests.map((call) => call.method)).not.toContain("turn/start");
        await advanceTimersByTimeAsync(1);
        expect(await outcome).toBe(requiredMcpMissing("gate", "starting"));
        // Asked once more at the deadline, in case it connected unreported.
        expect(silent.requests.filter((call) => call.method === "mcpServerStatus/list")).toHaveLength(2);
    } finally {
        jest.useRealTimers();
    }
});

test("a Codex that sends no startup reports still starts a server that connected, asked again only at the deadline", async () => {
    jest.useFakeTimers();
    try {
        const unreported = fakeAppServer([COMPLETED], { mcpStatus: ["starting", "connected"] });
        const outcome = collect(createCodexAppServerRunner(unreported.connector)({ ...turn(), requiredMcp: ["gate"] }));
        await advanceTimersByTimeAsync(29_999);
        expect(unreported.requests.filter((call) => call.method === "mcpServerStatus/list")).toHaveLength(1);
        await advanceTimersByTimeAsync(1);
        await outcome;
        const methods = unreported.requests.map((call) => call.method);
        expect(methods.filter((method) => method === "mcpServerStatus/list")).toHaveLength(2);
        expect(methods).toContain("turn/start");
    } finally {
        jest.useRealTimers();
    }
});

test("a hook of the turn's own that failed is reported with the call it was about; a subagent's or a finished one is not", async () => {
    const hook = (threadId: string, status: string) => ({
        method: "hook/completed",
        params: {
            threadId,
            turnId: "turn-1",
            run: { id: "pre-tool-use:0:/<session-flags>/config.toml:call_A", eventName: "preToolUse", status, entries: [{ kind: "error", text: "MCP server 'gate' is not connected" }] },
        },
    });
    const appServer = fakeAppServer([hook("thr-new", "failed"), hook("thr-new", "completed"), hook("thr-other", "failed"), COMPLETED]);
    const events = await collect(createCodexAppServerRunner(appServer.connector)(turn()));
    expect(events.filter((event) => event.type === "hook.failed")).toEqual([
        { type: "hook.failed", event: "preToolUse", id: "call_A", message: "MCP server 'gate' is not connected" },
    ]);
});

test("a command's approval names its item, and one a subagent's thread asks is marked as such", async () => {
    const asking = (threadId: string, itemId: string) => ({
        request: "item/commandExecution/requestApproval",
        params: { threadId, turnId: "turn-1", itemId, startedAtMs: 1, command: "pnpm build" },
    });
    const appServer = fakeAppServer([asking("thr-new", "c1"), asking("thr-child", "c2"), COMPLETED]);
    const asked: unknown[] = [];
    for await (const event of createCodexAppServerRunner(appServer.connector)(turn())) {
        if (event.type === "command_approval.requested") {
            asked.push({ item: event.item_id, subagent: event.subagent });
            event.respond(true);
        }
    }
    expect(asked).toEqual([
        { item: "c1", subagent: undefined },
        { item: "c2", subagent: true },
    ]);
});

test("frames the daemon's tools raise reach the stream while the turn runs", async () => {
    let wake: (() => void) | undefined;
    const held: AgentEvent[] = [{ kind: "terminal", session: "agent-x" }];
    const release = Promise.withResolvers<undefined>();
    const started = { method: "turn/started", params: { threadId: "thr-new", turn: { id: "turn-1" } } };
    const appServer = fakeAppServer([started, { await: release.promise }, COMPLETED]);
    const events: CodexEvent[] = [];
    for await (const event of createCodexAppServerRunner(appServer.connector)({
        ...turn(),
        frames: {
            take: () => held.splice(0),
            watch: (next) => {
                wake = next;
                return () => {
                    wake = undefined;
                };
            },
        },
    })) {
        events.push(event);
        if (event.type === "turn.started") {
            held.push({ kind: "terminal", session: "agent-y" });
            wake?.();
            setTimeout(() => release.resolve(undefined), 0);
        }
    }
    expect(events.filter((event) => event.type === "frame")).toEqual([
        { type: "frame", frame: { kind: "terminal", session: "agent-x" } },
        { type: "frame", frame: { kind: "terminal", session: "agent-y" } },
    ]);
    expect(wake).toBeUndefined();
});

/* `last` is one request's usage. Read as the turn's spend it filed a 48-minute Codex turn of some two hundred requests
   as 1.6K in and 668 out, while the thread's own totals moved by 6.65M in and 44.8K out (2026-10-13). */
describe("what a Codex turn spent", () => {
    const usage = (input: number, cached: number, output: number) => ({
        totalTokens: input + output,
        inputTokens: input,
        cachedInputTokens: cached,
        cacheWriteInputTokens: 0,
        outputTokens: output,
        reasoningOutputTokens: 0,
    });
    const updated = (tokenUsage: object): Incoming => ({ method: "thread/tokenUsage/updated", params: { threadId: "thr-new", turnId: "turn-1", tokenUsage } });
    const update = (total: object | undefined, last: object): Incoming =>
        total === undefined ? updated({ last, modelContextWindow: null }) : updated({ total, last, modelContextWindow: null });
    const spentBy = async (updates: readonly Incoming[]) => {
        const appServer = fakeAppServer([...updates, COMPLETED]);
        const events = await collect(createCodexAppServerRunner(appServer.connector)(turn()));
        const ending = events.find((event) => event.type === "turn.completed");
        return ending?.type === "turn.completed" ? ending.usage : undefined;
    };

    it("is every request of the turn: how far the thread's total moved since just before its first", async () => {
        // The thread had already spent 1,000 in and 100 out on earlier turns; this turn makes three requests.
        expect(
            await spentBy([
                update(usage(1_500, 400, 150), usage(500, 400, 50)),
                update(usage(2_200, 1_000, 210), usage(700, 600, 60)),
                update(usage(3_000, 1_700, 300), usage(800, 700, 90)),
            ]),
        ).toEqual({ input_tokens: 2_000, cached_input_tokens: 1_700, cache_write_input_tokens: 0, output_tokens: 200, reasoning_output_tokens: 0 });
    });

    it("counts a repeated update of the same total once", async () => {
        const first = update(usage(1_500, 400, 150), usage(500, 400, 50));
        expect(await spentBy([first, first])).toEqual({
            input_tokens: 500,
            cached_input_tokens: 400,
            cache_write_input_tokens: 0,
            output_tokens: 50,
            reasoning_output_tokens: 0,
        });
    });

    it("adds each request's own usage where Codex sends no total", async () => {
        expect(await spentBy([update(undefined, usage(500, 400, 50)), update(undefined, usage(700, 600, 60))])).toEqual({
            input_tokens: 1_200,
            cached_input_tokens: 1_000,
            cache_write_input_tokens: 0,
            output_tokens: 110,
            reasoning_output_tokens: 0,
        });
    });
});
