import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { type ScriptedStep, startFakeModel } from "@intentic/fake-model";

/* The model of held-agents.e2e.test.ts, bundled and run inside the container, where the daemon under test finds it and does
 * not take it along when it dies. A turn's prompt names its case (`case:<name>`), whose script the test left in
 * `/faults/script.json`; the step is how many of the turn's calls have an answer, so a request made twice is answered the
 * same. Every request is a line of `/faults/requests.jsonl`. An answer said over a time is half said until the test lets its
 * case go on, as its commands are: a daemon can take longer to come back than any answer lasts. */

export const MODEL_PORT = 4600;
export const FAULTS_DIR = "/faults";

/** What lets the commands and answers of a case go on, once it is there. */
export const goOf = (name: string): string => `${FAULTS_DIR}/go-${name}`;

const MUSE_SHELL = "muse__bash";

// A tool of the daemon's as the harness knows it, where that is not `mcp__ui__ask`: OpenCode's names its conversation too,
// `intentic_<key>_ui_ask` (runtimes/opencode/opencode-mcp.ts). Muse's is `mcp__ui.ask`, offered through the translator as
// `mcp__ui__ask`: called by that, the translator parts it into a name and a namespace, and Muse reads the name alone.
// Its shell answers for a command after ten seconds unless told to wait for it, and a daemon can take longer to come back.
const asOffered = (step: ScriptedStep | undefined, tools: string): ScriptedStep | undefined => {
    const muse = tools.includes(`"${MUSE_SHELL}"`);
    if (muse && step?.shell !== undefined) {
        return { call: { name: MUSE_SHELL, args: { command: step.shell, yield_time_ms: 300_000 } } };
    }
    const [, server, tool] = /^mcp__(\w+?)__(\w+)$/u.exec(step?.call?.name ?? "") ?? [];
    if (step?.call === undefined || server === undefined) {
        return step;
    }
    const name = muse ? `mcp__${server}.${tool}` : new RegExp(`intentic_[0-9a-f]+_${server}_${tool}\\b`, "u").exec(tools)?.[0];
    return name === undefined ? step : { ...step, call: { ...step.call, name } };
};

const STILL_RUNS = /Process running with session ID (\d+)/u;

/** One request of a turn, as the test counts them. */
export interface Asked {
    readonly case: string;
    readonly step: number;
    // What was said into the turn that this request carries.
    readonly steers: readonly string[];
}

const letGo = async (name: string): Promise<void> => {
    while (!existsSync(goOf(name))) {
        await sleep(100);
    }
};

if (import.meta.main) {
    const scripts = JSON.parse(readFileSync(`${FAULTS_DIR}/script.json`, "utf8")) as Record<string, readonly ScriptedStep[]>;
    await startFakeModel({
        port: MODEL_PORT,
        respond: (request) => {
            const said = JSON.stringify(request.input);
            const name = /case:([a-z-]+)/u.exec(said)?.[1];
            const script = name === undefined ? undefined : scripts[name];
            // A title, a summary: asked with no tools, and no part of the turn.
            if (name === undefined || script === undefined || ((request["tools"] ?? []) as readonly unknown[]).length === 0) {
                return { text: "A title" };
            }
            // Muse has a model look over a turn that ends, which answers by a call of its own: no step of the turn either.
            const decides = JSON.stringify(request["tools"]).match(/"name":"([^"]*submit_reminder_decision)"/u)?.[1];
            if (decides !== undefined) {
                return { call: { name: decides, args: { decision: "none", next_step: null, reason: null } } };
            }
            // An answered call is an item of its own on the Responses surface, and a `tool` message in a chat.
            const answers = (request.input as readonly { readonly type?: string; readonly role?: string }[]).filter(({ type, role }) => type === "function_call" || role === "tool").map((item) => JSON.stringify(item));
            // Codex answers for a command that takes long before it is over, and the model waits on: no step of the script.
            const waits = STILL_RUNS.exec(answers.at(-1) ?? "")?.[1];
            if (waits !== undefined) {
                return { call: { name: "write_stdin", args: { session_id: Number(waits), chars: "", yield_time_ms: 30_000 } } };
            }
            const step = answers.filter((answer) => !STILL_RUNS.test(answer)).length;
            const asked: Asked = { case: name, step, steers: [...new Set(said.match(/steer:[a-z]+/gu) ?? [])] };
            appendFileSync(`${FAULTS_DIR}/requests.jsonl`, `${JSON.stringify(asked)}\n`);
            const answer = asOffered(script[Math.min(step, script.length - 1)], JSON.stringify(request["tools"]));
            return answer?.overMs === undefined ? answer : { ...answer, until: () => letGo(name) };
        },
    });
}
