import { HISTORY_ROOT, STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ToolCallContent } from "@intentic/sandbox-contract/events/requests";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { sleep } from "@intentic/base/async";
import type { AgentRequest, CodexCredential, TurnHooks } from "../../agent/providers/agent-request.js";
import { SteeringQueue } from "../../agent/checkpoints/agent-steering.js";
import { WORKLOAD_ENV } from "../../seams/workload-stamp.js";
import { forgetNamespaceEntry, registerMountEntry } from "../../workload/namespace-entry.js";
import { fakeCodexRunner } from "./codex-app-server.testing.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import type { CodexEvent, CodexFailureInfo, CodexItem, CodexRunner, CodexTurn } from "./codex-app-server.js";
import { createCodexAgent, UNGATED_CALL, UNGATED_LIST } from "./codex-agent.js";
import { IMAGEGEN_NOTE } from "./codex-instructions.js";
import { LIMIT_WAIT_HANDED_OVER, LIMIT_WAIT_THROTTLED } from "./turn/limit-wait.js";
import { SPENT_WORDS, THROTTLE_WORDS } from "../../agent/run/frames/limits/limit-cause.testing.js";
import { RATE_LIMIT_PATIENCE_MS } from "../decorators/vendor-errors.js";
import { createTurnRelay, type TurnRelay } from "../daemon-tools/turn-relay.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { closeBrowserSession, idleBrowserSessionNames, listBrowserSessions } from "../../browser/sessions/browser-sessions.js";

type CodexRequest = AgentRequest<CodexCredential>;

// Where a turn here parks its cards: one fleet's actors.
const cards = parkedCards(memoryFleet().conversations);

const request: CodexRequest = {
    execution: unstubbed("execution", {}),
    spec: { prompt: "add a /ping route", cwd: WORKSPACE_ROOT },
    policy: {},
    tools: {},
    credential: { kind: "container" },
    hooks: { cards },
    signal: new AbortController().signal,
};
const PLAN: Partial<CodexRequest> = { policy: { permissionMode: "plan" } };
const spec = (over: Partial<CodexRequest["spec"]>): Partial<CodexRequest> => ({ spec: { ...request.spec, ...over } });

// How a person answers the cards a turn raises.
interface Replies {
    readonly plan?: () => { approve: boolean; feedback?: string };
    readonly question?: { answers?: Record<string, string[]>; cancelled?: boolean };
    readonly permission?: "once" | "always" | "deny";
}

// Runs one turn to its end. A card is answered after the generator parks on it, hence the setTimeout: the yield suspends
// before wait() registers.
const run = async (runner: CodexRunner, over: Partial<CodexRequest> = {}, replies: Replies = {}): Promise<AgentEvent[]> => {
    const events: AgentEvent[] = [];
    for await (const event of createCodexAgent({ codexHome: "/home", runner })({ ...request, ...over })) {
        events.push(event);
        if (event.kind === "plan" && replies.plan !== undefined) {
            const decision = replies.plan();
            setTimeout(() => cards.resolve({ kind: "plan", requestId: event.requestId, ...decision }), 0);
        } else if (event.kind === "question" && replies.question !== undefined) {
            setTimeout(() => cards.resolve({ kind: "question", requestId: event.requestId, ...replies.question }), 0);
        } else if (event.kind === "permission" && replies.permission !== undefined) {
            const decision = replies.permission;
            setTimeout(() => cards.resolve({ kind: "permission", requestId: event.requestId, decision }), 0);
        }
    }
    return events;
};
const play = (events: readonly CodexEvent[], over?: Partial<CodexRequest>, replies?: Replies): Promise<AgentEvent[]> => run(fakeCodexRunner(events).runner, over, replies);
// What Codex is handed for a turn, one entry per request.
const turnsFor = async (...overs: readonly Partial<CodexRequest>[]): Promise<readonly CodexTurn[]> => {
    const { runner, calls } = fakeCodexRunner([]);
    for (const over of overs) {
        await run(runner, over);
    }
    return calls;
};
const turnFor = async (over: Partial<CodexRequest>): Promise<CodexTurn> => (await turnsFor(over))[0]!;

const ofKind = <K extends AgentEvent["kind"]>(events: readonly AgentEvent[], kind: K) =>
    events.filter((event): event is Extract<AgentEvent, { kind: K }> => event.kind === kind);

const thread = (thread_id: string): CodexEvent => ({ type: "thread.started", thread_id });
const said = (text: string, id = "m1"): CodexEvent => ({ type: "item.completed", item: { id, type: "agent_message", text } });
const DONE: AgentEvent = { kind: "done" };
const APPROVE: Replies = { plan: () => ({ approve: true }) };
const USAGE = { input_tokens: 10, cached_input_tokens: 3, cache_write_input_tokens: 1, output_tokens: 5, reasoning_output_tokens: 2 };
const SPENT: Extract<AgentEvent, { kind: "usage" }> = { kind: "usage", inputTokens: 6, outputTokens: 5, cacheReadTokens: 3, cacheCreationTokens: 1 };

test("a turn maps thread events onto session, deltas, thinking, tools, todos, usage, and done", async () => {
    const command = { id: "c1", type: "command_execution", command: "pnpm test" } as const;
    expect(
        await play([
            thread("thr-1"),
            { type: "turn.started" },
            { type: "item.completed", item: { id: "r1", type: "reasoning", text: "planning the edit" } },
            { type: "item.started", item: { ...command, aggregated_output: "", status: "in_progress" } },
            { type: "item.completed", item: { ...command, aggregated_output: "1 failed", exit_code: 1, status: "failed" } },
            { type: "item.completed", item: { id: "f1", type: "file_change", changes: [{ path: "src/app.ts", kind: "update" }], status: "completed" } },
            { type: "item.updated", item: { id: "t1", type: "todo_list", items: [{ text: "add route", completed: false }] } },
            { type: "item.completed", item: { id: "compact-1", type: "context_compaction" } },
            { type: "commands", skills: [{ name: "release", description: "Cut a release", path: "/work/.codex/skills/release" }] },
            { type: "context", tokens: 41_000, window: 272_000 },
            { type: "model.rerouted", from: "gpt-6-sol", to: "gpt-5.5", reason: "highRiskCyberActivity" },
            said("Added the route."),
            { type: "turn.completed", usage: USAGE },
        ]),
    ).toEqual([
        { kind: "session", sessionId: "thr-1" },
        { kind: "thinking", text: "planning the edit" },
        { kind: "tool_call", id: "c1", name: "Bash", category: "execute", status: "in_progress", target: "pnpm test" },
        { kind: "tool_call_update", id: "c1", status: "failed", content: [{ type: "text", text: "1 failed" }] },
        { kind: "tool_call", id: "f1", name: "Edit", category: "edit", status: "completed", target: "update src/app.ts", locations: [{ path: "src/app.ts" }] },
        { kind: "todos", items: [{ content: "add route", status: "pending" }] },
        { kind: "compact", trigger: "auto" },
        { kind: "commands", items: [{ name: "release", description: "Cut a release", builtin: false }] },
        { kind: "context_usage", tokens: 41_000, contextWindow: 272_000 },
        // A turn Codex moved to another model names the model that served it, and says why.
        { kind: "init", model: "gpt-5.5" },
        { kind: "error", code: "codex-advisory", message: "Codex moved this turn from gpt-6-sol to gpt-5.5 because it read as high-risk security work." },
        { kind: "delta", text: "Added the route." },
        { kind: "text_end" },
        SPENT,
        DONE,
    ]);
});

// Codex's own subagents drawn as the Claude loop's are: the spawn call's card carries the subagent it started, its
// thread's work nests under that card, and what Codex says of it moves its standing; the turn's usage counts its spend.
test("a Codex subagent sits on its spawn call's card, its work under it, its report and spend its own", async () => {
    type Collab = Extract<CodexItem, { type: "collab_agent_tool_call" }>;
    const spawn = (status: Collab["status"], receivers: Collab["receivers"], states: Collab["states"]): Collab => ({
        id: "spawn-1",
        type: "collab_agent_tool_call",
        tool: "spawnAgent",
        status,
        prompt: "Port the purge job\nRetire rows past 30 days.",
        model: "gpt-5.6-luna",
        receivers,
        states,
    });
    const wait = (status: Collab["status"], states: Collab["states"]): Collab => ({ id: "wait-1", type: "collab_agent_tool_call", tool: "wait", status, receivers: ["thr-child"], states });
    const events = await play([
        thread("thr-1"),
        { type: "item.started", item: spawn("in_progress", [], {}) },
        { type: "item.completed", item: spawn("completed", ["thr-child"], { "thr-child": { status: "pendingInit" } }) },
        { type: "item.started", item: { id: "cmd-c1", type: "command_execution", command: "rg purge", aggregated_output: "", status: "in_progress" }, parent: "spawn-1" },
        { type: "item.completed", item: { id: "msg-c1", type: "agent_message", text: "Ported." }, parent: "spawn-1" },
        { type: "subagent.usage", parent: "spawn-1", input: 100, output: 50, cacheRead: 300, cacheCreation: 100 },
        { type: "subagent.ended", parent: "spawn-1", status: "completed" },
        { type: "item.started", item: wait("in_progress", {}) },
        { type: "item.completed", item: wait("completed", { "thr-child": { status: "completed", message: "Ported." } }) },
        { type: "turn.completed", usage: USAGE },
        // A steering follow-up ends the run a second time.
        { type: "turn.completed", usage: USAGE },
    ]);
    expect(events).toEqual([
        { kind: "session", sessionId: "thr-1" },
        { kind: "tool_call", id: "spawn-1", name: "Spawn agent", category: "other", status: "in_progress", target: "Port the purge job" },
        { kind: "subagent", id: "spawn-1", subagentKind: "subagent", description: "Port the purge job", model: "gpt-5.6-luna" },
        { kind: "tool_call_update", id: "spawn-1", status: "completed" },
        { kind: "subagent_update", id: "spawn-1", status: "pending" },
        { kind: "tool_call", id: "cmd-c1", name: "Bash", category: "execute", status: "in_progress", target: "rg purge", parentToolUseId: "spawn-1" },
        { kind: "subagent_update", id: "spawn-1", toolUses: 1, lastTool: "Bash" },
        { kind: "delta", text: "Ported.", parentToolUseId: "spawn-1" },
        { kind: "text_end", parentToolUseId: "spawn-1" },
        { kind: "subagent_update", id: "spawn-1", tokens: 550 },
        { kind: "subagent_update", id: "spawn-1", status: "completed", summary: "Ported." },
        { kind: "tool_call", id: "wait-1", name: "Wait for agents", category: "other", status: "in_progress" },
        { kind: "tool_call_update", id: "wait-1", status: "completed" },
        { kind: "subagent_update", id: "spawn-1", status: "completed", summary: "Ported." },
        // Its spend is counted once, in the first ending.
        { kind: "usage", inputTokens: 106, outputTokens: 55, cacheReadTokens: 303, cacheCreationTokens: 101 },
        SPENT,
        DONE,
    ]);
});

test("Codex cached input is subtracted and uncached input is clamped at zero", async () => {
    expect(await play([{ type: "turn.completed", usage: { ...USAGE, input_tokens: 2 } }])).toEqual([{ ...SPENT, inputTokens: 0 }, DONE]);
});

// Codex runs the same @playwright/mcp server, whose answer names the file; the card carries that picture, as Claude's does.
test("a Codex browser screenshot settles its card with the picture its answer names", async () => {
    const answer = "### Result\n- [Screenshot of viewport](.intentic/records/artifacts/browser/page-1.png)";
    const item = { id: "s1", type: "mcp_tool_call", server: "browser", tool: "browser_take_screenshot" } as const;
    const events = await play(
        [
            { type: "item.started", item: { ...item, status: "in_progress" } },
            // The normalized item keeps a block's type and text only; the picture block arrives as a bare `image`.
            { type: "item.completed", item: { ...item, status: "completed", result: { content: [{ type: "text", text: answer }, { type: "image" }] } } },
        ],
        { tools: { browserOutputDir: `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser` } },
    );
    expect(ofKind(events, "tool_call_update")).toMatchObject([
        { status: "completed", content: [{ type: "text", text: answer }, { type: "image", path: `${STATE_DIR}/records/artifacts/browser/page-1.png` }] },
    ]);
});

test.each(["completed", "failed", "interrupted"] as const)("a Codex browser tool holds its session until %s", async (ending) => {
    const sessionId = `browser-hold-${ending}`;
    let name = "";
    const windowMs = 120_000;
    const runner: CodexRunner = async function* () {
        yield thread(sessionId);
        const item = { id: "browser-1", type: "mcp_tool_call", server: "browser", tool: "browser_navigate", status: "in_progress" } as const;
        yield { type: "item.started", item };
        name = listBrowserSessions().find((session) => session.owner === sessionId)!.name;
        expect(idleBrowserSessionNames(Date.now() + 10 * windowMs, windowMs)).not.toContain(name);
        if (ending === "interrupted") {
            throw new Error("stream interrupted before the tool completed");
        }
        yield { type: "item.completed", item: { ...item, status: ending } };
    };
    try {
        await run(runner, { ...spec({ conversationId: sessionId }), tools: { browserPorts: { web: 1 } } });
        const session = listBrowserSessions().find((entry) => entry.name === name)!;
        expect(idleBrowserSessionNames(session.activityAt + windowMs - 1, windowMs)).not.toContain(name);
        expect(idleBrowserSessionNames(session.activityAt + windowMs, windowMs)).toContain(name);
    } finally {
        await closeBrowserSession(name);
    }
});

test("an answer that broke off and is said again takes the broken half back, for a held agent alone", async () => {
    const message = (id: string, ...texts: readonly string[]): CodexEvent[] => [
        { type: "item.started", item: { id, type: "agent_message", text: "" } },
        ...texts.map((text): CodexEvent => ({ type: "item.delta", item_id: id, channel: "message", text })),
    ];
    const events: CodexEvent[] = [
        ...message("m1", "Done."),
        { type: "item.completed", item: { id: "m1", type: "agent_message", text: "Done." } },
        ...message("m2", "All ", "o"),
        { type: "error", message: "Reconnecting... 1/5", willRetry: true },
        ...message("m3", "All of it."),
        { type: "item.completed", item: { id: "m3", type: "agent_message", text: "All of it." } },
    ];
    const back = async (over?: Partial<CodexRequest>) => ofKind(await play(events, over), "unsaid");
    expect(await back(spec({ held: unstubbed("held", { tainting: () => undefined }) }))).toEqual([{ kind: "unsaid", text: 5, thinking: 0 }]);
    expect(await back()).toEqual([]);
});

test("prose and reasoning stream as Codex writes them, and their completion adds only what was not yet said", async () => {
    expect(
        await play([
            { type: "item.delta", item_id: "r1", channel: "reasoning", text: "Reading", part: 0 },
            { type: "item.delta", item_id: "r1", channel: "reasoning", text: " the route.", part: 0 },
            { type: "item.delta", item_id: "r1", channel: "reasoning", text: "Then the test.", part: 1 },
            { type: "item.completed", item: { id: "r1", type: "reasoning", text: "Reading the route.\nThen the test." } },
            { type: "item.delta", item_id: "m1", channel: "message", text: "Added " },
            { type: "item.delta", item_id: "m1", channel: "message", text: "the route" },
            said("Added the route."),
        ]),
    ).toEqual([
        { kind: "thinking", text: "Reading" },
        { kind: "thinking", text: " the route." },
        // A new summary part is a new paragraph, as the completed item joins them.
        { kind: "thinking", text: "\nThen the test." },
        { kind: "delta", text: "Added " },
        { kind: "delta", text: "the route" },
        { kind: "delta", text: "." },
        { kind: "text_end" },
        DONE,
    ]);
});

// The update frame replaces the card's content, so each one carries the output so far, and not one per line of it.
test("a running command's output streams onto its card, at most a few times a second", async () => {
    const command = { id: "c1", type: "command_execution", command: "pnpm test" } as const;
    const events = await play([
        { type: "item.started", item: { ...command, aggregated_output: "", status: "in_progress" } },
        { type: "item.delta", item_id: "c1", channel: "output", text: "1 passed\n" },
        { type: "item.delta", item_id: "c1", channel: "output", text: "2 passed\n" },
        { type: "item.completed", item: { ...command, aggregated_output: "1 passed\n2 passed\n", exit_code: 0, status: "completed" } },
    ]);
    expect(ofKind(events, "tool_call_update")).toEqual([
        { kind: "tool_call_update", id: "c1", content: [{ type: "text", text: "1 passed\n" }] },
        { kind: "tool_call_update", id: "c1", status: "completed", content: [{ type: "text", text: "1 passed\n2 passed\n" }] },
    ]);
});

test("a patch's card opens with each file's change and settles as it lands", async () => {
    const patch = {
        id: "f1",
        type: "file_change",
        changes: [
            { path: `${WORKSPACE_ROOT}/src/new.ts`, kind: "add", diff: "export const ping = 1;\n" },
            { path: "src/app.ts", kind: "update", diff: "@@ -1 +1 @@\n-old\n+new\n" },
            { path: "src/gone.ts", kind: "delete", diff: "bye\n" },
        ],
    } as const;
    const content: ToolCallContent[] = [
        { type: "diff", path: "src/new.ts", newText: "export const ping = 1;\n" },
        { type: "text", text: "src/app.ts\n@@ -1 +1 @@\n-old\n+new\n" },
        { type: "diff", path: "src/gone.ts", oldText: "bye\n", newText: "" },
    ];
    expect(await play([{ type: "item.started", item: { ...patch, status: "in_progress" } }, { type: "item.completed", item: { ...patch, status: "completed" } }])).toEqual([
        {
            kind: "tool_call",
            id: "f1",
            name: "Edit",
            category: "edit",
            status: "in_progress",
            target: `add ${WORKSPACE_ROOT}/src/new.ts, update src/app.ts, delete src/gone.ts`,
            locations: [{ path: "src/new.ts" }, { path: "src/app.ts" }, { path: "src/gone.ts" }],
            content,
        },
        { kind: "tool_call_update", id: "f1", status: "completed", content },
        DONE,
    ]);
});

describe("what a turn asks of Codex", () => {
    test("full access with approvals on, the session it resumes, and the owner's picks", async () => {
        const [picked, plain] = await turnsFor(
            {
                ...spec({ sessionId: "thr-9", conversationId: "conv-7", model: "gpt-5-codex", effort: "max", fast: true, systemPrompt: "You write release notes.", systemAppend: "Be brief." }),
                tools: { cliEnv: { DISCORD_BOT_TOKEN: "tok" } },
            },
            {},
        );
        const always = { workingDirectory: "/work", sandboxMode: "danger-full-access", approvalPolicy: "untrusted" } as const;
        expect(picked).toMatchObject({
            sessionId: "thr-9",
            env: { CODEX_HOME: "/home", DISCORD_BOT_TOKEN: "tok", [WORKLOAD_ENV]: "conv-7" },
            // A turn whose image generation is on is also told where its pictures are filed.
            instructions: { base: "You write release notes.", developer: `Be brief.\n\n${IMAGEGEN_NOTE}` },
        });
        // Codex has its own `max`, so the pick travels as picked rather than being spent one rung down.
        expect(picked?.options).toEqual({ ...always, model: "gpt-5-codex", modelReasoningEffort: "max", serviceTier: "priority" });
        // untrusted on every turn: the standing floor means something could always refuse.
        expect(plain?.options).toEqual(always);
        // A turn with no conversation invents no owner stamp: it keeps whatever this process was started with.
        expect(plain?.env[WORKLOAD_ENV]).toBe(process.env[WORKLOAD_ENV]);
    });

    // What every turn's config carries, whoever serves it.
    const EVERY_TURN = {
        "tools.experimental_request_user_input.enabled": true,
        "features.code_mode.direct_only_tool_namespaces": ["message_user"],
        "features.omit_skill_descriptions": false,
        project_doc_max_bytes: 0,
    };

    test("a native (account) turn carries no provider config: Codex uses its own credential resolution", async () => {
        // Unattended, and its questions still wait for the owner: the question tool is on by name either way.
        const turn = await turnFor({ ...spec({ model: "gpt-5-codex" }), policy: { unattended: true } });
        expect(turn.config).toEqual(EVERY_TURN);
        expect(turn.env["CODEX_API_KEY"]).toBeUndefined();
    });

    test("a subscription turn uses the translator bearer and the actor marker that unlocks image generation", async () => {
        const turn = await turnFor({
            ...spec({ model: "gpt-5.5" }),
            credential: { kind: "codex-endpoint", baseUrl: "http://127.0.0.1:8788", authToken: "intentic-translator-local" },
        });
        expect(turn.env["CODEX_API_KEY"]).toBe("intentic-translator-local");
        expect(turn.modelProvider).toBe("translator");
        expect(turn.config).toEqual({
            ...EVERY_TURN,
            "model_providers.translator": {
                name: "translator",
                base_url: "http://127.0.0.1:8788/v1",
                wire_api: "responses",
                env_key: "CODEX_API_KEY",
                http_headers: { "x-openai-actor-authorization": "intentic" },
                supports_websockets: false,
            },
        });
    });

    // Another provider's route: the route's versioned root, its bearer in the same env seam, the window Codex cannot know
    // of a model outside OpenAI's catalog, and OpenAI's hosted tools off.
    test("a hosted route names its own provider block, its window, and no OpenAI-only tools", async () => {
        const turn = await turnFor({
            ...spec({ model: "glm-5.3" }),
            credential: { kind: "codex-endpoint", baseUrl: "https://api.z.ai/api", authToken: "zai-key", hosted: { id: "intentic-zai", path: "/v1", contextWindow: 200_000 } },
        });
        expect(turn.env["CODEX_API_KEY"]).toBe("zai-key");
        expect(turn.modelProvider).toBe("intentic-zai");
        expect(turn.config).toEqual({
            ...EVERY_TURN,
            "model_providers.intentic-zai": {
                name: "intentic-zai",
                base_url: "https://api.z.ai/api/v1",
                wire_api: "responses",
                env_key: "CODEX_API_KEY",
                supports_websockets: false,
            },
            web_search: "disabled",
            "features.image_generation": false,
            model_context_window: 200_000,
        });
        // It cannot draw, so it is not told where pictures go.
        expect(turn.instructions).toEqual({});
    });

    // Every runtime projects the same remote list, so a granted machine, extension card or browser reaches Codex too.
    test("the turn's remote MCP servers ride Codex's per-thread config as http servers with their bearer and bound", async () => {
        const { config } = await turnFor({
            tools: {
                remote: [
                    { name: "browser", url: "http://127.0.0.1:8787/mcp/browser", token: "bearer", timeoutMs: 120_000 },
                    { name: "saldeo", url: "https://saldeo.example/mcp" },
                    { name: "linear", url: "http://127.0.0.1:8787/mcp/linear", token: "bearer", timeoutMs: 86_400_000, connected: true },
                ],
            },
        });
        expect(config).toEqual({
            ...EVERY_TURN,
            // A call that may run long is the model's own function call, never one an `exec` cell hands back after 30 s.
            "mcp_servers.browser": {
                url: "http://127.0.0.1:8787/mcp/browser",
                http_headers: { Authorization: "Bearer bearer" },
                tool_timeout_sec: 120,
                omit_tools_from: ["code_mode"],
            },
            "mcp_servers.saldeo": { url: "https://saldeo.example/mcp" },
            // A server the owner connected has its bound too, and keeps its place inside code mode.
            "mcp_servers.linear": {
                url: "http://127.0.0.1:8787/mcp/linear",
                http_headers: { Authorization: "Bearer bearer" },
                tool_timeout_sec: 86_400,
            },
        });
    });

    test("attached images ride as native inputs while other files are referenced in the prompt", async () => {
        const turn = await turnFor(spec({ attachments: [`${WORKSPACE_ROOT}/a/shot.png`, `${WORKSPACE_ROOT}/b/report.pdf`] }));
        expect(turn.images).toEqual(["/work/a/shot.png"]);
        expect(turn.prompt).toContain("/work/b/report.pdf");
        expect(turn.prompt).not.toContain("shot.png");
    });

    const plan = { worktree: `${HISTORY_ROOT}/worktrees/c1/work`, root: WORKSPACE_ROOT, mirrors: [], overlays: `${HISTORY_ROOT}/overlays/c1`, fence: undefined };

    test("an anchored turn's app-server is born in the turn's mount namespace, the same one planning and executing", async () => {
        const namespace = registerMountEntry(62003);
        const anchor = { pid: namespace.pid, cwd: WORKSPACE_ROOT, plan, namespace, dispose: () => {} };
        const { runner, calls } = fakeCodexRunner([said("Plan: add the route.")], []);
        try {
            await run(runner, { ...PLAN, ...spec({ isolation: { plan, anchor } }) }, APPROVE);
            expect(calls).toHaveLength(2);
            expect(calls[0]?.namespace).toEqual({ pid: 62003, cwd: WORKSPACE_ROOT, namespace });
            for (const call of calls) {
                expect(call.namespace?.namespace).toBe(namespace);
            }
        } finally {
            forgetNamespaceEntry(namespace);
        }
    });

    test("an isolated turn the container could not anchor carries no namespace and runs in its worktree", async () => {
        const turn = await turnFor(spec({ cwd: plan.worktree, isolation: { plan } }));
        expect(turn.namespace).toBeUndefined();
        expect(turn.options.workingDirectory).toBe(plan.worktree);
    });
});

describe("a plan turn", () => {
    test("proposes read-only until approved, then executes full-access on the same thread", async () => {
        const { runner, calls } = fakeCodexRunner([thread("thr-3"), said("Plan v1")], [said("Plan v2", "m2")], [said("Executed.", "m3")]);
        const answers = [{ approve: false, feedback: "use fastify" }, { approve: true }];
        const events = await run(runner, { ...PLAN, ...spec({ attachments: [`${WORKSPACE_ROOT}/a/shot.png`] }) }, { plan: () => answers.shift()! });

        expect(ofKind(events, "plan").map((event) => event.text)).toEqual(["Plan v1", "Plan v2"]);
        // An approved plan moves the conversation out of planning, as the Claude loop's approval does.
        expect(events.slice(-5)).toMatchObject([{ kind: "resolved" }, { kind: "mode", mode: "bypassPermissions" }, { kind: "delta", text: "Executed." }, { kind: "text_end" }, DONE]);
        expect(calls.map((call) => [call.sessionId, call.options.sandboxMode, call.images])).toEqual([
            [undefined, "read-only", ["/work/a/shot.png"]],
            // The resumed thread keeps the images it was sent.
            ["thr-3", "read-only", undefined],
            ["thr-3", "danger-full-access", undefined],
        ]);
        expect(calls[0]?.prompt).toContain("add a /ping route");
        expect(calls[1]?.prompt).toContain("use fastify");
    });

    test("that fails after holding a message emits the error and NO plan frame", async () => {
        const failed = [thread("thr-7"), said("Partial plan."), { type: "turn.failed", error: { message: "Payment Required" } }] satisfies CodexEvent[];
        expect(await play(failed, PLAN)).toEqual([{ kind: "session", sessionId: "thr-7" }, { kind: "error", message: "Payment Required" }, DONE]);
    });

    test("holds its prose back while its reasoning still streams", async () => {
        const planning: CodexEvent[] = [
            { type: "item.delta", item_id: "r1", channel: "reasoning", text: "Thinking." },
            { type: "item.delta", item_id: "m1", channel: "message", text: "Plan: add" },
            said("Plan: add the route."),
        ];
        const events = await run(fakeCodexRunner(planning, []).runner, PLAN, { plan: () => ({ approve: false }) });
        expect(events.slice(0, 2)).toMatchObject([{ kind: "thinking", text: "Thinking." }, { kind: "plan", text: "Plan: add the route." }]);
        expect(ofKind(events, "delta")).toEqual([]);
    });

    // With a model to name, the planning turn runs in Codex's own plan mode: no preamble, and the plan card shows the plan
    // it proposed rather than whatever message came last.
    test("plans in Codex's own plan mode and executes back in its default mode", async () => {
        const { runner, calls } = fakeCodexRunner(
            [said("I read the router first."), { type: "item.completed", item: { id: "p1", type: "plan", text: "1. Add the route.\n2. Test it." } }, said("Say the word.", "m2")],
            [said("Done.", "m3")],
        );
        const events = await run(runner, { ...PLAN, ...spec({ model: "gpt-5.5" }) }, APPROVE);
        expect(ofKind(events, "delta").map((event) => event.text)).toEqual(["I read the router first.", "Say the word.", "Done."]);
        expect(ofKind(events, "plan")).toMatchObject([{ text: "1. Add the route.\n2. Test it." }]);
        expect(calls[0]?.prompt).toBe("add a /ping route");
        expect(calls.map((call) => [call.options.sandboxMode, call.options.collaborationMode])).toEqual([["read-only", "plan"], ["danger-full-access", "default"]]);
    });

    test("hands a message typed while the plan is read to the execution phase", async () => {
        const steering = new SteeringQueue();
        const { runner, steered } = fakeCodexRunner([said("Plan: add the route.")], [said("Done.", "m2")]);
        await run(runner, { ...PLAN, ...spec({ steering }) }, {
            plan: () => {
                // That phase's channel already closed, so it belongs to the next one.
                steering.push("use fastify");
                return { approve: true };
            },
        });
        expect(steered).toEqual([[], ["use fastify"]]);
    });
});

const PROCESS_EXIT = "Codex app-server exited (1): connection closed";
// Codex's fallback-metadata warning; lands before turn.started for any uncompiled model.
const ADVISORY = "Model metadata for `gpt-5.6-sol` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.";
// Codex's post-compaction heads-up through 0.163, worded as codex-rs/core/src/compact.rs emitted it. Older installed
// engines still send it on top of the context_compaction item; 0.164 removed it (openai/codex#55355).
const COMPACTED_HEADS_UP =
    "Heads up: Long threads and multiple compactions can cause the model to be less accurate. " +
    "Start a new thread when possible to keep threads small and targeted.";
// Codex's resume warning, worded as codex-rs/core/src/session/mod.rs formats it when the thread's last recorded model
// isn't the one now picked. It fires on every resume after a model switch, including the automatic one this sandbox
// makes when a provider 503s; the chat already prints its own "Switched to ..." notice.
const RESUMED_ELSEWHERE =
    "This session was recorded with model `gpt-5.6-sol` but is resuming with `gpt-6-astra`. " +
    "Consider switching back to `gpt-5.6-sol` as it may affect Codex performance.";
const COMPACTION: CodexEvent = { type: "item.completed", item: { id: "compact-1", type: "context_compaction" } };

// What Codex says that is no failure. Marked as one it would redden a turn that worked, have plan emulation drop the plan
// the turn produced, or stand in for the real failure that follows.
test.each<[string, readonly CodexEvent[], readonly AgentEvent[]]>([
    // Coded, so the client renders a muted notice instead of the red error line.
    ["an advisory on the error channel", [{ type: "error", message: ADVISORY }], [{ kind: "error", code: "codex-advisory", message: ADVISORY }]],
    ["an unrecognized warning", [{ type: "warning", message: "Something the CLI wanted to mention." }], [{ kind: "error", code: "codex-advisory", message: "Something the CLI wanted to mention." }]],
    ["the resume model-mismatch warning", [{ type: "warning", message: RESUMED_ELSEWHERE }], []],
    // Codex reports one compaction on two channels; a second frame would print the chat's notice twice.
    ["a compaction and its heads-up", [COMPACTION, { type: "warning", message: COMPACTED_HEADS_UP }], [{ kind: "compact", trigger: "auto" }]],
    ["the heads-up on the error channel", [{ type: "error", message: COMPACTED_HEADS_UP }], []],
    [
        "a stream retry, its sentence carrying the counters",
        [{ type: "error", message: "Reconnecting... 1/5 (stream disconnected before completion: stream closed before response.completed)", willRetry: true }],
        [{ kind: "provider_retry", attempt: 1, maxAttempts: 5 }],
    ],
    [
        // As codex-cli 0.162 words it when the network is down: no counters, so the old sentence match failed the turn.
        "retries only marked willRetry",
        [
            { type: "error", message: "Reconnecting... waiting for network", willRetry: true, info: { kind: "responseStreamDisconnected", httpStatus: 503 } },
            { type: "error", message: "Reconnecting... waiting for network", willRetry: true },
        ],
        [{ kind: "provider_retry", attempt: 1, status: 503 }, { kind: "provider_retry", attempt: 2 }],
    ],
])("%s fails nothing: the answer lands, a plan is still proposed, and a later failure is still told", async (_what, noise, frames) => {
    expect(await play([...noise, said("ok")])).toEqual([...frames, { kind: "delta", text: "ok" }, { kind: "text_end" }, DONE]);

    const planning = await run(fakeCodexRunner([...noise, said("Plan.")], [said("Done.", "m2")]).runner, PLAN, APPROVE);
    expect(planning.slice(0, frames.length + 1)).toEqual([...frames, { kind: "plan", requestId: expect.any(String) as string, text: "Plan." }]);
    expect(planning.slice(-3)).toEqual([{ kind: "delta", text: "Done." }, { kind: "text_end" }, DONE]);

    const dying: CodexRunner = async function* () {
        yield* noise;
        throw new Error(PROCESS_EXIT);
    };
    expect(await run(dying)).toEqual([...frames, { kind: "error", message: PROCESS_EXIT }, DONE]);
});

// Every hosted model is outside OpenAI's catalog, so the notice would come every turn; the route already said the window.
test("a hosted route's turn drops the fallback-metadata advisory its model always earns", async () => {
    const credential: CodexCredential = { kind: "codex-endpoint", baseUrl: "http://127.0.0.1:8788", authToken: "local", hosted: { id: "intentic-kimi", path: "/v1" } };
    expect(await play([{ type: "error", message: ADVISORY }], { credential })).toEqual([DONE]);
});

const failed = (message: string, info?: CodexFailureInfo): CodexEvent => ({ type: "turn.failed", error: { message, ...(info === undefined ? {} : { info }) } });
const OVERFLOW_CODEX = "Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying.";
const OVERFLOW_API = "Your input exceeds the context window of this model. Please adjust your input and try again.";
const FLAGGED = "This content was flagged for possible cybersecurity risk.";
// A 400 naming a parameter never sent; coded a provider outage, not model-invalid (which would drop a pinned model that
// wasn't at fault), so the turn comes back.
const UNSENT_PARAMETER_400 =
    '{"error":{"type":"invalid_request_error","code":"invalid_parameter","message":"prompt_cache_retention is not supported on this model","param":"prompt_cache_retention"}}';
const OUT_OF_CREDITS = "Your workspace is out of credits.";

test.each<[string, readonly CodexEvent[], object]>([
    ["a spent allowance, waited out to its reset", [failed("usage limit reached")], { code: "rate_limit", message: "usage limit reached" }],
    // Past the window, so the daemon re-runs the turn in a fresh thread instead of resuming this into the same wall.
    ["a full window in Codex's words", [failed(OVERFLOW_CODEX)], { code: "context-overflow", message: OVERFLOW_CODEX }],
    ["a full window in the API's words", [{ type: "error", message: OVERFLOW_API }], { code: "context-overflow", message: OVERFLOW_API }],
    // app-server publishes a failure on its error notification AND in turn/completed.
    ["one failure told on both channels", [{ type: "error", message: OUT_OF_CREDITS }, failed(OUT_OF_CREDITS)], { message: OUT_OF_CREDITS }],
    ["a safety flag, held for a person rather than retried", [{ type: "error", message: FLAGGED }, failed(FLAGGED)], { code: "safeguard-flagged", message: FLAGGED }],
    ["a parameter the turn never sent", [failed(UNSENT_PARAMETER_400)], { code: "provider-outage", message: expect.stringContaining("prompt_cache_retention") as string }],
    // Codex's type decides the code before any sentence is read, so an outage is counted as one whatever this release says.
    ["a typed connection failure", [failed("No.", { kind: "httpConnectionFailed", httpStatus: 502 })], { code: "provider-outage", message: "No." }],
    ["a typed stream drop", [failed("No.", { kind: "responseStreamDisconnected" })], { code: "provider-outage", message: "No." }],
    ["a typed failure on the error channel", [{ type: "error", message: "No.", willRetry: false, info: { kind: "serverOverloaded" } }], { code: "provider-outage", message: "No." }],
    ["a typed usage limit", [failed("No.", { kind: "usageLimitExceeded" })], { code: "rate_limit", message: "No." }],
    ["a typed full window", [failed("No.", { kind: "contextWindowExceeded" })], { code: "context-overflow", message: "No." }],
    // A 4xx behind a broken connection is the provider refusing, which a re-run would only repeat.
    ["a typed refusal, left to the sentence rules", [failed("No.", { kind: "httpConnectionFailed", httpStatus: 401 })], { message: "No." }],
    ["a typed bad request, left to them too", [failed("No.", { kind: "badRequest" })], { message: "No." }],
    /* 2026-11-19: Codex types a plan run out apart from a provider slowing requests down (CodexErrorInfo, 0.169.0), and
       both were `rate_limit`, filed against the account. A 429 or `rateLimitExceeded` is a throttle, waited out on the
       provider's backoff with nothing filed, unless its words show an allowance spent (limit-cause.ts). */
    ["a typed rate limit", [failed(THROTTLE_WORDS.codex, { kind: "rateLimitExceeded" })], { code: "provider-outage", throttle: true }],
    ["a 429", [failed(THROTTLE_WORDS.codex, { kind: "responseStreamConnectionFailed", httpStatus: 429 })], { code: "provider-outage", throttle: true }],
    ["a 429 whose words show an allowance spent", [failed(SPENT_WORDS.codex, { kind: "responseStreamConnectionFailed", httpStatus: 429 })], { code: "rate_limit" }],
])("a failure is told once, by what it is: %s", async (_what, events, { code, ...told }: { readonly code?: string }) => {
    const frames = await play(events);
    expect(frames).toMatchObject([{ kind: "error", ...told }, DONE]);
    expect<unknown>(ofKind(frames, "error").map((event) => event.code)).toEqual([code]);
});

test("a failed or interrupted turn still reports what it spent, before its failure", async () => {
    expect(await play([{ type: "turn.failed", error: { message: "Codex turn was interrupted" }, usage: USAGE }])).toEqual([
        SPENT,
        { kind: "error", message: "Codex turn was interrupted" },
        DONE,
    ]);
});

test("a streamed error survives the app-server process-exit throw", async () => {
    const runner: CodexRunner = async function* () {
        yield failed(OUT_OF_CREDITS);
        throw new Error(PROCESS_EXIT);
    };
    expect(await run(runner)).toEqual([{ kind: "error", message: OUT_OF_CREDITS }, DONE]);
});

/* Codex says nothing of why a hosted endpoint turned it away: a 429 is "exceeded retry limit", and Z.ai's refusal served as
   a 200 is a stream that closed. The endpoint is asked, and its own words are the failure where no wait lifts them. */
describe("a hosted endpoint's refusal Codex kept to itself", () => {
    const DROPPED = "stream disconnected before completion: stream closed before response.completed";
    const RETRIED = "exceeded retry limit, last status: 429 Too Many Requests";
    const WEEKLY = "Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-27 10:00:00";

    test.each<[string, object, number, string, object]>([
        ["is said in the vendor's words when an allowance is spent", { error: { code: "1310", message: WEEKLY } }, 429, RETRIED, { code: "rate_limit", message: WEEKLY }],
        ["is said as a refused key", { code: 1000, msg: "身份验证失败。", success: false }, 200, DROPPED, { code: "key-refused" }],
        ["leaves the failure as told where the endpoint answers", { id: "resp_1", output: [] }, 200, DROPPED, { message: DROPPED }],
        ["leaves it where the endpoint only throttles", { error: { code: "1302", message: "Rate limit reached for requests" } }, 429, DROPPED, { message: DROPPED }],
    ])("%s", async (_what, body, status, message, told) => {
        const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json(body, { status }) });
        try {
            const events = await play([{ type: "error", message }], {
                ...spec({ model: "glm-5.4" }),
                credential: { kind: "codex-endpoint", baseUrl: `http://127.0.0.1:${String(server.port)}`, authToken: "key", hosted: { id: "intentic-zai", path: "/v1" }, allowance: { vendor: "Z.ai" } },
            });
            expect(ofKind(events, "error")).toMatchObject([told]);
        } finally {
            await server.stop(true);
        }
    });
});

describe("a turn the translator never got to the model", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    // Verbatim from the daemon log, minus the wrapping: the translator's answer when its Go transport never reached the
    // model, which wears the same words as a plan that excludes it.
    const DNS_STALL =
        "unexpected status 503 Service Unavailable: auth_unavailable: no auth available (providers=codex, model=gpt-6-astra; " +
        'last upstream error: Post "https://chatgpt.com/backend-api/codex/responses": utls: dial upstream: dial tcp: ' +
        "lookup chatgpt.com on 127.0.0.11:53: read udp 127.0.0.1:36274->127.0.0.11:53: i/o timeout), url: http://127.0.0.1:8789/v1/responses";
    const stalled: readonly CodexEvent[] = [{ type: "error", message: DNS_STALL }, failed(DNS_STALL)];

    test("is re-run, not surfaced", async () => {
        const { runner, calls } = fakeCodexRunner([thread("thr-a"), ...stalled], [thread("thr-b"), said("Added the route.")]);
        const events = run(runner);
        await advanceTimersByTimeAsync(3_000);
        expect(await events).toEqual([
            { kind: "session", sessionId: "thr-a" },
            { kind: "provider_retry", attempt: 1, maxAttempts: 3, nextAttemptAt: expect.any(Number) as number },
            { kind: "session", sessionId: "thr-b" },
            { kind: "delta", text: "Added the route." },
            { kind: "text_end" },
            DONE,
        ]);
        expect(calls).toHaveLength(2);
    });

    test("is surfaced once it outlasts the retries", async () => {
        const { runner, calls } = fakeCodexRunner(stalled);
        const events = run(runner);
        await advanceTimersByTimeAsync(11_000);
        expect(ofKind(await events, "error")).toEqual([{ kind: "error", message: DNS_STALL }]);
        // Three attempts: the two waits are the cap, and the third failure is the turn's answer.
        expect(calls).toHaveLength(3);
    });

    test("is surfaced at once after it did work, since a re-run would repeat it", async () => {
        const { runner, calls } = fakeCodexRunner([
            { type: "item.completed", item: { id: "c1", type: "command_execution", command: "pnpm test", aggregated_output: "1 passed", exit_code: 0, status: "completed" } },
            ...stalled,
        ]);
        expect((await run(runner)).at(-2)).toEqual({ kind: "error", message: DNS_STALL });
        expect(calls).toHaveLength(1);
    });

    test("ends there when it is stopped before its retry's backoff begins, without waiting the backoff out", async () => {
        const controller = new AbortController();
        const { runner: failing, calls } = fakeCodexRunner(stalled);
        // Stopped while the attempt that earns the retry runs, so the signal is already aborted when the wait would start.
        const runner: CodexRunner = async function* (turn) {
            controller.abort();
            yield* failing(turn);
        };
        // The clock never moves: a wait the stop had already ended must not hold the turn open.
        expect(ofKind(await run(runner, { signal: controller.signal }), "provider_retry")).toHaveLength(1);
        expect(calls).toHaveLength(1);
    });
});

describe("a question of Codex's", () => {
    // Codex's request carries up to three questions; they share one card.
    const asked = [
        { id: "q1", header: "Auth", question: "Which sign-in?", options: [{ label: "Google", description: "SSO" }], secret: false },
        { id: "q2", header: "Store", question: "Where do sessions live?", options: [], secret: false },
        { id: "q3", header: "Key", question: "Paste the key", options: [], secret: true },
    ];
    const ask = async (questions: typeof asked, question?: Replies["question"]) => {
        const answered: Record<string, readonly string[]>[] = [];
        const events = await play(
            [{ type: "user_input.requested", questions, respond: (answers) => answered.push(answers) }],
            {},
            question === undefined ? {} : { question },
        );
        return { cards: ofKind(events, "question"), answered };
    };

    test("rides one card with the others, each answer going back under its own id; a secret says it is one", async () => {
        const given = { "Which sign-in?": ["Google"], "Where do sessions live?": ["Redis"], "Paste the key": ["{{secret:KEY}}"] };
        const { cards: raised, answered } = await ask(asked, { answers: given });
        expect(raised.map((card) => card.questions)).toEqual([
            [
                // Codex publishes no multi-select flag, so every card it raises is single-pick.
                { question: "Which sign-in?", header: "Auth", multiSelect: false, options: [{ label: "Google", description: "SSO" }] },
                { question: "Where do sessions live?", header: "Store", multiSelect: false, options: [] },
                { question: "Paste the key", header: "Key", multiSelect: false, options: [], secret: true },
            ],
        ]);
        expect(answered).toEqual([{ q1: ["Google"], q2: ["Redis"], q3: ["{{secret:KEY}}"] }]);
    });

    test("that is dismissed tells Codex so rather than leaving it holding the request", async () => {
        const { answered } = await ask(asked.slice(0, 1), { cancelled: true });
        expect(answered).toEqual([{ q1: ["The user dismissed the questions without answering and stopped the turn."] }]);
    });
});

// The owner's safety policy on Codex, over item/commandExecution/requestApproval. The judge is a stub throughout.
describe("approvals", () => {
    const judging =
        (decision: "allow" | "ask" | "refuse"): TurnHooks["judge"] =>
        async () => ({ decision, sentence: "It does the thing." });
    type Answer = readonly [allow: boolean, remember: boolean | undefined];
    const approving = (command: string, times: number, answers: Answer[]): CodexRunner =>
        async function* () {
            for (let asked = 0; asked < times; asked += 1) {
                yield { type: "command_approval.requested", command, respond: (allow, remember) => answers.push([allow, remember]) };
            }
        };

    test.each<[string, string, "ask" | "refuse", Replies, boolean, number]>([
        ["a refused command is declined, not the turn", "git push --force origin main", "refuse", {}, false, 0],
        ["an unclassified command is approved without a judge", "pnpm test", "refuse", {}, true, 0],
        ["a held class raises a permission card and approves the command when the user allows it", "rm -rf build", "ask", { permission: "once" }, true, 1],
        ["a declined card refuses the command", "rm -rf build", "ask", { permission: "deny" }, false, 1],
    ])("%s", async (_what, command, verdict, replies, allowed, cardsRaised) => {
        const answers: Answer[] = [];
        // Unattended or not: the card is raised and waited for rather than refused.
        const events = await run(approving(command, 1, answers), { policy: { unattended: true }, hooks: { cards, judge: judging(verdict) } }, replies);
        expect(answers.map(([allow]) => allow)).toEqual([allowed]);
        expect(events.at(-1)).toEqual(DONE);
        const raised = ofKind(events, "permission");
        expect(raised).toHaveLength(cardsRaised);
        for (const card of raised) {
            // A program, marked where the classifier fired, the same shape as the Claude path's card.
            expect(card).toMatchObject({ title: "It does the thing.", program: { text: "rm -rf build", language: "bash", spans: [{ start: 0, end: 12 }] } });
        }
    });

    const manual: Partial<CodexRequest> = { policy: { permissionMode: "default" }, hooks: { cards, judge: judging("allow") } };

    test.each<[string, Partial<CodexRequest>, NonNullable<Replies["permission"]>, number, Answer[]]>([
        ["default mode puts each command the gate lets through to a person", manual, "once", 2, [[true, false], [true, false]]],
        ["an always is remembered for the run and for Codex's thread", manual, "always", 1, [[true, true], [true, true]]],
        ["a no declines the command", manual, "deny", 2, [[false, false], [false, false]]],
        ["every other mode asks nobody", { ...manual, policy: { permissionMode: "bypassPermissions" } }, "deny", 0, [[true, undefined], [true, undefined]]],
    ])("%s", async (_what, over, permission, cardsRaised, expected) => {
        const answers: Answer[] = [];
        const events = await run(approving("pnpm build", 2, answers), over, { permission });
        expect(ofKind(events, "permission")).toHaveLength(cardsRaised);
        expect(answers).toEqual(expected);
    });

    test("a patch is put to the person by the files it touches", async () => {
        const answers: Answer[] = [];
        const events = await play(
            [
                { type: "item.started", item: { id: "f1", type: "file_change", changes: [{ path: "src/app.ts", kind: "update" }], status: "in_progress" } },
                { type: "file_change_approval.requested", item_id: "f1", respond: (allow, remember) => answers.push([allow, remember]) },
            ],
            manual,
            { permission: "once" },
        );
        expect(ofKind(events, "permission")).toMatchObject([{ toolName: "Edit", title: "Apply this patch to src/app.ts?", path: "src/app.ts" }]);
        expect(answers).toEqual([[true, false]]);
    });

    test("a planning phase declines a patch and keeps only the network half of a widening", async () => {
        const patches: boolean[] = [];
        const grants: string[] = [];
        const widening: CodexEvent = { type: "permissions_approval.requested", writes: true, respond: (grant) => grants.push(grant) };
        const { runner } = fakeCodexRunner(
            [{ type: "file_change_approval.requested", item_id: "f1", respond: (allow) => patches.push(allow) }, widening, said("Plan: build it.")],
            [widening],
        );
        await run(runner, PLAN, APPROVE);
        expect(patches).toEqual([false]);
        // The approved execution runs as everything-allowed and takes the whole ask.
        expect(grants).toEqual(["network", "all"]);
    });

    // The turn's per-thread hooks on the door's gate (codex-hooks.ts): a request that mounted the gate carries the relay
    // its servers wait on and a `gate` mount among its remote servers.
    describe("by hooks on the door's gate", () => {
        const GATE_MOUNT = { name: "gate", url: "http://127.0.0.1:8787/mcp/gate", token: "t", timeoutMs: 86_400_000 };
        const gated = (relay: TurnRelay, over: Partial<CodexRequest> = {}): Partial<CodexRequest> => ({ tools: { remote: [GATE_MOUNT] }, hooks: { cards, relay }, ...over });

        test("a phase writes the hooks onto its thread, waits for the gate to connect, and drops the trust notice", async () => {
            const relay = createTurnRelay();
            let turn: CodexTurn | undefined;
            let key: string | undefined;
            let pushed: readonly AgentEvent[] | undefined;
            const runner: CodexRunner = async function* (asked) {
                turn = asked;
                // The key the gate holds the hooks to while the run is attached.
                key = relay.gateHooks()?.key;
                relay.push({ kind: "terminal", session: "agent-x" });
                pushed = asked.frames?.take();
                yield { type: "warning", message: "`--dangerously-bypass-hook-trust` is enabled. Enabled hooks may run without review for this invocation." };
            };
            expect(await run(runner, gated(relay))).toEqual([DONE]);

            const config = turn?.config ?? {};
            expect(key).toEqual(expect.any(String));
            expect(JSON.stringify(config["hooks.PreToolUse"])).toContain(`"key":"${key ?? ""}"`);
            expect(config["bypass_hook_trust"]).toBe(true);
            for (const [hook, tool] of [["PreToolUse", "pre_tool_use"], ["PostToolUse", "post_tool_use"], ["Stop", "stop"]] as const) {
                expect(JSON.stringify(config[`hooks.${hook}`])).toContain(`"server":"gate","tool":"${tool}"`);
            }
            expect(config["mcp_servers.gate"]).toEqual({ url: GATE_MOUNT.url, http_headers: { Authorization: "Bearer t" }, tool_timeout_sec: 86_400 });
            expect(turn?.requiredMcp).toEqual(["gate"]);
            // What the door's tools push reaches the running phase.
            expect(pushed).toEqual([{ kind: "terminal", session: "agent-x" }]);
            // Detached with the run: the gate refuses whatever comes after.
            expect(relay.gateHooks()).toBeUndefined();
        });

        test.each<[string, CodexEvent]>([
            ["a call that starts with no answer from the gate", { type: "item.started", item: { id: "c9", type: "command_execution", command: "cat .env", aggregated_output: "", status: "in_progress" } }],
            ["a PreToolUse hook that failed", { type: "hook.failed", event: "preToolUse", id: "c9", message: "MCP server 'gate' is not connected" }],
        ])("%s stops the turn", async (_what, stray) => {
            let aborted = false;
            const runner: CodexRunner = async function* (turn) {
                yield stray;
                aborted = turn.signal.aborted;
                yield failed("Codex turn was interrupted");
            };
            const events = await run(runner, gated(createTurnRelay()));
            expect(aborted).toBe(true);
            expect(ofKind(events, "error").map((event) => event.message)).toEqual([UNGATED_CALL]);
        });

        test("an approval for a call the gate allowed is not asked again; one the gate never answered is refused", async () => {
            const relay = createTurnRelay();
            const decisions: [string, boolean][] = [];
            const asking = (id: string, command: string, subagent?: true): CodexEvent => ({
                type: "command_approval.requested",
                command,
                item_id: id,
                ...(subagent === undefined ? {} : { subagent }),
                respond: (allow: boolean) => decisions.push([id, allow]),
            });
            const runner: CodexRunner = async function* () {
                await relay.gateHooks()?.settle?.({ tool: "Bash", input: { command: "rm -rf build" }, id: "c1" }, { decision: "allow" }, false);
                yield { type: "item.started", item: { id: "c1", type: "command_execution", command: "rm -rf build", aggregated_output: "", status: "in_progress" } };
                yield asking("c1", "rm -rf build");
                yield asking("c2", "rm -rf dist");
                // A subagent's thread has no gate connected: its ask is judged as it always was.
                yield asking("s1", "pnpm test", true);
            };
            // A judge that refuses everything: the gate's earlier answer is what lets c1 through.
            await run(runner, gated(relay, { hooks: { cards, relay, judge: judging("refuse") } }));
            expect(decisions).toEqual([["c1", true], ["c2", false], ["s1", true]]);
        });

        test("a turn held to a tool list does not run where no gate was mounted to hold it", async () => {
            const { runner, calls } = fakeCodexRunner([]);
            expect(await run(runner, { policy: { allowedTools: ["Read"] } })).toEqual([{ kind: "error", message: UNGATED_LIST, own: true }, DONE]);
            expect(calls).toHaveLength(0);
        });

        test("a tool list turns off what no hook sees and cuts each server to its listed tools", async () => {
            const { config = {}, instructions } = await turnFor(
                gated(createTurnRelay(), {
                    policy: { allowedTools: ["Bash(git log:*)", "mcp__browser__browser_snapshot"] },
                    tools: { remote: [GATE_MOUNT, { name: "browser", url: "http://127.0.0.1:8787/mcp/browser" }] },
                }),
            );
            expect(config["web_search"]).toBe("disabled");
            expect(config["features.multi_agent"]).toBe(false);
            expect(config["tools.experimental_request_user_input.enabled"]).toBe(false);
            expect(config["features.shell_tool"]).toBeUndefined();
            expect(config["mcp_servers.browser.enabled_tools"]).toEqual(["browser_snapshot"]);
            expect(config["mcp_servers.gate.enabled_tools"]).toBeUndefined();
            expect(config["features.image_generation"]).toBe(false);
            expect(instructions).toEqual({});
        });

        // A role that may make pictures (the daemon's `images` server) keeps Codex's own image generation, and its note.
        test("a tool list naming the daemon's picture tool keeps Codex's image generation and says where pictures go", async () => {
            const { config = {}, instructions } = await turnFor(
                gated(createTurnRelay(), {
                    policy: { allowedTools: ["Read", "mcp__images__make_image"] },
                    tools: { remote: [GATE_MOUNT, { name: "images", url: "http://127.0.0.1:8787/mcp/images" }] },
                }),
            );
            expect(config).not.toHaveProperty(["features.image_generation"]);
            expect(config["mcp_servers.images.enabled_tools"]).toEqual(["make_image"]);
            expect(instructions).toEqual({ developer: IMAGEGEN_NOTE });
        });
    });
});

/* Codex honours the translator's Retry-After, which for a spent allowance is the rest of its window: on 2026-10-13 three
   subagents sat as working for what would have been 3h48m ("retrying sampling request (1/5 in 13734s)"), each holding
   its seat and its parent's wait, after Codex had already said "Reconnecting... 1/5" and gone quiet. */
describe("a rate limit Codex waits out inside the turn", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const LIMITED: CodexEvent = {
        type: "error",
        message: "Reconnecting... 1/5 (exceeded retry limit, last status: 429 Too Many Requests)",
        willRetry: true,
        info: { kind: "responseStreamDisconnected", httpStatus: 429 },
    };
    // Codex as it behaves: the retry notice, then nothing until the phase is stopped, then its ending.
    const sleepingRunner = (killed = false) => {
        let stopped = false;
        const runner: CodexRunner = async function* (turn) {
            yield LIMITED;
            // A stop sent before Codex next reads its signal (a hand-over decided at once) is still a stop.
            await new Promise<void>((resolve) => {
                if (turn.signal.aborted) {
                    resolve();
                    return;
                }
                turn.signal.addEventListener("abort", () => resolve(), { once: true });
            });
            stopped = true;
            if (killed) {
                throw new Error("Codex app-server exited (SIGTERM)");
            }
            yield failed("Codex turn was interrupted");
        };
        return { runner, stopped: () => stopped };
    };

    // Patience alone shows nothing spent (2026-11-19: it used to end the turn as a spent allowance, and a two-minute
    // throttle held the account spent until a reading answered it): the throttle it was, waited out on the backoff.
    it.each([["interrupted", false], ["killed", true]])("hands the wait to the daemon once patience runs out, as a throttle, from an app-server %s", async (_how, killed) => {
        const { runner, stopped } = sleepingRunner(killed);
        const events = run(runner);
        await advanceTimersByTimeAsync(RATE_LIMIT_PATIENCE_MS - 1_000);
        expect(stopped()).toBe(false);
        await advanceTimersByTimeAsync(1_000);
        expect(await events).toEqual([
            { kind: "provider_retry", attempt: 1, maxAttempts: 5, status: 429 },
            // Coded, so the outage's breaker holds it; the ending it caused is not said as a second failure.
            { kind: "error", code: "provider-outage", throttle: true, message: LIMIT_WAIT_THROTTLED, own: true },
            DONE,
        ]);
    });

    // (2026-10-20) The translator benched the account until the Retry-After it was quoted, four hours off: the turn is
    // handed over as soon as that is read, not after two minutes shown as working.
    it("hands the wait over at once when the allowance's reopening is past patience", async () => {
        const { runner, stopped } = sleepingRunner();
        const events = run(runner, {
            credential: {
                kind: "codex-endpoint",
                baseUrl: "http://127.0.0.1:8317",
                authToken: "local",
                allowance: { vendor: "openai", capacity: async () => ({ kind: "spent", accounts: 1, reopensAt: Math.floor(Date.now() / 1000) + 4 * 3600 }) },
            },
        });
        // A second of the clock, against the two minutes patience would have waited.
        await advanceTimersByTimeAsync(1_000);
        expect(stopped()).toBe(true);
        expect(ofKind(await events, "error")).toEqual([{ kind: "error", code: "rate_limit", message: LIMIT_WAIT_HANDED_OVER, own: true }]);
    });

    it("lets a limit lifted within patience ride, counts afresh after an answer, and never counts another kind of retry", async () => {
        const runner: CodexRunner = async function* () {
            yield LIMITED;
            await sleep(RATE_LIMIT_PATIENCE_MS / 2);
            yield said("back");
            // A second limit later in the turn is given its own full patience, not what the first one left.
            yield LIMITED;
            await sleep(RATE_LIMIT_PATIENCE_MS - 1_000);
            yield said("again", "m2");
            yield { type: "error", message: "Reconnecting... waiting for network", willRetry: true, info: { kind: "responseStreamDisconnected", httpStatus: 503 } };
            await sleep(RATE_LIMIT_PATIENCE_MS * 2);
            yield said("done", "m3");
        };
        const events = run(runner);
        for (const wait of [0.5 * RATE_LIMIT_PATIENCE_MS, RATE_LIMIT_PATIENCE_MS - 1_000, 2 * RATE_LIMIT_PATIENCE_MS]) {
            await advanceTimersByTimeAsync(wait);
        }
        const seen = await events;
        expect(ofKind(seen, "error")).toEqual([]);
        expect(ofKind(seen, "delta").map((event) => event.text)).toEqual(["back", "again", "done"]);
    });
});
