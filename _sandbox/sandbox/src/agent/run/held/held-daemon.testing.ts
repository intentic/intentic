import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { setTimeout as sleep } from "node:timers/promises";
import { createHoldingsIndex, type Share } from "../../../conversations/actor/conversation-holdings.js";
import { openRunLog, readMarkedRunLog } from "../../../sessions/run-log.js";
import { EventQueue } from "../event-queue.js";
import type { AgentQuery } from "../harness/claude-code-stream.js";
import { TurnRun } from "../turn/turn-runs.js";
import { heldPaths, HOLDER_FILES, readHeldRecord, stillRuns } from "../../../sessions/held-files.js";
import { HeldRun, type Reached, sourceOfHolder, sourceOfLogs, type Takeover } from "./held-run.js";
import { toldIn } from "./takeover-lines.js";

/* One daemon of held-run.integration.test.ts, as a process of its own so a test can kill it with -9: `bun held-daemon.testing.ts
 * <dir>`. It starts the agent of the one run in `dir`, or takes it over where a daemon before it left one, draws its rows as
 * a turn does, and writes them to `rows.json` once the agent has ended. The agent is `AGENT` below: a program that speaks the
 * CLI's lines. The SDK is the least of one: it opens, says the prompt, answers requests and hands the messages on. */

export const RUN = "run-1";
export const MESSAGES = 40;

// Says each message once, asks half way whether it may go on, and says the last ones only once `finish` is there, so a test's
// last kill always finds it at work.
const AGENT = `
const { appendFileSync, existsSync } = require("node:fs");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const lines = require("node:readline").createInterface({ input: process.stdin });
let allowed; const may = new Promise((resolve) => (allowed = resolve));
lines.on("line", async (line) => {
    const { type, request, request_id, response } = JSON.parse(line);
    if (type === "control_request") say({ type: "control_response", response: { subtype: "success", request_id, response: {} } });
    if (type === "control_response" && response.request_id === "may") allowed();
    if (type !== "user") return;
    appendFileSync(process.argv[1] + "/prompts", "x");
    for (let n = 0; n < ${String(MESSAGES)}; n += 1) {
        if (n === ${String(MESSAGES / 2)} && process.argv[2] === "asks") {
            say({ type: "control_request", request_id: "may", request: { subtype: "can_use_tool" } });
            await may;
        }
        while (n === ${String(MESSAGES - 3)} && !existsSync(process.argv[1] + "/finish")) await wait(5);
        say({ type: "assistant", message: { content: [{ type: "text", text: "m" + n + " " } ] } });
        await wait(25);
    }
    say({ type: "result", subtype: "success", num_turns: 1 });
    process.exit(3);
});`;

const [dir = "", manner = "plain"] = import.meta.main ? process.argv.slice(2) : [];

const least = (held: HeldRun, asked: () => Promise<void>): AgentQuery => {
    const cli = held.spawn({
        workload: { class: "agentRuntime", spawnDepth: 0 },
        command: process.execPath,
        args: ["-e", AGENT, dir, manner],
        env: { ...process.env },
        onStderr: (text) => process.stderr.write(text),
        dispose: async () => undefined,
        direct: () => spawn(process.execPath, ["-e", AGENT, dir, manner], { stdio: ["pipe", "pipe", "pipe"] }),
    })!;
    const say = (message: object): void => void cli.stdin.write(`${JSON.stringify(message)}\n`);
    // As the SDK does with what it was handed.
    process.on("exit", () => cli.kill("SIGTERM"));
    cli.once("exit", (code: number | null) => writeFileSync(join(dir, "ended"), String(code)));
    say({ type: "control_request", request_id: `open-${String(process.pid)}`, request: { subtype: "initialize" } });
    say({ type: "user", message: { role: "user", content: "go" } });
    return (async function* () {
        for await (const line of createInterface({ input: cli.stdout })) {
            const message = JSON.parse(line) as { readonly type: string; readonly request_id?: string };
            if (message.type === "control_request") {
                void asked().then(() => say({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } }));
            } else if (message.type !== "control_response") {
                // SAFETY: the agent above says nothing but the messages this turn reads.
                yield message as unknown as SDKMessage;
            }
        }
    })();
};

const takeoverIn = async (): Promise<{ readonly takeover: Takeover; readonly rows: readonly TranscriptRow[] } | undefined> => {
    const record = await readHeldRecord(RUN);
    const drawn = await readMarkedRunLog(dir, RUN);
    if (record === undefined || drawn === undefined) {
        return undefined;
    }
    const source = stillRuns(record.holder) ? await sourceOfHolder(heldPaths(RUN).socket) : sourceOfLogs(record.logs, statSync(join(record.logs, HOLDER_FILES.output)).size);
    return { takeover: { record, mark: drawn.mark, told: toldIn(readFileSync(join(record.logs, HOLDER_FILES.input), "utf8")), source, parked: [], cutAt: Date.now() }, rows: drawn.rows };
};

const daemon = async (): Promise<void> => {
    const left = await takeoverIn();
    const say = (what: string, about: unknown): void => appendFileSync(join(dir, "daemon.log"), `${what} ${JSON.stringify(about)}\n`);
    say("up", { from: left?.takeover.mark.at });
    const run = new TurnRun(left?.rows ?? [{ role: "user", text: "go" }], 1, RUN, left?.takeover.mark.standing);
    const log = openRunLog(dir, { run: RUN, startedAt: 1, rows: [...run.rows] }, (message) => say("log", message), 15, left?.takeover.mark);
    run.tap = log.append;
    const logger = { info: (_about: unknown, message?: string) => say("info", message), warn: (_about: unknown, message?: string) => say("warn", message) };
    const share: Share = new Map();
    // SAFETY: what a held run says goes through these two and nothing else of a logger.
    const held = new HeldRun({ conversations: createHoldingsIndex(() => share), logger: logger as never, conversationId: "conv-1", run: RUN, logs: join(dir, `held-${RUN}`) }, left?.takeover);
    held.keptBy({ rows: () => run.rowCount, standing: () => run.standing, log });
    held.prepare({ turnId: "turn-1", engine: process.execPath, tokens: {} }, "ns");
    held.watch({ posture: { mode: "default" }, carriedCostUsd: 0 });
    const queue = new EventQueue<AgentEvent | Reached>();
    // The one thing it asks waits for a person, whom the test plays.
    const asked = async (): Promise<void> => {
        say("asked", {});
        while (!existsSync(join(dir, "yes"))) {
            await sleep(5);
        }
    };
    const messages = held.following(() => least(held, asked), (mark) => queue.push(mark))({ prompt: "go", options: {} });
    void (async () => {
        for await (const message of messages) {
            const event: AgentEvent = message.type === "assistant" ? { kind: "delta", text: (message.message.content[0] as { readonly text: string }).text } : { kind: "text_end" };
            held.streamed(event);
            queue.push(event);
        }
        queue.end();
    })();
    for await (const event of held.paced(queue)) {
        if (held.replaying) {
            run.hearAgain(event);
        } else {
            run.push(event);
        }
    }
    await held.over();
    await log.close(true);
    writeFileSync(join(dir, "rows.json"), JSON.stringify(run.rows));
};

if (import.meta.main) {
    process.on("SIGTERM", () => process.exit(0));
    await daemon();
    process.exit(0);
}
