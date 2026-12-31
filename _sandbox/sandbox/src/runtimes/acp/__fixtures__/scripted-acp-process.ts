import { appendFileSync, existsSync, readFileSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { webStream } from "@intentic/base/web-stream";
import { type AgentContext, methods, ndJsonStream, type PromptResponse, type SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { fakeAcpAgentApp, SHIP_FORM } from "./fake-acp-agent.js";

/* The fake agent over stdio with a script for a mind, for a turn whose daemon a test kills (e2e/held-acp.e2e.test.ts): it loads
 * what another process of it opened, and has its commands run in terminals of the client's, as Devin's and Kimi's do. A prompt
 * names its script (`case:<name>`) in `<dir>/script.json`; each step it comes to is a line of `<dir>/requests.jsonl`, each prompt
 * it hears one of `<dir>/prompts.jsonl`, and what each of its calls came to one of `<dir>/results.jsonl`. */

export interface AcpStep {
    readonly text?: string;
    /** Half of `text` is said at once, and the rest once the test lets the case go on. */
    readonly waits?: true;
    /** A command: its permission asked for, then run in a terminal, waited for and read. */
    readonly shell?: string;
    /** It is run without asking first. */
    readonly unasked?: true;
    /** It is neither waited for nor given back, as a dev server is. */
    readonly leaves?: true;
    /** A form a person fills (elicitation/create). */
    readonly form?: true;
    /** Its process ends: once its prompt is answered, or there and then, the first time it comes to this. */
    readonly exits?: "answered" | "at once";
}

/** What a call of a case came to, as the agent heard it. */
export interface AcpResult {
    readonly case: string;
    readonly step: number;
    readonly result: Record<string, unknown>;
}

const DIR = process.env["INTENTIC_FAKE_ACP_DIR"] ?? "/faults";
const noted = (file: string, line: object): void => appendFileSync(join(DIR, file), `${JSON.stringify(line)}\n`);

const letGo = (name: string): Promise<void> =>
    new Promise((resolve) => {
        const look = (): void => {
            if (existsSync(join(DIR, `go-${name}`))) {
                watcher.close();
                resolve();
            }
        };
        // Watched before it is looked for, so one written in between is not missed.
        const watcher = watch(DIR, look);
        look();
    });

const reason = (error: unknown): string => (error instanceof Error ? `${error.message} ${JSON.stringify((error as { readonly data?: unknown }).data ?? "")}` : String(error));

class Scripted {
    constructor(
        private readonly name: string,
        private readonly sessionId: string,
        private readonly ctx: AgentContext,
    ) {}

    private update(update: SessionUpdate): Promise<void> {
        return this.ctx.notify(methods.client.session.update, { sessionId: this.sessionId, update });
    }

    private async talk(text: string, waits: boolean): Promise<void> {
        const words = text.split(/(?<= )/u);
        for (const [at, word] of words.entries()) {
            if (waits && at === Math.floor(words.length / 2)) {
                await letGo(this.name);
            }
            await this.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: word } });
            await sleep(5);
        }
    }

    // Whether a person, or the owner's rules, let the call run.
    private async allowed(toolCallId: string, command: string): Promise<boolean> {
        const { outcome } = await this.ctx.request(methods.client.session.requestPermission, {
            sessionId: this.sessionId,
            toolCall: { toolCallId, kind: "execute", title: command, rawInput: { command } },
            options: [
                { optionId: "once", name: "Allow once", kind: "allow_once" },
                { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
        });
        return outcome.outcome === "selected" && outcome.optionId === "once";
    }

    private async ran(toolCallId: string, { shell: command, leaves }: AcpStep): Promise<Record<string, unknown>> {
        const { sessionId } = this;
        const { terminalId } = await this.ctx.request(methods.client.terminal.create, { sessionId, command: "bash", args: ["-c", command ?? ""] });
        if (leaves === true) {
            return { terminalId };
        }
        await this.update({ sessionUpdate: "tool_call_update", toolCallId, status: "in_progress", content: [{ type: "terminal", terminalId }] });
        const exit = await this.ctx.request(methods.client.terminal.waitForExit, { sessionId, terminalId });
        const { output } = await this.ctx.request(methods.client.terminal.output, { sessionId, terminalId });
        await this.ctx.request(methods.client.terminal.release, { sessionId, terminalId });
        return { output, ...exit };
    }

    private async shell(command: string, step: AcpStep, toolCallId: string): Promise<Record<string, unknown>> {
        await this.update({ sessionUpdate: "tool_call", toolCallId, kind: "execute", title: command, rawInput: { command }, status: "pending" });
        const result = await (async () => {
            try {
                return step.unasked === true || (await this.allowed(toolCallId, command)) ? await this.ran(toolCallId, step) : { refused: true };
            } catch (error) {
                return { failed: reason(error) };
            }
        })();
        const said = typeof result["output"] === "string" ? result["output"] : JSON.stringify(result);
        await this.update({
            sessionUpdate: "tool_call_update",
            toolCallId,
            status: result["exitCode"] === 0 ? "completed" : "failed",
            content: [{ type: "content", content: { type: "text", text: said } }],
        });
        return result;
    }

    async run(steps: readonly AcpStep[]): Promise<PromptResponse> {
        for (const [step, written] of steps.entries()) {
            const { text, waits, shell, form, exits } = written;
            noted("requests.jsonl", { case: this.name, step, steers: [] });
            if (text !== undefined) {
                await this.talk(text, waits === true);
            }
            const result =
                shell !== undefined
                    ? await this.shell(shell, written, `call-${String(step)}`)
                    : form === true
                      ? { ...(await this.ctx.request(methods.client.elicitation.create, { sessionId: this.sessionId, mode: "form", message: "How should I ship it?", requestedSchema: SHIP_FORM })) }
                      : undefined;
            if (result !== undefined) {
                noted("results.jsonl", { case: this.name, step, result } satisfies AcpResult);
            }
            const exited = join(DIR, `exited-${this.name}`);
            if (exits === "at once" && !existsSync(exited)) {
                // Once what it said is out.
                await sleep(200);
                writeFileSync(exited, "");
                process.exit(1);
            }
            if (exits === "answered") {
                // Once the answer, which is said as this returns, is out.
                setTimeout(() => process.exit(0), 200);
            }
        }
        noted("requests.jsonl", { case: this.name, step: steps.length, steers: [] });
        return { stopReason: "end_turn" };
    }
}

fakeAcpAgentApp({
    resumes: true,
    prompt: async (text, sessionId, ctx) => {
        const name = /case:([a-z-]+)/u.exec(text)?.[1];
        const script = name === undefined ? undefined : (JSON.parse(readFileSync(join(DIR, "script.json"), "utf8")) as Record<string, readonly AcpStep[]>)[name];
        if (name === undefined || script === undefined) {
            // A title or a summary, which is no turn's.
            return undefined;
        }
        noted("prompts.jsonl", { case: name, session: sessionId, pid: process.pid });
        return new Scripted(name, sessionId, ctx).run(script);
    },
}).connect(ndJsonStream(Writable.toWeb(process.stdout), webStream<Uint8Array>(Readable.toWeb(process.stdin))));
