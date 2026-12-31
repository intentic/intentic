import { appendFileSync, readFileSync } from "node:fs";
import { type ScriptedStep, startFakeModel } from "@intentic/fake-model";

/* The model of held-agents.e2e.test.ts, bundled and run inside the container, where the daemon under test finds it and does
 * not take it along when it dies. A turn's prompt names its case (`case:<name>`), whose script the test left in
 * `/faults/script.json`; the step is how many of the turn's calls have an answer, so a request made twice is answered the
 * same. Every request is a line of `/faults/requests.jsonl`. */

export const MODEL_PORT = 4600;
export const FAULTS_DIR = "/faults";

/** One request of a turn, as the test counts them. */
export interface Asked {
    readonly case: string;
    readonly step: number;
    // What was said into the turn that this request carries.
    readonly steers: readonly string[];
}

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
            const step = (request.input as readonly { readonly type?: string }[]).filter(({ type }) => type === "function_call").length;
            const asked: Asked = { case: name, step, steers: [...new Set(said.match(/steer:[a-z]+/gu) ?? [])] };
            appendFileSync(`${FAULTS_DIR}/requests.jsonl`, `${JSON.stringify(asked)}\n`);
            return script[Math.min(step, script.length - 1)];
        },
    });
}
