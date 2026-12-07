import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type FakeModel, type ScriptedStep, startFakeModel } from "@intentic/fake-model";
import type { JsonValue, ResponsesRequest } from "@intentic/fake-model/responses";
import { e2eTier } from "@intentic/testing/e2e";
import { runAgent } from "../agent/run/harness/claude-code-runner.js";
import { MeterLine } from "../agent/run/spend/meter-line.js";
import { rootExecution } from "../workload/agent-execution.testing.js";
import { conformanceCards, conformanceFleet, turnDirectory } from "./runtime-conformance/kit.testing.js";

// The harness's meter line (run/spend/meter-line.ts) as the model receives it: the Agent SDK's bundled Claude Code CLI
// runs a turn with the meter's hooks against a scripted model, and what reached the wire is read back. The line must ride
// the request after each tool call, beside that call's result rather than anywhere in the cached prefix, and stay where it
// was written in every request after it. Gated with the other wire suites (INTENTIC_E2E_PROVIDERS).

const tier = e2eTier("meter line wire", { enabledBy: "INTENTIC_E2E_PROVIDERS" });

const KEY = "intentic-meter-line";
// A model id the pinned CLI knows: an unknown one changes which request fields it sends.
const MODEL = "claude-opus-4-6";
const TURN_TIMEOUT_MS = 180_000;

const call = (name: string, args: Readonly<Record<string, string>>): ScriptedStep => ({ call: { name, args } });

// SAFETY: every input item the fake model records is a JSON object; only `type` and the fields named here are read.
const itemsOf = (request: ResponsesRequest | undefined): readonly Readonly<Record<string, JsonValue>>[] => (request?.input ?? []) as readonly Readonly<Record<string, JsonValue>>[];

// The result the CLI sent for one call, as text: the CLI 2.1.337 folds a hook's additionalContext into that call's own
// tool_result, as a `<system-reminder>` after its output ("PostToolUse:Read hook additional context: …").
const resultOf = (request: ResponsesRequest | undefined, callId: string): string | undefined => {
    const found = itemsOf(request).find((item) => item["type"] === "function_call_output" && item["call_id"] === callId);
    return found === undefined ? undefined : String(found["output"]);
};

describe.skipIf(!tier.runs)(tier.title, () => {
    let model: FakeModel;
    let cwd: string;

    beforeAll(async () => {
        cwd = await turnDirectory({ "notes.txt": "the meter reads this\n" });
        model = await startFakeModel({
            requireKey: KEY,
            script: [call("Read", { file_path: join(cwd, "notes.txt") }), call("Read", { file_path: join(cwd, "missing.txt") }), { text: "done" }],
        });
        const lease = rootExecution({ localCwd: cwd });
        try {
            for await (const event of runAgent(conformanceFleet, {
                execution: lease.context,
                spec: { prompt: "read the notes", cwd, model: MODEL },
                policy: {},
                tools: {},
                credential: { kind: "routed", baseUrl: model.baseUrl, authToken: KEY },
                hooks: { cards: conformanceCards, meterLine: new MeterLine(MODEL) },
                signal: new AbortController().signal,
            })) {
                void event;
            }
        } finally {
            lease.release();
        }
    }, TURN_TIMEOUT_MS);

    afterAll(async () => {
        await model.close();
        await rm(cwd, { recursive: true, force: true });
    });

    test("the line after a tool's result reaches the next request inside that result, and nowhere in the prefix before it", () => {
        expect(resultOf(model.requests[1], "toolu_1")).toMatch(
            /^1\tthe meter reads this\n[\s\S]*<system-reminder>\nPostToolUse:Read hook additional context: \[harness\] context 1 tokens · turn spend \d+ input-token equivalents · \d+\.\d min elapsed\n<\/system-reminder>/u,
        );
        // Nothing of it in the opening request, nor in the system prompt or the prompt of the one after: only the tail moved.
        expect(JSON.stringify(model.requests[0])).not.toContain("[harness]");
        const { input, ...rest } = model.requests[1] ?? { input: [] };
        expect(JSON.stringify(rest)).not.toContain("[harness]");
        expect(JSON.stringify(input.slice(0, -1))).not.toContain("[harness]");
    });

    test("a failed call's result carries it too, and the line said before stays where it was written", () => {
        expect(resultOf(model.requests[2], "toolu_2")).toContain("PostToolUseFailure:Read hook additional context: [harness] context 1 tokens");
        // The request before is a prefix of this one, item for item: the earlier line rewrote nothing the cache holds.
        const before = [...itemsOf(model.requests[1])];
        expect(itemsOf(model.requests[2]).slice(0, before.length)).toEqual(before);
    });
});
