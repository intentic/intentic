import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AgentOptions, InteractionUpdate, SDKCustomToolResult, SendOptions } from "@cursor/sdk";

/* A stand-in for @cursor/sdk 1.7.0 whose model is a script, for a turn whose daemon a test kills
 * (e2e/held-cursor.e2e.test.ts): nobody here has an account the real one would run with. Bundled, and loaded in the SDK's place
 * by whichever process runs the turn. What it does towards the daemon is what the real one does, read off its code:
 *
 * - Every hook of the machine's hooks file is a shell command of this process's own environment, its payload on stdin. One that
 *   can refuse and says nothing readable, or takes longer than its limit, refuses the call.
 * - A tool is said to start, then its hooks are asked, then it runs, then it is said to be done.
 * - A custom tool is called as it was given, and no hook is asked about it.
 * - A steer is answered as the model takes it, which is at its next step, or as the run ends without having done so.
 *
 * A prompt names its script (`case:<name>`) in `<dir>/script.json`; each step the model is asked for is a line of
 * `<dir>/requests.jsonl`, each prompt it hears one of `<dir>/prompts.jsonl`, and what each of its calls came to one of
 * `<dir>/results.jsonl`. `<token>` in a step stands for the first of the privacy shield's tokens a result had. */

export interface StandInStep {
    readonly text?: string;
    /** Half of `text` is said at once, and the rest once the test lets the case go on. */
    readonly waits?: true;
    readonly shell?: string;
    readonly write?: { readonly path: string; readonly text: string };
    /** One of the daemon's own tools, by the name every runtime knows it by. */
    readonly call?: { readonly name: string; readonly args: Record<string, unknown> };
    /** A tool of one of the turn's MCP servers. */
    readonly mcp?: { readonly server: string; readonly tool: string; readonly args: Record<string, unknown> };
}

/** What a call of a case came to, as the model read it. */
export interface StandInResult {
    readonly case: string;
    readonly step: number;
    readonly result: Record<string, unknown>;
}

/** One step of a case the model was asked for; the one after its last says that the run is over. */
export interface StandInAsked {
    readonly case: string;
    readonly step: number;
    /** What was said into the turn that the model has heard by then. */
    readonly steers: readonly string[];
}

// Read by name off the module that stands in the SDK's place, as every export below is.
/** @public */
export class RateLimitError extends Error {}
/** @public */
export class AuthenticationError extends Error {}
/** @public */
export class AgentBusyError extends Error {}
/** @public */
export class AgentNotFoundError extends Error {}
/** @public */
export class NetworkError extends Error {}
/** @public */
export class UnknownAgentError extends Error {}

const dir = (): string => process.env["INTENTIC_CURSOR_STAND_IN_DIR"] ?? "/faults";
/** What lets the case go on, once it is there. */
const goOf = (name: string): string => `go-${name}`;
const noted = (file: string, line: object): void => appendFileSync(join(dir(), file), `${JSON.stringify(line)}\n`);

interface Hook {
    readonly command: string;
    readonly failClosed?: boolean;
    readonly timeout?: number;
}
type Answer = Record<string, unknown>;

const HOOKS_FILE = process.env["INTENTIC_CURSOR_HOOKS_FILE"] ?? "/etc/cursor/hooks.json";
const DEFAULT_LIMIT_S = 60;
const DENIED: Answer = { permission: "deny", user_message: "A hook that has to allow this did not answer." };

const ran = (command: string, env: NodeJS.ProcessEnv, { stdin, cwd, limitMs }: { readonly stdin?: string; readonly cwd?: string; readonly limitMs?: number }): Promise<{ readonly out: string; readonly code: number }> =>
    new Promise((resolve) => {
        const child = spawn("/bin/bash", ["-c", command], { env, stdio: ["pipe", "pipe", "inherit"], ...(cwd === undefined ? {} : { cwd }) });
        const limit = limitMs === undefined ? undefined : setTimeout(() => child.kill("SIGKILL"), limitMs);
        let out = "";
        child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
        child.stdin.on("error", () => undefined);
        child.stdin.end(stdin ?? "");
        child.on("error", (error) => resolve({ out: error.message, code: 127 }));
        child.on("close", (code) => {
            clearTimeout(limit);
            resolve({ out, code: code ?? 1 });
        });
    });

const answerOf = (out: string): Answer | undefined => {
    try {
        return JSON.parse(out) as Answer;
    } catch {
        // a hook that says nothing readable has not answered.
        return undefined;
    }
};

class StandIn {
    readonly agentId: string;
    private readonly hooks: Record<string, readonly Hook[]>;
    private shellEnv: Record<string, string> = {};
    private name = "";
    private step = 0;
    private token: string | undefined;
    private readonly steers: string[] = [];
    private closed = false;

    constructor(
        private readonly options: AgentOptions,
        resumed: string | undefined,
    ) {
        this.agentId = resumed ?? `agent-${randomUUID()}`;
        this.hooks = existsSync(HOOKS_FILE) ? (JSON.parse(readFileSync(HOOKS_FILE, "utf8")) as { readonly hooks: Record<string, readonly Hook[]> }).hooks : {};
    }

    private get cwd(): string {
        const { cwd } = this.options.local ?? {};
        return typeof cwd === "string" ? cwd : process.cwd();
    }

    private async asked(hook: string, payload: Answer): Promise<Answer> {
        const all: Answer = {};
        for (const { command, failClosed, timeout } of this.hooks[hook] ?? []) {
            const stdin = JSON.stringify({ conversation_id: this.agentId, generation_id: "g", hook_event_name: hook, workspace_roots: [this.cwd], ...payload });
            const { out, code } = await ran(command, { ...process.env }, { stdin, limitMs: 1_000 * (timeout ?? DEFAULT_LIMIT_S) });
            const answer = code === 0 ? answerOf(out) : undefined;
            if (answer === undefined && failClosed === true) {
                return DENIED;
            }
            Object.assign(all, answer);
        }
        return all;
    }

    // What refuses a call, by what was said of it.
    private static refusal(answer: Answer): string | undefined {
        return answer["permission"] === "deny" ? String(answer["agent_message"] ?? answer["user_message"]) : undefined;
    }

    private async shell(command: string): Promise<{ readonly args: Answer; readonly result: Answer }> {
        const before = await this.asked("preToolUse", { tool_name: "Shell", tool_input: { command, cwd: this.cwd } });
        const input = { command, cwd: this.cwd, ...(before["updated_input"] as { readonly command?: string; readonly cwd?: string } | undefined) };
        const args = { command: input.command, workingDirectory: input.cwd };
        const refused = StandIn.refusal(before) ?? StandIn.refusal(await this.asked("beforeShellExecution", { command: input.command, cwd: input.cwd }));
        if (refused !== undefined) {
            return { args, result: { status: "error", error: { message: refused } } };
        }
        const { out, code } = await ran(input.command, { ...process.env, ...this.shellEnv }, { cwd: input.cwd });
        return { args, result: { status: "success", value: { stdout: out, stderr: "", exitCode: code } } };
    }

    private async write({ path, text }: NonNullable<StandInStep["write"]>): Promise<{ readonly args: Answer; readonly result: Answer }> {
        const args = { path, fileText: text };
        const refused = StandIn.refusal(await this.asked("preToolUse", { tool_name: "Write", tool_input: { file_path: path, content: text } }));
        if (refused !== undefined) {
            return { args, result: { status: "error", error: { message: refused } } };
        }
        appendFileSync(path, text);
        return { args, result: { status: "success", value: {} } };
    }

    private async custom({ name, args }: NonNullable<StandInStep["call"]>, callId: string): Promise<{ readonly args: Answer; readonly result: Answer }> {
        const called = { providerIdentifier: "custom-user-tools", toolName: name, args };
        try {
            const tool = this.options.local?.customTools?.[name];
            if (tool === undefined) {
                throw new Error(`there is no tool ${name}`);
            }
            const said: SDKCustomToolResult = await tool.execute(args as Parameters<typeof tool.execute>[0], { toolCallId: callId });
            const content = typeof said === "object" && said !== null && "content" in said && Array.isArray(said["content"]) ? (said["content"] as readonly { readonly text?: string }[]) : [{ text: String(said) }];
            return { args: called, result: { status: "success", value: { content: content.map(({ text }) => ({ text: { text: text ?? "" } })) } } };
        } catch (error) {
            return { args: called, result: { status: "error", error: { message: error instanceof Error ? error.message : String(error) } } };
        }
    }

    private async letGo(): Promise<void> {
        while (!existsSync(join(dir(), goOf(this.name)))) {
            await sleep(50);
        }
    }

    private async talk(text: string, waits: boolean, say: (update: Answer) => Promise<void>): Promise<void> {
        const words = text.split(/(?<= )/u);
        for (const [at, word] of words.entries()) {
            if (waits && at === Math.floor(words.length / 2)) {
                await this.letGo();
            }
            await say({ type: "text-delta", text: word });
            await sleep(5);
        }
    }

    private async mcp({ server, tool, args }: NonNullable<StandInStep["mcp"]>): Promise<{ readonly args: Answer; readonly result: Answer }> {
        const called = { providerIdentifier: server, toolName: tool, args };
        const refused = StandIn.refusal(await this.asked("beforeMCPExecution", { mcp_server_name: server, tool_name: tool, tool_input: args }));
        const at = this.options.mcpServers?.[server];
        if (refused !== undefined || at === undefined || !("url" in at)) {
            return { args: called, result: { status: "error", error: { message: refused ?? `there is no server ${server}` } } };
        }
        const headers = { ...at.headers, "content-type": "application/json", accept: "application/json, text/event-stream" };
        try {
            const answered = await fetch(at.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }) });
            return { args: called, result: { status: "success", value: { content: [{ text: { text: `${String(answered.status)} ${await answered.text()}` } }] } } };
        } catch (error) {
            return { args: called, result: { status: "error", error: { message: String(error) } } };
        }
    }

    // One call of the script: said to start, made, and said to be done.
    private async called({ shell, write, call, mcp }: StandInStep, say: (update: Answer) => Promise<void>): Promise<void> {
        const callId = `call-${this.name}-${String(this.step)}`;
        const [type, asked, made] =
            shell !== undefined
                ? ["shell", { command: shell, workingDirectory: this.cwd }, () => this.shell(shell)]
                : write !== undefined
                  ? ["write", { path: write.path, fileText: write.text }, () => this.write(write)]
                  : mcp !== undefined
                    ? ["mcp", { providerIdentifier: mcp.server, toolName: mcp.tool, args: mcp.args }, () => this.mcp(mcp)]
                    : ["mcp", { providerIdentifier: "custom-user-tools", toolName: call!.name, args: call!.args }, () => this.custom(call!, callId)];
        await say({ type: "tool-call-started", callId, modelCallId: callId, toolCall: { type, args: asked } });
        const { args, result } = await made();
        this.token ??= /⟦[A-Z_]+_\d+⟧/u.exec(JSON.stringify(result))?.[0];
        noted("results.jsonl", { case: this.name, step: this.step, result } satisfies StandInResult);
        await say({ type: "tool-call-completed", callId, modelCallId: callId, toolCall: { type, args, result } });
    }

    async send(prompt: string, { onDelta }: SendOptions): Promise<object> {
        const say = async (update: Answer): Promise<void> => {
            // SAFETY: the updates below are the SDK's own shapes, less the fields nobody here reads.
            await onDelta?.({ update: update as unknown as InteractionUpdate });
        };
        const { local } = this.options;
        if (local?.customTools === undefined) {
            // A title or a summary, which is offered no tool.
            await say({ type: "text-delta", text: "A title" });
            return { wait: async () => ({ status: "finished" }), cancel: async () => undefined };
        }
        noted("prompts.jsonl", { agent: this.agentId, prompt });
        const scripts = JSON.parse(readFileSync(join(dir(), "script.json"), "utf8")) as Record<string, readonly StandInStep[]>;
        const named = /case:([a-z-]+)/u.exec(prompt)?.[1];
        this.name = named ?? this.name;
        // A prompt that names none is what was said into the run before it and not taken there.
        const script = named === undefined ? [{ text: `Heard: ${prompt}` }] : (scripts[named] ?? []);
        const waiting: { readonly text: string; readonly taken: (outcome: string) => void }[] = [];
        let cancelled = false;

        // The model is asked for its next step, with all that was said meanwhile.
        const next = (): void => {
            for (const { text, taken } of waiting.splice(0)) {
                this.steers.push(text);
                taken("complete_delivered");
            }
            noted("requests.jsonl", { case: this.name, step: this.step, steers: [...this.steers] } satisfies StandInAsked);
        };
        const run = (async () => {
            if (this.step === 0) {
                this.shellEnv = ((await this.asked("sessionStart", {}))["env"] as Record<string, string> | undefined) ?? {};
            }
            await this.asked("beforeSubmitPrompt", { prompt });
            for (const written of script) {
                if (cancelled || this.closed) {
                    break;
                }
                next();
                const step = JSON.parse(JSON.stringify(written).replaceAll("<token>", this.token ?? "<token>")) as StandInStep;
                await (step.text === undefined ? this.called(step, say) : this.talk(step.text, step.waits === true, say));
                this.step += 1;
            }
            noted("requests.jsonl", { case: this.name, step: this.step, steers: [...this.steers] } satisfies StandInAsked);
            await say({ type: "turn-ended", usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } });
            for (const { taken } of waiting.splice(0)) {
                taken("revert_to_followup");
            }
            return { id: "run", status: cancelled ? "cancelled" : "finished" };
        })();
        return {
            wait: () => run,
            cancel: async () => {
                cancelled = true;
            },
            steer: (text: string) => new Promise<string>((taken) => waiting.push({ text, taken })),
        };
    }

    close(): void {
        this.closed = true;
    }
}

/** @public */
export const Agent = {
    create: async (options: AgentOptions): Promise<StandIn> => new StandIn(options, undefined),
    resume: async (agentId: string, options: AgentOptions): Promise<StandIn> => new StandIn(options, agentId),
};

/** @public */
export const Cursor = { models: { list: async () => [{ id: "auto", displayName: "Auto" }] } };
