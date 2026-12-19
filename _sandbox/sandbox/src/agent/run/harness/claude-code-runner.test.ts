import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { Options, PermissionResult, PermissionUpdate, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { getEventListeners } from "node:events";
import { homedir } from "node:os";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { type PermissionMode, PermissionModeSchema } from "@intentic/sandbox-contract/schemas/agent";
import { stubEnv, unstubAllEnvs, advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mcpConfigOffArgv, type HarnessRequest, runAgent } from "./claude-code-runner.js";
import { pinnedRouting } from "./pinned-env.js";
import { mergeHooks } from "../hook-timing.js";
import type { AgentQuery, QueryFn } from "./claude-code-stream.js";
import { SteeringQueue } from "../../checkpoints/agent-steering.js";
import { noteSubagentTask, resetSubagents } from "../../subagents/subagents.js";
import { backgroundJobOf, openBackgroundJob, settledBackgroundJobs } from "../../tools/jobs/background-jobs.js";
import { EDIT_TOOLS } from "../../../rules/edit-tools.js";
import { LANDING_CHECKS_NOTE } from "../../prompt/checks-note.js";
import { systemPromptText } from "../../prompt/system-prompt.js";
import { composeWirePrompt } from "../../prompt/turn-preamble.js";
import { parkedCards } from "../../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { ONE_SHOT_OWNER, workloadStamp } from "../../../seams/workload-stamp.js";
import type { FleetCapacity } from "@intentic/sandbox-contract/models/plan-pools";
import { THROTTLE_WORDS } from "../frames/limits/limit-cause.testing.js";

// Stands in for the installed CLI's preset, so a turn here never spawns one to read it.
jest.mock("../../prompt/preset-prompt.js", () => ({
    presetSystemPrompt: async () => ({ text: "For actions that are hard to reverse, confirm first.", version: "2.1.0" }),
}));

// One fleet's actors for every turn here: the cards a turn parks, the children and commands it starts.
const actors = memoryFleet().conversations;
const cards = parkedCards(actors);

// Fake QueryFn yielding canned SDK messages; runAgent reads only the fields exercised here.
const fakeQuery = (...messages: unknown[]): QueryFn =>
    async function* () {
        for (const message of messages) {
            yield message as SDKMessage;
        }
    };

const proseBlock = (text: string, sessionId?: string): SDKMessage[] => [
    {
        type: "stream_event",
        ...(sessionId === undefined ? {} : { session_id: sessionId }),
        event: { type: "content_block_start", index: 0, content_block: { type: "text" } },
    } as SDKMessage,
    {
        type: "stream_event",
        ...(sessionId === undefined ? {} : { session_id: sessionId }),
        event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    } as SDKMessage,
    {
        type: "stream_event",
        ...(sessionId === undefined ? {} : { session_id: sessionId }),
        event: { type: "content_block_stop", index: 0 },
    } as SDKMessage,
];

const collect = async (request: Parameters<typeof runAgent>[1], queryFn: QueryFn): Promise<AgentEvent[]> => {
    const events: AgentEvent[] = [];
    for await (const event of runAgent(actors, request, queryFn)) {
        events.push(event);
    }
    return events;
};

// browserOutputDir present is a browser-carrying turn; its absence is the core-image signal that strips browser
// guidance.
const request: HarnessRequest = {
    execution: unstubbed("execution", {}),
    spec: { prompt: "add a /ping route", cwd: WORKSPACE_ROOT },
    policy: {},
    tools: { browserOutputDir: `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser` },
    credential: { kind: "container" },
    hooks: { cards },
    signal: new AbortController().signal,
};

// Forces the pre-tmux event shape: bash routing depends on whether the image bakes in the tmux wrapper
// (agent-terminal-frame.test.ts covers the enabled path).
const withoutTmux = (): void => {
    stubEnv("INTENTIC_AGENT_TMUX", "0");
};

/* THE GRACE WINDOW, WITHOUT THE WAIT. A steered stream ends on a second of silence after its last result. */
const withoutTheGraceWait = async <T>(work: () => Promise<T>): Promise<T> => {
    jest.useFakeTimers();
    try {
        let settled = false;
        const pending = work().finally(() => {
            settled = true;
        });
        for (;;) {
            if (settled) {
                return await pending;
            }
            // the loop IS the clock: one window per pass
            await advanceTimersByTimeAsync(1_000);
        }
    } finally {
        jest.useRealTimers();
    }
};

// Nothing restores a stub on its own, so one outlives its test and the mode leaks down the file.
afterEach(() => unstubAllEnvs());

test("a turn surfaces session, text deltas, tool actions, and done", async () => {
    withoutTmux();
    const events = await collect(
        request,
        fakeQuery(
            { type: "system", subtype: "init", session_id: "sess-1", model: "sonnet" },
            { type: "stream_event", session_id: "sess-1", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Adding " } } },
            {
                type: "assistant",
                session_id: "sess-1",
                message: {
                    content: [{ type: "tool_use", id: "e1", name: "Edit", input: { file_path: "src/app.ts", old_string: "a", new_string: "b" } }],
                },
            },
            {
                type: "assistant",
                session_id: "sess-1",
                message: { content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "pnpm test" } }] },
            },
            { type: "result", subtype: "success", result: "done" },
        ),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "sess-1" },
        { kind: "init", model: "sonnet", prompt: { hash: expect.any(String), parts: expect.objectContaining({ model: "sonnet" }) } },
        { kind: "delta", text: "Adding " },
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
        { kind: "done" },
    ]);
});

// Agents check a script-made screenshot by Reading it; the answer is the picture itself, recorded as the file it read.
test("a Read that answers with an image settles its card with the picture, not `[image]`", async () => {
    withoutTmux();
    const events = await collect(
        request,
        fakeQuery(
            {
                type: "assistant",
                session_id: "s1",
                message: {
                    content: [
                        {
                            type: "tool_use",
                            id: "r1",
                            name: "Read",
                            input: { file_path: `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser/after.png` },
                        },
                    ],
                },
            },
            {
                type: "user",
                session_id: "s1",
                message: {
                    content: [
                        {
                            type: "tool_result",
                            tool_use_id: "r1",
                            content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBOR" } }],
                        },
                    ],
                },
            },
            { type: "result", subtype: "success", result: "done" },
        ),
    );
    expect(events.filter((event) => event.kind === "tool_call_update")).toEqual([
        {
            kind: "tool_call_update",
            id: "r1",
            status: "completed",
            content: [{ type: "image", path: `${STATE_DIR}/records/artifacts/browser/after.png` }],
        },
    ]);
});

test("each prose block closes with text_end, before the tool calls that block introduced", async () => {
    withoutTmux();
    const events = await collect(
        request,
        fakeQuery(
            { type: "stream_event", session_id: "s1", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } },
            {
                type: "stream_event",
                session_id: "s1",
                event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Reading the router." } },
            },
            { type: "stream_event", session_id: "s1", event: { type: "content_block_stop", index: 0 } },
            // Only a text block's content_block_stop closes a prose bubble, not a tool_use block's.
            { type: "stream_event", session_id: "s1", event: { type: "content_block_start", index: 1, content_block: { type: "tool_use" } } },
            { type: "stream_event", session_id: "s1", event: { type: "content_block_stop", index: 1 } },
            { type: "assistant", session_id: "s1", message: { content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "ls" } }] } },
            { type: "stream_event", session_id: "s1", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } },
            {
                type: "stream_event",
                session_id: "s1",
                event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Found it." } },
            },
            { type: "stream_event", session_id: "s1", event: { type: "content_block_stop", index: 0 } },
            { type: "result", subtype: "success", result: "done" },
        ),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s1" },
        { kind: "delta", text: "Reading the router." },
        { kind: "text_end" },
        { kind: "tool_call", id: "b1", name: "Bash", category: "execute", status: "in_progress", target: "ls" },
        { kind: "delta", text: "Found it." },
        { kind: "text_end" },
        { kind: "done" },
    ]);
});

test("a subagent's prose block closes its own bubble, not the parent turn's", async () => {
    // Parent and subagent streams both index blocks from 0; the boundary is keyed per agent so a shared index can't
    // retire the wrong one.
    const events = await collect(
        request,
        fakeQuery(
            { type: "stream_event", session_id: "s1", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } },
            {
                type: "stream_event",
                session_id: "s1",
                event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Delegating." } },
            },
            {
                type: "stream_event",
                session_id: "s1",
                parent_tool_use_id: "t1",
                event: { type: "content_block_start", index: 0, content_block: { type: "text" } },
            },
            {
                type: "stream_event",
                session_id: "s1",
                parent_tool_use_id: "t1",
                event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "sub prose" } },
            },
            { type: "stream_event", session_id: "s1", parent_tool_use_id: "t1", event: { type: "content_block_stop", index: 0 } },
            { type: "stream_event", session_id: "s1", event: { type: "content_block_stop", index: 0 } },
            { type: "result", subtype: "success", result: "done" },
        ),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s1" },
        { kind: "delta", text: "Delegating." },
        { kind: "delta", text: "sub prose", parentToolUseId: "t1" },
        { kind: "text_end", parentToolUseId: "t1" },
        { kind: "text_end" },
        { kind: "done" },
    ]);
});

test("the SDK env always marks the sandbox and carries the per-turn oauth token only when given", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    // IS_SANDBOX is always set so the CLI accepts --dangerously-skip-permissions under root.
    await collect({ ...request, credential: { kind: "claude-oauth", token: "tok-xyz" } }, capture);
    expect(captured.at(-1)?.env?.["IS_SANDBOX"]).toBe("1");
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_OAUTH_TOKEN"]).toBe("tok-xyz");

    await collect(request, capture);
    expect(captured.at(-1)?.env?.["IS_SANDBOX"]).toBe("1");
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_OAUTH_TOKEN"]).toBeUndefined();
});

// The SDK's list would title a session by its first prompt flattened and cut at 200 characters, which the checks note
// alone fills; a new session is opened titled with the user's words instead, and a resumed one keeps what it has.
test("a new session is titled with the user's words, never the daemon's notes, and a resumed one is not retitled", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        // SAFETY: a bare success result is all the stream reads to end the turn; its other fields are never consulted.
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    const prompt = composeWirePrompt([LANDING_CHECKS_NOTE], "add a\n/ping route");

    await collect({ ...request, spec: { ...request.spec, prompt } }, capture);
    expect(captured.at(-1)?.title).toBe("add a /ping route");

    await collect({ ...request, spec: { ...request.spec, prompt, sessionId: "sess-1" } }, capture);
    expect(captured.at(-1)?.resume).toBe("sess-1");
    expect(Object.keys(captured.at(-1) ?? {})).not.toContain("title");
});

// The CLI parses a slash command only at the very start of the message, and the notes in front made it prose: the
// command's words go first and alone, and the notes ride the prompt hook, which the CLI runs for a command it expands.
test("a slash command's turn sends its words alone and says the notes through the prompt hook", async () => {
    const sent: unknown[] = [];
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        sent.push(args.prompt);
        captured.push(args.options);
        // SAFETY: a bare success result is all the stream reads to end the turn; its other fields are never consulted.
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    const prompt = composeWirePrompt([LANDING_CHECKS_NOTE], "/code-review high");

    await collect({ ...request, spec: { ...request.spec, prompt, command: "code-review" } }, capture);
    expect(sent.at(-1)).toBe("/code-review high");
    const hook = captured.at(-1)?.hooks?.UserPromptSubmit?.at(-1)?.hooks[0];
    const input = { hook_event_name: "UserPromptSubmit" as const, prompt: "/code-review high", session_id: "s", transcript_path: "", cwd: "" };
    expect(await hook?.(input, undefined, { signal: new AbortController().signal })).toEqual({
        hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: LANDING_CHECKS_NOTE.text },
    });

    // Prose keeps its notes in front, as ever, and no prompt hook is wired for it.
    await collect({ ...request, spec: { ...request.spec, prompt } }, capture);
    expect(sent.at(-1)).toBe(prompt);
    expect(captured.at(-1)?.hooks?.UserPromptSubmit).toBeUndefined();
});

// Compares against the ambient env, not undefined: a turn's env spreads `{...process.env, …}`.
const ambient = (name: string): string | undefined => process.env[name];

test("the delegation ceilings reach the CLI only where the turn names one", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    await collect(request, capture);
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS"]).toBe(ambient("CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS"));
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION"]).toBe(ambient("CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION"));
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH"]).toBe(ambient("CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH"));

    // Each ceiling is independent: raising one must not add env vars for the other two.
    await collect({ ...request, policy: { ...request.policy, subagentsAtOnce: 50 } }, capture);
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS"]).toBe("50");
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION"]).toBe(ambient("CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION"));
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH"]).toBe(ambient("CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH"));

    await collect({ ...request, policy: { ...request.policy, subagentsAtOnce: 40, subagentsPerTurn: 500, subagentDepth: 5 } }, capture);
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS"]).toBe("40");
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION"]).toBe("500");
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH"]).toBe("5");
});

// The CLI turns its tool search off by itself behind any base URL that is not Anthropic's own (the privacy gateway's
// loopback address included), so the turn says it either way, and only to a native Claude credential.
test("tool search reaches the CLI as the turn decided it, and never past a translator", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        // SAFETY: a bare success result is all the stream reads to end the turn; its other fields are never consulted.
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    const gateway = "http://127.0.0.1:7071/privacy/gateway/s";

    await collect(request, capture);
    expect(captured.at(-1)?.env?.["ENABLE_TOOL_SEARCH"]).toBe(ambient("ENABLE_TOOL_SEARCH"));

    await collect(
        { ...request, credential: { kind: "claude-oauth", token: "tok", gateway }, policy: { ...request.policy, toolSearch: true } },
        capture,
    );
    expect(captured.at(-1)?.env?.["ENABLE_TOOL_SEARCH"]).toBe("true");

    await collect({ ...request, policy: { ...request.policy, toolSearch: false } }, capture);
    expect(captured.at(-1)?.env?.["ENABLE_TOOL_SEARCH"]).toBe("false");

    const routed = { kind: "routed", baseUrl: "http://127.0.0.1:8788", authToken: "router-key" } as const;
    await collect({ ...request, credential: routed, policy: { ...request.policy, toolSearch: true } }, capture);
    expect(captured.at(-1)?.env?.["ENABLE_TOOL_SEARCH"]).toBe(ambient("ENABLE_TOOL_SEARCH"));
});

// A local server holds the translator's headers until its first token, minutes on a long prompt: the CLI dropped and
// re-sent such a request after about six minutes of silence, so a turn on local timeouts says how long to wait.
test("a turn on a local server's timeouts tells the CLI to wait fifteen minutes for headers and between events; a cloud turn does not", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        // SAFETY: a bare success result is all the stream reads to end the turn; its other fields are never consulted.
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    const routed = { kind: "routed", baseUrl: "http://127.0.0.1:8788", authToken: "router-key" } as const;

    await collect({ ...request, credential: routed, spec: { ...request.spec, timeouts: "local" } }, capture);
    expect(captured.at(-1)?.env).toMatchObject({ API_TIMEOUT_MS: "900000", CLAUDE_STREAM_IDLE_TIMEOUT_MS: "900000" });

    await collect({ ...request, credential: routed }, capture);
    expect(captured.at(-1)?.env?.["API_TIMEOUT_MS"]).toBe(ambient("API_TIMEOUT_MS"));
    expect(captured.at(-1)?.env?.["CLAUDE_STREAM_IDLE_TIMEOUT_MS"]).toBe(ambient("CLAUDE_STREAM_IDLE_TIMEOUT_MS"));
});

// A spawned child's CLI writes its cache at five minutes; a conversation nobody spawned keeps whatever the CLI decides
// (an hour on a subscription), which keep-warm is priced against.
test("a spawned child's turn tells the CLI to write five-minute cache entries, and a top-level turn does not", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        // SAFETY: a bare success result is all the stream reads to end the turn; its other fields are never consulted.
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    const oauth = { kind: "claude-oauth", token: "tok" } as const;

    await collect({ ...request, credential: oauth, spec: { ...request.spec, spawnDepth: 1 } }, capture);
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_PROMPT_CACHE_TTL"]).toBe("5m");

    await collect({ ...request, credential: oauth, spec: { ...request.spec, spawnDepth: 0 } }, capture);
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_PROMPT_CACHE_TTL"]).toBe(ambient("CLAUDE_CODE_PROMPT_CACHE_TTL"));

    await collect({ ...request, credential: oauth }, capture);
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_PROMPT_CACHE_TTL"]).toBe(ambient("CLAUDE_CODE_PROMPT_CACHE_TTL"));
});

// "The user hasn't heard from you in a while…" and "The task tools haven't been used recently…" reached children nobody
// reads along with (2026-12-01) and an unattended benchmark turn 105 times in 90 minutes (2026-12-02); a top-level turn a
// person can watch keeps both, whatever the credential.
test("a spawned child's or an unattended turn switches off the CLI's silent-turn and task reminders, and a watched top-level turn does not", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        // SAFETY: a bare success result is all the stream reads to end the turn; its other fields are never consulted.
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    for (const unwatched of [
        { ...request, spec: { ...request.spec, spawnDepth: 2 } },
        { ...request, spec: { ...request.spec, spawnDepth: 0 }, policy: { ...request.policy, unattended: true } },
    ]) {
        await collect(unwatched, capture);
        expect(captured.at(-1)?.env?.["CLAUDE_CODE_SILENT_TURN_REMINDER"]).toBe("0");
        expect(captured.at(-1)?.env?.["CLAUDE_CODE_TODO_REMINDER_MODE"]).toBe("off");
        // The checklist tools stay on: only the nudge to use them goes.
        expect(captured.at(-1)?.env?.["CLAUDE_CODE_ENABLE_TASKS"]).toBe("1");
    }

    for (const watched of [
        { ...request, spec: { ...request.spec, spawnDepth: 0 } },
        request,
        { ...request, policy: { ...request.policy, unattended: false } },
    ]) {
        await collect(watched, capture);
        expect(captured.at(-1)?.env?.["CLAUDE_CODE_SILENT_TURN_REMINDER"]).toBe(ambient("CLAUDE_CODE_SILENT_TURN_REMINDER"));
        expect(captured.at(-1)?.env?.["CLAUDE_CODE_TODO_REMINDER_MODE"]).toBe(ambient("CLAUDE_CODE_TODO_REMINDER_MODE"));
    }
});

// FreeHand (arXiv 2612.02442): a fixed ten-minute cutoff makes a model poll. Where nobody reads along the CLI lets a
// foreground call run an hour; a person-facing turn keeps ten minutes. Pinned in the flag layer too, which outranks a
// settings file's `env`, so the ceiling the CLI enforces is the one tmux-run's wall sits below.
test("a spawned child's or an unattended turn lets a foreground Bash call run an hour, and a watched turn ten minutes", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        // SAFETY: a bare success result is all the stream reads to end the turn; its other fields are never consulted.
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    const expectCeiling = (ms: string) => {
        expect(captured.at(-1)?.env?.["BASH_MAX_TIMEOUT_MS"]).toBe(ms);
        expect(captured.at(-1)?.settings).toMatchObject({ env: { BASH_MAX_TIMEOUT_MS: ms } });
    };
    for (const unwatched of [
        { ...request, spec: { ...request.spec, spawnDepth: 1 } },
        { ...request, policy: { ...request.policy, unattended: true } },
    ]) {
        await collect(unwatched, capture);
        expectCeiling("3600000");
    }
    for (const watched of [request, { ...request, spec: { ...request.spec, spawnDepth: 0 }, policy: { ...request.policy, unattended: false } }]) {
        await collect(watched, capture);
        expectCeiling("600000");
    }
});

// Claude Code exposes the optional task tools on every turn.
test("every turn exposes the task tools", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    // A native Claude turn with tool search on, as every one now runs: the prompt says how to load the deferred tools.
    await collect({ ...request, policy: { ...request.policy, toolSearch: true } }, capture);
    // Set unconditionally: the model-version gate behind this can move without warning.
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_ENABLE_TODO_TOOLS"]).toBe("1");
    // Enables the Task* half of the tool family, the one the prompt names and task-checklist.ts parses.
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_ENABLE_TASKS"]).toBe("1");
});

// The CLI keeps the token it started with; a stored account's turn sends through the gateway, which spends the
// account's current one (privacy/gateway/current-credential.ts). The CLI must still read that address as Anthropic's API,
// or it holds back the betas and defaults it offers only there; the shield's gateway is left as it always read.
test("a stored account's turn sends through the gateway as Anthropic's API, and is pinned there", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        // SAFETY: a result frame is all this test's turns are asked to stream.
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    stubEnv("ANTHROPIC_BASE_URL", undefined);
    const relay = "http://127.0.0.1:8790/privacy/gateway/relay.sig";

    await collect({ ...request, credential: { kind: "claude-oauth", token: "tok-1", relay } }, capture);
    expect(captured.at(-1)?.env).toMatchObject({
        CLAUDE_CODE_OAUTH_TOKEN: "tok-1",
        ANTHROPIC_BASE_URL: relay,
        _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: "1",
    });
    expect(captured.at(-1)?.settings).toMatchObject({ env: { ANTHROPIC_BASE_URL: relay, _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: "1" } });

    const gateway = "http://127.0.0.1:8790/privacy/gateway/shield.sig";
    await collect({ ...request, credential: { kind: "claude-oauth", token: "tok-1", relay, gateway } }, capture);
    expect(captured.at(-1)?.env?.["ANTHROPIC_BASE_URL"]).toBe(gateway);
    expect(captured.at(-1)?.env?.["_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL"]).toBeUndefined();
    expect(captured.at(-1)?.settings).toMatchObject({ env: { _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: "" } });

    // A container whose own base URL is not Anthropic's: the CLI read it as a custom endpoint before, and still does.
    stubEnv("ANTHROPIC_BASE_URL", "https://llm-proxy.internal");
    await collect({ ...request, credential: { kind: "claude-oauth", token: "tok-1", relay } }, capture);
    expect(captured.at(-1)?.env?.["ANTHROPIC_BASE_URL"]).toBe(relay);
    expect(captured.at(-1)?.env?.["_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL"]).toBeUndefined();
});

test("a custom endpoint points the SDK at ANTHROPIC_BASE_URL and withholds the subscription OAuth token", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    // A routed credential carries no subscription token to leak: the Anthropic token can never reach a foreign endpoint.
    await collect(
        {
            ...request,
            spec: { ...request.spec, model: "gpt-5-codex" },
            credential: { kind: "routed", baseUrl: "http://127.0.0.1:8788", authToken: "router-key" },
        },
        capture,
    );
    expect(captured.at(-1)?.env?.["ANTHROPIC_BASE_URL"]).toBe("http://127.0.0.1:8788");
    expect(captured.at(-1)?.env?.["ANTHROPIC_AUTH_TOKEN"]).toBe("router-key");
    expect(captured.at(-1)?.env?.["CLAUDE_CODE_OAUTH_TOKEN"]).toBeUndefined();
    expect(captured.at(-1)?.model).toBe("gpt-5-codex");
});

// Prompt composition rules live in system-prompt.test.ts; this only checks that runAgent forwards both prompt shapes
// into the SDK options.
test("a request with no mode runs Intentic's prompt, and each mode reaches the SDK in its own shape", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    // An absent mode is the product default: a request built by hand must get the same agent the app ships.
    await collect(request, capture);
    // Text, split where this conversation's own paragraphs start (sdkSystemPrompt), never the preset object.
    const intentic = systemPromptText(captured.at(-1)?.systemPrompt as string | string[]);
    expect(intentic.startsWith("For actions that are hard to reverse, confirm first.")).toBe(true);
    expect(intentic).toContain("mcp__web__browser_take_screenshot");

    await collect({ ...request, spec: { ...request.spec, systemPromptMode: "claude" } }, capture);
    const preset = captured.at(-1)?.systemPrompt as { type: string; preset: string; append: string };
    expect(preset).toMatchObject({ type: "preset", preset: "claude_code" });
    expect(preset.append).toContain("You run inside Intentic");

    await collect({ ...request, spec: { ...request.spec, systemPromptMode: "claude", systemAppend: "## Delegating\nUse codex exec." } }, capture);
    const withAppend = captured.at(-1)?.systemPrompt as { append: string };
    expect(withAppend.append).toBe(`${preset.append}\n\n## Delegating\nUse codex exec.`);

    // A custom prompt replaces the harness prompt entirely (sent as a bare string), not merely prefixes it.
    await collect({ ...request, spec: { ...request.spec, systemPromptMode: "custom", systemPrompt: "You are a release-notes writer." } }, capture);
    expect(captured.at(-1)?.systemPrompt).toBe("You are a release-notes writer.");
});

// Two producers register PreToolUse:Bash; a plain object spread would let the second overwrite the first. Needs
// /usr/local/bin/tmux-run (image-only, not on a host).
test("hook sets are concatenated per event, not overwritten", () => {
    const a = { PreToolUse: [{ matcher: "Bash", hooks: [] }], PostToolUse: [{ matcher: "Edit", hooks: [] }] };
    const b = { PreToolUse: [{ matcher: "Bash", hooks: [] }] };
    const merged = mergeHooks(a, b);
    expect(merged.PreToolUse).toHaveLength(2);
    expect(merged.PostToolUse).toHaveLength(1);
});

test("every turn registers the command hooks and edit diagnostics", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    await collect(request, capture);
    expect(captured.at(-1)?.hooks?.PreToolUse?.some((matcher) => matcher.matcher === "Bash")).toBe(true);
    expect(captured.at(-1)?.hooks?.PostToolUse?.some((matcher) => matcher.matcher === EDIT_TOOLS)).toBe(true);
});

test("every turn wires the ui ask server, the AskUserQuestion alias, and the permission gate", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    await collect(request, capture);
    expect(Object.keys(captured.at(-1)?.mcpServers ?? {})).toContain("ui");
    // Two aliases: the ask card's AskUserQuestion and the JS execution backend's Code (execution/js-tool.ts).
    expect(captured.at(-1)?.toolAliases).toEqual({ AskUserQuestion: "mcp__ui__ask", Code: "mcp__code__run" });
    expect(captured.at(-1)?.canUseTool).toBeTypeOf("function");
    expect(captured.at(-1)?.permissionMode).toBe("bypassPermissions");
    expect(captured.at(-1)?.allowDangerouslySkipPermissions).toBe(true);
});

// The built-in question tool's schema is withheld (the alias above still routes its name to the card), and the review
// card's tool rides only a turn that runs a review.
test("a turn withholds the built-in AskUserQuestion, and ReportFindings unless it runs a review", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        // SAFETY: the runner reads only `type` and `subtype` of a result frame; the rest of SDKMessage is never touched.
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    await collect(request, capture);
    expect(captured.at(-1)?.disallowedTools).toEqual(expect.arrayContaining(["AskUserQuestion", "ReportFindings"]));
    expect(captured.at(-1)?.disallowedTools).not.toContain("mcp__ui__ask");
    expect(captured.at(-1)?.toolConfig).toBeUndefined();

    await collect({ ...request, spec: { ...request.spec, prompt: "/code-review", command: "code-review" } }, capture);
    expect(captured.at(-1)?.disallowedTools).toContain("AskUserQuestion");
    expect(captured.at(-1)?.disallowedTools).not.toContain("ReportFindings");
});

// The code server mounts only when the request carries a jsExecution field; no plan means no server.
test("the code server rides the jsExecution field: present with a plan, absent without one", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    await collect(request, capture);
    expect(captured.at(-1)?.mcpServers?.["code"]).toBeUndefined();

    const jsExecution = { cwd: WORKSPACE_ROOT, env: {}, readRoots: [WORKSPACE_ROOT], writeRoots: [WORKSPACE_ROOT], allowSpawn: true };
    await collect({ ...request, tools: { ...request.tools, jsExecution } }, capture);
    expect(Object.keys(captured.at(-1)?.mcpServers ?? {})).toContain("code");
});

test("the request's tools become remote http MCP servers alongside the ui server, in every mode", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    const obs = { type: "http" as const, url: "https://signoz.example.com/mcp", headers: { Authorization: "Bearer tok" } };
    const tools = [{ name: "obs", url: "https://signoz.example.com/mcp", token: "tok" }];

    await collect({ ...request, tools: { ...request.tools, remote: tools } }, capture);
    expect(captured.at(-1)?.mcpServers?.["obs"]).toEqual(obs);
    expect(Object.keys(captured.at(-1)?.mcpServers ?? {})).toContain("ui");

    await collect(
        { ...request, policy: { ...request.policy, permissionMode: "plan" as const }, tools: { ...request.tools, remote: tools } },
        capture,
    );
    expect(captured.at(-1)?.mcpServers?.["obs"]).toEqual(obs);
    expect(Object.keys(captured.at(-1)?.mcpServers ?? {})).toContain("ui");
    expect(captured.at(-1)?.permissionMode).toBe("plan");
    // Set on every launch, not only bypassPermissions turns: a plan approval later sets mode to bypassPermissions,
    // which the CLI refuses without this flag at launch.
    expect(captured.at(-1)?.allowDangerouslySkipPermissions).toBe(true);
});

test("plugin checkout dirs are passed to the SDK as local plugins", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    await collect({ ...request, tools: { ...request.tools, plugins: [`${WORKSPACE_ROOT}/${STATE_DIR}/records/plugins/x`] } }, capture);
    expect(captured.at(-1)?.plugins).toEqual([{ type: "local", path: "/work/.intentic/records/plugins/x" }]);

    await collect(request, capture);
    expect(captured.at(-1)?.plugins).toBeUndefined();
});

// Drives the permission gate end-to-end: canUseTool is called mid-stream and answered as the browser would
// (resolveRequest), returning the gate's decision.
type DecidableCard = Extract<AgentEvent, { kind: "permission" | "plan" }>;

const decide = async (
    turn: Parameters<typeof runAgent>[1],
    call: { tool: string; input?: Record<string, unknown>; suggestions?: PermissionUpdate[]; prose?: string },
    answer: (event: DecidableCard) => AgentReply,
): Promise<{ result: PermissionResult; card: DecidableCard; frames: AgentEvent[]; approvalContext: string | undefined }> => {
    let approvalContext: string | undefined;
    let result: PermissionResult | null | undefined;
    let card: DecidableCard | undefined;
    const frames: AgentEvent[] = [];
    const query: QueryFn = async function* (args) {
        const gate = args.options.canUseTool!;
        if (call.prose !== undefined) {
            yield* proseBlock(call.prose);
        }
        // Yielded before the gate call, matching real SDK order (message enqueued before canUseTool dispatches).
        yield {
            type: "assistant",
            message: { content: [{ type: "tool_use", id: `call-${call.tool}`, name: call.tool, input: call.input ?? {} }] },
        } as SDKMessage;
        result = await gate(call.tool, call.input ?? {}, { signal: turn.signal, suggestions: call.suggestions } as never);
        if (result?.behavior === "allow" && call.tool === "ExitPlanMode") {
            for (const matcher of args.options.hooks?.PostToolUse ?? []) {
                if (matcher.matcher !== "^ExitPlanMode$") {
                    continue;
                }
                for (const hook of matcher.hooks) {
                    const output = await hook(
                        {
                            hook_event_name: "PostToolUse",
                            tool_name: call.tool,
                            tool_input: {},
                            tool_response: {},
                            tool_use_id: "call-ExitPlanMode",
                            session_id: "s",
                            transcript_path: "",
                            cwd: WORKSPACE_ROOT,
                        },
                        "call-ExitPlanMode",
                        { signal: turn.signal },
                    );
                    if ("hookSpecificOutput" in output && output.hookSpecificOutput?.hookEventName === "PostToolUse") {
                        approvalContext = output.hookSpecificOutput.additionalContext;
                    }
                }
            }
        }
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    for await (const event of runAgent(actors, turn, query)) {
        frames.push(event);
        if (event.kind === "permission" || event.kind === "plan") {
            card = event;
            cards.resolve(answer(event));
        }
    }
    return { result: result!, card: card!, frames, approvalContext };
};

test("'always' grants the whole tool for the session, alongside whatever the SDK suggested", async () => {
    const suggestion: PermissionUpdate = {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "pnpm install:*" }],
        behavior: "allow",
        destination: "localSettings",
    };
    const { result, card } = await decide(
        { ...request, policy: { ...request.policy, permissionMode: "default" } },
        { tool: "Bash", input: { command: "pnpm install" }, suggestions: [suggestion] },
        (event) => ({ kind: "permission", requestId: event.requestId, decision: "always" }),
    );

    expect(card).toMatchObject({ kind: "permission", toolName: "Bash", alwaysLabel: "Don't ask again for Bash" });
    // The SDK's suggestion is command-scoped; 'always' additionally adds a tool-wide allow rule so the next command
    // doesn't re-ask.
    expect(result).toMatchObject({
        behavior: "allow",
        decisionClassification: "user_permanent",
        updatedPermissions: [suggestion, { type: "addRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "session" }],
    });
});

test("a card with no SDK suggestions still offers 'always', and 'once' persists nothing", async () => {
    const { result, card } = await decide(
        { ...request, policy: { ...request.policy, permissionMode: "default" } },
        { tool: "WebFetch" },
        (event) => ({
            kind: "permission",
            requestId: event.requestId,
            decision: "once",
        }),
    );

    expect(card).toMatchObject({ alwaysLabel: "Don't ask again for WebFetch" });
    expect(result).toEqual({ behavior: "allow", updatedInput: {}, decisionClassification: "user_temporary" });
});

test("a decided card is recorded in the frame log, so a replay freezes it instead of re-offering it", async () => {
    // The frame log is what a reload replays; a decided card missing from it comes back live, with buttons on a
    // requestId the daemon no longer holds.
    const { card, frames } = await decide(
        { ...request, policy: { ...request.policy, permissionMode: "default" } },
        { tool: "WebFetch" },
        (event) => ({
            kind: "permission",
            requestId: event.requestId,
            decision: "once",
        }),
    );

    expect(frames.filter((frame) => frame.kind === "resolved")).toEqual([
        { kind: "resolved", requestId: card.requestId, reply: { kind: "permission", requestId: card.requestId, decision: "once" } },
    ]);
    // The resolved frame lands after the card it settles, so replay never shows it before the card exists.
    expect(frames.findIndex((frame) => frame.kind === "resolved")).toBeGreaterThan(frames.findIndex((frame) => frame.kind === "permission"));
});

test("an approved plan executes with permissions bypassed, whatever the turn planned from", async () => {
    const approve = (event: DecidableCard): AgentReply => ({ kind: "plan", requestId: event.requestId, approve: true });

    // Approving a plan always executes with permissions bypassed, whatever mode the turn planned from; the container is
    // the isolation boundary either way.
    for (const permissionMode of PermissionModeSchema.options) {
        const { result, frames } = await decide(
            { ...request, policy: { ...request.policy, permissionMode } },
            { tool: "ExitPlanMode", prose: "# Plan" },
            approve,
        );
        expect(result).toMatchObject({ updatedPermissions: [{ type: "setMode", mode: "bypassPermissions", destination: "session" }] });
        // The mode frame tells the composer's pill the turn is no longer planning.
        expect(frames).toContainEqual({ kind: "mode", mode: "bypassPermissions" });
    }
});

test("ExitPlanMode uses the adjacent prose as its plan because the current SDK call has no plan input", async () => {
    const plan = "# Make rollback quiet\n\n- Collapse the recovery controls.\n- Keep updates prominent.";
    const { card } = await decide(
        { ...request, policy: { ...request.policy, permissionMode: "plan" } },
        { tool: "ExitPlanMode", prose: plan },
        (event) => ({
            kind: "plan",
            requestId: event.requestId,
            approve: true,
        }),
    );

    expect(card).toMatchObject({ kind: "plan", text: plan });
});

test("ExitPlanMode refuses to raise an empty approval card", async () => {
    // `null` matches the SDK's own canUseTool return type, as widened by the `decide` helper above.
    let result: PermissionResult | null | undefined;
    const frames = await collect({ ...request, policy: { ...request.policy, permissionMode: "plan" } }, async function* (args) {
        result = await args.options.canUseTool!("ExitPlanMode", {}, { signal: request.signal } as never);
        yield { type: "result", subtype: "success" } as SDKMessage;
    });

    expect(result).toEqual({
        behavior: "deny",
        message: "Write the complete plan in your response, then call ExitPlanMode again.",
    });
    expect(frames.some((frame) => frame.kind === "plan")).toBe(false);
});

/* Drives the gate with nothing to answer, since these turns must ask nothing. A card raised anyway is denied rather
 * than left hanging, so a regression fails the assertion instead of parking the test until it times out. */
const gated = async (
    turn: Parameters<typeof runAgent>[1],
    calls: (gate: NonNullable<Options["canUseTool"]>) => Promise<void>,
    // What the CLI streams before those calls; a mode the CLI moves itself to arrives this way and no other.
    stream: SDKMessage[] = [],
): Promise<AgentEvent[]> => {
    const frames: AgentEvent[] = [];
    const query: QueryFn = async function* (args) {
        yield* stream;
        await calls(args.options.canUseTool!);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    for await (const event of runAgent(actors, turn, query)) {
        frames.push(event);
        if (event.kind === "permission") {
            cards.resolve({ kind: "permission", requestId: event.requestId, decision: "deny" });
        }
    }
    return frames;
};

const asked = (frames: AgentEvent[]): AgentEvent[] => frames.filter((frame) => frame.kind === "permission");

test("a planning turn runs what it reaches for without asking anybody", async () => {
    let bash: PermissionResult | null | undefined;
    const frames = await gated({ ...request, policy: { ...request.policy, permissionMode: "plan" } }, async (gate) => {
        bash = await gate("Bash", { command: "git log -5" }, { signal: request.signal } as never);
    });

    // The command the CLI would have prompted about in any other mode runs as written.
    expect(bash).toEqual({ behavior: "allow", updatedInput: { command: "git log -5" } });
    expect(asked(frames)).toEqual([]);
});

test("a planning turn's write is refused to the model rather than raised at the user", async () => {
    let edit: PermissionResult | null | undefined;
    const frames = await gated({ ...request, policy: { ...request.policy, permissionMode: "plan" } }, async (gate) => {
        edit = await gate("Edit", { file_path: "src/app.ts" }, { signal: request.signal } as never);
    });

    // The refusal names the way out, so the model finishes the plan instead of retrying the write.
    expect(edit).toMatchObject({ behavior: "deny", message: expect.stringContaining("ExitPlanMode") });
    expect(asked(frames)).toEqual([]);
});

test("a planning turn may write its plan file, and nothing that only starts out looking like one", async () => {
    const plans = `${homedir()}/.claude/plans`;
    const decisions: (PermissionResult | null)[] = [];
    const frames = await gated({ ...request, policy: { ...request.policy, permissionMode: "plan" } }, async (gate) => {
        decisions.push(await gate("Write", { file_path: `${plans}/wiggly-spring.md`, content: "# Plan" }, { signal: request.signal } as never));
        decisions.push(await gate("Edit", { file_path: `${plans}/wiggly-spring.md` }, { signal: request.signal } as never));
        decisions.push(await gate("Write", { file_path: `${plans}/../projects/x.md` }, { signal: request.signal } as never));
    });

    expect(decisions[0]).toMatchObject({ behavior: "allow" });
    expect(decisions[1]).toMatchObject({ behavior: "allow" });
    expect(decisions[2]).toMatchObject({ behavior: "deny" });
    expect(asked(frames)).toEqual([]);
});

test("the agent entering plan mode mid-turn puts the rest of the turn on the planning posture", async () => {
    const decisions: (PermissionResult | null)[] = [];
    // Starts in the mode that asks per tool: without the posture following the agent, the Bash call raises a card.
    const frames = await gated({ ...request, policy: { ...request.policy, permissionMode: "default" } }, async (gate) => {
        decisions.push(await gate("EnterPlanMode", {}, { signal: request.signal } as never));
        decisions.push(await gate("Bash", { command: "rg todo" }, { signal: request.signal } as never));
        decisions.push(await gate("Write", { file_path: "src/new.ts" }, { signal: request.signal } as never));
    });

    expect(decisions[1]).toMatchObject({ behavior: "allow" });
    expect(decisions[2]).toMatchObject({ behavior: "deny" });
    expect(asked(frames)).toEqual([]);
});

// The CLI runs its own mode tool without asking, so a turn that starts anywhere but plan never sees EnterPlanMode at
// the gate: the assistant message is the whole signal.
const ENTERS_PLAN_MODE = {
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "call-enter-plan", name: "EnterPlanMode", input: {} }] },
} as SDKMessage;

test("a session the CLI moves into plan mode stops asking, though the gate was never called for EnterPlanMode", async () => {
    const decisions: (PermissionResult | null)[] = [];
    const frames = await gated(
        // Launched on the mode that asks nothing, which is how the CLI comes to gate tools at all: it only started
        // consulting canUseTool because the session itself moved to plan.
        { ...request, policy: { ...request.policy, permissionMode: "bypassPermissions" } },
        async (gate) => {
            decisions.push(await gate("Bash", { command: "rg todo" }, { signal: request.signal } as never));
            decisions.push(await gate("Write", { file_path: "src/new.ts" }, { signal: request.signal } as never));
        },
        [ENTERS_PLAN_MODE],
    );

    expect(frames).toContainEqual({ kind: "mode", mode: "plan" });
    expect(decisions[0]).toEqual({ behavior: "allow", updatedInput: { command: "rg todo" } });
    // Plan's promise survives the move: the write is refused to the model, not carded at the user.
    expect(decisions[1]).toMatchObject({ behavior: "deny", message: expect.stringContaining("ExitPlanMode") });
    expect(asked(frames)).toEqual([]);
});

test("Manual is the only posture that raises a card: the sandbox is the boundary in the others", async () => {
    const carded: PermissionMode[] = [];
    for (const permissionMode of PermissionModeSchema.options) {
        const frames = await gated({ ...request, policy: { ...request.policy, permissionMode } }, async (gate) => {
            await gate("Bash", { command: "pnpm install" }, { signal: request.signal } as never);
        });
        if (asked(frames).length > 0) {
            carded.push(permissionMode);
        }
    }

    expect(carded).toEqual(["default"]);
});

// Plan approval rebases onto today's main line before the agent builds; these tests own WHEN the rebase fires.
// Shape of what resync returns: only the summary line is exposed to the reader.
const parkedSync = { kind: "worktree" as const, branch: "agent/c1", base: "abc1234", sync: { commits: 2, blocked: [] } };

test("an approved plan rebases the branch and announces it to the transcript alone", async () => {
    withoutTmux();
    const steering = new SteeringQueue();
    let calls = 0;
    const { frames } = await decide(
        {
            ...request,
            spec: { ...request.spec, steering },
            hooks: {
                ...request.hooks,
                resync: async () => {
                    calls += 1;
                    return parkedSync;
                },
            },
        },
        { tool: "ExitPlanMode", prose: "# Plan" },
        (event) => ({ kind: "plan", requestId: event.requestId, approve: true }),
    );

    expect(calls).toBe(1);
    // The worktree frame lands after the card it settles, not at the top of the turn.
    expect(frames.filter((frame) => frame.kind === "worktree")).toEqual([parkedSync]);
    expect(frames.findIndex((frame) => frame.kind === "worktree")).toBeGreaterThan(frames.findIndex((frame) => frame.kind === "resolved"));
    // No preamble frame: the model was given no words about the rebase to relay.
    expect(frames.some((frame) => frame.kind === "preamble")).toBe(false);
    // The steering queue, the only channel back to the model here, stays empty.
    expect(steering.delivered).toBe(0);
});

// A rejected plan must not rebase: that would move work the user just declined.
test("a rejected plan leaves the branch alone", async () => {
    withoutTmux();
    let calls = 0;
    await decide(
        {
            ...request,
            hooks: {
                ...request.hooks,
                resync: async () => {
                    calls += 1;
                    return parkedSync;
                },
            },
        },
        { tool: "ExitPlanMode", prose: "# Plan" },
        (event) => ({ kind: "plan", requestId: event.requestId, approve: false, feedback: "not yet" }),
    );

    expect(calls).toBe(0);
});

// A branch already current gets no worktree frame and no steering message.
test("an approved plan on a current branch says nothing", async () => {
    withoutTmux();
    const steering = new SteeringQueue();
    const { frames } = await decide(
        { ...request, spec: { ...request.spec, steering }, hooks: { ...request.hooks, resync: async () => undefined } },
        { tool: "ExitPlanMode", prose: "# Plan" },
        (event) => ({
            kind: "plan",
            requestId: event.requestId,
            approve: true,
        }),
    );

    expect(frames.some((frame) => frame.kind === "worktree")).toBe(false);
    expect(steering.delivered).toBe(0);
});

// A running subagent edits files on its own; rebasing under it can swap files mid-read or sweep a half-written file
// into the commit, so the rebase waits until it settles.
test("a subagent still running holds the rebase off", async () => {
    withoutTmux();
    resetSubagents(actors);
    const conversationId = "c-parked";
    let calls = 0;
    noteSubagentTask(
        { conversationId, conversations: actors, subagentsDir: undefined },
        { subtype: "task_started", task_id: "task-park", tool_use_id: "agent-1", description: "port the tests", subagent_type: "general-purpose" },
    );

    await decide(
        {
            ...request,
            spec: { ...request.spec, conversationId },
            policy: { ...request.policy, permissionMode: "bypassPermissions" as const },
            hooks: {
                ...request.hooks,
                resync: async () => {
                    calls += 1;
                    return parkedSync;
                },
            },
        },
        { tool: "ExitPlanMode", prose: "# Plan" },
        (event) => ({ kind: "plan", requestId: event.requestId, approve: true }),
    );

    expect(calls).toBe(0);
    // Once the subagent settles, the same approval takes the rebase it skipped before.
    noteSubagentTask(
        { conversationId, conversations: actors, subagentsDir: undefined },
        { subtype: "task_updated", task_id: "task-park", patch: { status: "completed" } },
    );
    await decide(
        {
            ...request,
            spec: { ...request.spec, conversationId },
            policy: { ...request.policy, permissionMode: "bypassPermissions" as const },
            hooks: {
                ...request.hooks,
                resync: async () => {
                    calls += 1;
                    return parkedSync;
                },
            },
        },
        { tool: "ExitPlanMode", prose: "# Plan" },
        (event) => ({ kind: "plan", requestId: event.requestId, approve: true }),
    );
    expect(calls).toBe(1);
});

// A plan approval must succeed even when resync throws: a git failure must not turn the user's answer into a failure or
// an unrebased branch reported as approved.
test("a plan approval survives a sync that fails", async () => {
    withoutTmux();
    const { result } = await decide(
        {
            ...request,
            policy: { ...request.policy, permissionMode: "bypassPermissions" as const },
            hooks: {
                ...request.hooks,
                resync: async () => {
                    throw new Error("git exploded");
                },
            },
        },
        { tool: "ExitPlanMode", prose: "# Plan" },
        (event) => ({ kind: "plan", requestId: event.requestId, approve: true }),
    );

    expect(result).toMatchObject({ behavior: "allow", updatedPermissions: [{ type: "setMode", mode: "bypassPermissions" }] });
});

// A permission answer never resyncs: the tool call was computed against the tree as it was; moving files under an
// approved Edit would break it.
test("a permission answer never moves the branch", async () => {
    withoutTmux();
    let calls = 0;
    await decide(
        {
            ...request,
            policy: { ...request.policy, permissionMode: "default" as const },
            hooks: {
                ...request.hooks,
                resync: async () => {
                    calls += 1;
                    return parkedSync;
                },
            },
        },
        { tool: "Bash", input: { command: "pnpm test" } },
        (event) => ({ kind: "permission", requestId: event.requestId, decision: "once" }),
    );

    expect(calls).toBe(0);
});

// Hitting the iteration cap is coded as 'turn-cap', distinct from an unclassified failure downstream can't handle.
test("a turn that hits the iteration cap becomes a coded error followed by done", async () => {
    const events = await collect(request, fakeQuery({ type: "result", subtype: "error_max_turns", session_id: "s" }));
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "turn-cap", message: "agent did not complete (error_max_turns)" },
        { kind: "done" },
    ]);
});

test("any other non-success result is the harness failing, and says so", async () => {
    const events = await collect(request, fakeQuery({ type: "result", subtype: "error_during_execution", session_id: "s" }));
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "harness-incomplete", message: "agent did not complete (error_during_execution)" },
        { kind: "done" },
    ]);
});

// The CLI's category says only that a request was rate-limited (limit-cause.ts): its words say whether a plan ran out.
test("a rate_limit assistant error is tagged with a code and a human message, not a bare crash line", async () => {
    // The CLI's own sentence for a spent window, as the title namer's suite has it (title-namer.test.ts).
    const spent = "You've hit your session limit · resets 11:50pm (UTC)";
    const events = await collect(
        request,
        fakeQuery({ type: "assistant", session_id: "s", error: "rate_limit", message: { content: [{ type: "text", text: spent }] } }),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        {
            kind: "error",
            code: "rate_limit",
            message: "Claude usage limit reached. Send again once it resets.",
            own: true,
        },
        { kind: "done" },
    ]);
    // With no words at all, nothing shows an allowance spent: a throttle, said in the sandbox's own words.
    const bare = await collect(request, fakeQuery({ type: "assistant", session_id: "s", error: "rate_limit", message: { content: [] } }));
    expect(bare.filter((event) => event.kind === "error")).toEqual([
        {
            kind: "error",
            code: "provider-outage",
            throttle: true,
            message: expect.stringMatching(/^The provider is rate-limiting this model for now/u),
            own: true,
        },
    ]);
});

test("a non-rate-limit assistant error with no explanation falls back to its bare category", async () => {
    const events = await collect(request, fakeQuery({ type: "assistant", session_id: "s", error: "unknown", message: { content: [] } }));
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "error", message: "agent error: unknown" }, { kind: "done" }]);
});

// An org-disabled Claude Code seat is coded claude-not-entitled, not claude-token-refused: no re-minted token restores
// a revoked seat.
test("a revoked Claude Code seat is coded as its own refusal, not as a credential to re-mint", async () => {
    const seat =
        "Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access";
    const events = await collect(
        request,
        fakeQuery({ type: "assistant", session_id: "s", error: "unknown", message: { content: [{ type: "text", text: seat }] } }),
    );
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "error", code: "claude-not-entitled", message: seat }, { kind: "done" }]);
});

// A routed provider's spent-plan 403 matches the CLI's own auth-failure prefix; coded rate_limit rather than a
// credential to reconnect, keeping the provider's sentence.
test("a routed provider's spent plan is coded as a limit, not as a credential to reconnect", async () => {
    const kimi =
        "Failed to authenticate. API Error: 403 You've reached your usage limit for this billing cycle. Your quota will be refreshed in the next cycle.";
    const events = await collect(
        request,
        fakeQuery({ type: "assistant", session_id: "s", error: "unknown", message: { content: [{ type: "text", text: kimi }] } }),
    );
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "error", code: "rate_limit", message: kimi }, { kind: "done" }]);
});

// A genuinely revoked token still needs re-minting, not a rate-limit reset that will never arrive.
test("a genuinely revoked credential still reads as one to re-mint", async () => {
    const revoked = "Failed to authenticate. API Error: 401 OAuth access token has been revoked";
    const events = await collect(
        request,
        fakeQuery({ type: "assistant", session_id: "s", error: "unknown", message: { content: [{ type: "text", text: revoked }] } }),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "claude-token-refused", message: revoked },
        { kind: "done" },
    ]);
});

// The CLI's category decides a refused credential and a disabled seat whatever its sentence says: it words a 401 its
// own way per credential and per mode ("Please run /login · …" at a terminal, "Invalid API key · …" for a key).
test("the CLI's own category codes a refused credential or a disabled seat, worded however it likes", async () => {
    const assistant = (error: string, text: string) =>
        fakeQuery({ type: "assistant", session_id: "s", error, message: { content: [{ type: "text", text }] } });
    const login = "Please run /login · API Error: 401 Invalid bearer token";
    expect(await collect(request, assistant("authentication_failed", login))).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "claude-token-refused", message: login },
        { kind: "done" },
    ]);
    const seat = "Claude Code is switched off for this organization";
    expect(await collect(request, assistant("oauth_org_not_allowed", seat))).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "claude-not-entitled", message: seat },
        { kind: "done" },
    ]);
    // A spent plan behind a 403 still reads as the limit it is: the category cannot tell it from a dead credential.
    const kimi = "Failed to authenticate. API Error: 403 You've reached your usage limit for this billing cycle.";
    expect(await collect(request, assistant("authentication_failed", kimi))).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "rate_limit", message: kimi },
        { kind: "done" },
    ]);
});

// A chat on an API key whose key was removed from its endpoint while it waited: the turn goes out with no key, and the
// CLI's "Not logged in" read as a Claude sign-in to reconnect, on a chat that has none (2026-11-07). Said as the key.
test("a routed turn sent with no key is refused as the missing key, never as a sign-in to reconnect", async () => {
    const said = "Not logged in · Please run /login";
    const refused = fakeQuery({
        type: "assistant",
        session_id: "s",
        error: "authentication_failed",
        message: { content: [{ type: "text", text: said }] },
    });
    const keyless = {
        ...request,
        spec: { ...request.spec, model: "claude-opus-5-5" },
        credential: { kind: "routed" as const, baseUrl: "https://api.anthropic.com", authToken: "" },
    };
    const events = await collect(keyless, refused);
    expect(events).toContainEqual(
        expect.objectContaining({ kind: "error", code: "key-refused", message: expect.stringContaining("No API key is set") }),
    );
    // A key that is there and refused stays the credential refusal it was.
    const keyed = { ...keyless, credential: { ...keyless.credential, authToken: "sk-ant-1" } };
    expect(
        await collect(
            keyed,
            fakeQuery({ type: "assistant", session_id: "s", error: "authentication_failed", message: { content: [{ type: "text", text: said }] } }),
        ),
    ).toContainEqual(expect.objectContaining({ kind: "error", code: "claude-token-refused" }));
    // A key the vendor refused is the key: no re-mint brings it back, and the sign-in it is filed under is the way on.
    const dead = "Failed to authenticate. API Error: 401 invalid x-api-key";
    expect(
        await collect(
            keyed,
            fakeQuery({ type: "assistant", session_id: "s", error: "authentication_failed", message: { content: [{ type: "text", text: dead }] } }),
        ),
    ).toContainEqual(expect.objectContaining({ kind: "error", code: "key-refused", own: true, message: expect.stringContaining("refused the API key") }));
});

// 5xx/socket failures (server_error) and pre-retry capacity refusals (overloaded) are both coded provider-outage,
// classified by category rather than wording that changes across CLI releases.
test("a server_error is coded as a provider outage, keeping the provider's own sentence", async () => {
    const outage = "API Error: 500 Internal server error. This is a server-side issue, usually temporary — try again in a moment.";
    const events = await collect(
        request,
        fakeQuery({ type: "assistant", session_id: "s", error: "server_error", message: { content: [{ type: "text", text: outage }] } }),
    );
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "error", code: "provider-outage", message: outage }, { kind: "done" }]);
});

// The only 4xx coded as an outage: it names a parameter this client never sends, so retrying is safe, unlike other 4xx
// which would loop.
test("a refused parameter nothing here sends is coded as an outage, though it arrives as a 400", async () => {
    const refusal =
        'API Error: 400 {"error":{"type":"invalid_request_error","code":"invalid_parameter","message":"prompt_cache_retention is not supported on this model","param":"prompt_cache_retention"}}';
    const events = await collect(
        request,
        fakeQuery({ type: "assistant", session_id: "s", error: "unknown", message: { content: [{ type: "text", text: refusal }] } }),
    );
    const failure = events.find((event) => event.kind === "error") as { code?: string; message: string } | undefined;
    expect(failure?.code).toBe("provider-outage");
    // The provider's sentence is kept verbatim; only the fact the reader can't check is added.
    expect(failure?.message).toMatch(/prompt_cache_retention.*not supported/i);
});

test("a 529 at capacity is the same condition as a 500: one code covers both", async () => {
    const overloaded = "API Error: Repeated 529 Overloaded errors. The API is at capacity — this is usually temporary. Try again in a moment.";
    const events = await collect(
        request,
        fakeQuery({ type: "assistant", session_id: "s", error: "overloaded", message: { content: [{ type: "text", text: overloaded }] } }),
    );
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "error", code: "provider-outage", message: overloaded }, { kind: "done" }]);
});

// An in-turn retry is a live turn, not a hang: surfaced as a waiting status so the user doesn't Stop it and lose the
// work mid-retry.
test("an in-turn retry surfaces as a waiting status with its own next-attempt clock, not an error", async () => {
    const events = await collect(
        request,
        fakeQuery({
            type: "system",
            subtype: "api_retry",
            session_id: "s",
            attempt: 3,
            max_retries: 300,
            retry_delay_ms: 45_000,
            error_status: 529,
            error: "overloaded",
        }),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        // 300 is the harness's retry budget; the daemon honours only 8, and the wire reports the honoured number.
        { kind: "provider_retry", attempt: 3, maxAttempts: 8, nextAttemptAt: expect.any(Number), status: 529 },
        { kind: "done" },
    ]);
});

// A transport failure has no HTTP status; the frame omits it rather than inventing one the client would render as if
// the provider had answered.
test("a retry with no HTTP status behind it omits the status instead of faking one", async () => {
    const events = await collect(
        request,
        fakeQuery({
            type: "system",
            subtype: "api_retry",
            session_id: "s",
            attempt: 1,
            max_retries: 300,
            retry_delay_ms: 1_000,
            error_status: null,
            error: "server_error",
        }),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "provider_retry", attempt: 1, maxAttempts: 8, nextAttemptAt: expect.any(Number) },
        { kind: "done" },
    ]);
});

// Past the in-turn retry bound the turn ends as an outage instead of spinning through all 300 harness retries; the
// breaker and resume scheduler take over from there.
test("a retry storm past the in-turn bound ends the turn as an outage rather than spinning on", async () => {
    const events = await collect(
        request,
        fakeQuery(
            {
                type: "system",
                subtype: "api_retry",
                session_id: "s",
                attempt: 8,
                max_retries: 300,
                retry_delay_ms: 1_000,
                error_status: 500,
                error: "server_error",
            },
            // Never reached: the stream ends here, so the CLI isn't left retrying behind a card that already settled.
            { type: "stream_event", session_id: "s", event: { type: "content_block_delta", delta: { type: "text_delta", text: "never" } } },
        ),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "provider-outage", message: expect.stringMatching(/8.*500|500.*8/), own: true },
        { kind: "done" },
    ]);
});

// The CLI is still sleeping out its backoff when the stream ends on a spent allowance; left alone, the SDK's close waits
// its 2 s stdin grace before killing it, and the chat's loader sits under the refusal that whole time. A native turn's
// delay is the provider's own word for when to ask again, here the rest of a window hours out.
test("a spent allowance ending the stream interrupts the CLI's backoff rather than waiting out its close", async () => {
    withoutTmux();
    const interrupts: string[] = [];
    const queryFn: QueryFn = () =>
        Object.assign(
            (async function* () {
                // SAFETY: the fields the fold reads off an api_retry, as the CLI sends them.
                yield {
                    type: "system",
                    subtype: "api_retry",
                    session_id: "s",
                    attempt: 1,
                    max_retries: 10,
                    retry_delay_ms: 3 * 3_600_000,
                    error_status: 429,
                    error: "rate_limit",
                } as SDKMessage;
            })(),
            {
                interrupt: async () => {
                    interrupts.push("interrupt");
                    return undefined;
                },
            },
        );
    const events = await collect(request, queryFn);
    expect(events).toContainEqual(expect.objectContaining({ kind: "error", code: "rate_limit" }));
    expect(interrupts).toEqual(["interrupt"]);
});

/* 2026-11-19: every rate-limited retry ended the turn as a spent allowance, and the classifier filed it so, holding a
   native Claude account spent for an API 429 that lifted in seconds. A native turn's wait no longer than a retry's
   horizon is the provider slowing requests down: ridden out live, as any retry is, and past the in-turn bound an outage
   marked as the throttle it was, never a spent allowance. */
test("a rate-limited retry with a short wait is ridden out live, not ended as a spent allowance", async () => {
    const throttled = {
        type: "system",
        subtype: "api_retry",
        session_id: "s",
        max_retries: 10,
        retry_delay_ms: 2_000,
        error_status: 429,
        error: "rate_limit",
    } as const;
    const events = await collect(request, fakeQuery({ ...throttled, attempt: 1 }));
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "provider_retry", attempt: 1, maxAttempts: 8, nextAttemptAt: expect.any(Number), status: 429 },
        { kind: "done" },
    ]);
    const storm = await collect(request, fakeQuery({ ...throttled, attempt: 8 }));
    expect(storm.filter((event) => event.kind === "error")).toEqual([
        {
            kind: "error",
            code: "provider-outage",
            throttle: true,
            message: expect.stringMatching(/rate-limited 8 requests.*HTTP 429.*nothing it said shows an allowance spent/u),
            own: true,
        },
    ]);
});

test("a retry storm short of the bound is still absorbed in place: the turn keeps its session and says so", async () => {
    const events = await collect(
        request,
        fakeQuery({
            type: "system",
            subtype: "api_retry",
            session_id: "s",
            attempt: 7,
            max_retries: 300,
            retry_delay_ms: 1_000,
            error_status: 500,
            error: "server_error",
        }),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "provider_retry", attempt: 7, maxAttempts: 8, nextAttemptAt: expect.any(Number), status: 500 },
        { kind: "done" },
    ]);
});

test("a free-trial retry ends immediately with trial-specific recovery instead of starting a long provider wait", async () => {
    const events = await collect(
        { ...request, credential: { kind: "trial", baseUrl: "http://127.0.0.1:8788", authToken: "local" } },
        fakeQuery(
            {
                type: "system",
                subtype: "api_retry",
                session_id: "s",
                attempt: 1,
                max_retries: 10,
                retry_delay_ms: 1_000,
                error_status: 502,
                error: "server_error",
            },
            { type: "stream_event", session_id: "s", event: { type: "content_block_delta", delta: { type: "text_delta", text: "never" } } },
        ),
    );

    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "trial-unavailable", message: expect.stringMatching(/free usage is used up/i), own: true },
        { kind: "done" },
    ]);
});

test("a free-trial rate limit names the trial allowance and never Claude", async () => {
    const events = await collect(
        { ...request, credential: { kind: "trial", baseUrl: "http://127.0.0.1:8788", authToken: "local" } },
        fakeQuery({
            type: "system",
            subtype: "api_retry",
            session_id: "s",
            attempt: 1,
            max_retries: 10,
            retry_delay_ms: 1_000,
            error_status: 429,
            error: "rate_limit",
        }),
    );

    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "trial-exhausted", message: expect.stringMatching(/free usage is used up/i), own: true },
        { kind: "done" },
    ]);
    expect(events.map((event) => JSON.stringify(event)).join(` `)).not.toContain(`Claude`);
});

test("a deterministic free-trial model refusal keeps the upstream detail and suggests another model", async () => {
    const explained = `API Error: 400 This model only supports the Interactions API`;
    const events = await collect(
        { ...request, credential: { kind: "trial", baseUrl: "http://127.0.0.1:8788", authToken: "local" } },
        fakeQuery({ type: "assistant", session_id: "s", error: "unknown", message: { content: [{ type: "text", text: explained }] } }),
    );

    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        {
            kind: "error",
            code: "trial-model-unavailable",
            message: expect.stringMatching(/Interactions API.*Choose another model/),
        },
        { kind: "done" },
    ]);
});

test("a usage-limit retry parks the turn at its reset instead of masquerading as a provider outage", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-30T20:00:00.000Z"));
    try {
        const events = await collect(
            request,
            fakeQuery(
                {
                    type: "system",
                    subtype: "api_retry",
                    session_id: "s",
                    attempt: 1,
                    max_retries: 300,
                    retry_delay_ms: 15 * 60_000,
                    error_status: 429,
                    error: "rate_limit",
                },
                // Returning on the retry closes the SDK iterator so the exhausted turn stops instead of spinning.
                { type: "stream_event", session_id: "s", event: { type: "content_block_delta", delta: { type: "text_delta", text: "never" } } },
            ),
        );
        expect(events).toEqual([
            { kind: "session", sessionId: "s" },
            {
                kind: "error",
                code: "rate_limit",
                message: expect.stringMatching(/usage limit/i),
                own: true,
                resetsAt: Date.parse("2026-07-30T20:15:00.000Z") / 1000,
            },
            { kind: "done" },
        ]);
    } finally {
        jest.useRealTimers();
    }
});

// Ten children that had worked fifty minutes each were filed at no tokens (2026-10-20): the CLI the limit cut off never
// sent its result, so its turn's whole spend went unaccounted. What its messages reported is said as the turn's usage.
test("a stream a usage limit cuts off still reports what its messages spent, helpers' included", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-30T20:00:00.000Z"));
    const usage = (output: number) => ({ input_tokens: 3, output_tokens: output, cache_read_input_tokens: 1_000, cache_creation_input_tokens: 200 });
    try {
        const events = await collect(
            request,
            fakeQuery(
                // One message read twice as its output grew, and one of a helper's: counted as 3+200 in, 70 out.
                { type: "assistant", session_id: "s", parent_tool_use_id: null, message: { id: "m1", content: [], usage: usage(40) } },
                { type: "assistant", session_id: "s", parent_tool_use_id: null, message: { id: "m1", content: [], usage: usage(60) } },
                { type: "assistant", session_id: "s", parent_tool_use_id: "toolu_helper", message: { id: "m2", content: [], usage: usage(10) } },
                {
                    type: "system",
                    subtype: "api_retry",
                    session_id: "s",
                    attempt: 1,
                    max_retries: 300,
                    retry_delay_ms: 15 * 60_000,
                    error_status: 429,
                    error: "rate_limit",
                },
                { type: "stream_event", session_id: "s", event: { type: "content_block_delta", delta: { type: "text_delta", text: "never" } } },
            ),
        );
        expect(events.filter((event) => event.kind === "usage")).toEqual([
            { kind: "usage", inputTokens: 6, outputTokens: 70, cacheReadTokens: 2_000, cacheCreationTokens: 400, stream: expect.any(String) },
        ]);
        // What a stream cut off whole would still have said: each message's running total, as it was counted.
        expect(events.filter((event) => event.kind === "spend").map(({ inputTokens, outputTokens }) => [inputTokens, outputTokens])).toEqual([
            [3, 40],
            [3, 60],
            [6, 70],
        ]);
    } finally {
        jest.useRealTimers();
    }
});

test("a stream whose result accounted for its messages owes nothing more", async () => {
    const events = await collect(
        request,
        fakeQuery(
            {
                type: "assistant",
                session_id: "s",
                parent_tool_use_id: null,
                message: { id: "m1", content: [], usage: { input_tokens: 5, output_tokens: 9 } },
            },
            {
                type: "result",
                subtype: "success",
                session_id: "s",
                usage: { input_tokens: 5, output_tokens: 9 },
                total_cost_usd: 0.01,
                modelUsage: {},
            },
        ),
    );
    expect(events.filter((event) => event.kind === "usage")).toEqual([expect.objectContaining({ kind: "usage", inputTokens: 5, outputTokens: 9 })]);
});

// Routed 429s must use the recorded vendor quota's reset, not the SDK's own backoff delay.
const retryFrame = { type: "system", subtype: "api_retry", session_id: "s", attempt: 1, max_retries: 300, error_status: 429 } as const;

test("a routed usage-limit retry names the vendor that refused and takes its reset from that vendor's quota, not the harness backoff", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-31T15:32:33.000Z"));
    const reopensAt = Date.parse("2026-08-06T09:57:46.000Z") / 1000;
    try {
        const vendor = "Google";
        const pool = "Claude and GPT models";
        const spent = 31;
        const events = await collect(
            {
                ...request,
                credential: {
                    kind: "routed",
                    baseUrl: "http://127.0.0.1:8788",
                    authToken: "local",
                    allowance: {
                        vendor,
                        capacity: async () => ({ kind: "spent", accounts: spent, pool, reopensAt }),
                    },
                },
            },
            fakeQuery({ ...retryFrame, retry_delay_ms: 620, error: "rate_limit" }),
        );
        const failure = events.find((event) => event.kind === "error") as { message: string; resetsAt: number } | undefined;
        expect(failure?.message).toContain(vendor);
        expect(failure?.message).toContain(pool);
        expect(failure?.message).toContain(String(spent));
        expect(failure?.resetsAt).toBe(reopensAt);
        expect(events.at(-1)).toEqual({ kind: "done" });
    } finally {
        jest.useRealTimers();
    }
});

// A refusal while an account may still serve the model is not a spent pool: the gateway places each request on an
// account of its own, so one refused account isn't exhaustion. Nor is one with no reading on file. Neither ends the turn
// as a spent allowance: the loop rides it out, its retries going to the accounts that serve, and no reset is invented
// from the SDK's backoff (2026-11-19: each used to end the turn coded `rate_limit`, filed against the provider).
test.each([
    ["an account still able to serve", { kind: "serving", serving: 1, accounts: 31 }],
    ["no quota reading on file", { kind: "unknown" }],
] as const)("a routed rate-limited retry with %s is ridden out, not ended as a spent allowance", async (_case, capacity) => {
    const events = await collect(
        {
            ...request,
            credential: {
                kind: "routed",
                baseUrl: "http://127.0.0.1:8788",
                authToken: "local",
                allowance: { vendor: "Google", capacity: async () => capacity },
            },
        },
        fakeQuery({ ...retryFrame, retry_delay_ms: 620, error: "rate_limit" }),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "provider_retry", attempt: 1, maxAttempts: 8, nextAttemptAt: expect.any(Number), status: 429 },
        { kind: "done" },
    ]);
});

// A translator's own model_cooldown reset_seconds (from its scheduler) overrides the recorded quota snapshot, which can
// be stale.
test("a routed refusal takes the translator's own reset_seconds over the recorded quota", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-31T15:32:33.000Z"));
    try {
        const events = await collect(
            {
                ...request,
                credential: {
                    kind: "routed",
                    baseUrl: "http://127.0.0.1:8788",
                    authToken: "local",
                    allowance: {
                        vendor: "Google",
                        capacity: async () => ({ kind: "spent", accounts: 31, pool: "Claude and GPT models", reopensAt: 9_999_999 }),
                    },
                },
            },
            fakeQuery({
                type: "assistant",
                session_id: "s",
                parent_tool_use_id: null,
                error: "rate_limit",
                message: {
                    content: [
                        {
                            type: "text",
                            text: 'API Error: 429 {"error":{"code":"model_cooldown","message":"All credentials for model claude-opus-4-6-thinking are cooling down","reset_seconds":40}}',
                        },
                    ],
                },
            }),
        );
        expect(events).toEqual([
            { kind: "session", sessionId: "s" },
            {
                kind: "error",
                code: "rate_limit",
                message: expect.stringContaining("Google usage limit reached"),
                own: true,
                resetsAt: Math.ceil(Date.parse("2026-07-31T15:32:33.000Z") / 1000) + 40,
            },
            { kind: "done" },
        ]);
    } finally {
        jest.useRealTimers();
    }
});

/* The CLI files every 429 under its `rate_limit` category, a plan run out and an API slowing requests down alike
   (limit-cause.ts). 2026-11-19: each was a spent allowance, filed against the account until something answered it. */
describe("a rate_limit assistant error is a spent allowance only on evidence", () => {
    const refusedWith = (text: string) =>
        fakeQuery({
            type: "assistant",
            session_id: "s",
            parent_tool_use_id: null,
            error: "rate_limit",
            message: { content: [{ type: "text", text }] },
        });
    const routedOn = (capacity: FleetCapacity) => ({
        ...request,
        credential: {
            kind: "routed" as const,
            baseUrl: "http://127.0.0.1:8788",
            authToken: "local",
            allowance: { vendor: "Google", capacity: async () => capacity },
        },
    });
    const errors = (events: readonly AgentEvent[]) => events.filter((event) => event.kind === "error");

    test("an API 429 on a native turn is a throttle, its words kept", async () => {
        const [failure] = errors(await collect(request, refusedWith(THROTTLE_WORDS.anthropic)));
        expect(failure).toMatchObject({ code: "provider-outage", throttle: true, message: expect.stringContaining("rate_limit_error") });
    });

    test("a routed one is a throttle while an account may serve, and spent once the records read every account spent", async () => {
        expect(errors(await collect(routedOn({ kind: "serving", serving: 2, accounts: 31 }), refusedWith(THROTTLE_WORDS.google)))).toEqual([
            expect.objectContaining({ code: "provider-outage", throttle: true }),
        ]);
        expect(errors(await collect(routedOn({ kind: "spent", accounts: 31 }), refusedWith(THROTTLE_WORDS.google)))).toEqual([
            expect.objectContaining({ code: "rate_limit", own: true }),
        ]);
    });

    test("the translator's own reset is spent past a retry's horizon, and a throttle short of it", async () => {
        const cooldown = (seconds: number) =>
            `API Error: 429 {"error":{"code":"model_cooldown","message":"${THROTTLE_WORDS.translator}","reset_seconds":${seconds}}}`;
        const serving = routedOn({ kind: "serving", serving: 2, accounts: 31 });
        expect(errors(await collect(serving, refusedWith(cooldown(1_800))))).toEqual([expect.objectContaining({ code: "rate_limit" })]);
        expect(errors(await collect(serving, refusedWith(cooldown(20))))).toEqual([
            expect.objectContaining({ code: "provider-outage", throttle: true }),
        ]);
    });
});

// A mid-session limit can arrive under a non-rate_limit category with only its sentence saying so; coded rate_limit but
// keeping that sentence, since it names the reset ours doesn't.
test("a usage-limit sentence under another error category is classified as rate_limit, keeping its own text", async () => {
    const limitText = "You've hit your session limit · resets 1:40pm (UTC)";
    const events = await collect(
        request,
        fakeQuery({ type: "assistant", session_id: "s", error: "unknown", message: { content: [{ type: "text", text: limitText }] } }),
    );
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "error", code: "rate_limit", message: limitText }, { kind: "done" }]);
});

// 'unknown' is the SDK's catch-all for every 4xx; the API's own sentence in the text block is the only useful part of
// the frame.
test("an API error surfaces the API's own sentence, not the SDK's error category", async () => {
    const apiError = "API Error: 400 output_config.effort 'max' is not supported when thinking is disabled on this model.";
    const events = await collect(
        request,
        fakeQuery({ type: "assistant", session_id: "s", error: "unknown", message: { content: [{ type: "text", text: apiError }] } }),
    );
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "error", message: apiError }, { kind: "done" }]);
});

// Uncoded, a session past its window is held as stopped and re-run on the same session, which overflows again; coded,
// the daemon re-runs it in a fresh one. The CLI's own sentences, then each routed model's words as the CLI relays them.
test.each([
    "Prompt is too long",
    "Prompt is too long · automatic compaction failed: the summary request was refused",
    "Autocompact is thrashing: the context refilled to the limit within 3 turns of the previous compact, 3 times in a row.",
    "API Error: 400 prompt is too long: 214535 tokens > 200000 maximum",
    'API Error: 400 {"error":{"type":"invalid_request_error","code":"context_length_exceeded","message":"Input tokens exceed the configured limit"}}',
    "API Error: 400 This model's maximum context length is 128000 tokens. However, your messages resulted in 130533 tokens.",
    "API Error: 400 Your input exceeds the context window of this model. Please adjust your input and try again.",
    "API Error: 400 This model's maximum prompt length is 131072 but the request contains 145312 tokens.",
    "API Error: 400 The input token count (1210004) exceeds the maximum number of tokens allowed (1048576).",
    "API Error: 400 Invalid request: Your request exceeded model token limit: 262144",
])("a session past its window is coded context-overflow, keeping the words: %s", async (explained) => {
    const events = await collect(
        request,
        fakeQuery({ type: "assistant", session_id: "s", error: "invalid_request", message: { content: [{ type: "text", text: explained }] } }),
    );
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "error", code: "context-overflow", message: explained }, { kind: "done" }]);
});

// The CLI's own verdict, for a result no recognized sentence came before: each of these ends the same session the same
// way again, the compaction breaker included (the window refilled to its limit right after each compaction).
test.each(["prompt_too_long", "blocking_limit", "rapid_refill_breaker"])("a result ending on %s is coded context-overflow", async (reason) => {
    const events = await collect(
        request,
        fakeQuery({ type: "result", subtype: "success", is_error: true, result: "context exhausted", terminal_reason: reason, session_id: "s" }),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "context-overflow", message: `agent stopped: the session no longer fits the model's context window (${reason})` },
        { kind: "done" },
    ]);
});

// The CLI says it twice, the assistant's error and then the result's ending; one failure, one frame, and no generic
// "did not complete" after it to stand as the turn's last word.
test("an overflow the assistant's error already said is not said again by the result", async () => {
    const events = await collect(
        request,
        fakeQuery(
            { type: "assistant", session_id: "s", error: "invalid_request", message: { content: [{ type: "text", text: "Prompt is too long" }] } },
            {
                type: "result",
                subtype: "error_during_execution",
                is_error: true,
                errors: ["Prompt is too long"],
                terminal_reason: "api_error",
                session_id: "s",
            },
        ),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "context-overflow", message: "Prompt is too long" },
        { kind: "done" },
    ]);
});

// Not every ending is a full window: an ordinary API failure keeps its subtype's code.
test("a failed result with another ending is still the harness failing", async () => {
    const events = await collect(
        request,
        fakeQuery({ type: "result", subtype: "error_during_execution", terminal_reason: "model_error", session_id: "s" }),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "harness-incomplete", message: "agent did not complete (error_during_execution)" },
        { kind: "done" },
    ]);
});

// The trial's catch-all names a model the trial cannot run; an outgrown session is not that, and a fresh one can hold it.
test("a trial turn past its window is an overflow, not a model the trial cannot run", async () => {
    const events = await collect(
        { ...request, credential: { kind: "trial", baseUrl: "http://127.0.0.1:8788", authToken: "local" } },
        fakeQuery({
            type: "assistant",
            session_id: "s",
            error: "invalid_request",
            message: { content: [{ type: "text", text: "Prompt is too long" }] },
        }),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "context-overflow", message: "Prompt is too long" },
        { kind: "done" },
    ]);
});

test("a rate_limit_event surfaces the subscription usage snapshot (window, utilization, reset)", async () => {
    const events = await collect(
        request,
        fakeQuery({
            type: "rate_limit_event",
            session_id: "s",
            rate_limit_info: { status: "allowed_warning", resetsAt: 1_800_000_000, rateLimitType: "five_hour", utilization: 73 },
        }),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "rate_limit_info", status: "allowed_warning", resetsAt: 1_800_000_000, rateLimitType: "five_hour", utilization: 73 },
        { kind: "done" },
    ]);
});

test("a rate_limit_event with only a status omits the optional usage fields", async () => {
    const events = await collect(request, fakeQuery({ type: "rate_limit_event", session_id: "s", rate_limit_info: { status: "allowed" } }));
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "rate_limit_info", status: "allowed" }, { kind: "done" }]);
});

// The turn ran on a stored account's OAuth token. Its pools are re-read after the turn settles, off this stream
// (run/frames/settled-usage.ts), so the stream itself never asks the usage endpoint.
const oauthRequest: HarnessRequest = { ...request, credential: { kind: "claude-oauth", token: "oat-1" } };

test("a settled OAuth turn ends on its own frames, without waiting on a plan-limit read", async () => {
    const events = await collect(oauthRequest, fakeQuery({ type: "result", subtype: "success", total_cost_usd: 0.42 }));
    expect(events).toEqual([{ kind: "usage", costUsd: 0.42 }, { kind: "done" }]);
});

test("a message_start and result surface context-window fill (input + both cache buckets) over the model's window", async () => {
    const before = Date.now();
    const events = await collect(
        request,
        fakeQuery(
            {
                type: "stream_event",
                session_id: "s",
                event: {
                    type: "message_start",
                    message: {
                        model: "claude-opus-4-8",
                        usage: { input_tokens: 40_000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 2000 },
                    },
                },
            },
            { type: "result", subtype: "success", modelUsage: { "claude-opus-4-8": { contextWindow: 200_000 } } },
        ),
    );
    // The request read 100k from cache, so it also moved the cache's clock; the instant is wall-clock and is asserted
    // against the window the call ran in rather than matched loosely.
    const [session, opening, context, done] = events;
    const { cachedAt, ...fill } = context as { cachedAt?: number };
    expect([session, opening, fill, done]).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "prompt_cache", readTokens: 100_000, writtenTokens: 2000 },
        { kind: "context_usage", tokens: 142_000, contextWindow: 200_000 },
        { kind: "done" },
    ]);
    expect(cachedAt).toBeGreaterThanOrEqual(before);
    expect(cachedAt).toBeLessThanOrEqual(Date.now());
});

// The TTL is measured, never assumed: Anthropic splits a cache write by the lifetime it went in under, so a non-zero
// 1-hour bucket says the harness asked for an hour without this daemon knowing what it asked.
test("the cache instant rides the context frame, carrying the TTL the write's own bucket names", async () => {
    const events = await collect(
        request,
        fakeQuery(
            {
                type: "stream_event",
                session_id: "s",
                event: {
                    type: "message_start",
                    message: {
                        model: "claude-opus-4-8",
                        usage: {
                            input_tokens: 10,
                            cache_read_input_tokens: 100_000,
                            cache_creation_input_tokens: 2000,
                            cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 2000 },
                        },
                    },
                },
            },
            { type: "result", subtype: "success", modelUsage: { "claude-opus-4-8": { contextWindow: 200_000 } } },
        ),
    );
    expect(events[2]).toMatchObject({ kind: "context_usage", cacheTtlMs: 60 * 60 * 1000 });
});

// Caching switched off (DISABLE_PROMPT_CACHING) reads as a request that touched no cache: there is no entry to expire,
// so publishing an instant would start a countdown on nothing.
test("a request that touched no cache moves no clock", async () => {
    const events = await collect(
        request,
        fakeQuery(
            {
                type: "stream_event",
                session_id: "s",
                event: {
                    type: "message_start",
                    message: {
                        model: "claude-opus-4-8",
                        usage: { input_tokens: 142_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
                    },
                },
            },
            { type: "result", subtype: "success", modelUsage: { "claude-opus-4-8": { contextWindow: 200_000 } } },
        ),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "prompt_cache", readTokens: 0, writtenTokens: 0 },
        { kind: "context_usage", tokens: 142_000, contextWindow: 200_000 },
        { kind: "done" },
    ]);
});

// A subagent works a prefix of its own: its entry expiring costs this conversation nothing, and letting it set the
// clock would start a countdown the main thread's own cache does not answer to.
test("a subagent's request is not this conversation's cache", async () => {
    const events = await collect(
        request,
        fakeQuery(
            {
                type: "stream_event",
                session_id: "s",
                parent_tool_use_id: "toolu_child",
                event: {
                    type: "message_start",
                    message: {
                        model: "claude-opus-4-8",
                        usage: { input_tokens: 40_000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 2000 },
                    },
                },
            },
            { type: "result", subtype: "success", modelUsage: { "claude-opus-4-8": { contextWindow: 200_000 } } },
        ),
    );
    // The fill itself is still the subagent's own request, as before; only the cache clock is withheld.
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "context_usage", tokens: 142_000, contextWindow: 200_000 },
        { kind: "done" },
    ]);
});

test("the result usage frame carries token counts and prompt-cache buckets", async () => {
    const events = await collect(
        request,
        fakeQuery({
            type: "result",
            subtype: "success",
            total_cost_usd: 0.42,
            usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 3000 },
            modelUsage: {},
        }),
    );
    expect(events).toEqual([
        { kind: "usage", costUsd: 0.42, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 90_000, cacheCreationTokens: 3000 },
        { kind: "done" },
    ]);
});

test("no context_usage is emitted when the result carries no context window", async () => {
    const events = await collect(
        request,
        fakeQuery(
            { type: "stream_event", session_id: "s", event: { type: "message_start", message: { model: "m", usage: { input_tokens: 1000 } } } },
            { type: "result", subtype: "success", modelUsage: {} },
        ),
    );
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "prompt_cache", readTokens: 0, writtenTokens: 0 }, { kind: "done" }]);
});

// What a resume found in the cache is known at its first request, not at the turn's end: sent then, and kept on the bill.
test("the first main-thread request's cache reading goes out at once and rides the usage frame", async () => {
    const start = (read: number, written: number) => ({
        type: "stream_event",
        session_id: "s",
        event: {
            type: "message_start",
            message: { model: "m", usage: { input_tokens: 10, cache_read_input_tokens: read, cache_creation_input_tokens: written } },
        },
    });
    const events = await collect(
        request,
        fakeQuery(start(250_000, 1_500), start(251_500, 900), {
            type: "result",
            subtype: "success",
            usage: { input_tokens: 20, output_tokens: 5, cache_read_input_tokens: 501_500, cache_creation_input_tokens: 2_400 },
            modelUsage: {},
        }),
    );
    expect(events.filter((event) => event.kind === "prompt_cache")).toEqual([{ kind: "prompt_cache", readTokens: 250_000, writtenTokens: 1_500 }]);
    expect(events.find((event) => event.kind === "usage")).toMatchObject({ openingCacheReadTokens: 250_000, openingCacheCreationTokens: 1_500 });
});

// Everything a refresh changes must stay off the prompt: an unsaved fork, one answer, no tool, no hook.
test("a cache refresh forks its session unsaved, answers once, refuses every tool and runs no hooks", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as unknown as SDKMessage;
    };
    await collect({ ...request, policy: { ...request.policy, keepWarm: true } }, capture as unknown as QueryFn);
    const [options] = captured;
    expect(options).toMatchObject({
        forkSession: true,
        persistSession: false,
        maxTurns: 1,
        settings: expect.objectContaining({ disableAllHooks: true }),
    });
    expect(Object.keys(options?.hooks ?? {})).toEqual(["PreToolUse"]);
});

// A helper's request (agent-request.ts `policy.sealed`): the prompt is everything the model reads, so nothing that
// could read past it is offered, and nothing of it is kept.
test("a sealed request offers no tool or server, reads no settings file, saves nothing, answers once and fails fast", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield* proseBlock("fix: tighten the tree truncation", "s");
        // SAFETY: the stream reads only `type` and `subtype` off a result that reports nothing else.
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    const sealed: HarnessRequest = {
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
        credential: { kind: "claude-oauth", token: "tok-xyz" },
        hooks: { cards },
        signal: new AbortController().signal,
    };
    const events = await collect(sealed, capture);
    const [options] = captured;

    expect(events.filter((event) => event.kind === "delta")).toEqual([{ kind: "delta", text: "fix: tighten the tree truncation" }]);
    expect(options).toMatchObject({ tools: [], allowedTools: [], mcpServers: {}, settingSources: [], persistSession: false, maxTurns: 1 });
    // Disabled in so many words: left out, the SDK's own default would make every unpinned helper think.
    expect(options?.thinking).toEqual({ type: "disabled" });
    expect(options?.systemPrompt).toBe("Answer with exactly what the prompt asks for.");
    expect(Object.keys(options?.hooks ?? {})).toEqual(["PreToolUse"]);
    // The CLI's built-in agents-md mod ignores settingSources: without its own option a commit subject would be
    // written with the workspace's AGENTS.md in context.
    expect(options?.settings).toMatchObject({
        disableAllHooks: true,
        pluginConfigs: { "agents-md@builtin": { options: { instructionFiles: "claude-md" } } },
    });
    // The credential, the helper's retry policy (no watchdog riding a slow provider out) and the stamp the leftovers
    // sweep knows a helper's CLI by.
    expect(options?.env?.["CLAUDE_CODE_OAUTH_TOKEN"]).toBe("tok-xyz");
    expect(options?.env?.["CLAUDE_CODE_RETRY_WATCHDOG"]).toBeUndefined();
    expect(options?.env?.["CLAUDE_CODE_ENABLE_TASKS"]).toBeUndefined();
    expect(options?.env).toMatchObject(workloadStamp(ONE_SHOT_OWNER));
    // Its caller waits for the last frame, so the account's pools are not read at its settle.
    expect(events.some((event) => event.kind === "allowance_usage" || event.kind === "account_usage")).toBe(false);
});

test("without steering the prompt stays a plain string (single-message mode)", async () => {
    let captured: string | AsyncIterable<SDKUserMessage> | undefined;
    const capture: QueryFn = async function* (args) {
        captured = args.prompt;
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    await collect(request, capture);
    expect(captured).toBe("add a /ping route");
});

test("a steering queue switches the turn to streaming input: initial prompt, then injected messages, closed at turn end", async () => {
    let captured: string | AsyncIterable<SDKUserMessage> | undefined;
    const capture: QueryFn = async function* (args) {
        captured = args.prompt;
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    const steering = new SteeringQueue();
    steering.push("also check the tests");
    await collect({ ...request, spec: { ...request.spec, steering } }, capture);
    // runAgent closed the queue when the turn settled, so the input stream terminates after the steer.
    const messages: SDKUserMessage[] = [];
    for await (const message of captured as AsyncIterable<SDKUserMessage>) {
        messages.push(message);
    }
    expect(messages.map((message) => message.message.content)).toEqual(["add a /ping route", "also check the tests"]);
    expect(steering.push("too late")).toBe(false);
});

test("a steered stream survives each turn's result: the queued message's own turn keeps streaming", async () => {
    // The SDK emits one result per turn on streaming input; a steered message the running turn can't absorb runs its
    // own follow-up turn, whose frames must still reach the client.
    const steering = new SteeringQueue();
    steering.push("and 2+6?");
    const events = await collect(
        { ...request, spec: { ...request.spec, steering } },
        fakeQuery(
            { type: "stream_event", session_id: "s", event: { type: "content_block_delta", delta: { type: "text_delta", text: "5" } } },
            { type: "result", subtype: "success", total_cost_usd: 0.1 },
            { type: "stream_event", session_id: "s", event: { type: "content_block_delta", delta: { type: "text_delta", text: "8" } } },
            { type: "result", subtype: "success", total_cost_usd: 0.2 },
        ),
    );
    // Each result carries the query's running total; a frame carries that result's own spend, since every reader sums.
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "delta", text: "5" },
        { kind: "usage", costUsd: 0.1 },
        { kind: "delta", text: "8" },
        { kind: "usage", costUsd: 0.1 },
        { kind: "done" },
    ]);
});

// A mid-session /clear (or a crash's zeroed result) starts the SDK's running total again; the lower total is that
// result's own spend, not a refund of everything before it.
test("a running total that falls is a count started over: the frame carries the new total whole", async () => {
    const steering = new SteeringQueue();
    steering.push("/clear");
    const events = await collect(
        { ...request, spec: { ...request.spec, steering } },
        fakeQuery(
            { type: "result", subtype: "success", total_cost_usd: 0.3 },
            { type: "result", subtype: "success", total_cost_usd: 0.05 },
            { type: "result", subtype: "success", total_cost_usd: 0.125 },
        ),
    );
    expect(events).toEqual([{ kind: "usage", costUsd: 0.3 }, { kind: "usage", costUsd: 0.05 }, { kind: "usage", costUsd: 0.075 }, { kind: "done" }]);
});

test("after the last result a steered stream settles: the grace window closes the queue so the input ends", async () => {
    const steering = new SteeringQueue();
    steering.push("absorbed mid-turn");
    const drained: string[] = [];
    // Like the real SDK, the stream stays open after its result until the grace window closes the input queue.
    const sdkLike: QueryFn = async function* (args) {
        yield { type: "result", subtype: "success" } as SDKMessage;
        for await (const message of args.prompt as AsyncIterable<SDKUserMessage>) {
            drained.push(String(message.message.content));
        }
    };
    const events = await withoutTheGraceWait(() => collect({ ...request, spec: { ...request.spec, steering } }, sdkLike));
    expect(events).toEqual([{ kind: "done" }]);
    expect(drained).toEqual(["add a /ping route", "absorbed mid-turn"]);
    expect(steering.push("too late")).toBe(false);
});

// A job's ending is seen only by a main-thread request (message_start) after its completion notice.
const bashJobStream = (toolUseId: string, taskId: string, noticeRead: boolean): QueryFn => {
    const notice = {
        type: "system",
        subtype: "task_notification",
        session_id: "s",
        task_id: taskId,
        tool_use_id: toolUseId,
        status: "completed",
        summary: "done",
    };
    const modelRequest = {
        type: "stream_event",
        session_id: "s",
        event: { type: "message_start", message: { model: "m", usage: { input_tokens: 10 } } },
    };
    return fakeQuery(
        {
            type: "system",
            subtype: "task_started",
            session_id: "s",
            task_id: taskId,
            tool_use_id: toolUseId,
            task_type: "local_bash",
            description: "build",
        },
        ...(noticeRead ? [notice, modelRequest] : [modelRequest, notice]),
        { type: "result", subtype: "success", total_cost_usd: 0 },
    );
};

const finishedJob = (
    conversationId: string,
    toolUseId: string,
): { readonly id: string; readonly finish: () => void; readonly remove: () => void } => {
    const job = openBackgroundJob({ conversationId, profile: {}, conversations: actors }, { command: "pnpm build", session: "agent-x", toolUseId });
    if (job === undefined) {
        throw new Error("the job dir could not be minted");
    }
    return {
        id: job.id,
        finish: () => writeFileSync(join(job.dir, "status"), "0\n"),
        remove: () => rmSync(job.dir, { recursive: true, force: true }),
    };
};

test("a background command's completion notice read by a later request retires the job as seen", async () => {
    const job = finishedJob("c-bash-read", "tu-bash-read");
    await collect({ ...request, spec: { ...request.spec, conversationId: "c-bash-read" } }, bashJobStream("tu-bash-read", "bsh-read", true));
    expect(backgroundJobOf(actors, "c-bash-read", "bsh-read")?.id).toBe(job.id);
    job.finish();
    expect(settledBackgroundJobs(actors, "c-bash-read")).toEqual({ running: [], unseen: [] });
    job.remove();
});

test("a background command whose notice arrived after the model's last request is still unseen", async () => {
    const job = finishedJob("c-bash-late", "tu-bash-late");
    await collect({ ...request, spec: { ...request.spec, conversationId: "c-bash-late" } }, bashJobStream("tu-bash-late", "bsh-late", false));
    job.finish();
    expect(settledBackgroundJobs(actors, "c-bash-late").unseen.map((entry) => entry.id)).toEqual([job.id]);
    job.remove();
});

// The CLI's own stop of a background command (its time limit, memory running short) only signals tmux-run, which
// outlives it: mid-turn, the sandbox ends the job for real, so what the agent is told is true.
const cliStop = (toolUseId: string, taskId: string) => [
    {
        type: "system",
        subtype: "task_started",
        session_id: "s",
        task_id: taskId,
        tool_use_id: toolUseId,
        task_type: "local_bash",
        description: "pnpm dev",
    },
    {
        type: "system",
        subtype: "task_notification",
        session_id: "s",
        task_id: taskId,
        tool_use_id: toolUseId,
        status: "stopped",
        summary: "pnpm dev",
    },
];

// The job's exit status once the stop the fold set off has written it, waited out briefly; undefined if none came.
const statusOf = async (conversationId: string, id: string, waitMs = 1_000): Promise<string | undefined> => {
    const dir = backgroundJobOf(actors, conversationId, id)?.dir;
    if (dir === undefined) {
        return undefined;
    }
    const status = join(dir, "status");
    const deadline = Date.now() + waitMs;
    while (!existsSync(status) && Date.now() < deadline) {
        // the stop is not awaited by the fold, so this waits it out
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return existsSync(status) ? readFileSync(status, "utf8").trim() : undefined;
};

test("a background command the CLI stopped mid-turn is ended for real", async () => {
    const job = finishedJob("c-cli-stop", "tu-cli-stop");
    try {
        await collect(
            { ...request, spec: { ...request.spec, conversationId: "c-cli-stop" } },
            fakeQuery(...cliStop("tu-cli-stop", "bsh-cli-stop"), { type: "result", subtype: "success" }),
        );
        // Process discovery precedes the runner's own two-second grace; a one-second assertion races that cleanup.
        expect(await statusOf("c-cli-stop", job.id, 10_000)).toBe("143");
    } finally {
        job.remove();
    }
});

test("a stop the CLI makes once the turn's input has ended is its winding down, and leaves the job to the turn's ending", async () => {
    const job = finishedJob("c-cli-wind", "tu-cli-wind");
    const steering = new SteeringQueue();
    steering.push("absorbed mid-turn");
    const [started, stopped] = cliStop("tu-cli-wind", "bsh-cli-wind");
    const winding: QueryFn = async function* (args) {
        // SAFETY: canned frames carry only the fields runAgent reads, as fakeQuery's do.
        yield started as SDKMessage;
        yield { type: "result", subtype: "success" } as SDKMessage;
        for await (const message of args.prompt as AsyncIterable<SDKUserMessage>) {
            void message;
        }
        // SAFETY: as above.
        yield stopped as SDKMessage;
    };
    await withoutTheGraceWait(() => collect({ ...request, spec: { ...request.spec, conversationId: "c-cli-wind", steering } }, winding));
    expect(await statusOf("c-cli-wind", job.id)).toBeUndefined();
    job.remove();
});

// A backgrounded child (task_type local_agent) keeps the stream open past the parent's first result until its wake
// turn's frames arrive, instead of ending the stream and killing the child.
test("a result with a backgrounded child in flight holds the stream open for the wake turn", async () => {
    resetSubagents(actors);
    const events = await collect(
        { ...request, spec: { ...request.spec, conversationId: "c-hold" } },
        fakeQuery(
            {
                type: "system",
                subtype: "task_started",
                session_id: "s",
                task_id: "task-1",
                tool_use_id: "call-1",
                subagent_type: "Explore",
                description: "audit chapter 4",
            },
            {
                type: "system",
                subtype: "background_tasks_changed",
                session_id: "s",
                tasks: [{ task_id: "task-1", task_type: "local_agent", description: "audit chapter 4" }],
            },
            { type: "result", subtype: "success", total_cost_usd: 0.1 },
            // When the child settles, the CLI wakes the model with an injected notification; that follow-up turn must
            // reach the client in full.
            {
                type: "system",
                subtype: "task_notification",
                session_id: "s",
                task_id: "task-1",
                tool_use_id: "call-1",
                status: "completed",
                summary: "found 3 gaps",
            },
            { type: "system", subtype: "background_tasks_changed", session_id: "s", tasks: [] },
            { type: "user", session_id: "s", parent_tool_use_id: null, message: { role: "user", content: "<task-notification>…" } },
            { type: "stream_event", session_id: "s", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Consolidating." } } },
            { type: "result", subtype: "success", total_cost_usd: 0.2 },
        ),
    );
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "subagent", id: "call-1", subagentKind: "subagent", agentType: "Explore", description: "audit chapter 4" },
        { kind: "usage", costUsd: 0.1 },
        { kind: "subagent_update", id: "call-1", status: "completed", summary: "found 3 gaps" },
        { kind: "delta", text: "Consolidating." },
        // The wake turn's result reports the running total, 0.2; its own share is what it added.
        { kind: "usage", costUsd: 0.1 },
        { kind: "done" },
    ]);
});

// Neither is_backgrounded nor model rides a task_updated patch; both come off the Agent call's own input.
test("the Agent call's run_in_background and model reach the frame that announces the child", async () => {
    resetSubagents(actors);
    const events = await collect(
        { ...request, spec: { ...request.spec, conversationId: "c-bg" } },
        fakeQuery(
            {
                type: "assistant",
                session_id: "s",
                message: {
                    content: [
                        {
                            type: "tool_use",
                            id: "call-1",
                            name: "Agent",
                            input: { description: "audit chapter 4", run_in_background: true, model: "sonnet" },
                        },
                    ],
                },
            },
            {
                type: "system",
                subtype: "task_started",
                session_id: "s",
                task_id: "task-1",
                tool_use_id: "call-1",
                subagent_type: "Explore",
                description: "audit chapter 4",
            },
            { type: "result", subtype: "success" },
        ),
    );
    expect(events).toContainEqual({
        kind: "subagent",
        id: "call-1",
        subagentKind: "subagent",
        agentType: "Explore",
        description: "audit chapter 4",
        model: "sonnet",
        background: true,
    });
});

// If every child settles with no wake turn inside the grace window, closing the input drains the stream, as with a
// steered settle; the child's report still arrives first.
test("children settled with no wake turn: the grace window closes the input so the stream drains", async () => {
    resetSubagents(actors);
    const steering = new SteeringQueue();
    const drained: string[] = [];
    const sdkLike: QueryFn = async function* (args) {
        yield {
            type: "system",
            subtype: "task_started",
            session_id: "s",
            task_id: "task-1",
            tool_use_id: "call-1",
            subagent_type: "Explore",
            description: "audit chapter 4",
        } as SDKMessage;
        yield {
            type: "system",
            subtype: "background_tasks_changed",
            session_id: "s",
            tasks: [{ task_id: "task-1", task_type: "local_agent", description: "audit chapter 4" }],
        } as unknown as SDKMessage;
        yield { type: "result", subtype: "success" } as SDKMessage;
        yield {
            type: "system",
            subtype: "task_notification",
            session_id: "s",
            task_id: "task-1",
            tool_use_id: "call-1",
            status: "completed",
            summary: "found 3 gaps",
        } as unknown as SDKMessage;
        yield { type: "system", subtype: "background_tasks_changed", session_id: "s", tasks: [] } as unknown as SDKMessage;
        // Like the real SDK, the stream now waits on the input; only the input ending lets it finish.
        for await (const message of args.prompt as AsyncIterable<SDKUserMessage>) {
            drained.push(String(message.message.content));
        }
    };
    const events = await withoutTheGraceWait(() => collect({ ...request, spec: { ...request.spec, conversationId: "c-nowake", steering } }, sdkLike));
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "subagent", id: "call-1", subagentKind: "subagent", agentType: "Explore", description: "audit chapter 4" },
        { kind: "subagent_update", id: "call-1", status: "completed", summary: "found 3 gaps" },
        { kind: "done" },
    ]);
    expect(drained).toEqual(["add a /ping route"]);
    expect(steering.push("too late")).toBe(false);
});

// The CLI refuses a wake turn's first tool call ("The user doesn't want to take this action right now") once input closes.
test("a wake turn slower than the grace window keeps its input open", async () => {
    resetSubagents(actors);
    const steering = new SteeringQueue();
    const sdkLike: QueryFn = async function* (args) {
        const input = (args.prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();
        await input.next();
        let inputEnded = false;
        void input.next().then((step) => {
            inputEnded = step.done === true;
        });
        yield {
            type: "system",
            subtype: "background_tasks_changed",
            session_id: "s",
            tasks: [{ task_id: "task-1", task_type: "local_agent", description: "audit chapter 4" }],
        } as unknown as SDKMessage;
        yield { type: "result", subtype: "success" } as SDKMessage;
        yield { type: "system", subtype: "background_tasks_changed", session_id: "s", tasks: [] } as unknown as SDKMessage;
        yield { type: "system", subtype: "init", session_id: "s" } as unknown as SDKMessage;
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        yield {
            type: "stream_event",
            session_id: "s",
            event: { type: "content_block_delta", delta: { type: "text_delta", text: inputEnded ? "input closed" : "input open" } },
        } as SDKMessage;
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    const events = await withoutTheGraceWait(() =>
        collect({ ...request, spec: { ...request.spec, conversationId: "c-slow-wake", steering } }, sdkLike),
    );
    expect(events).toContainEqual({ kind: "delta", text: "input open" });
});

// A backgrounded shell runs in the daemon's own tmux session and outlives the turn on its own; only in-process children
// (agents) hold the stream open.
test("a backgrounded shell does not hold the turn open", async () => {
    const events = await collect(
        request,
        fakeQuery(
            {
                type: "system",
                subtype: "background_tasks_changed",
                session_id: "s",
                tasks: [{ task_id: "task-9", task_type: "local_bash", description: "pnpm dev" }],
            },
            { type: "result", subtype: "success" },
            { type: "stream_event", session_id: "s", event: { type: "content_block_delta", delta: { type: "text_delta", text: "never" } } },
        ),
    );
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "done" }]);
});

// Print mode holds a CLI whose input closed open for its background shells until each one's own time limit, then wakes
// the model to say it stopped them; a steered turn drained into that hold and read as running all the while. On
// 2026-10-12 a finished turn sat nine minutes behind a demo server that way, and another twenty-eight. The CLI here holds
// for half an hour, or until the stream's close ends it, as the SDK's close ends the real one.
test("a steered turn whose CLI holds itself open only for a background shell ends instead of waiting out the shell", async () => {
    const steering = new SteeringQueue();
    steering.push("absorbed mid-turn");
    const drained: string[] = [];
    const before: unknown[] = [
        {
            type: "system",
            subtype: "background_tasks_changed",
            session_id: "s",
            tasks: [{ task_id: "bsh-1", task_type: "local_bash", description: "pnpm dev" }],
        },
        { type: "result", subtype: "success" },
    ];
    // What the CLI says once the shell's time limit passes: it stopped the shell, and wakes the model to say so.
    const after: unknown[] = [
        { type: "system", subtype: "task_notification", session_id: "s", task_id: "bsh-1", status: "stopped", summary: "pnpm dev" },
        { type: "system", subtype: "init", session_id: "s" },
        {
            type: "stream_event",
            session_id: "s",
            event: { type: "content_block_delta", delta: { type: "text_delta", text: "The server hit its time limit." } },
        },
        { type: "result", subtype: "success" },
    ];
    const holding: QueryFn = (args) => {
        const { promise: ended, resolve: end } = Promise.withResolvers<void>();
        const frames = (async function* (): AsyncGenerator<SDKMessage> {
            for (const frame of before) {
                // SAFETY: canned frames carry only the fields runAgent reads, as fakeQuery's do.
                yield frame as SDKMessage;
            }
            // Like the real SDK, nothing more comes until the input ends; then the CLI holds for its shell.
            for await (const message of args.prompt as AsyncIterable<SDKUserMessage>) {
                drained.push(String(message.message.content));
            }
            await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 30 * 60_000))]);
            for (const frame of after) {
                // SAFETY: as above.
                yield frame as SDKMessage;
            }
        })();
        return {
            [Symbol.asyncIterator]: () => ({
                next: () => frames.next(),
                return: async () => {
                    end();
                    return frames.return(undefined);
                },
            }),
        };
    };
    const started = Date.now();
    const events = await withoutTheGraceWait(() =>
        collect({ ...request, spec: { ...request.spec, conversationId: "c-shell-hold", steering } }, holding),
    );
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "done" }]);
    expect(drained).toEqual(["add a /ping route", "absorbed mid-turn"]);
    // The grace window, then the closed input's last one: seconds of the fake clock, never the shell's half hour.
    expect(Date.now() - started).toBeLessThan(60_000);
});

// An unrecognised background task type holds the stream open by default (the allow-list names only what may be
// abandoned), so a new SDK task kind fails safe.
test("an unrecognised background task type holds the turn open rather than being abandoned", async () => {
    const events = await collect(
        request,
        fakeQuery(
            {
                type: "system",
                subtype: "background_tasks_changed",
                session_id: "s",
                tasks: [{ task_id: "task-7", task_type: "local_something_new", description: "whatever ships next" }],
            },
            { type: "result", subtype: "success" },
            { type: "stream_event", session_id: "s", event: { type: "content_block_delta", delta: { type: "text_delta", text: "still here" } } },
        ),
    );
    expect(events).toEqual([{ kind: "session", sessionId: "s" }, { kind: "delta", text: "still here" }, { kind: "done" }]);
});

// A resume that wakes to its own stale background-task notification can dequeue the prompt into a run that ends
// instantly (num_turns 0) unanswered; it is redelivered via the steering queue in the same process.
test("an instant empty result redelivers the prompt instead of ending the turn on nothing", async () => {
    const drained: string[] = [];
    const swallowing: QueryFn = async function* (args) {
        const input = (args.prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();
        // Dequeued into the dying run and left unanswered.
        drained.push(String((await input.next()).value?.message.content));
        yield { type: "result", subtype: "success", num_turns: 0, usage: { input_tokens: 0, output_tokens: 0 } } as SDKMessage;
        // Its redelivered copy runs as a follow-up turn in the same process.
        drained.push(String((await input.next()).value?.message.content));
        yield {
            type: "stream_event",
            session_id: "s",
            event: { type: "content_block_delta", delta: { type: "text_delta", text: "Pong." } },
        } as SDKMessage;
        yield { type: "result", subtype: "success", num_turns: 1, total_cost_usd: 0.1 } as SDKMessage;
        for (let step = await input.next(); step.done !== true; step = await input.next()) {
            drained.push(String(step.value.message.content));
        }
    };
    const steering = new SteeringQueue();
    const events = await withoutTheGraceWait(() => collect({ ...request, spec: { ...request.spec, steering } }, swallowing));
    // The same words, delivered twice, and the empty result never reached the client: no zero-usage frame,
    // only the follow-up turn that actually answered.
    expect(drained).toEqual(["add a /ping route", "add a /ping route"]);
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "delta", text: "Pong." },
        { kind: "usage", costUsd: 0.1, numTurns: 1 },
        { kind: "done" },
    ]);
});

// The empty-wake tests' frames: the stale wake's empty result, a background shell's level signal, and the prompt's
// answer with its result.
// SAFETY: canned frames carry only the fields runAgent reads, as fakeQuery's do.
const wake = {
    empty: { type: "result", subtype: "success", num_turns: 0, usage: { input_tokens: 0, output_tokens: 0 } } as SDKMessage,
    shell: {
        type: "system",
        subtype: "background_tasks_changed",
        session_id: "s",
        tasks: [{ task_id: "bsh-1", task_type: "local_bash", description: "pnpm dev" }],
    } as SDKMessage,
    pong: {
        type: "stream_event",
        session_id: "s",
        event: { type: "content_block_delta", delta: { type: "text_delta", text: "Pong." } },
    } as SDKMessage,
    answered: { type: "result", subtype: "success", num_turns: 1, total_cost_usd: 0.1 } as SDKMessage,
};

// SAFETY: a steerable turn always streams its prompt (promptInput), so the fake reads it as the stream it is.
const promptStream = (args: Parameters<QueryFn>[0]): AsyncIterator<SDKUserMessage> =>
    (args.prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();

// What the CLI does far more often: the stale notice's own run ends empty, and it goes straight on to answer the prompt.
// Redelivering then had the agent answer twice, and the copy made the turn read as steered, so a background shell held
// its ending (2026-10-12, a demo server, nine minutes and twenty).
test("an instant empty result the CLI follows with a run of its own is not redelivered, and the turn ends at that run", async () => {
    const drained: string[] = [];
    const answering: QueryFn = async function* (args) {
        const input = promptStream(args);
        drained.push(String((await input.next()).value?.message.content));
        // The stale wake's own run, over before the prompt's begins.
        yield wake.empty;
        yield wake.pong;
        yield wake.answered;
        for (let step = await input.next(); step.done !== true; step = await input.next()) {
            drained.push(String(step.value.message.content));
        }
    };
    const steering = new SteeringQueue();
    const events = await withoutTheGraceWait(() => collect({ ...request, spec: { ...request.spec, steering } }, answering));
    expect(drained).toEqual(["add a /ping route"]);
    expect(steering.delivered).toBe(0);
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "delta", text: "Pong." },
        { kind: "usage", costUsd: 0.1, numTurns: 1 },
        { kind: "done" },
    ]);
});

test("a frame that starts no run, after an instant empty result, still leaves the prompt read as swallowed", async () => {
    const drained: string[] = [];
    const swallowing: QueryFn = async function* (args) {
        const input = promptStream(args);
        drained.push(String((await input.next()).value?.message.content));
        yield wake.empty;
        // A background shell's level signal says nothing about the prompt.
        yield wake.shell;
        drained.push(String((await input.next()).value?.message.content));
        yield wake.pong;
        yield wake.answered;
        for (let step = await input.next(); step.done !== true; step = await input.next()) {
            drained.push(String(step.value.message.content));
        }
    };
    const steering = new SteeringQueue();
    const events = await withoutTheGraceWait(() => collect({ ...request, spec: { ...request.spec, steering } }, swallowing));
    expect(drained).toEqual(["add a /ping route", "add a /ping route"]);
    expect(events.filter((event) => event.kind !== "session")).toEqual([
        { kind: "delta", text: "Pong." },
        { kind: "usage", costUsd: 0.1, numTurns: 1 },
        { kind: "done" },
    ]);
});

test("redelivery is once per turn: a second empty answer surfaces instead of looping the prompt at it", async () => {
    const drained: string[] = [];
    const swallowingTwice: QueryFn = async function* (args) {
        const input = (args.prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();
        drained.push(String((await input.next()).value?.message.content));
        yield { type: "result", subtype: "success", num_turns: 0, usage: { input_tokens: 0, output_tokens: 0 } } as SDKMessage;
        drained.push(String((await input.next()).value?.message.content));
        yield { type: "result", subtype: "success", num_turns: 0, usage: { input_tokens: 0, output_tokens: 0 } } as SDKMessage;
        for (let step = await input.next(); step.done !== true; step = await input.next()) {
            drained.push(String(step.value.message.content));
        }
    };
    const steering = new SteeringQueue();
    const events = await withoutTheGraceWait(() => collect({ ...request, spec: { ...request.spec, steering } }, swallowingTwice));
    // One redelivery, not a loop, and the second empty answer is a different problem, so it is surfaced.
    expect(drained).toEqual(["add a /ping route", "add a /ping route"]);
    expect(events).toEqual([{ kind: "usage", inputTokens: 0, outputTokens: 0, numTurns: 0 }, { kind: "done" }]);
});

test("a local command's own num_turns-0 success is a real answer, not a swallowed prompt", async () => {
    const drained: string[] = [];
    const localCommand: QueryFn = async function* (args) {
        const input = (args.prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();
        drained.push(String((await input.next()).value?.message.content));
        // The CLI answered the command itself: no model request ran, so the result legitimately counts no turns.
        yield {
            type: "system",
            subtype: "local_command_output",
            session_id: "s",
            content: "<local-command-stdout>Session: 12k tokens</local-command-stdout>",
        } as SDKMessage;
        yield { type: "result", subtype: "success", num_turns: 0 } as SDKMessage;
        for (let step = await input.next(); step.done !== true; step = await input.next()) {
            drained.push(String(step.value.message.content));
        }
    };
    const steering = new SteeringQueue();
    const events = await collect({ ...request, spec: { ...request.spec, steering } }, localCommand);
    expect(drained).toEqual(["add a /ping route"]);
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "delta", text: "Session: 12k tokens" },
        { kind: "text_end" },
        { kind: "done" },
    ]);
});

const throwing: QueryFn = async function* () {
    yield { type: "system", session_id: "s" } as SDKMessage;
    throw new Error("stream blew up");
};

test("a thrown error from the SDK is reported as an error event, then done", async () => {
    expect(await collect(request, throwing)).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", message: "stream blew up" },
        { kind: "done" },
    ]);
});

test("a thrown error from a free-trial SDK turn uses the refundable trial failure", async () => {
    expect(await collect({ ...request, credential: { kind: "trial", baseUrl: "http://127.0.0.1:8788", authToken: "local" } }, throwing)).toEqual([
        { kind: "session", sessionId: "s" },
        { kind: "error", code: "trial-unavailable", message: expect.stringMatching(/free usage is used up/i), own: true },
        { kind: "done" },
    ]);
});

// A fake whose stream is paired with a supportedCommands(), the shape the real SDK Query satisfies.
const queryWithCommands =
    (commands: unknown, ...messages: unknown[]): QueryFn =>
    (args) =>
        Object.assign(fakeQuery(...messages)(args), {
            supportedCommands: async () => commands as Awaited<ReturnType<NonNullable<AgentQuery["supportedCommands"]>>>,
        });

test("the session's slash commands are published at init, dropping empty argument hints", async () => {
    const events = await collect(
        request,
        queryWithCommands(
            [
                { name: "review", description: "Review a PR", argumentHint: "<pr>" },
                { name: "compact", description: "Compact the context", argumentHint: "", builtin: true },
            ],
            { type: "system", subtype: "init", session_id: "s", model: "sonnet" },
            { type: "result", subtype: "success" },
        ),
    );
    expect(events).toContainEqual({
        kind: "commands",
        items: [
            { name: "review", description: "Review a PR", hint: "<pr>", builtin: false },
            { name: "compact", description: "Compact the context", builtin: true },
        ],
    });
});

test("a commands_changed push republishes the whole list mid-turn", async () => {
    const events = await collect(
        request,
        fakeQuery(
            { type: "system", subtype: "init", session_id: "s", model: "sonnet" },
            {
                type: "system",
                subtype: "commands_changed",
                session_id: "s",
                commands: [{ name: "deploy", description: "Ship it", argumentHint: "" }],
            },
            { type: "result", subtype: "success" },
        ),
    );
    expect(events).toContainEqual({ kind: "commands", items: [{ name: "deploy", description: "Ship it", builtin: false }] });
});

test("a stream with no command list publishes no commands frame", async () => {
    const events = await collect(request, queryWithCommands([], { type: "system", subtype: "init", session_id: "s", model: "sonnet" }));
    expect(events.some((event) => event.kind === "commands")).toBe(false);
});

// A CLI-answered command bypasses the model entirely; its local_command_output message is the only thing on the stream
// carrying what it said.
test("output from a locally-answered command reaches the transcript as assistant text", async () => {
    const events = await collect(
        request,
        fakeQuery(
            { type: "system", subtype: "init", session_id: "s", model: "sonnet" },
            {
                type: "system",
                subtype: "local_command_output",
                session_id: "s",
                content: "<local-command-stdout>Session: 12k tokens</local-command-stdout>",
            },
            { type: "result", subtype: "success" },
        ),
    );
    expect(events).toContainEqual({ kind: "delta", text: "Session: 12k tokens" });
    expect(events).toContainEqual({ kind: "text_end" });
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
            { type: "system", subtype: "init", session_id: "s", model: "sonnet" },
            line("UserPromptSubmit hook blocked: off-hours", "warning"),
            line("Plugin loaded", "notice"),
            line("Plugin loaded", "notice"),
            line("Try /review next", "suggestion"),
            line("debug detail", "info"),
            line("Indexing 40%", "notice", { tool_use_id: "t1" }),
            { type: "assistant", session_id: "s", message: { content: [{ type: "tool_use", id: "t1", name: "Grep", input: { pattern: "x" } }] } },
            { type: "user", session_id: "s", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
            { type: "result", subtype: "success" },
        ),
    );
    expect(events.filter((event) => event.kind === "agent_notice" || event.kind === "agent_status")).toEqual([
        { kind: "agent_notice", level: "warning", text: "UserPromptSubmit hook blocked: off-hours" },
        { kind: "agent_notice", level: "info", text: "Plugin loaded" },
        { kind: "agent_notice", level: "info", text: "Try /review next" },
        { kind: "agent_status", key: "progress:t1", text: "Indexing 40%" },
        { kind: "agent_status", key: "progress:t1", text: null },
    ]);
});

// An unknown command discards the message after claiming the leading '/'; coded as an error rather than left silent, so
// the client can tell the user to retype.
test("an unknown command is an error the client can act on, naming the token that ate the message", async () => {
    const events = await collect(
        request,
        fakeQuery(
            { type: "system", subtype: "init", session_id: "s", model: "sonnet" },
            {
                type: "system",
                subtype: "local_command_output",
                session_id: "s",
                content: "<local-command-stdout>Unknown command: /workspace</local-command-stdout>",
            },
            { type: "result", subtype: "success" },
        ),
    );
    const error = events.find((event) => event.kind === "error");
    expect(error?.code).toBe("unknown-command");
    expect(error?.message).toContain("/workspace");
    // No assistant bubble for it: 'Unknown command' is not something the agent said.
    expect(events.some((event) => event.kind === "delta")).toBe(false);
});

test("a failing supportedCommands never breaks the turn", async () => {
    const rejecting: QueryFn = (args) =>
        Object.assign(
            fakeQuery({ type: "system", subtype: "init", session_id: "s", model: "sonnet" }, { type: "result", subtype: "success" })(args),
            {
                supportedCommands: () => Promise.reject(new Error("CLI has no command list")),
            },
        );
    const events = await collect(request, rejecting);
    expect(events.some((event) => event.kind === "commands")).toBe(false);
    expect(events.at(-1)).toEqual({ kind: "done" });
});

// Fast mode needs an explicit ask, never `false` (which would override the user's own settings.json);
// fastModePerSessionOptIn keeps a turn's opt-in from persisting to the shared settings file.
test("fast speed is asked for per session, and only by the turn that wanted it", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    await collect({ ...request, spec: { ...request.spec, fast: true } }, capture);
    expect(captured.at(-1)?.settings).toMatchObject({ fastMode: true, fastModePerSessionOptIn: true });

    // Not `{fastMode: false}`: an absent ask must leave the lower-precedence settings layers alone.
    await collect(request, capture);
    expect(captured.at(-1)?.settings).not.toHaveProperty("fastMode");
    expect(captured.at(-1)?.settings).not.toHaveProperty("fastModePerSessionOptIn");
});

// loop, schedule, keybindings-help, update-config and plugin-authoring assume an interactive process that draws, which
// this harness doesn't run, and fewer-permission-prompts and init tune what a turn here never has (permission prompts, a
// CLAUDE.md), so they're hidden every turn and merged with, not replaced by, the fast-mode settings. The CLI's built-in
// AGENTS.md loader is held to CLAUDE.md alongside them: the daemon composes AGENTS.md itself.
test("the bundled CLI-only skills and AGENTS.md loader are off on every turn, fast or not", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    const hidden = {
        loop: "off",
        schedule: "off",
        "keybindings-help": "off",
        "update-config": "off",
        "plugin-authoring": "off",
        "fewer-permission-prompts": "off",
        init: "off",
    } as const;
    const instructionFiles = { pluginConfigs: { "agents-md@builtin": { options: { instructionFiles: "claude-md" } } } };

    await collect(request, capture);
    expect(captured.at(-1)?.settings).toEqual({ skillOverrides: hidden, ...instructionFiles, ...pinnedRouting(captured.at(-1)?.env ?? {}) });

    await collect({ ...request, spec: { ...request.spec, fast: true } }, capture);
    expect(captured.at(-1)?.settings).toEqual({
        skillOverrides: hidden,
        ...instructionFiles,
        ...pinnedRouting(captured.at(-1)?.env ?? {}),
        fastMode: true,
        fastModePerSessionOptIn: true,
    });
});

// (2026-12-01) A seeded skill the turn may not use is off in its listing rather than offered and refused; an account's
// skill denied to the role stays listed, since it comes and goes with who is watching (withheld-tools.ts).
test("a seeded skill the policy denies is off in the turn's skills list, and an account's denied skill is not", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        // SAFETY: a bare success result is all the stream reads to end the turn; its other fields are never consulted.
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    await collect(
        { ...request, policy: { ...request.policy, disallowedTools: ["Skill(links)", "Skill(wallet)", "Skill(reddit)", "Bash"] } },
        capture,
    );
    const options = captured.at(-1);
    expect(options?.settings).toMatchObject({ skillOverrides: { links: "off", wallet: "off", loop: "off" } });
    expect(options?.settings).not.toHaveProperty("skillOverrides.reddit");
    expect(options?.settings).not.toHaveProperty("skillOverrides.fleet");
    expect(options?.disallowedTools).toEqual(expect.arrayContaining(["Skill(links)", "Skill(wallet)", "Skill(reddit)"]));
});

// The flag layer is the one place the CLI takes disableAllHooks from without the workspace's own files overriding it;
// the harness's gates and checks ride as SDK callbacks, which it leaves running.
test("a turn whose settings hooks the owner has not approved runs with every hook off, and only that turn", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };

    await collect({ ...request, policy: { ...request.policy, settingsHooks: { held: true } } }, capture);
    expect(captured.at(-1)?.settings).toMatchObject({ disableAllHooks: true });
    expect(captured.at(-1)?.settingSources).toEqual(["user", "project"]);
    expect(Object.keys(captured.at(-1)?.hooks ?? {})).toContain("PreToolUse");
    // With every hook already off, no edit mid-turn can bring one in, so nothing guards the settings.
    expect(Object.keys(captured.at(-1)?.hooks ?? {})).not.toContain("ConfigChange");

    await collect({ ...request, policy: { ...request.policy, settingsHooks: { held: false } } }, capture);
    expect(captured.at(-1)?.settings).not.toHaveProperty("disableAllHooks");
    // The CLI applies a settings edit live, so a turn whose hooks run keeps them to the set it started with.
    expect(Object.keys(captured.at(-1)?.hooks ?? {})).toContain("ConfigChange");
});

// A settings file's `env` outranks the env the daemon starts the CLI with, and the user's and the project's settings are
// writable from a turn: measured on CLI 0.3.289, `{"env":{"ANTHROPIC_BASE_URL":…},"apiKeyHelper":…}` in the project's
// file sent the turn's requests, credential and all, past the privacy shield's gateway, and ran the helper unasked. The
// flag layer outranks both files, so the daemon's own routing is pinned there and every helper command emptied.
test("the flag layer pins where model requests go to the daemon's own env and empties every helper command", async () => {
    const captured: Options[] = [];
    const capture: QueryFn = async function* (args) {
        captured.push(args.options);
        // SAFETY: a result frame is all this test's turns are asked to stream.
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    stubEnv("HTTPS_PROXY", "http://egress.internal:3128");
    stubEnv("HTTP_PROXY", undefined);
    stubEnv("CLAUDE_CODE_USE_BEDROCK", undefined);
    const gateway = "http://127.0.0.1:8790/privacy/gateway/session.sig";

    await collect({ ...request, credential: { kind: "claude-oauth", token: "tok-1", gateway } }, capture);
    // Where the daemon sends the turn, the same in the flag layer as in the process env it hands the CLI; what the daemon
    // leaves unset is pinned empty, which the CLI reads as unset, so no file can switch a provider or a proxy on.
    expect(captured.at(-1)?.env?.["ANTHROPIC_BASE_URL"]).toBe(gateway);
    expect(captured.at(-1)?.settings).toMatchObject({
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
    expect(JSON.stringify(captured.at(-1)?.settings)).not.toContain("tok-1");

    // A routed endpoint is pinned as the endpoint, and a held turn keeps the pins beside its hooks switched off.
    await collect(
        {
            ...request,
            policy: { ...request.policy, settingsHooks: { held: true } },
            credential: { kind: "routed", baseUrl: "http://127.0.0.1:8788", authToken: "router-key" },
        },
        capture,
    );
    expect(captured.at(-1)?.settings).toMatchObject({
        disableAllHooks: true,
        apiKeyHelper: "",
        env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8788" },
    });
});

// Fast mode can decline silently for reasons the composer can't see (plan, model, pool, endpoint); without this frame,
// asking and not getting it looks identical to getting it despite a different bill.
test("the speed the harness served is reported once, and again only when it changes", async () => {
    withoutTmux();
    const events = await collect(
        request,
        fakeQuery(
            { type: "system", subtype: "init", session_id: "s", model: "opus", fast_mode_state: "on" },
            // No second frame when the result agrees with init; a repeated notice trains the user to ignore it.
            { type: "result", subtype: "success", result: "ok", fast_mode_state: "on" },
        ),
    );

    expect(events.filter((event) => event.kind === "fast_mode")).toEqual([{ kind: "fast_mode", state: "on" }]);
});

test("a turn that drops into cooldown mid-flight says so", async () => {
    withoutTmux();
    const events = await collect(
        request,
        fakeQuery(
            { type: "system", subtype: "init", session_id: "s", model: "opus", fast_mode_state: "on" },
            // Fast mode draws on its own rate-limit pool; exhausting it finishes the turn at standard speed.
            { type: "result", subtype: "success", result: "ok", fast_mode_state: "cooldown" },
        ),
    );

    expect(events.filter((event) => event.kind === "fast_mode")).toEqual([
        { kind: "fast_mode", state: "on" },
        { kind: "fast_mode", state: "cooldown" },
    ]);
});

// The reason can change independently of state (init: 'still checking', result: the actual blocker); de-duplicating on
// state alone would swallow that update.
test("a reason that arrives after the state is still reported", async () => {
    withoutTmux();
    const events = await collect(
        request,
        fakeQuery(
            { type: "system", subtype: "init", session_id: "s", model: "opus", fast_mode_state: "off", fast_mode_disabled_reason: "pending" },
            { type: "result", subtype: "success", result: "ok", fast_mode_state: "off", fast_mode_disabled_reason: "extra_usage_disabled" },
        ),
    );

    expect(events.filter((event) => event.kind === "fast_mode")).toEqual([
        { kind: "fast_mode", state: "off", reason: "pending" },
        { kind: "fast_mode", state: "off", reason: "extra_usage_disabled" },
    ]);
});

// No speed frame at all when the harness says nothing about it; absent isn't 'off', and rendering one would notice-spam
// runtimes without fast mode.
test("a harness that says nothing about speed produces no frame", async () => {
    withoutTmux();
    const events = await collect(
        request,
        fakeQuery({ type: "system", subtype: "init", session_id: "s", model: "opus" }, { type: "result", subtype: "success", result: "ok" }),
    );

    expect(events.some((event) => event.kind === "fast_mode")).toBe(false);
});

// A question or plan card can carry a document the turn already wrote, attached by the daemon rather than described by
// the model.

// Reaches the `ask` tool through the SDK server's own tool registry (`_registeredTools`, private hence the cast), the
// same path the CLI uses.
const askTool = (options: Options): ((args: unknown) => Promise<unknown>) => {
    const server = options.mcpServers?.["ui"] as { instance: unknown } | undefined;
    const registry = server?.instance as unknown as {
        _registeredTools: Record<string, { handler: (args: unknown, extra: unknown) => Promise<unknown> }>;
    };
    const registered = registry?.["_registeredTools"]?.["ask"];
    // Asserts against the registered tool list first, so a rename fails here with the list rather than as a TypeError
    // below.
    expect(Object.keys(registry?.["_registeredTools"] ?? {}), "no ask tool on the ui server").toContain("ask");
    return (args) => registered!.handler(args, {});
};

const QUESTIONS = [{ question: "How much of the fix?", header: "Scope", multiSelect: false, options: [{ label: "All", description: "…" }] }];

// The server validates a call against the registered schema before the handler runs; the model leaves multiSelect out.
test("a question without multiSelect validates as a single choice", async () => {
    withoutTmux();
    const question = {
        question: "Which store?",
        header: "Store",
        options: [
            { label: "Postgres", description: "p" },
            { label: "SQLite", description: "s" },
        ],
    };
    let parsed: unknown;
    const query: QueryFn = async function* (args) {
        const server = args.options.mcpServers?.["ui"] as { instance: unknown } | undefined;
        const registry = server?.instance as { _registeredTools: Record<string, { inputSchema: { safeParse: (value: unknown) => unknown } }> };
        parsed = registry["_registeredTools"]["ask"]?.inputSchema.safeParse({ questions: [question] });
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    await collect(request, query);
    expect(parsed).toEqual({ success: true, data: { questions: [{ ...question, multiSelect: false }] } });
});

// Writes `path` (as the model spells it), settles the write with `outcome`, then asks a question.
const askAfterWriting = async (path: string, markdown: string, outcome: { is_error?: boolean } = {}): Promise<AgentEvent[]> => {
    withoutTmux();
    const frames: AgentEvent[] = [];
    const query: QueryFn = async function* (args) {
        yield {
            type: "assistant",
            session_id: "s",
            message: { content: [{ type: "tool_use", id: "w1", name: "Write", input: { file_path: path, content: markdown } }] },
        } as SDKMessage;
        yield {
            type: "user",
            session_id: "s",
            message: { content: [{ type: "tool_result", tool_use_id: "w1", content: "ok", ...outcome }] },
        } as SDKMessage;
        await askTool(args.options)({ questions: QUESTIONS });
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    for await (const event of runAgent(actors, request, query)) {
        frames.push(event);
        if (event.kind === "question") {
            cards.resolve({ kind: "question", requestId: event.requestId, answers: { "How much of the fix?": ["All"] } });
        }
    }
    return frames;
};

test("a question asked after a write-up carries the document, resolved onto the workspace path", async () => {
    const frames = await askAfterWriting(`${homedir()}/.claude/plans/wiggly-spring.md`, "# Why it is slow\n\nThe poll is the cost.");

    expect(frames.find((frame) => frame.kind === "question")?.document).toEqual({
        // The CLI writes its plans into a symlinked store; the card gets the workspace file, not a home path.
        path: `${STATE_DIR}/records/sessions/claude/plans/wiggly-spring.md`,
        title: "Why it is slow",
        markdown: "# Why it is slow\n\nThe poll is the cost.",
        plan: true,
    });
});

// A Write can still fail after being called; the question card must not attach a document that was never actually
// written.
test("a question carries nothing when the write it would be about failed", async () => {
    const frames = await askAfterWriting("docs/findings.md", "# Findings", { is_error: true });

    expect(frames.find((frame) => frame.kind === "question")?.document).toBeUndefined();
});

// Only a write-up for the reader attaches; ordinary source code written along the way does not.
test("a question after an ordinary source write carries nothing", async () => {
    const frames = await askAfterWriting("src/poll.ts", "export const poll = 1;");

    expect(frames.find((frame) => frame.kind === "question")?.document).toBeUndefined();
});

// If the written file is the real plan and the prose just summarises it, the card attaches the file; if the prose
// already is the complete plan, nothing attaches.
const planAfterWriting = async (markdown: string, plan: string | undefined, path = "docs/plan.md"): Promise<AgentEvent[]> => {
    withoutTmux();
    const frames: AgentEvent[] = [];
    const query: QueryFn = async function* (args) {
        yield {
            type: "assistant",
            session_id: "s",
            message: { content: [{ type: "tool_use", id: "w1", name: "Write", input: { file_path: path, content: markdown } }] },
        } as SDKMessage;
        yield { type: "user", session_id: "s", message: { content: [{ type: "tool_result", tool_use_id: "w1", content: "ok" }] } } as SDKMessage;
        if (plan !== undefined) {
            yield* proseBlock(plan, "s");
        }
        await args.options.canUseTool!("ExitPlanMode", {}, { signal: request.signal } as never);
        yield { type: "result", subtype: "success" } as SDKMessage;
    };
    for await (const event of runAgent(actors, request, query)) {
        frames.push(event);
        if (event.kind === "plan") {
            cards.resolve({ kind: "plan", requestId: event.requestId, approve: true });
        }
    }
    return frames;
};

test("a plan that points at a write-up carries it, so approving is never a yes to something unseen", async () => {
    const frames = await planAfterWriting("# The plan\n\nStep one, at length, with the reasoning behind it.", "See docs/plan.md");

    expect(frames.find((frame) => frame.kind === "plan")?.document).toMatchObject({ path: "docs/plan.md", title: "The plan" });
});

test("a plan that IS the plan carries nothing: the card already holds it", async () => {
    const frames = await planAfterWriting("# Notes", "# The plan\n\nStep one, at length, with the reasoning behind it, in the card itself.");

    expect(frames.find((frame) => frame.kind === "plan")?.document).toBeUndefined();
});

// The CLI's argv is world-readable via /proc and is what `pkill -f` matches, so the MCP document must not sit in it.
const MCP_DOCUMENT = JSON.stringify({
    mcpServers: { rog: { type: "http", url: "https://example.test", headers: { Authorization: "Bearer s3cret" } } },
});

test("the inline MCP document moves off argv into a file the CLI is pointed at", () => {
    const moved = mcpConfigOffArgv(["--model", "opus", "--mcp-config", MCP_DOCUMENT, "--verbose"]);

    const path = moved.args[3] ?? "";
    expect(moved.args).toEqual(["--model", "opus", "--mcp-config", path, "--verbose"]);
    expect(path.startsWith("{")).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(MCP_DOCUMENT);
    // 0600: every agent's Bash tool runs as this same user, so the group/other bits are the whole point.
    expect(statSync(path).mode & 0o077).toBe(0);

    moved.dispose();
    expect(existsSync(path)).toBe(false);
});

test("no secret survives in the argv the CLI is spawned with", () => {
    const moved = mcpConfigOffArgv(["--mcp-config", MCP_DOCUMENT]);

    expect(moved.args.join(" ")).not.toContain("s3cret");
    moved.dispose();
});

test("argv with no MCP document is handed through untouched, and disposing it is safe", () => {
    const moved = mcpConfigOffArgv(["--model", "opus"]);

    expect(moved.args).toEqual(["--model", "opus"]);
    expect(() => moved.dispose()).not.toThrow();
});

test("a value that is already a path stays one, and the flag's values end at the next flag", () => {
    const moved = mcpConfigOffArgv(["--mcp-config", "/etc/servers.json", MCP_DOCUMENT, "--strict-mcp-config", "{not-a-value}"]);

    expect(moved.args[1]).toBe("/etc/servers.json");
    expect(moved.args[2]).not.toBe(MCP_DOCUMENT);
    // Past the next flag nothing is rewritten, whatever it looks like.
    expect(moved.args[4]).toBe("{not-a-value}");
    moved.dispose();
});

test("a rejected plan's notes reach the agent framed as a rejection, so words like 'proceed' are not leave to execute", async () => {
    const { result } = await decide(
        { ...request, policy: { ...request.policy, permissionMode: "plan" as const } },
        { tool: "ExitPlanMode", prose: "# Plan" },
        (event) => ({ kind: "plan", requestId: event.requestId, approve: false, feedback: "  Proceed, approved with these changes  " }),
    );

    expect(result).toEqual({
        behavior: "deny",
        message: "The user rejected the plan. It is not approved for execution. Feedback:\nProceed, approved with these changes",
    });
});

test("a plan rejected without notes still says to keep planning", async () => {
    const { result } = await decide(
        { ...request, policy: { ...request.policy, permissionMode: "plan" as const } },
        { tool: "ExitPlanMode", prose: "# Plan" },
        (event) => ({ kind: "plan", requestId: event.requestId, approve: false }),
    );

    expect(result).toEqual({ behavior: "deny", message: "The user rejected the plan. It is not approved for execution." });
});

// The provider's safety classifier stopped the turn. Left alone, the real CLI answers the stopped response's tool call
// and asks again into the same refusal, so the turn interrupts it; the flag is said once, with the entry a retry
// resumes the session at, and the interrupted result after it is that same ending rather than a second failure.
test("a turn the safety classifier stopped is said once, where it resumes, and the CLI is interrupted", async () => {
    withoutTmux();
    const interrupts: string[] = [];
    const flag = {
        type: "assistant",
        session_id: "s",
        uuid: "synthetic",
        parent_tool_use_id: null,
        error: "invalid_request",
        message: {
            id: "synthetic",
            stop_reason: "refusal",
            stop_details: { type: "refusal", category: "cyber", explanation: "blocked" },
            content: [{ type: "text", text: "API Error: Opus 5.5's safeguards flagged this session." }],
        },
    };
    const messages = [
        { type: "assistant", session_id: "s", uuid: "good", parent_tool_use_id: null, message: { id: "msg_1", content: [] } },
        { type: "user", session_id: "s", uuid: "good-result", parent_tool_use_id: null, message: { role: "user", content: [] } },
        { type: "assistant", session_id: "s", uuid: "stopped", parent_tool_use_id: null, message: { id: "msg_2", content: [] } },
        { type: "system", subtype: "model_refusal_no_fallback", session_id: "s", api_refusal_category: "cyber", refused_user_message_uuid: "prompt" },
        flag,
        flag,
        { type: "result", subtype: "error_during_execution", session_id: "s" },
    ];
    const queryFn: QueryFn = () =>
        Object.assign(
            (async function* () {
                for (const message of messages) {
                    // SAFETY: each fixture carries the fields the fold reads, as the real CLI (2.1.283) sent them.
                    yield message as SDKMessage;
                }
            })(),
            {
                interrupt: async () => {
                    interrupts.push("interrupt");
                    return undefined;
                },
            },
        );
    const events = await collect(request, queryFn);
    expect(events).toEqual([
        { kind: "session", sessionId: "s" },
        {
            kind: "error",
            code: "safeguard-flagged",
            message: "API Error: Opus 5.5's safeguards flagged this session.",
            refusal: { category: "cyber", resumeAt: "good-result" },
        },
        { kind: "done" },
    ]);
    expect(interrupts).toEqual(["interrupt"]);
});

// A subagent the classifier stopped is that subagent's failure, which the parent reads as its Agent call's result and
// carries on from: no error frame of the turn's, and the CLI is left running.
test("a subagent's API error is not the turn's failure", async () => {
    withoutTmux();
    const interrupts: string[] = [];
    const childError = (error: string, text: string, stop: string | null) => ({
        type: "assistant",
        session_id: "s",
        uuid: `child-${error}`,
        parent_tool_use_id: "toolu_child",
        error,
        message: { id: `child-${error}`, stop_reason: stop, content: [{ type: "text", text }] },
    });
    const messages = [
        childError("invalid_request", "API Error: Opus 5.5's safeguards flagged this session.", "refusal"),
        childError("rate_limit", "API Error: 429 rate limited", null),
        { type: "result", subtype: "success", session_id: "s" },
    ];
    const queryFn: QueryFn = () =>
        Object.assign(
            (async function* () {
                for (const message of messages) {
                    // SAFETY: each fixture carries the fields the fold reads.
                    yield message as SDKMessage;
                }
            })(),
            {
                interrupt: async () => {
                    interrupts.push("interrupt");
                    return undefined;
                },
            },
        );
    const events = await collect(request, queryFn);
    expect(events.filter((event) => event.kind === "error")).toEqual([]);
    expect(interrupts).toEqual([]);
});

test("a flagged turn asks the CLI not to switch models by itself, and a cut resume names its entry", async () => {
    withoutTmux();
    let seen: Options | undefined;
    const queryFn: QueryFn = (args) => {
        seen = args.options;
        return fakeQuery({ type: "result", subtype: "success", session_id: "s" })(args);
    };
    await collect({ ...request, spec: { ...request.spec, sessionId: "s", resumeAt: "good-result" } }, queryFn);
    expect(seen?.env?.["CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK"]).toBe("1");
    expect(seen?.resume).toBe("s");
    expect(seen?.resumeSessionAt).toBe("good-result");
    await collect({ ...request, spec: { ...request.spec, resumeAt: "good-result" } }, queryFn);
    // No session to cut: the entry means nothing without the session it was cut from.
    expect(seen?.resumeSessionAt).toBeUndefined();
});

// A turn that asked for a fallback (a benchmark, an automation set so) keeps the CLI's own switch, and the chat says which
// model went on; every other keeps holding for a person, as the owner chose.
test("a turn that asks for a safeguard fallback keeps the CLI's switch, and its notice names both models", async () => {
    withoutTmux();
    let seen: Options | undefined;
    const fallback = {
        type: "system",
        subtype: "model_refusal_fallback",
        session_id: "s",
        trigger: "refusal",
        direction: "retry",
        scope: "session",
        original_model: "claude-opus-5-5",
        fallback_model: "claude-opus-4-8",
        api_refusal_category: "cyber",
        request_id: null,
        retracted_message_uuids: [],
    };
    const queryFn: QueryFn = (args) => {
        seen = args.options;
        return fakeQuery(fallback, { type: "result", subtype: "success", session_id: "s" })(args);
    };
    const events = await collect({ ...request, policy: { ...request.policy, safeguardFallback: true } }, queryFn);
    expect(seen?.env?.["CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK"]).toBeUndefined();
    expect(events.filter((event) => event.kind === "agent_notice")).toEqual([
        {
            kind: "agent_notice",
            level: "warning",
            text: "Claude Opus 5.5's safeguards stopped this turn (cyber): it went on with Claude Opus 4.8, as this turn allows.",
        },
    ]);
    expect(events.filter((event) => event.kind === "error")).toEqual([]);
});

// The SDK gets a controller of its own, since it aborts that itself when its query closes, which must not stop the turn.
// The turn's signal is linked into it, so a stop reaches the SDK whether it came before the SDK started or during it.
test("a stop reaches the SDK through a controller of its own, before the SDK starts or while it runs", async () => {
    withoutTmux();
    const early = new AbortController();
    early.abort();
    let abortedAtStart: boolean | undefined;
    await collect({ ...request, signal: early.signal }, async function* (args) {
        abortedAtStart = args.options.abortController?.signal.aborted;
        yield { type: "result", subtype: "success" } as SDKMessage;
    });
    expect(abortedAtStart).toBe(true);

    const turn = new AbortController();
    let sdk: AbortController | undefined;
    await collect({ ...request, signal: turn.signal }, async function* (args) {
        sdk = args.options.abortController;
        turn.abort();
        yield { type: "result", subtype: "success" } as SDKMessage;
    });
    expect(sdk?.signal.aborted).toBe(true);

    const closing = new AbortController();
    await collect({ ...request, signal: closing.signal }, async function* (args) {
        args.options.abortController?.abort();
        yield { type: "result", subtype: "success" } as SDKMessage;
    });
    expect(closing.signal.aborted).toBe(false);
});

// The link is undone once the SDK has settled: a turn that ended unstopped leaves its signal nothing to keep.
test("a turn that ends unstopped leaves nothing listening on its signal", async () => {
    withoutTmux();
    const turn = new AbortController();
    await collect({ ...request, signal: turn.signal }, fakeQuery({ type: "result", subtype: "success", session_id: "s" }));
    expect(getEventListeners(turn.signal, "abort")).toHaveLength(0);
});

test("an approval carries its notes to Claude before releasing the plan gate", async () => {
    const { result, approvalContext } = await decide(
        { ...request, policy: { ...request.policy, permissionMode: "plan" as const } },
        { tool: "ExitPlanMode", prose: "# Plan" },
        (event) => ({ kind: "plan", requestId: event.requestId, approve: true, feedback: "Use the v2 endpoint" }),
    );
    expect(result.behavior).toBe("allow");
    expect(approvalContext).toBe("The user approved the plan with these instructions:\nUse the v2 endpoint");
});
