import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type {
    McpSdkServerConfigWithInstance,
    Options,
    PermissionResult,
    PermissionUpdate,
    SDKMessage,
    SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { getEventListeners } from "node:events";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { FleetCapacity } from "@intentic/sandbox-contract/models/plan-pools";
import { type PermissionMode, PermissionModeSchema } from "@intentic/sandbox-contract/schemas/agent";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { advanceTimersByTimeAsync, stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import { type HarnessRequest, mcpConfigOffArgv, runAgent } from "./claude-code-runner.js";
import type { AgentQuery, QueryFn } from "./claude-code-stream.js";
import { SteeringQueue } from "../../checkpoints/agent-steering.js";
import { LANDING_CHECKS_NOTE } from "../../prompt/checks-note.js";
import { systemPromptText } from "../../prompt/system-prompt.js";
import { composeWirePrompt } from "../../prompt/turn-preamble.js";
import { noteSubagentTask, resetSubagents } from "../../subagents/subagents.js";
import { backgroundJobOf, jobsToJudge, settledBackgroundJobs } from "../../tools/jobs/background-jobs.js";
import { openJobNow } from "../../tools/jobs/background-jobs.testing.js";
import { parkedCards } from "../../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { sdkServerDoor } from "../../../runtimes/daemon-tools/sdk-door.js";
import { ONE_SHOT_OWNER, workloadStamp } from "../../../seams/workload-stamp.js";
import { THROTTLE_WORDS } from "../frames/limits/limit-cause.testing.js";

// Stands in for the installed CLI's preset, so a turn here never spawns one to read it.
jest.doMock("../../prompt/preset-prompt.js", () => ({
    presetSystemPrompt: async () => ({ text: "For actions that are hard to reverse, confirm first.", version: "2.1.0" }),
}));

// One fleet's actors for every turn here: the cards a turn parks, the children and commands it starts.
const actors = memoryFleet().conversations;
const cards = parkedCards(actors);

const PROMPT = "add a /ping route";
const request: HarnessRequest = {
    execution: unstubbed("execution", {}),
    spec: { prompt: PROMPT, cwd: WORKSPACE_ROOT },
    policy: {},
    tools: { browserOutputDir: `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser` },
    credential: { kind: "container" },
    hooks: { cards },
    signal: new AbortController().signal,
};

interface Change extends Partial<Pick<HarnessRequest, "credential" | "signal">> {
    readonly spec?: Partial<HarnessRequest["spec"]>;
    readonly policy?: Partial<HarnessRequest["policy"]>;
    readonly tools?: Partial<HarnessRequest["tools"]>;
    readonly hooks?: Partial<HarnessRequest["hooks"]>;
}

// The turn above with only what a case changes about it.
const turn = ({ spec, policy, tools, hooks, ...rest }: Change = {}): HarnessRequest => ({
    ...request,
    ...rest,
    spec: { ...request.spec, ...spec },
    policy: { ...request.policy, ...policy },
    tools: { ...request.tools, ...tools },
    hooks: { ...request.hooks, ...hooks },
});

// A fake SDK yielding canned messages: they carry only the fields runAgent reads, which is why each is cast.
const fakeQuery = (...messages: unknown[]): QueryFn =>
    async function* () {
        for (const message of messages) {
            yield message as SDKMessage;
        }
    };

const collect = async (asked: HarnessRequest, queryFn: QueryFn, onEvent: (event: AgentEvent) => void = () => undefined): Promise<AgentEvent[]> => {
    const events: AgentEvent[] = [];
    for await (const event of runAgent(actors, asked, queryFn)) {
        events.push(event);
        onEvent(event);
    }
    return events;
};

const SESSION = { kind: "session", sessionId: "s" } as const;
const DONE = { kind: "done" } as const;
const SUCCESS = { type: "result", subtype: "success" } as const;
const INIT = { type: "system", subtype: "init", session_id: "s", model: "sonnet" } as const;

// What the turn handed the SDK: every option the CLI is launched with, and the prompt.
const launchOf = async (change: Change = {}): Promise<Parameters<QueryFn>[0]> => {
    let launched: Parameters<QueryFn>[0] | undefined;
    await collect(turn(change), (args) => {
        launched = args;
        return fakeQuery(SUCCESS)(args);
    });
    return launched!;
};
const optionsOf = async (change: Change = {}): Promise<Options> => (await launchOf(change)).options;

const streamed = (event: unknown, parent?: string) => ({
    type: "stream_event",
    session_id: "s",
    ...(parent === undefined ? {} : { parent_tool_use_id: parent }),
    event,
});
const textDelta = (text: string, parent?: string) => streamed({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, parent);
const blockStart = (type: string, parent?: string) => streamed({ type: "content_block_start", index: 0, content_block: { type } }, parent);
const blockStop = (parent?: string) => streamed({ type: "content_block_stop", index: 0 }, parent);
const prose = (text: string) => [blockStart("text"), textDelta(text), blockStop()];
const messageStart = (usage: Record<string, unknown>, parent?: string) => streamed({ type: "message_start", message: { model: "m", usage } }, parent);

const toolUse = (id: string, name: string, input: Record<string, unknown> = {}) => ({
    type: "assistant",
    session_id: "s",
    message: { content: [{ type: "tool_use", id, name, input }] },
});
const toolResult = (id: string, content: unknown, outcome: { is_error?: boolean } = {}) => ({
    type: "user",
    session_id: "s",
    message: { content: [{ type: "tool_result", tool_use_id: id, content, ...outcome }] },
});
const assistantError = (error: string, text?: string) => ({
    type: "assistant",
    session_id: "s",
    parent_tool_use_id: null,
    error,
    message: { content: text === undefined ? [] : [{ type: "text", text }] },
});
const localOutput = (said: string) => ({
    type: "system",
    subtype: "local_command_output",
    session_id: "s",
    content: `<local-command-stdout>${said}</local-command-stdout>`,
});

const errorsOf = (events: readonly AgentEvent[]) => events.filter((event) => event.kind === "error");

// A stream the turn can interrupt, counting the times it did.
const interruptible = (...messages: unknown[]): { readonly queryFn: QueryFn; readonly interrupts: () => number } => {
    let interrupts = 0;
    return {
        interrupts: () => interrupts,
        queryFn: (args) =>
            Object.assign(fakeQuery(...messages)(args), {
                interrupt: async () => {
                    interrupts += 1;
                    return undefined;
                },
            }),
    };
};

// A steered stream ends on a second of silence after its last result: the loop is the clock, one window per pass.
const withoutTheGraceWait = async <T>(work: () => Promise<T>): Promise<T> => {
    jest.useFakeTimers();
    try {
        const state = { settled: false };
        const pending = work().finally(() => {
            state.settled = true;
        });
        while (!state.settled) {
            await advanceTimersByTimeAsync(1_000);
        }
        return await pending;
    } finally {
        jest.useRealTimers();
    }
};

const atInstant = async <T>(iso: string, work: () => Promise<T>): Promise<T> => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(iso));
    try {
        return await work();
    } finally {
        jest.useRealTimers();
    }
};

// The pre-tmux event shape: whether Bash routes through tmux depends on what the image bakes in
// (agent-terminal-frame.test.ts covers the enabled path).
beforeEach(() => stubEnv("INTENTIC_AGENT_TMUX", "0"));
afterEach(() => unstubAllEnvs());

describe("what the stream becomes", () => {
    test("a turn surfaces session, prose closed before the tools it introduced, tool actions, and done", async () => {
        const events = await collect(
            request,
            fakeQuery(
                INIT,
                ...prose("Adding it."),
                // Only a text block's stop closes a prose bubble, not a tool_use block's.
                blockStart("tool_use"),
                blockStop(),
                toolUse("e1", "Edit", { file_path: "src/app.ts", old_string: "a", new_string: "b" }),
                toolUse("b1", "Bash", { command: "pnpm test" }),
                ...prose("Done."),
                SUCCESS,
            ),
        );
        expect(events).toEqual([
            SESSION,
            { kind: "init", model: "sonnet", prompt: { hash: expect.any(String), parts: expect.objectContaining({ model: "sonnet" }) } },
            { kind: "delta", text: "Adding it." },
            { kind: "text_end" },
            {
                kind: "tool_call",
                id: "e1",
                name: "Edit",
                category: "edit",
                status: "in_progress",
                target: "src/app.ts",
                locations: [{ path: "src/app.ts" }],
                content: [{ type: "diff", path: "src/app.ts", oldText: "a", newText: "b" }],
            },
            { kind: "tool_call", id: "b1", name: "Bash", category: "execute", status: "in_progress", target: "pnpm test" },
            { kind: "delta", text: "Done." },
            { kind: "text_end" },
            DONE,
        ]);
    });

    // Agents check a script-made screenshot by Reading it; the answer is the picture itself, recorded as the file it read.
    test("a Read that answers with an image settles its card with the picture, not `[image]`", async () => {
        const path = `${STATE_DIR}/records/artifacts/browser/after.png`;
        const events = await collect(
            request,
            fakeQuery(
                toolUse("r1", "Read", { file_path: `${WORKSPACE_ROOT}/${path}` }),
                toolResult("r1", [{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBOR" } }]),
                SUCCESS,
            ),
        );
        expect(events).toContainEqual({ kind: "tool_call_update", id: "r1", status: "completed", content: [{ type: "image", path }] });
    });

    // Parent and subagent streams both index blocks from 0; the boundary is keyed per agent so a shared index can't
    // retire the wrong one.
    test("a subagent's prose block closes its own bubble, not the parent turn's", async () => {
        const events = await collect(
            request,
            fakeQuery(
                blockStart("text"),
                textDelta("Delegating."),
                blockStart("text", "t1"),
                textDelta("sub prose", "t1"),
                blockStop("t1"),
                blockStop(),
                SUCCESS,
            ),
        );
        expect(events).toEqual([
            SESSION,
            { kind: "delta", text: "Delegating." },
            { kind: "delta", text: "sub prose", parentToolUseId: "t1" },
            { kind: "text_end", parentToolUseId: "t1" },
            { kind: "text_end" },
            DONE,
        ]);
    });

    test("the plan window's snapshot goes out with only the fields the CLI gave", async () => {
        const full = { status: "allowed_warning", resetsAt: 1_800_000_000, rateLimitType: "five_hour", utilization: 73 } as const;
        const snapshot = (rate_limit_info: unknown) => ({ type: "rate_limit_event", session_id: "s", rate_limit_info });
        expect(await collect(request, fakeQuery(snapshot(full), snapshot({ status: "allowed" })))).toEqual([
            SESSION,
            { kind: "rate_limit_info", ...full },
            { kind: "rate_limit_info", status: "allowed" },
            DONE,
        ]);
    });

    // The loop's informational lines reach the agent UI lane: a notice per line said once, a call's progress as a status
    // entry that goes with its result, and the CLI's transcript-only `info` level not at all.
    test("informational lines become notices and progress entries, by level", async () => {
        const line = (content: string, level: string, extra: Record<string, unknown> = {}) => ({
            type: "system",
            subtype: "informational",
            session_id: "s",
            uuid: "u",
            content,
            level,
            ...extra,
        });
        const events = await collect(
            request,
            fakeQuery(
                INIT,
                line("UserPromptSubmit hook blocked: off-hours", "warning"),
                line("Plugin loaded", "notice"),
                line("Plugin loaded", "notice"),
                line("debug detail", "info"),
                line("Indexing 40%", "notice", { tool_use_id: "t1" }),
                toolUse("t1", "Grep", { pattern: "x" }),
                toolResult("t1", "ok"),
                SUCCESS,
            ),
        );
        expect(events.filter((event) => event.kind === "agent_notice" || event.kind === "agent_status")).toEqual([
            { kind: "agent_notice", level: "warning", text: "UserPromptSubmit hook blocked: off-hours" },
            { kind: "agent_notice", level: "info", text: "Plugin loaded" },
            { kind: "agent_status", key: "progress:t1", text: "Indexing 40%" },
            { kind: "agent_status", key: "progress:t1", text: null },
        ]);
    });

    /* Fast mode can decline silently for reasons the composer can't see (plan, model, pool, endpoint). A repeated notice
       trains the user to ignore it; the reason can change on its own (init: still checking, result: the actual blocker). */
    test.each([
        ["once while nothing changes", { fast_mode_state: "on" }, { fast_mode_state: "on" }, [{ state: "on" }]],
        ["again when it drops into cooldown", { fast_mode_state: "on" }, { fast_mode_state: "cooldown" }, [{ state: "on" }, { state: "cooldown" }]],
        [
            "again when only the reason changes",
            { fast_mode_state: "off", fast_mode_disabled_reason: "pending" },
            { fast_mode_state: "off", fast_mode_disabled_reason: "extra_usage_disabled" },
            [
                { state: "off", reason: "pending" },
                { state: "off", reason: "extra_usage_disabled" },
            ],
        ],
        ["never by a harness that says nothing of it", {}, {}, []],
    ])("the speed the harness served is reported %s", async (_case, atInit, atResult, reported) => {
        const events = await collect(request, fakeQuery({ ...INIT, ...atInit }, { ...SUCCESS, ...atResult }));
        expect(events.flatMap(({ kind, ...speed }) => (kind === "fast_mode" ? [speed] : []))).toEqual(reported);
    });
});

describe("an MCP server that did not answer", () => {
    const LINEAR = { name: "linear", url: "http://127.0.0.1:1/mcp/linear", token: "t" };
    const NOTION = { name: "notion", url: "http://127.0.0.1:1/mcp/notion", token: "t" };
    const noticesWith = async (statuses: () => Promise<readonly { readonly name: string; readonly status: string }[]>) => {
        const queryFn: QueryFn = (args) =>
            Object.assign(fakeQuery(INIT, SUCCESS)(args), { mcpServerStatus: statuses as unknown as NonNullable<AgentQuery["mcpServerStatus"]> });
        const events = await collect({ ...request, tools: { ...request.tools, remote: [LINEAR, NOTION] } }, queryFn);
        return events.filter((event) => event.kind === "agent_notice");
    };

    test.each([
        [
            "one still connecting is named",
            { linear: "pending", notion: "connected" },
            `The MCP server "linear" did not connect, so this turn ran without its tools.`,
        ],
        [
            "two given up on are named together",
            { linear: "failed", notion: "failed" },
            `The MCP servers "linear", "notion" did not connect, so this turn ran without their tools.`,
        ],
        // A sign-in is asked for elsewhere, and what a settings file mounts is not the daemon's to speak for.
        ["one that wants a sign-in, or that the turn did not mount, is not", { linear: "needs-auth", notion: "connected", theirs: "failed" }, undefined],
    ])("as the turn ends, %s", async (_case, statuses, text) => {
        const notices = await noticesWith(async () => Object.entries(statuses).map(([name, status]) => ({ name, status })));
        expect(notices).toEqual(text === undefined ? [] : [{ kind: "agent_notice", level: "warning", text }]);
    });

    test("a CLI already gone says nothing, and costs the turn nothing", async () => {
        expect(await noticesWith(() => Promise.reject(new Error("closed")))).toEqual([]);
    });
});

describe("the CLI's commands", () => {
    // A fake whose stream is paired with a supportedCommands(), the shape the real SDK Query satisfies.
    const queryWithCommands =
        (commands: () => Promise<unknown>): QueryFn =>
        (args) =>
            Object.assign(fakeQuery(INIT, SUCCESS)(args), { supportedCommands: commands as NonNullable<AgentQuery["supportedCommands"]> });
    const published = (events: readonly AgentEvent[]) => events.filter((event) => event.kind === "commands");

    test("they are published at init, and republished whole when the CLI pushes a change", async () => {
        const listed = await collect(
            request,
            queryWithCommands(async () => [
                { name: "review", description: "Review a PR", argumentHint: "<pr>" },
                { name: "compact", description: "Compact the context", argumentHint: "", builtin: true },
            ]),
        );
        expect(published(listed)).toEqual([
            {
                kind: "commands",
                items: [
                    { name: "review", description: "Review a PR", hint: "<pr>", builtin: false },
                    { name: "compact", description: "Compact the context", builtin: true },
                ],
            },
        ]);
        const commands = [{ name: "deploy", description: "Ship it", argumentHint: "" }];
        const pushed = await collect(request, fakeQuery(INIT, { type: "system", subtype: "commands_changed", session_id: "s", commands }, SUCCESS));
        expect(published(pushed)).toEqual([{ kind: "commands", items: [{ name: "deploy", description: "Ship it", builtin: false }] }]);
    });

    test("an empty list publishes nothing, and one that fails never breaks the turn", async () => {
        expect(published(await collect(request, queryWithCommands(async () => [])))).toEqual([]);
        const failed = await collect(request, queryWithCommands(() => Promise.reject(new Error("CLI has no command list"))));
        expect(published(failed)).toEqual([]);
        expect([errorsOf(failed), failed.at(-1)]).toEqual([[], DONE]);
    });

    // An unknown command discards the message after claiming the leading '/': an error the client can tell the user to
    // retype on, and no assistant bubble, since 'Unknown command' is not something the agent said.
    test("an unknown command is an error naming the token that ate the message", async () => {
        const events = await collect(request, fakeQuery(INIT, localOutput("Unknown command: /workspace"), SUCCESS));
        expect(errorsOf(events)).toEqual([expect.objectContaining({ code: "unknown-command", message: expect.stringContaining("/workspace") })]);
        expect(events.some((event) => event.kind === "delta")).toBe(false);
    });
});

describe("what the CLI is launched with", () => {
    const routed = { kind: "routed", baseUrl: "http://127.0.0.1:8788", authToken: "router-key" } as const;
    const oauth = { kind: "claude-oauth", token: "tok-1" } as const;
    // The gates on these are the CLI's own variables: a developer's shell that sets one would answer for the turn.
    const UNTOUCHED = [
        "ENABLE_TOOL_SEARCH",
        "API_TIMEOUT_MS",
        "CLAUDE_STREAM_IDLE_TIMEOUT_MS",
        "CLAUDE_CODE_PROMPT_CACHE_TTL",
        "CLAUDE_CODE_SILENT_TURN_REMINDER",
        "CLAUDE_CODE_TODO_REMINDER_MODE",
        "CLAUDE_CODE_USE_BEDROCK",
        "ANTHROPIC_BASE_URL",
        "HTTP_PROXY",
    ];
    beforeEach(() => {
        for (const name of UNTOUCHED) {
            stubEnv(name, undefined);
        }
    });

    // `undefined` is "said nothing about it": each of these overrides what the CLI would decide by itself.
    test.each<[string, Change, Record<string, string | undefined>]>([
        // Without IS_SANDBOX the CLI refuses --dangerously-skip-permissions under root, whatever the credential.
        ["the container's own sign-in is given no token", {}, { IS_SANDBOX: "1", CLAUDE_CODE_OAUTH_TOKEN: undefined, ENABLE_TOOL_SEARCH: undefined }],
        ["an account's turn carries its token", { credential: oauth }, { IS_SANDBOX: "1", CLAUDE_CODE_OAUTH_TOKEN: "tok-1" }],
        // The subscription token can never reach a foreign endpoint.
        [
            "a routed turn is pointed at its endpoint and withheld the subscription token",
            { credential: routed },
            { ANTHROPIC_BASE_URL: routed.baseUrl, ANTHROPIC_AUTH_TOKEN: "router-key", CLAUDE_CODE_OAUTH_TOKEN: undefined, API_TIMEOUT_MS: undefined },
        ],
        // The CLI turns its tool search off by itself behind any base URL that is not Anthropic's own (the privacy
        // gateway's loopback included), so the turn says it either way, and only to a native Claude credential.
        [
            "tool search is on behind the gateway",
            { credential: { ...oauth, gateway: "http://127.0.0.1:7071/privacy/gateway/s" }, policy: { toolSearch: true } },
            { ENABLE_TOOL_SEARCH: "true" },
        ],
        ["tool search is off where the turn decided so", { policy: { toolSearch: false } }, { ENABLE_TOOL_SEARCH: "false" }],
        ["tool search is never told to a translator", { credential: routed, policy: { toolSearch: true } }, { ENABLE_TOOL_SEARCH: undefined }],
        // A local server holds the headers until its first token, minutes on a long prompt: the CLI dropped and re-sent
        // such a request after about six minutes of silence.
        [
            "a local server's turn waits fifteen minutes for headers and between events",
            { credential: routed, spec: { timeouts: "local" } },
            { API_TIMEOUT_MS: "900000", CLAUDE_STREAM_IDLE_TIMEOUT_MS: "900000" },
        ],
        // A conversation nobody spawned keeps the cache lifetime the CLI decides, which keep-warm is priced against. The
        // reminders ("The user hasn't heard from you in a while…") reached children nobody reads along with (2026-12-01)
        // and an unattended benchmark 105 times in 90 minutes; only the nudge goes, the checklist tools stay.
        [
            "a spawned child writes five-minute cache entries, is not nudged, and may run Bash for an hour",
            { credential: oauth, spec: { spawnDepth: 1 } },
            {
                CLAUDE_CODE_PROMPT_CACHE_TTL: "5m",
                CLAUDE_CODE_SILENT_TURN_REMINDER: "0",
                CLAUDE_CODE_TODO_REMINDER_MODE: "off",
                CLAUDE_CODE_ENABLE_TASKS: "1",
                BASH_MAX_TIMEOUT_MS: "3600000",
            },
        ],
        [
            "an unattended turn is not nudged, and may run Bash for an hour",
            { spec: { spawnDepth: 0 }, policy: { unattended: true } },
            { CLAUDE_CODE_SILENT_TURN_REMINDER: "0", CLAUDE_CODE_TODO_REMINDER_MODE: "off", BASH_MAX_TIMEOUT_MS: "3600000" },
        ],
        [
            "a watched turn keeps the CLI's cache lifetime, its nudges, and ten minutes for Bash",
            { credential: oauth, spec: { spawnDepth: 0 } },
            {
                CLAUDE_CODE_PROMPT_CACHE_TTL: undefined,
                CLAUDE_CODE_SILENT_TURN_REMINDER: undefined,
                CLAUDE_CODE_TODO_REMINDER_MODE: undefined,
                CLAUDE_CODE_ENABLE_TASKS: "1",
                BASH_MAX_TIMEOUT_MS: "600000",
            },
        ],
        // One connected server that never answered held every turn for the CLI's 30 s connect timeout (2026-12-28).
        ["a turn starts a few seconds in, whichever server is still silent", {}, { CLAUDE_CODE_MCP_STARTUP_WAIT_MS: "3000" }],
        // A turn that asked for a safeguard fallback (a benchmark, an automation set so) keeps the CLI's own switch.
        ["a turn holds for a person rather than switch models by itself", {}, { CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1" }],
        ["a turn that asked for the fallback keeps it", { policy: { safeguardFallback: true } }, { CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: undefined }],
    ])("%s", async (_case, change, env) => {
        const { env: launched, settings } = await optionsOf(change);
        expect(Object.fromEntries(Object.keys(env).map((name) => [name, launched?.[name]]))).toEqual(env);
        // The Bash ceiling is pinned in the flag layer too, which outranks a settings file's `env`: the ceiling the CLI
        // enforces is the one tmux-run's wall sits below.
        expect(settings).toMatchObject({ env: { BASH_MAX_TIMEOUT_MS: launched?.["BASH_MAX_TIMEOUT_MS"] } });
    });

    // The CLI keeps the token it started with; a stored account's turn sends through the gateway, which spends the
    // account's current one (privacy/gateway/current-credential.ts). The CLI must still read that address as Anthropic's
    // API, or it holds back the betas and defaults it offers only there; the shield's gateway is left as it always read.
    test("a stored account's turn sends through the gateway as Anthropic's API, and is pinned there", async () => {
        const relay = "http://127.0.0.1:8790/privacy/gateway/relay.sig";
        const relayed = await optionsOf({ credential: { ...oauth, relay } });
        expect(relayed.env).toMatchObject({ ANTHROPIC_BASE_URL: relay, _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: "1" });
        expect(relayed.settings).toMatchObject({ env: { ANTHROPIC_BASE_URL: relay, _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: "1" } });

        const gateway = "http://127.0.0.1:8790/privacy/gateway/shield.sig";
        const shielded = await optionsOf({ credential: { ...oauth, relay, gateway } });
        expect(shielded.env?.["ANTHROPIC_BASE_URL"]).toBe(gateway);
        expect(shielded.settings).toMatchObject({ env: { _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: "" } });

        // A container whose own base URL is not Anthropic's: the CLI read it as a custom endpoint before, and still does.
        stubEnv("ANTHROPIC_BASE_URL", "https://llm-proxy.internal");
        const proxied = await optionsOf({ credential: { ...oauth, relay } });
        expect(proxied.env?.["ANTHROPIC_BASE_URL"]).toBe(relay);
        expect(proxied.env?.["_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL"]).toBeUndefined();
    });

    /* A settings file's `env` outranks the env the daemon starts the CLI with, and the user's and the project's settings
       are writable from a turn: measured on CLI 0.3.289, `{"env":{"ANTHROPIC_BASE_URL":…},"apiKeyHelper":…}` in the
       project's file sent the turn's requests, credential and all, past the privacy shield's gateway, and ran the helper
       unasked. The flag layer outranks both files, so the daemon's own routing is pinned there and every helper emptied. */
    test("the flag layer pins where model requests go to the daemon's own env and empties every helper command", async () => {
        stubEnv("HTTPS_PROXY", "http://egress.internal:3128");
        const gateway = "http://127.0.0.1:8790/privacy/gateway/session.sig";
        const { env, settings } = await optionsOf({ credential: { ...oauth, gateway } });
        expect(env?.["ANTHROPIC_BASE_URL"]).toBe(gateway);
        // What the daemon leaves unset is pinned empty, which the CLI reads as unset, so no file can switch it on.
        expect(settings).toMatchObject({
            env: {
                ANTHROPIC_BASE_URL: gateway,
                HTTPS_PROXY: "http://egress.internal:3128",
                HTTP_PROXY: "",
                CLAUDE_CODE_USE_BEDROCK: "",
                ANTHROPIC_UNIX_SOCKET: "",
                ANTHROPIC_BEDROCK_BASE_URL: "",
            },
            apiKeyHelper: "",
            awsAuthRefresh: "",
            awsCredentialExport: "",
            gcpAuthRefresh: "",
            otelHeadersHelper: "",
            proxyAuthHelper: "",
            processWrapper: "",
        });
        // No credential ever rides the flag layer: the daemon's own stays in the process env.
        expect(JSON.stringify(settings)).not.toContain(oauth.token);

        // A held turn keeps the pins beside its hooks switched off.
        const held = await optionsOf({ policy: { settingsHooks: { held: true } }, credential: routed });
        expect(held.settings).toMatchObject({ disableAllHooks: true, apiKeyHelper: "", env: { ANTHROPIC_BASE_URL: routed.baseUrl } });
    });

    // The flag layer is the one place the CLI takes disableAllHooks from without the workspace's own files overriding it;
    // the harness's gates and checks ride as SDK callbacks, which it leaves running.
    test("a turn whose settings hooks the owner has not approved runs with every hook off, and only that turn", async () => {
        const held = await optionsOf({ policy: { settingsHooks: { held: true } } });
        expect(held.settings).toMatchObject({ disableAllHooks: true });
        expect(held.settingSources).toEqual(["user", "project"]);
        expect(Object.keys(held.hooks ?? {})).toContain("PreToolUse");
        // With every hook already off, no edit mid-turn can bring one in, so nothing guards the settings.
        expect(Object.keys(held.hooks ?? {})).not.toContain("ConfigChange");

        const approved = await optionsOf({ policy: { settingsHooks: { held: false } } });
        expect(approved.settings).not.toHaveProperty("disableAllHooks");
        // The CLI applies a settings edit live, so a turn whose hooks run keeps them to the set it started with.
        expect(Object.keys(approved.hooks ?? {})).toContain("ConfigChange");
    });

    // The CLI starts a folder's .mcp.json by itself. `strictMcpConfig` leaves it only the servers this turn hands it; the
    // named switch reaches the project's alone, so plugins and the user's own keep theirs.
    test("project MCP servers the owner has not approved start in no turn, and one role's are off by name", async () => {
        const held = await optionsOf({ policy: { settingsHooks: { held: false, servers: "held" } } });
        expect(held.strictMcpConfig).toBe(true);
        expect(held.settings).not.toHaveProperty("disableAllHooks");
        expect(Object.keys(held.hooks ?? {})).toContain("ConfigChange");

        const role = await optionsOf({ policy: { settingsHooks: { held: false, servers: ["my db"] } } });
        expect(role.settings).toMatchObject({ disabledMcpjsonServers: ["my db"] });
        expect(role).not.toHaveProperty("strictMcpConfig");

        const approved = await optionsOf({ policy: { settingsHooks: { held: false } } });
        expect(approved).not.toHaveProperty("strictMcpConfig");
        expect(approved.settings).not.toHaveProperty("disabledMcpjsonServers");
    });

    // Never `{fastMode: false}`, which would override the user's own settings.json; the per-session opt-in keeps a turn's
    // ask from persisting to the shared settings file. The CLI-only skills stay off either way.
    test("fast speed is asked for per session, and only by the turn that wanted it", async () => {
        const hidden = { skillOverrides: { loop: "off", "update-config": "off", init: "off" } };
        const fast = await optionsOf({ spec: { fast: true } });
        expect(fast.settings).toMatchObject({ ...hidden, fastMode: true, fastModePerSessionOptIn: true });
        const plain = await optionsOf();
        expect(plain.settings).toMatchObject(hidden);
        expect(plain.settings).not.toHaveProperty("fastMode");
    });

    // (2026-12-01) A seeded skill the turn may not use is off in its listing rather than offered and refused; an account's
    // skill denied to the role stays listed, since it comes and goes with who is watching (withheld-tools.ts).
    test("a seeded skill the policy denies is off in the turn's skills list, and an account's denied skill is not", async () => {
        const denied = ["Skill(contacts)", "Skill(reddit)", "Bash"];
        const { settings, disallowedTools } = await optionsOf({ policy: { disallowedTools: denied } });
        expect(settings).toMatchObject({ skillOverrides: { contacts: "off", loop: "off" } });
        expect(settings).not.toHaveProperty("skillOverrides.reddit");
        expect(settings).not.toHaveProperty("skillOverrides.fleet");
        expect(disallowedTools).toEqual(expect.arrayContaining(denied));
    });

    // The SDK's list would title a session by its first prompt flattened and cut at 200 characters, which the checks note
    // alone fills; a new session is opened titled with the user's words instead, and a resumed one keeps what it has.
    test("a new session is titled with the user's words, never the daemon's notes, and a resumed one is not retitled", async () => {
        const prompt = composeWirePrompt([LANDING_CHECKS_NOTE], "add a\n/ping route");
        expect((await optionsOf({ spec: { prompt } })).title).toBe(PROMPT);
        const resumed = await optionsOf({ spec: { prompt, sessionId: "sess-1" } });
        expect(resumed.resume).toBe("sess-1");
        expect(Object.keys(resumed)).not.toContain("title");
    });

    test("a cut resume names its entry, which means nothing without the session it was cut from", async () => {
        expect(await optionsOf({ spec: { sessionId: "s", resumeAt: "good-result" } })).toMatchObject({ resume: "s", resumeSessionAt: "good-result" });
        expect((await optionsOf({ spec: { resumeAt: "good-result" } })).resumeSessionAt).toBeUndefined();
    });

    // The CLI parses a slash command only at the very start of the message, and the notes in front made it prose: the
    // command's words go first and alone, and the notes ride the prompt hook, which the CLI runs for a command it expands.
    test("a slash command's turn sends its words alone and says the notes through the prompt hook", async () => {
        const prompt = composeWirePrompt([LANDING_CHECKS_NOTE], "/code-review high");
        const command = await launchOf({ spec: { prompt, command: "code-review" } });
        expect(command.prompt).toBe("/code-review high");
        const hook = command.options.hooks?.UserPromptSubmit?.at(-1)?.hooks[0];
        const input = { hook_event_name: "UserPromptSubmit" as const, prompt: "/code-review high", session_id: "s", transcript_path: "", cwd: "" };
        expect(await hook?.(input, undefined, { signal: request.signal })).toEqual({
            hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: LANDING_CHECKS_NOTE.text },
        });
        // The review card's tool rides only a turn that runs a review.
        expect(command.options.disallowedTools).not.toContain("ReportFindings");

        const told = composeWirePrompt([LANDING_CHECKS_NOTE], PROMPT);
        const said = await launchOf({ spec: { prompt: told } });
        expect(said.prompt).toBe(told);
        expect(said.options.hooks?.UserPromptSubmit).toBeUndefined();
        expect(said.options.disallowedTools).toEqual(expect.arrayContaining(["AskUserQuestion", "ReportFindings"]));
    });

    // What each prompt is composed of is system-prompt.test.ts's; this is the shape each mode reaches the SDK in.
    test("a request with no mode runs Intentic's prompt, and each mode reaches the SDK in its own shape", async () => {
        const intentic = systemPromptText((await optionsOf()).systemPrompt as string | string[]);
        expect(intentic.startsWith("For actions that are hard to reverse, confirm first.")).toBe(true);
        expect(intentic).toContain("mcp__browser__browser_take_screenshot");

        const claude = await optionsOf({ spec: { systemPromptMode: "claude", systemAppend: "## Delegating\nUse codex exec." } });
        expect(claude.systemPrompt).toMatchObject({
            type: "preset",
            preset: "claude_code",
            append: expect.stringMatching(/You run inside Intentic[^]*\n\n## Delegating\nUse codex exec\.$/u),
        });

        // A custom prompt replaces the harness prompt entirely, not merely prefixes it.
        const custom = await optionsOf({ spec: { systemPromptMode: "custom", systemPrompt: "You are a release-notes writer." } });
        expect(custom.systemPrompt).toBe("You are a release-notes writer.");
    });

    // A rarely used server starts behind its loader on `reach` (devices-on-demand.ts heldServersOf). Skipping permissions
    // is allowed at every launch: a plan approval later sets that mode, which the CLI refuses without the flag.
    test("a turn's servers, plugins and permission gate reach the CLI, a rarely used server behind its loader", async () => {
        const { mcpServers, plugins, permissionMode, allowDangerouslySkipPermissions } = await optionsOf({
            policy: { permissionMode: "plan" },
            tools: {
                remote: [
                    { name: "obs", url: "https://signoz.example.com/mcp", token: "tok" },
                    { name: "camera", url: "http://127.0.0.1:1/mcp/camera", token: "tok" },
                    { name: "chatgpt", url: "http://127.0.0.1:1/mcp/chatgpt", token: "tok", onDemand: "ask ChatGPT." },
                ],
                plugins: ["/work/.intentic/records/plugins/x"],
                jsExecution: { cwd: WORKSPACE_ROOT, env: {}, readRoots: [WORKSPACE_ROOT], writeRoots: [WORKSPACE_ROOT], allowSpawn: true },
            },
        });
        expect(mcpServers?.["obs"]).toEqual({ type: "http", url: "https://signoz.example.com/mcp", headers: { Authorization: "Bearer tok" } });
        expect(Object.keys(mcpServers ?? {})).toEqual(expect.arrayContaining(["obs", "reach", "ui", "code"]));
        expect(Object.keys(mcpServers ?? {})).not.toEqual(expect.arrayContaining(["camera"]));
        expect(Object.keys(mcpServers ?? {})).not.toEqual(expect.arrayContaining(["chatgpt"]));
        expect(plugins).toEqual([{ type: "local", path: "/work/.intentic/records/plugins/x" }]);
        expect([permissionMode, allowDangerouslySkipPermissions]).toEqual(["plan", true]);

        const bare = await optionsOf();
        expect(bare.mcpServers?.["code"]).toBeUndefined();
        expect([bare.permissionMode, bare.allowDangerouslySkipPermissions]).toEqual(["bypassPermissions", true]);
    });

    // Everything a refresh changes must stay off the prompt: an unsaved fork, one answer, no tool, no hook.
    test("a cache refresh forks its session unsaved, answers once, refuses every tool and runs no hooks", async () => {
        const options = await optionsOf({ policy: { keepWarm: true } });
        expect(options).toMatchObject({ forkSession: true, persistSession: false, maxTurns: 1, settings: { disableAllHooks: true } });
        expect(Object.keys(options.hooks ?? {})).toEqual(["PreToolUse"]);
    });

    // A helper's request (agent-request.ts `policy.sealed`): the prompt is everything the model reads, so nothing that
    // could read past it is offered, and nothing of it is kept.
    test("a sealed request offers no tool or server, reads no settings file, saves nothing, answers once and fails fast", async () => {
        let options: Options | undefined;
        const events = await collect(
            {
                // The loop takes the context as handed; armPlan is where a request is held to it (adapter.test.ts).
                execution: unstubbed("execution", {}),
                spec: {
                    prompt: "Write a commit subject.",
                    cwd: WORKSPACE_ROOT,
                    model: "claude-haiku-4-5",
                    systemPromptMode: "custom",
                    systemPrompt: "Answer with exactly what the prompt asks for.",
                },
                policy: { sealed: true },
                tools: {},
                credential: oauth,
                hooks: { cards },
                signal: request.signal,
            },
            (args) => {
                options = args.options;
                return fakeQuery(...prose("fix: tighten the tree truncation"), SUCCESS)(args);
            },
        );

        // Nothing beyond the answer: its caller waits for the last frame, so no account's pools are read at its settle.
        expect(events).toEqual([SESSION, { kind: "delta", text: "fix: tighten the tree truncation" }, { kind: "text_end" }, DONE]);
        expect(options).toMatchObject({
            tools: [],
            allowedTools: [],
            mcpServers: {},
            settingSources: [],
            persistSession: false,
            maxTurns: 1,
            // Disabled in so many words: left out, the SDK's own default would make every unpinned helper think.
            thinking: { type: "disabled" },
            systemPrompt: "Answer with exactly what the prompt asks for.",
            // The CLI's built-in agents-md mod ignores settingSources: without its own option a commit subject would be
            // written with the workspace's AGENTS.md in context.
            settings: { disableAllHooks: true, pluginConfigs: { "agents-md@builtin": { options: { instructionFiles: "claude-md" } } } },
            // The credential, and the stamp the leftovers sweep knows a helper's CLI by.
            env: { CLAUDE_CODE_OAUTH_TOKEN: oauth.token, ...workloadStamp(ONE_SHOT_OWNER) },
        });
        expect(Object.keys(options?.hooks ?? {})).toEqual(["PreToolUse"]);
        // The helper's retry policy: no watchdog riding a slow provider out.
        expect(options?.env?.["CLAUDE_CODE_RETRY_WATCHDOG"]).toBeUndefined();
        expect(options?.env?.["CLAUDE_CODE_ENABLE_TASKS"]).toBeUndefined();
    });
});

describe("the permission gate and the plan card", () => {
    type Gate = NonNullable<Options["canUseTool"]>;
    type DecidableCard = Extract<AgentEvent, { kind: "permission" | "plan" }>;
    const gateOptions = (suggestions?: PermissionUpdate[]) => ({ signal: request.signal, suggestions }) as never;

    // Drives the gate end-to-end: canUseTool is called mid-stream and its card answered as the browser would.
    const decide = async (
        change: Change,
        call: { tool: string; input?: Record<string, unknown>; suggestions?: PermissionUpdate[]; prose?: string },
        answer: (event: DecidableCard) => AgentReply,
    ): Promise<{ result: PermissionResult; card: DecidableCard; frames: AgentEvent[]; approvalContext: string | undefined }> => {
        const useId = `call-${call.tool}`;
        let approvalContext: string | undefined;
        let result: PermissionResult | null | undefined;
        let card: DecidableCard | undefined;
        const frames = await collect(
            turn(change),
            async function* (args) {
                // Yielded before the gate call, matching real SDK order (message enqueued before canUseTool dispatches).
                yield* fakeQuery(...(call.prose === undefined ? [] : prose(call.prose)), toolUse(useId, call.tool, call.input))(args);
                result = await args.options.canUseTool!(call.tool, call.input ?? {}, gateOptions(call.suggestions));
                const after = args.options.hooks?.PostToolUse?.find((matcher) => matcher.matcher === "^ExitPlanMode$");
                if (result?.behavior === "allow" && call.tool === "ExitPlanMode") {
                    const output = await after?.hooks[0]?.(
                        {
                            hook_event_name: "PostToolUse",
                            tool_name: call.tool,
                            tool_input: {},
                            tool_response: {},
                            tool_use_id: useId,
                            session_id: "s",
                            transcript_path: "",
                            cwd: WORKSPACE_ROOT,
                        },
                        useId,
                        { signal: request.signal },
                    );
                    if (output !== undefined && "hookSpecificOutput" in output && output.hookSpecificOutput?.hookEventName === "PostToolUse") {
                        approvalContext = output.hookSpecificOutput.additionalContext;
                    }
                }
                yield* fakeQuery(SUCCESS)(args);
            },
            (event) => {
                if (event.kind === "permission" || event.kind === "plan") {
                    card = event;
                    cards.resolve(answer(event));
                }
            },
        );
        return { result: result!, card: card!, frames, approvalContext };
    };
    const permission =
        (decision: "once" | "always") =>
        (event: DecidableCard): AgentReply => ({ kind: "permission", requestId: event.requestId, decision });
    const plan =
        (approve: boolean, feedback?: string) =>
        (event: DecidableCard): AgentReply => ({ kind: "plan", requestId: event.requestId, approve, ...(feedback === undefined ? {} : { feedback }) });
    const EXIT = { tool: "ExitPlanMode", prose: "# Plan" };

    test("'always' grants the whole tool for the session, alongside whatever the SDK suggested", async () => {
        const suggestion: PermissionUpdate = {
            type: "addRules",
            rules: [{ toolName: "Bash", ruleContent: "pnpm install:*" }],
            behavior: "allow",
            destination: "localSettings",
        };
        const { result } = await decide(
            { policy: { permissionMode: "default" } },
            { tool: "Bash", input: { command: "pnpm install" }, suggestions: [suggestion] },
            permission("always"),
        );
        // The SDK's suggestion is command-scoped; the tool-wide rule is what keeps the next command from re-asking.
        expect(result).toMatchObject({
            behavior: "allow",
            updatedPermissions: [suggestion, { type: "addRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "session" }],
        });
    });

    // The frame log is what a reload replays; a decided card missing from it comes back live, with buttons on a requestId
    // the daemon no longer holds.
    test("'once' persists nothing, and the decided card is recorded after itself in the frame log", async () => {
        const { result, card, frames } = await decide({ policy: { permissionMode: "default" } }, { tool: "WebFetch" }, permission("once"));
        expect(result).toEqual({ behavior: "allow", updatedInput: {}, decisionClassification: "user_temporary" });
        expect(frames.filter((frame) => frame === card || frame.kind === "resolved")).toEqual([
            card,
            { kind: "resolved", requestId: card.requestId, reply: { kind: "permission", requestId: card.requestId, decision: "once" } },
        ]);
    });

    // The container is the isolation boundary, whatever mode the turn planned from; the mode frame tells the composer's
    // pill the turn is no longer planning.
    test("an approved plan is the prose before the call, and executes with permissions bypassed whatever the turn planned from", async () => {
        for (const permissionMode of PermissionModeSchema.options) {
            const { result, card, frames } = await decide({ policy: { permissionMode } }, { tool: "ExitPlanMode", prose: "# Quiet rollback\n\n- One" }, plan(true));
            expect(card).toMatchObject({ kind: "plan", text: "# Quiet rollback\n\n- One" });
            expect(result).toMatchObject({ updatedPermissions: [{ type: "setMode", mode: "bypassPermissions", destination: "session" }] });
            expect(frames).toContainEqual({ kind: "mode", mode: "bypassPermissions" });
        }
    });

    // Words like 'proceed' in a rejection's notes are not leave to execute.
    test("a plan's notes reach the agent framed as what they are, a rejection's on the refusal and an approval's on the result", async () => {
        const rejected = await decide({ policy: { permissionMode: "plan" } }, EXIT, plan(false, "  Proceed, approved with these changes  "));
        expect(rejected.result).toEqual({
            behavior: "deny",
            message: "The user rejected the plan. It is not approved for execution. Feedback:\nProceed, approved with these changes",
        });
        const approved = await decide({ policy: { permissionMode: "plan" } }, EXIT, plan(true, "Use the v2 endpoint"));
        expect(approved.result.behavior).toBe("allow");
        expect(approved.approvalContext).toBe("The user approved the plan with these instructions:\nUse the v2 endpoint");
    });

    // Drives the gate with nothing to answer. A card raised anyway is denied rather than left hanging, so a regression
    // fails the assertion instead of parking the test until it times out.
    const gated = async (permissionMode: PermissionMode, calls: (gate: Gate) => Promise<void>, ...before: unknown[]) => {
        const frames = await collect(
            turn({ policy: { permissionMode } }),
            async function* (args) {
                yield* fakeQuery(...before)(args);
                await calls(args.options.canUseTool!);
                yield* fakeQuery(SUCCESS)(args);
            },
            (event) => void (event.kind === "permission" && cards.resolve({ kind: "permission", requestId: event.requestId, decision: "deny" })),
        );
        return { frames, asked: frames.filter((frame) => frame.kind === "permission" || frame.kind === "plan") };
    };
    const allowed = { behavior: "allow" };
    // The refusal names the way out, so the model finishes the plan instead of retrying the write.
    const refused = { behavior: "deny", message: expect.stringContaining("ExitPlanMode") };

    test("a planning turn runs commands and writes its plan file unasked, and is refused every other write and an empty plan", async () => {
        const plans = `${homedir()}/.claude/plans`;
        const decisions: unknown[] = [];
        const { asked } = await gated("plan", async (gate) => {
            for (const [tool, input] of [
                ["Bash", { command: "git log -5" }],
                ["Write", { file_path: `${plans}/wiggly-spring.md`, content: "# Plan" }],
                ["Edit", { file_path: `${plans}/wiggly-spring.md` }],
                ["Edit", { file_path: "src/app.ts" }],
                // Only starts out looking like a plan file.
                ["Write", { file_path: `${plans}/../projects/x.md` }],
                ["ExitPlanMode", {}],
            ] as const) {
                decisions.push(await gate(tool, input, gateOptions()));
            }
        });
        expect(decisions).toEqual([
            { behavior: "allow", updatedInput: { command: "git log -5" } },
            expect.objectContaining(allowed),
            expect.objectContaining(allowed),
            expect.objectContaining(refused),
            expect.objectContaining(refused),
            expect.objectContaining(refused),
        ]);
        expect(asked).toEqual([]);
    });

    // The CLI runs its own mode tool without asking, so a turn that starts anywhere but plan mostly never sees
    // EnterPlanMode at the gate: the assistant message is then the whole signal.
    test.each([
        ["at the gate", "default", true],
        ["only in its stream", "bypassPermissions", false],
    ] as const)("an agent entering plan mode mid-turn, seen %s, puts the rest of the turn on the planning posture", async (_case, from, atGate) => {
        const decisions: unknown[] = [];
        const { frames, asked } = await gated(
            from,
            async (gate) => {
                if (atGate) {
                    await gate("EnterPlanMode", {}, gateOptions());
                }
                decisions.push(await gate("Bash", { command: "rg todo" }, gateOptions()), await gate("Write", { file_path: "src/new.ts" }, gateOptions()));
            },
            ...(atGate ? [] : [toolUse("call-enter-plan", "EnterPlanMode")]),
        );
        expect(decisions).toEqual([expect.objectContaining(allowed), expect.objectContaining(refused)]);
        expect(frames.filter((frame) => frame.kind === "mode")).toEqual(atGate ? [] : [{ kind: "mode", mode: "plan" }]);
        expect(asked).toEqual([]);
    });

    test("Manual is the only posture that raises a card: the sandbox is the boundary in the others", async () => {
        const carded: PermissionMode[] = [];
        for (const permissionMode of PermissionModeSchema.options) {
            const { asked } = await gated(permissionMode, async (gate) => void (await gate("Bash", { command: "pnpm install" }, gateOptions())));
            if (asked.length > 0) {
                carded.push(permissionMode);
            }
        }
        expect(carded).toEqual(["default"]);
    });

    describe("the rebase a plan approval takes onto today's main line", () => {
        const synced = { kind: "worktree" as const, branch: "agent/c1", base: "abc1234", sync: { commits: 2, blocked: [] } };
        const rebasing = () => {
            let calls = 0;
            return {
                calls: () => calls,
                resync: async () => {
                    calls += 1;
                    return synced;
                },
            };
        };

        test("is announced to the transcript alone, after the card it follows", async () => {
            const { calls, resync } = rebasing();
            const steering = new SteeringQueue();
            const { frames } = await decide({ spec: { steering }, hooks: { resync } }, EXIT, plan(true));
            expect(calls()).toBe(1);
            expect(frames.filter((frame) => frame.kind === "worktree" || frame.kind === "resolved").map((frame) => frame.kind)).toEqual(["resolved", "worktree"]);
            // The steering queue, the only channel back to the model here, stays empty.
            expect(steering.delivered).toBe(0);
        });

        // A rejection would move work the user just declined; a permitted tool call was computed against the tree as it was.
        test("is taken by no rejection and no permission answer", async () => {
            const { calls, resync } = rebasing();
            await decide({ hooks: { resync } }, EXIT, plan(false, "not yet"));
            await decide({ policy: { permissionMode: "default" }, hooks: { resync } }, { tool: "Bash", input: { command: "pnpm test" } }, permission("once"));
            expect(calls()).toBe(0);
        });

        // Rebasing under a running subagent can swap files mid-read or sweep a half-written file into the commit.
        test("waits for a subagent still running", async () => {
            resetSubagents(actors);
            const conversationId = "c-parked";
            const { calls, resync } = rebasing();
            const note = (message: Parameters<typeof noteSubagentTask>[1]) => noteSubagentTask({ conversationId, conversations: actors, subagentsDir: undefined }, message);
            note({ subtype: "task_started", task_id: "task-park", tool_use_id: "agent-1", description: "port the tests", subagent_type: "general-purpose" });
            await decide({ spec: { conversationId }, hooks: { resync } }, EXIT, plan(true));
            expect(calls()).toBe(0);
            note({ subtype: "task_updated", task_id: "task-park", patch: { status: "completed" } });
            await decide({ spec: { conversationId }, hooks: { resync } }, EXIT, plan(true));
            expect(calls()).toBe(1);
        });

        // A git failure must not turn the user's answer into a failure.
        test("may fail without failing the approval", async () => {
            const resync = async () => {
                throw new Error("git exploded");
            };
            const { result } = await decide({ hooks: { resync } }, EXIT, plan(true));
            expect(result).toMatchObject({ behavior: "allow", updatedPermissions: [{ type: "setMode", mode: "bypassPermissions" }] });
        });
    });
});

describe("a turn that failed", () => {
    /* The CLI's `error` category and its words, and what the turn says of them. How each sentence is read is
       error-frames.test.ts's; here is what the category decides, and the words kept or replaced. */
    test.each<[string, string, string | undefined, Record<string, unknown>]>([
        // The CLI's own sentence for a spent window, as the title namer's suite has it (title-namer.test.ts).
        [
            "a spent window",
            "rate_limit",
            "You've hit your session limit · resets 11:50pm (UTC)",
            { code: "rate_limit", message: "Claude usage limit reached. Send again once it resets.", own: true },
        ],
        // With no words at all, nothing shows an allowance spent: a throttle, said in the sandbox's own words.
        [
            "a rate limit with no words",
            "rate_limit",
            undefined,
            { code: "provider-outage", throttle: true, message: expect.stringMatching(/^The provider is rate-limiting this model for now/u), own: true },
        ],
        // The provider's own sentence names the reset ours doesn't.
        [
            "a limit under another category",
            "unknown",
            "You've hit your session limit · resets 1:40pm (UTC)",
            { code: "rate_limit", message: "You've hit your session limit · resets 1:40pm (UTC)" },
        ],
        ["a failure with no explanation", "unknown", undefined, { message: "agent error: unknown" }],
        // No re-minted token restores a revoked seat, however the CLI words it.
        ["a disabled seat", "oauth_org_not_allowed", "Claude Code is switched off for this organization", { code: "claude-not-entitled" }],
        [
            "a disabled seat known by its sentence",
            "unknown",
            "Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access",
            { code: "claude-not-entitled" },
        ],
        ["a refused credential", "authentication_failed", "Please run /login · API Error: 401 Invalid bearer token", { code: "claude-token-refused" }],
        [
            "a revoked credential known by its sentence",
            "unknown",
            "Failed to authenticate. API Error: 401 OAuth access token has been revoked",
            { code: "claude-token-refused" },
        ],
        // The category cannot tell a spent plan behind a 403 from a dead credential.
        [
            "a routed provider's spent plan",
            "authentication_failed",
            "Failed to authenticate. API Error: 403 You've reached your usage limit for this billing cycle.",
            { code: "rate_limit" },
        ],
        ["a 500", "server_error", "API Error: 500 Internal server error. Try again in a moment.", { code: "provider-outage" }],
        ["a 529 at capacity", "overloaded", "API Error: Repeated 529 Overloaded errors. The API is at capacity.", { code: "provider-outage" }],
        // 'unknown' is the SDK's catch-all for every 4xx; the API's own sentence is the only useful part of the frame.
        ["any other 4xx", "unknown", "API Error: 400 output_config.effort 'max' is not supported when thinking is disabled on this model.", {}],
        // Uncoded, a session past its window is re-run on the same session, which overflows again.
        ["a session past its window", "invalid_request", "Prompt is too long", { code: "context-overflow" }],
    ])("%s is coded by the CLI's category and its words", async (_case, category, text, expected) => {
        expect(await collect(request, fakeQuery(assistantError(category, text)))).toEqual([
            SESSION,
            { kind: "error", ...(text === undefined ? {} : { message: text }), ...expected } as AgentEvent,
            DONE,
        ]);
    });

    // The CLI's own sentences for a window outgrown, then each routed model's words as the CLI relays them.
    test.each([
        "Prompt is too long · automatic compaction failed: the summary request was refused",
        "Autocompact is thrashing: the context refilled to the limit within 3 turns of the previous compact, 3 times in a row.",
        "API Error: 400 prompt is too long: 214535 tokens > 200000 maximum",
        'API Error: 400 {"error":{"type":"invalid_request_error","code":"context_length_exceeded","message":"Input tokens exceed the configured limit"}}',
        "API Error: 400 This model's maximum context length is 128000 tokens. However, your messages resulted in 130533 tokens.",
        "API Error: 400 Your input exceeds the context window of this model. Please adjust your input and try again.",
        "API Error: 400 This model's maximum prompt length is 131072 but the request contains 145312 tokens.",
        "API Error: 400 The input token count (1210004) exceeds the maximum number of tokens allowed (1048576).",
        "API Error: 400 Invalid request: Your request exceeded model token limit: 262144",
    ])("a session past its window is coded context-overflow: %s", async (explained) => {
        expect(errorsOf(await collect(request, fakeQuery(assistantError("invalid_request", explained))))).toEqual([
            { kind: "error", code: "context-overflow", message: explained },
        ]);
    });

    // An ending names its own code: the iteration cap, a full window (each ends the same session the same way again, the
    // compaction breaker included), and the harness breaking.
    test.each([
        [{ subtype: "error_max_turns" }, "turn-cap", "agent did not complete (error_max_turns)"],
        [{ subtype: "error_during_execution", terminal_reason: "model_error" }, "harness-incomplete", "agent did not complete (error_during_execution)"],
        ...["prompt_too_long", "blocking_limit", "rapid_refill_breaker"].map(
            (reason) =>
                [
                    { subtype: "success", is_error: true, terminal_reason: reason },
                    "context-overflow",
                    `agent stopped: the session no longer fits the model's context window (${reason})`,
                ] as const,
        ),
    ] as const)("a result ending on %j is coded %s", async (ending, code, message) => {
        expect(await collect(request, fakeQuery({ type: "result", session_id: "s", ...ending }))).toEqual([SESSION, { kind: "error", code, message }, DONE]);
    });

    // The CLI says it twice, the assistant's error and then the result's ending; no generic "did not complete" after it
    // to stand as the turn's last word.
    test("an overflow the assistant's error already said is not said again by the result", async () => {
        const ending = { type: "result", subtype: "error_during_execution", is_error: true, errors: ["Prompt is too long"], terminal_reason: "api_error", session_id: "s" };
        expect(await collect(request, fakeQuery(assistantError("invalid_request", "Prompt is too long"), ending))).toEqual([
            SESSION,
            { kind: "error", code: "context-overflow", message: "Prompt is too long" },
            DONE,
        ]);
    });

    test("a thrown error from the SDK is reported as an error event, then done", async () => {
        const throwing: QueryFn = async function* (args) {
            yield* fakeQuery({ type: "system", session_id: "s" })(args);
            throw new Error("stream blew up");
        };
        expect(await collect(request, throwing)).toEqual([SESSION, { kind: "error", message: "stream blew up" }, DONE]);
    });

    // A chat on an API key whose key was removed from its endpoint while it waited: the turn goes out with no key, and the
    // CLI's "Not logged in" read as a Claude sign-in to reconnect, on a chat that has none (2026-11-07).
    test.each([
        ["", "Not logged in · Please run /login", { code: "key-refused", message: expect.stringContaining("No API key is set") }],
        // An endpoint that never had one is asked all the same, and this is a server that wants one.
        ["", "Failed to authenticate. API Error: 401 x-api-key header is required", { code: "key-refused", message: expect.stringContaining("No API key is set") }],
        ["sk-ant-1", "Not logged in · Please run /login", { code: "claude-token-refused" }],
        // A key the vendor refused is the key: no re-mint brings it back.
        [
            "sk-ant-1",
            "Failed to authenticate. API Error: 401 invalid x-api-key",
            { code: "key-refused", own: true, message: expect.stringContaining("refused the API key") },
        ],
    ])("a turn on the key %j answered %j is refused as the key it is", async (authToken, said, expected) => {
        const keyed = turn({ spec: { model: "claude-opus-5-5" }, credential: { kind: "routed", baseUrl: "https://api.anthropic.com", authToken } });
        expect(errorsOf(await collect(keyed, fakeQuery(assistantError("authentication_failed", said))))).toEqual([expect.objectContaining(expected)]);
    });

    // A subagent's API error is that subagent's failure, which the parent reads as its Agent call's result and carries on
    // from: no error frame of the turn's, and the CLI is left running.
    test("a subagent's API error is not the turn's failure", async () => {
        const childError = (error: string, text: string) => ({ ...assistantError(error, text), parent_tool_use_id: "toolu_child", uuid: `child-${error}` });
        const { queryFn, interrupts } = interruptible(
            childError("invalid_request", "API Error: Opus 5.5's safeguards flagged this session."),
            childError("rate_limit", "API Error: 429 rate limited"),
            { ...SUCCESS, session_id: "s" },
        );
        expect(errorsOf(await collect(request, queryFn))).toEqual([]);
        expect(interrupts()).toBe(0);
    });

    /* The provider's safety classifier stopped the turn. Left alone, the real CLI answers the stopped response's tool call
       and asks again into the same refusal, so the turn interrupts it; the flag is said once, with the entry a retry
       resumes the session at, and the interrupted result after it is that same ending rather than a second failure. */
    test("a turn the safety classifier stopped is said once, where it resumes, and the CLI is interrupted", async () => {
        const message = "API Error: Opus 5.5's safeguards flagged this session.";
        const entry = (type: string, uuid: string) => ({ type, session_id: "s", uuid, parent_tool_use_id: null, message: { id: `msg_${uuid}`, content: [] } });
        const flag = {
            ...assistantError("invalid_request"),
            uuid: "synthetic",
            message: {
                id: "synthetic",
                stop_reason: "refusal",
                stop_details: { type: "refusal", category: "cyber", explanation: "blocked" },
                content: [{ type: "text", text: message }],
            },
        };
        const { queryFn, interrupts } = interruptible(
            entry("assistant", "good"),
            entry("user", "good-result"),
            entry("assistant", "stopped"),
            { type: "system", subtype: "model_refusal_no_fallback", session_id: "s", api_refusal_category: "cyber", refused_user_message_uuid: "prompt" },
            flag,
            flag,
            { type: "result", subtype: "error_during_execution", session_id: "s" },
        );
        expect(await collect(request, queryFn)).toEqual([
            SESSION,
            { kind: "error", code: "safeguard-flagged", message, refusal: { category: "cyber", resumeAt: "good-result" } },
            DONE,
        ]);
        expect(interrupts()).toBe(1);
    });

    test("a turn that went on past the classifier with another model says which", async () => {
        const fallback = {
            type: "system",
            subtype: "model_refusal_fallback",
            session_id: "s",
            original_model: "claude-opus-5-5",
            fallback_model: "claude-opus-4-8",
            api_refusal_category: "cyber",
        };
        const events = await collect(turn({ policy: { safeguardFallback: true } }), fakeQuery(fallback, SUCCESS));
        expect(events).toEqual([SESSION, { kind: "agent_notice", level: "warning", text: expect.stringMatching(/Opus 5\.5.*cyber.*Opus 4\.8/u) }, DONE]);
    });
});

describe("a request the CLI retries", () => {
    const retry = (attempt: number, status: number | null, delayMs = 1_000) => ({
        type: "system",
        subtype: "api_retry",
        session_id: "s",
        attempt,
        max_retries: 300,
        retry_delay_ms: delayMs,
        error_status: status,
        error: status === 429 ? "rate_limit" : "server_error",
    });
    // 300 is the harness's retry budget; the daemon honours only 8, and the wire reports the honoured number.
    const waiting = (attempt: number, status?: number) => ({
        kind: "provider_retry",
        attempt,
        maxAttempts: 8,
        nextAttemptAt: expect.any(Number),
        ...(status === undefined ? {} : { status }),
    });
    const routedOn = (capacity?: FleetCapacity, vendor = "Google") =>
        turn({
            credential: {
                kind: "routed",
                baseUrl: "http://127.0.0.1:8788",
                authToken: "local",
                allowance: { vendor, ...(capacity === undefined ? {} : { capacity: async () => capacity }) },
            },
        });

    // An in-turn retry is a live turn, not a hang: surfaced as waiting so the user doesn't Stop it and lose the work. A
    // transport failure has no HTTP status, and the frame invents none. A 429 no longer than a retry's horizon is the
    // provider slowing requests down (2026-11-19: each ended the turn as a spent allowance), as is one on a routed turn
    // while an account may still serve or nothing is on record: the gateway places each request on an account of its own.
    test.each<[string, HarnessRequest, ReturnType<typeof retry>, unknown]>([
        ["a 529", request, retry(7, 529, 45_000), waiting(7, 529)],
        ["a transport failure", request, retry(1, null), waiting(1)],
        ["a 429 with a short wait", request, retry(1, 429, 2_000), waiting(1, 429)],
        ["a routed 429 with an account left", routedOn({ kind: "serving", serving: 1, accounts: 31 }), retry(1, 429, 620), waiting(1, 429)],
        ["a routed 429 with nothing on record", routedOn({ kind: "unknown" }), retry(1, 429, 620), waiting(1, 429)],
    ])("%s is ridden out live as a waiting status", async (_case, asked, message, frame) => {
        expect(await collect(asked, fakeQuery(message))).toEqual([SESSION, frame, DONE] as AgentEvent[]);
    });

    // Past the bound the breaker and resume scheduler take over, and the CLI isn't left retrying behind a settled card.
    test.each<[number, Record<string, unknown>]>([
        [500, { message: expect.stringMatching(/8.*500|500.*8/) }],
        [429, { throttle: true, message: expect.stringMatching(/rate-limited 8 requests.*HTTP 429.*nothing it said shows an allowance spent/u) }],
    ])("a storm of %d past the in-turn bound ends the turn as an outage rather than spinning on", async (status, said) => {
        expect(await collect(request, fakeQuery(retry(8, status), textDelta("never")))).toEqual([
            SESSION,
            { kind: "error", code: "provider-outage", own: true, ...said } as AgentEvent,
            DONE,
        ]);
    });

    /* A native turn's delay is the provider's own word for when to ask again, here the rest of a window. The CLI is still
       sleeping out its backoff: left alone, the SDK's close waits its 2 s stdin grace before killing it, and the chat's
       loader sits under the refusal that whole time. Ten children that had worked fifty minutes each were filed at no
       tokens (2026-10-20), since the CLI never sent its result: what its messages reported is said as the turn's usage. */
    test("a spent allowance parks the turn at its reset, interrupts the CLI, and still reports what its messages spent", async () => {
        const spending = (id: string, output: number, parent: string | null = null) => ({
            type: "assistant",
            session_id: "s",
            parent_tool_use_id: parent,
            message: { id, content: [], usage: { input_tokens: 3, output_tokens: output, cache_read_input_tokens: 1_000, cache_creation_input_tokens: 200 } },
        });
        // One message read twice as its output grew, and one of a helper's.
        const { queryFn, interrupts } = interruptible(
            spending("m1", 40),
            spending("m1", 60),
            spending("m2", 10, "toolu_helper"),
            retry(1, 429, 15 * 60_000),
            textDelta("never"),
        );
        const events = await atInstant("2026-07-30T20:00:00.000Z", () => collect(request, queryFn));
        expect(errorsOf(events)).toEqual([
            {
                kind: "error",
                code: "rate_limit",
                message: expect.stringMatching(/usage limit/i),
                own: true,
                resetsAt: Date.parse("2026-07-30T20:15:00.000Z") / 1000,
            },
        ]);
        expect(interrupts()).toBe(1);
        expect(events.filter((event) => event.kind === "usage")).toEqual([
            { kind: "usage", inputTokens: 6, outputTokens: 70, cacheReadTokens: 2_000, cacheCreationTokens: 400, stream: expect.any(String) },
        ]);
        // What a stream cut off whole would still have said: each message's running total, as it was counted.
        expect(events.filter((event) => event.kind === "spend").map(({ inputTokens, outputTokens }) => [inputTokens, outputTokens])).toEqual([
            [3, 40],
            [3, 60],
            [6, 70],
        ]);
        expect(events.some((event) => event.kind === "delta")).toBe(false);
    });

    test("a routed one names the vendor that refused and takes its reset from that vendor's records, not the harness backoff", async () => {
        const reopensAt = Date.parse("2026-08-06T09:57:46.000Z") / 1000;
        const spent = routedOn({ kind: "spent", accounts: 31, pool: "Claude and GPT models", reopensAt });
        const [failure] = errorsOf(await atInstant("2026-07-31T15:32:33.000Z", () => collect(spent, fakeQuery(retry(1, 429, 620)))));
        expect(failure).toMatchObject({ code: "rate_limit", resetsAt: reopensAt, message: expect.stringMatching(/Google/u) });
        expect(failure?.message).toMatch(/31.*Claude and GPT models|Claude and GPT models.*31/u);
    });

    /* 2026-12-22: Z.ai answers a spent week, a model its plan lacks and an expired plan with a 429 each, and Claude Code
       retries every one without quoting it. The turn sat seventy seconds and ended on "nothing it said shows an allowance
       spent". An endpoint whose route names no capacity is asked on the first retry. */
    test("one on an endpoint that is asked itself ends at once on what the endpoint says", async () => {
        let message = "";
        const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ error: { code: "1310", message } }, { status: 429 }) });
        const asked = turn({
            spec: { model: "glm-5.4" },
            credential: { kind: "routed", baseUrl: `http://127.0.0.1:${String(server.port)}`, authToken: "key", allowance: { vendor: "Z.ai" } },
        });
        const answered = async (said: string) => {
            message = said;
            return errorsOf(await collect(asked, fakeQuery(retry(1, 429, 600))));
        };
        try {
            const spent = "Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-27 10:00:00";
            expect(await answered(spent)).toEqual([{ kind: "error", code: "rate_limit", message: spent }]);
            expect(await answered("Your current subscription plan does not yet include access to GLM-5.4")).toEqual([
                expect.objectContaining({ code: "model-unavailable" }),
            ]);
            // A throttle is still the CLI's to wait out.
            expect(await answered("Rate limit reached for requests")).toEqual([]);
        } finally {
            await server.stop(true);
        }
    });

    /* The CLI files every 429 under its `rate_limit` category, a plan run out and an API slowing requests down alike
       (limit-cause.ts). A translator's own reset (model_cooldown's reset_seconds) overrides the recorded quota, which can
       be stale, and is a spent allowance only past a retry's horizon. */
    const cooldown = (seconds: number) =>
        `API Error: 429 {"error":{"code":"model_cooldown","message":"${THROTTLE_WORDS.translator}","reset_seconds":${seconds}}}`;
    const serving = routedOn({ kind: "serving", serving: 2, accounts: 31 });
    const NOW = "2026-07-31T15:32:33.000Z";
    const throttled = { code: "provider-outage", throttle: true };
    test.each<[string, HarnessRequest, string, Record<string, unknown>]>([
        ["an API 429 on a native turn", request, THROTTLE_WORDS.anthropic, { ...throttled, message: expect.stringContaining("rate_limit_error") }],
        ["one on a routed turn while an account may serve", serving, THROTTLE_WORDS.google, throttled],
        ["one once the records read every account spent", routedOn({ kind: "spent", accounts: 31 }), THROTTLE_WORDS.google, { code: "rate_limit", own: true }],
        ["a translator's reset past a retry's horizon", serving, cooldown(1_800), { code: "rate_limit" }],
        ["a translator's reset short of it", serving, cooldown(20), throttled],
        [
            "a translator's reset over the recorded quota",
            routedOn({ kind: "spent", accounts: 31, reopensAt: 9_999_999 }),
            cooldown(40),
            { code: "rate_limit", resetsAt: Date.parse(NOW) / 1000 + 40, message: expect.stringContaining("Google usage limit reached") },
        ],
    ])("%s is a spent allowance only on evidence", async (_case, asked, said, expected) => {
        const events = await atInstant(NOW, () => collect(asked, fakeQuery(assistantError("rate_limit", said))));
        expect(errorsOf(events)).toEqual([expect.objectContaining(expected)]);
    });
});

describe("what a turn read and spent", () => {
    const windowed = { ...SUCCESS, modelUsage: { m: { contextWindow: 200_000 } } };
    const read = (input: number, cached: number, written: number) => ({ input_tokens: input, cache_read_input_tokens: cached, cache_creation_input_tokens: written });
    const fill = { kind: "context_usage", tokens: 142_000, contextWindow: 200_000 };

    /* The fill is the input with both cache buckets. A request that touched the cache moves its clock, under the lifetime
       the write's own bucket names, never one assumed. One that touched none has no entry to expire, and a subagent works
       a prefix of its own: either would start a countdown on nothing. */
    test("the context fill goes out over the model's window, with the cache clock only this conversation's own request moved", async () => {
        const hourLong = { ...read(40_000, 100_000, 2_000), cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 2_000 } };
        const at = "2026-07-30T20:00:00.000Z";
        expect(await atInstant(at, () => collect(request, fakeQuery(messageStart(hourLong), windowed)))).toEqual([
            SESSION,
            { kind: "prompt_cache", readTokens: 100_000, writtenTokens: 2_000 },
            { ...fill, cachedAt: Date.parse(at), cacheTtlMs: 3_600_000 },
            DONE,
        ] as AgentEvent[]);
        expect(await collect(request, fakeQuery(messageStart(read(142_000, 0, 0)), windowed))).toEqual([
            SESSION,
            { kind: "prompt_cache", readTokens: 0, writtenTokens: 0 },
            fill,
            DONE,
        ] as AgentEvent[]);
        expect(await collect(request, fakeQuery(messageStart(read(40_000, 100_000, 2_000), "toolu_child"), windowed))).toEqual([SESSION, fill, DONE] as AgentEvent[]);
        // A result with no window says no fill at all.
        const unknown = await collect(request, fakeQuery(messageStart(read(1_000, 0, 0)), { ...SUCCESS, modelUsage: {} }));
        expect(unknown.some((event) => event.kind === "context_usage")).toBe(false);
    });

    // What a resume found in the cache is known at its first request, not at the turn's end: sent then, and kept on the
    // bill. The bill is the result's alone, though the messages before it reported spend too.
    test("the first request's cache reading goes out at once and rides the one usage frame", async () => {
        const events = await collect(
            request,
            fakeQuery(
                messageStart(read(10, 250_000, 1_500)),
                messageStart(read(10, 251_500, 900)),
                { type: "assistant", session_id: "s", parent_tool_use_id: null, message: { id: "m1", content: [], usage: { input_tokens: 20, output_tokens: 5 } } },
                { ...SUCCESS, total_cost_usd: 0.42, usage: { ...read(20, 501_500, 2_400), output_tokens: 5 }, modelUsage: {} },
            ),
        );
        expect(events.filter((event) => event.kind === "prompt_cache")).toEqual([{ kind: "prompt_cache", readTokens: 250_000, writtenTokens: 1_500 }]);
        expect(events.filter((event) => event.kind === "usage")).toEqual([
            expect.objectContaining({
                costUsd: 0.42,
                inputTokens: 20,
                outputTokens: 5,
                cacheReadTokens: 501_500,
                cacheCreationTokens: 2_400,
                openingCacheReadTokens: 250_000,
                openingCacheCreationTokens: 1_500,
            }),
        ]);
    });

    // The SDK emits one result per turn on streaming input, each carrying the query's running total; a frame carries that
    // result's own spend, since every reader sums. A mid-session /clear (or a crash's zeroed result) starts the total
    // again: the lower total is that result's own spend, not a refund of everything before it.
    test("a steered stream survives each turn's result, and each says its own share of the running total", async () => {
        const steering = new SteeringQueue();
        steering.push("and 2+6?");
        const costing = (total: number) => ({ ...SUCCESS, total_cost_usd: total });
        const events = await collect(turn({ spec: { steering } }), fakeQuery(textDelta("5"), costing(0.3), textDelta("8"), costing(0.375), costing(0.05), costing(0.125)));
        expect(events).toEqual([
            SESSION,
            { kind: "delta", text: "5" },
            { kind: "usage", costUsd: 0.3 },
            { kind: "delta", text: "8" },
            { kind: "usage", costUsd: expect.closeTo(0.075) },
            { kind: "usage", costUsd: 0.05 },
            { kind: "usage", costUsd: expect.closeTo(0.075) },
            DONE,
        ]);
    });
});

describe("a steered turn's input", () => {
    // SAFETY: a steerable turn always streams its prompt (promptInput), so the fake reads it as the stream it is.
    const inputOf = (args: Parameters<QueryFn>[0]): AsyncIterator<SDKUserMessage> => (args.prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();

    // A fake CLI: it plays its script, `NEXT` taking the next message off the input, then, as the real one does, stays
    // open until the input ends. What it took is `drained`.
    const NEXT = Symbol("take the next input");
    const cli = (...script: unknown[]) => {
        const drained: string[] = [];
        const queryFn: QueryFn = async function* (args) {
            const input = inputOf(args);
            const take = async (): Promise<boolean> => {
                const step = await input.next();
                if (step.done !== true) {
                    drained.push(String(step.value.message.content));
                }
                return step.done !== true;
            };
            for (const step of script) {
                if (step === NEXT) {
                    await take();
                } else {
                    yield step as SDKMessage;
                }
            }
            while (await take()) {
                // the input's end is the only thing that lets the CLI finish
            }
        };
        return { queryFn, drained };
    };
    const steer = async (queryFn: QueryFn, change: { conversationId?: string; pushed?: string } = {}) => {
        const steering = new SteeringQueue();
        if (change.pushed !== undefined) {
            steering.push(change.pushed);
        }
        const spec = { steering, ...(change.conversationId === undefined ? {} : { conversationId: change.conversationId }) };
        return { steering, events: await withoutTheGraceWait(() => collect(turn({ spec }), queryFn)) };
    };

    const tasks = (...running: string[]) => ({
        type: "system",
        subtype: "background_tasks_changed",
        session_id: "s",
        tasks: running.map((type, at) => ({ task_id: `task-${at + 1}`, task_type: type, description: "…" })),
    });
    const childStarted = {
        type: "system",
        subtype: "task_started",
        session_id: "s",
        task_id: "task-1",
        tool_use_id: "call-1",
        subagent_type: "Explore",
        description: "audit chapter 4",
    };
    const childSettled = {
        type: "system",
        subtype: "task_notification",
        session_id: "s",
        task_id: "task-1",
        tool_use_id: "call-1",
        status: "completed",
        summary: "found 3 gaps",
    };
    const childFrame = { kind: "subagent", id: "call-1", subagentKind: "subagent", agentType: "Explore", description: "audit chapter 4" };
    const childSettledFrame = { kind: "subagent_update", id: "call-1", status: "completed", summary: "found 3 gaps" };

    test("the prompt is a plain string without steering, and with it a stream of the prompt and what was pushed, closed after the last result", async () => {
        expect((await launchOf()).prompt).toBe(PROMPT);
        const { queryFn, drained } = cli(SUCCESS);
        const { events, steering } = await steer(queryFn, { pushed: "also check the tests" });
        expect(events).toEqual([DONE]);
        expect(drained).toEqual([PROMPT, "also check the tests"]);
        expect(steering.push("too late")).toBe(false);
    });

    // A backgrounded child keeps the stream open past the parent's first result until its wake turn's frames arrive. One
    // of a kind not known here holds it too: the allow-list names only what may be abandoned, so a new SDK task kind fails
    // safe. A shell runs in the daemon's own tmux session and outlives the turn on its own.
    test("a child in flight holds the stream open for its wake turn, as an unknown kind of task does, and a shell does not", async () => {
        resetSubagents(actors);
        const held = await collect(
            turn({ spec: { conversationId: "c-hold" } }),
            fakeQuery(
                childStarted,
                tasks("local_agent"),
                { ...SUCCESS, total_cost_usd: 0.1 },
                // The CLI wakes the model with an injected notification; that follow-up turn must reach the client in full.
                childSettled,
                tasks(),
                { type: "user", session_id: "s", parent_tool_use_id: null, message: { role: "user", content: "<task-notification>…" } },
                textDelta("Consolidating."),
                { ...SUCCESS, total_cost_usd: 0.2 },
            ),
        );
        expect(held).toEqual([
            SESSION,
            childFrame,
            { kind: "usage", costUsd: 0.1 },
            childSettledFrame,
            { kind: "delta", text: "Consolidating." },
            { kind: "usage", costUsd: 0.1 },
            DONE,
        ] as AgentEvent[]);
        expect(await collect(request, fakeQuery(tasks("local_something_new"), SUCCESS, textDelta("still here")))).toContainEqual({ kind: "delta", text: "still here" });
        expect(await collect(request, fakeQuery(tasks("local_bash"), SUCCESS, textDelta("never")))).toEqual([SESSION, DONE]);
    });

    // Neither rides the task's own frames; both come off the Agent call's input.
    test("the Agent call's run_in_background and model reach the frame that announces the child", async () => {
        resetSubagents(actors);
        const events = await collect(
            turn({ spec: { conversationId: "c-bg" } }),
            fakeQuery(toolUse("call-1", "Agent", { description: "audit chapter 4", run_in_background: true, model: "sonnet" }), childStarted, SUCCESS),
        );
        expect(events).toContainEqual({ ...childFrame, model: "sonnet", background: true } as AgentEvent);
    });

    test("children settled with no wake turn: the grace window closes the input so the stream drains", async () => {
        resetSubagents(actors);
        const { queryFn, drained } = cli(childStarted, tasks("local_agent"), SUCCESS, childSettled, tasks());
        const { events } = await steer(queryFn, { conversationId: "c-nowake" });
        expect(events).toEqual([SESSION, childFrame, childSettledFrame, DONE] as AgentEvent[]);
        expect(drained).toEqual([PROMPT]);
    });

    // The CLI refuses a wake turn's first tool call ("The user doesn't want to take this action right now") once input
    // closes.
    test("a wake turn slower than the grace window keeps its input open", async () => {
        resetSubagents(actors);
        const slow: QueryFn = async function* (args) {
            const input = inputOf(args);
            await input.next();
            let inputEnded = false;
            void input.next().then((step) => {
                inputEnded = step.done === true;
            });
            yield* fakeQuery(tasks("local_agent"), SUCCESS, tasks(), INIT)(args);
            await new Promise((resolve) => setTimeout(resolve, 3_000));
            yield* fakeQuery(textDelta(inputEnded ? "input closed" : "input open"), SUCCESS)(args);
        };
        expect((await steer(slow, { conversationId: "c-slow-wake" })).events).toContainEqual({ kind: "delta", text: "input open" });
    });

    /* Print mode holds a CLI whose input closed open for its background shells until each one's own time limit, then wakes
       the model to say it stopped them; a steered turn drained into that hold and read as running all the while. On
       2026-10-12 a finished turn sat nine minutes behind a demo server that way, and another twenty-eight. The CLI here
       holds for half an hour, or until the query's `close` ends it. As in the SDK, the stream is a generator, whose
       `return` waits behind the read still out: ended by that alone, a turn on omen sat twelve minutes (2026-12-28). */
    test("a steered turn whose CLI holds itself open only for a background shell ends instead of waiting out the shell", async () => {
        let heldUntil: "close" | "the shell" | undefined;
        const holding: QueryFn = (args) => {
            const { promise: closed, resolve: close } = Promise.withResolvers<"close">();
            const frames = (async function* (): AsyncGenerator<SDKMessage> {
                yield* cli(tasks("local_bash"), SUCCESS).queryFn(args);
                heldUntil = await Promise.race([closed, new Promise<"the shell">((resolve) => setTimeout(() => resolve("the shell"), 30 * 60_000))]);
                if (heldUntil === "the shell") {
                    yield* fakeQuery(INIT, textDelta("The server hit its time limit."), SUCCESS)(args);
                }
            })();
            return Object.assign(frames, { close: () => close("close") });
        };
        const { events } = await steer(holding, { conversationId: "c-shell-hold", pushed: "absorbed mid-turn" });
        expect(events).toEqual([SESSION, DONE]);
        expect(heldUntil).toBe("close");
    });

    /* A resume that wakes to its own stale background-task notification can dequeue the prompt into a run that ends
       instantly (num_turns 0) unanswered: the prompt is redelivered, once, in the same process. Far more often the stale
       notice's own run ends empty and the CLI goes straight on to answer: redelivering then had the agent answer twice,
       and the copy made the turn read as steered, so a background shell held its ending (2026-10-12). */
    const empty = { ...SUCCESS, num_turns: 0, usage: { input_tokens: 0, output_tokens: 0 } };
    const pong = [textDelta("Pong."), { ...SUCCESS, num_turns: 1, total_cost_usd: 0.1 }];
    const ponged = [SESSION, { kind: "delta", text: "Pong." }, { kind: "usage", costUsd: 0.1, numTurns: 1 }, DONE];
    test.each<[string, unknown[], string[], unknown[]]>([
        ["is redelivered when an instant empty result swallowed it", [NEXT, empty, NEXT, ...pong], [PROMPT, PROMPT], ponged],
        // A background shell's level signal says nothing about the prompt.
        ["is still read as swallowed after a frame that starts no run", [NEXT, empty, tasks("local_bash"), NEXT, ...pong], [PROMPT, PROMPT], ponged],
        ["is not redelivered when the CLI goes on to a run of its own", [NEXT, empty, ...pong], [PROMPT], ponged],
        [
            "is redelivered once: a second empty answer surfaces instead of looping",
            [NEXT, empty, NEXT, empty],
            [PROMPT, PROMPT],
            [{ kind: "usage", inputTokens: 0, outputTokens: 0, numTurns: 0 }, DONE],
        ],
        // The CLI answered the command itself: no model request ran, so the result legitimately counts no turns.
        [
            "is not redelivered when the CLI answered it as a local command, whose words are the answer",
            [NEXT, localOutput("Session: 12k tokens"), { ...SUCCESS, num_turns: 0 }],
            [PROMPT],
            [SESSION, { kind: "delta", text: "Session: 12k tokens" }, { kind: "text_end" }, DONE],
        ],
    ])("the prompt %s", async (_case, script, taken, expected) => {
        const { queryFn, drained } = cli(...script);
        const { events } = await steer(queryFn);
        expect(drained).toEqual(taken);
        expect(events).toEqual(expected as AgentEvent[]);
    });

    describe("a background command", () => {
        const opened: string[] = [];
        const openJob = (conversationId: string) => {
            const job = openJobNow({ conversationId, profile: {}, conversations: actors }, { command: "pnpm build", session: "agent-x", toolUseId: `tu-${conversationId}` });
            opened.push(job!.dir);
            return job!;
        };
        afterEach(() => {
            for (const dir of opened.splice(0)) {
                rmSync(dir, { recursive: true, force: true });
            }
        });
        const shell = (conversationId: string, subtype: string, extra: Record<string, unknown>) => ({
            type: "system",
            subtype,
            session_id: "s",
            task_id: `bsh-${conversationId}`,
            tool_use_id: `tu-${conversationId}`,
            ...extra,
        });
        const started = (conversationId: string) => shell(conversationId, "task_started", { task_type: "local_bash", description: "build" });
        const noticed = (conversationId: string, status: string) => shell(conversationId, "task_notification", { status, summary: "build" });

        test("is seen only by a request made after its completion notice", async () => {
            const asks = messageStart({ input_tokens: 10 });
            const finishedAfter = async (conversationId: string, ...frames: unknown[]) => {
                const job = openJob(conversationId);
                await collect(turn({ spec: { conversationId } }), fakeQuery(started(conversationId), ...frames, SUCCESS));
                expect(backgroundJobOf(actors, conversationId, `bsh-${conversationId}`)?.id).toBe(job.id);
                writeFileSync(join(job.dir, "status"), "0\n");
                return settledBackgroundJobs(actors, conversationId).unseen.length;
            };
            expect(await finishedAfter("c-read", noticed("c-read", "completed"), asks)).toBe(0);
            expect(await finishedAfter("c-late", asks, noticed("c-late", "completed"))).toBe(1);
        });

        // The CLI's own stop (its time limit, memory running short) only signals tmux-run, which outlives it: mid-turn, the
        // sandbox ends the job for real, so what the agent is told is true. A stop once the input has ended is the CLI's
        // winding down, and leaves the job to the turn's ending.
        test("the CLI stops mid-turn is ended for real, and one it stops while winding down is left to the turn's ending", async () => {
            openJob("c-stop");
            await collect(turn({ spec: { conversationId: "c-stop" } }), fakeQuery(started("c-stop"), noticed("c-stop", "stopped"), SUCCESS));
            expect(jobsToJudge(actors, "c-stop")).toEqual([]);

            const left = openJob("c-wind");
            const { queryFn } = cli(started("c-wind"), SUCCESS);
            await steer(
                async function* (args) {
                    yield* queryFn(args);
                    yield* fakeQuery(noticed("c-wind", "stopped"))(args);
                },
                { conversationId: "c-wind", pushed: "absorbed mid-turn" },
            );
            expect(jobsToJudge(actors, "c-wind").map(({ job }) => job.id)).toEqual([left.id]);
        });
    });
});

// A page the turn shows is read by the daemon, past the CLI's own hooks (roles/role-scope.ts fileRefusalOf).
test("the page tools hold to the folders of the turn's role", async () => {
    const { mcpServers } = await optionsOf({
        policy: { roleScope: { cwd: WORKSPACE_ROOT, fence: ["support"], sandbox: true } },
        tools: { pages: { workspaceRoot: WORKSPACE_ROOT, mediaKey: "/nowhere/page-media.key" } },
    });
    const show = sdkServerDoor(mcpServers?.["ui"] as McpSdkServerConfigWithInstance);
    const answer = await show.handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "show_page", arguments: { title: "Pay", path: "finance/pay.html" } },
    });
    expect(JSON.stringify(answer?.result)).toContain("finance/pay.html: This role works inside support");
});

// A question or plan card can carry a document the turn already wrote, attached by the daemon rather than described by
// the model.
describe("the document a card carries", () => {
    // The `ask` tool as the CLI reaches it, through the SDK server's own registry (private, hence the cast).
    interface AskTool {
        readonly handler: (args: unknown, extra: unknown) => Promise<unknown>;
        readonly inputSchema: { readonly safeParse: (value: unknown) => unknown };
    }
    const askTool = (options: Options): AskTool =>
        (options.mcpServers!["ui"] as unknown as { instance: { _registeredTools: Record<string, AskTool> } }).instance["_registeredTools"]["ask"]!;

    const QUESTION = { question: "How much of the fix?", header: "Scope", options: [{ label: "All", description: "…" }, { label: "Some", description: "…" }] };

    // The server validates a call against the registered schema before the handler runs; the model leaves multiSelect out.
    test("a question without multiSelect validates as a single choice", async () => {
        expect(askTool(await optionsOf()).inputSchema.safeParse({ questions: [QUESTION] })).toEqual({
            success: true,
            data: { questions: [{ ...QUESTION, multiSelect: false }] },
        });
    });

    // Writes `path` (as the model spells it), settles the write with `outcome`, then raises the card.
    const cardAfterWriting = async (
        [path, markdown]: readonly [string, string],
        raise: (options: Options) => Promise<unknown>,
        before: unknown[] = [],
        outcome: { is_error?: boolean } = {},
    ) => {
        let document: unknown = "no card was raised";
        await collect(
            request,
            async function* (args) {
                yield* fakeQuery(toolUse("w1", "Write", { file_path: path, content: markdown }), toolResult("w1", "ok", outcome), ...before)(args);
                await raise(args.options);
                yield* fakeQuery(SUCCESS)(args);
            },
            (event) => {
                if (event.kind === "question") {
                    document = event.document;
                    cards.resolve({ kind: "question", requestId: event.requestId, answers: { [QUESTION.question]: ["All"] } });
                }
                if (event.kind === "plan") {
                    document = event.document;
                    cards.resolve({ kind: "plan", requestId: event.requestId, approve: true });
                }
            },
        );
        return document;
    };
    const asks = (options: Options) => askTool(options).handler({ questions: [{ ...QUESTION, multiSelect: false }] }, {});
    const plans = (options: Options) => options.canUseTool!("ExitPlanMode", {}, { signal: request.signal } as never);

    test("a question asked after a write-up carries it by its workspace path, but not a failed write or ordinary source", async () => {
        const markdown = "# Why it is slow\n\nThe poll is the cost.";
        // The CLI writes its plans into a symlinked store; the card gets the workspace file, not a home path.
        expect(await cardAfterWriting([`${homedir()}/.claude/plans/wiggly-spring.md`, markdown], asks)).toEqual({
            path: `${STATE_DIR}/records/sessions/claude/plans/wiggly-spring.md`,
            title: "Why it is slow",
            markdown,
            plan: true,
        });
        expect(await cardAfterWriting(["docs/findings.md", "# Findings"], asks, [], { is_error: true })).toBeUndefined();
        expect(await cardAfterWriting(["src/poll.ts", "export const poll = 1;"], asks)).toBeUndefined();
    });

    test("a plan that points at a write-up carries it, so approving is never a yes to something unseen; one that is the plan does not", async () => {
        const plan = "# The plan\n\nStep one, at length, with the reasoning behind it, in the card itself.";
        expect(await cardAfterWriting(["docs/plan.md", plan], plans, prose("See docs/plan.md"))).toMatchObject({ path: "docs/plan.md", title: "The plan" });
        expect(await cardAfterWriting(["docs/plan.md", "# Notes"], plans, prose(plan))).toBeUndefined();
    });
});

// The CLI's argv is world-readable via /proc and is what `pkill -f` matches, so the MCP document must not sit in it.
describe("the inline MCP document", () => {
    const document = JSON.stringify({ mcpServers: { rog: { type: "http", url: "https://example.test", headers: { Authorization: "Bearer s3cret" } } } });

    test("moves off argv into a file only this user reads, gone once disposed", async () => {
        // A value already a path stays one, and past the next flag nothing is rewritten, whatever it looks like.
        const moved = mcpConfigOffArgv(["--model", "opus", "--mcp-config", "/etc/servers.json", document, "--strict-mcp-config", "{not-a-value}"]);
        const path = moved.args[4] ?? "";
        expect(moved.args).toEqual(["--model", "opus", "--mcp-config", "/etc/servers.json", path, "--strict-mcp-config", "{not-a-value}"]);
        expect(moved.args.join(" ")).not.toContain("s3cret");
        expect(readFileSync(path, "utf8")).toBe(document);
        expect(statSync(path).mode & 0o077).toBe(0);
        await moved.dispose();
        expect(existsSync(path)).toBe(false);
    });

    test("is not missed where there is none", async () => {
        const moved = mcpConfigOffArgv(["--model", "opus"]);
        expect(moved.args).toEqual(["--model", "opus"]);
        await moved.dispose();
    });
});

describe("a stop", () => {
    // The SDK aborts its controller itself when its query closes, which must not stop the turn; the turn's signal is
    // linked into it, so a stop reaches the SDK whether it came before the SDK started or during it.
    test("reaches the SDK through a controller of its own, before the SDK starts or while it runs", async () => {
        const abortedIn = async (stop: AbortController, during: (sdk: AbortController) => void) => {
            let sdk: AbortController | undefined;
            await collect(turn({ signal: stop.signal }), (args) => {
                sdk = args.options.abortController!;
                during(sdk);
                return fakeQuery(SUCCESS)(args);
            });
            return { sdk: sdk?.signal.aborted, turn: stop.signal.aborted };
        };
        const early = new AbortController();
        early.abort();
        expect(await abortedIn(early, () => undefined)).toEqual({ sdk: true, turn: true });
        const during = new AbortController();
        expect(await abortedIn(during, () => during.abort())).toEqual({ sdk: true, turn: true });
        expect(await abortedIn(new AbortController(), (sdk) => sdk.abort())).toEqual({ sdk: true, turn: false });
    });

    test("that never came leaves nothing listening on the turn's signal", async () => {
        const { signal } = new AbortController();
        await collect(turn({ signal }), fakeQuery(SUCCESS));
        expect(getEventListeners(signal, "abort")).toHaveLength(0);
    });
});
