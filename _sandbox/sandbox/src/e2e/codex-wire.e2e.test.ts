import { existsSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeModel, type ScriptedStep } from "@intentic/fake-model";
import { hasTool, type ResponsesRequest, systemInstructions, toolOutputs, userMessages } from "@intentic/fake-model/responses";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { e2eTier } from "@intentic/testing/e2e";
import type { AgentRequest, CodexCredential, TurnPolicy, TurnSpec, TurnTools } from "../agent/providers/agent-request.js";
import { createCodexAgent } from "../runtimes/codex/codex-agent.js";
import { writeCodexConfig } from "../runtimes/codex/codex-config.js";
import { IMAGEGEN_NOTE } from "../runtimes/codex/codex-instructions.js";
import { codexBinary } from "../runtimes/codex/codex-path.js";
import { UNKNOWN_MODEL_PROMPT } from "../runtimes/codex/startup/codex-unknown-model-prompt.js";
import { opt } from "../opt.js";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { rootExecution } from "../workload/agent-execution.testing.js";

// Where a turn here parks its cards: one fleet's actors.
const cards = parkedCards(memoryFleet().conversations);

// Real Codex CLI and adapter against a scripted model, parameterized across two model families whose wire formats
// differ; a missing binary fails the suite instead of skipping it.

const tier = e2eTier("codex wire conformance", { enabledBy: "INTENTIC_E2E_PROVIDERS" });

// Model ids the pinned CLI knows; an unknown id turns into a warning-turned-error frame unrelated to the test.
const MODELS: readonly { readonly id: string; readonly surface: string }[] = [
    { id: "gpt-5.2-codex", surface: "flat tools, top-level instructions" },
    { id: "gpt-5.6-sol", surface: "namespaced tools, developer-message instructions" },
];

const AUTH_TOKEN = "intentic-conformance-bearer";

// Prepares CODEX_HOME exactly as the daemon does (real config.toml/hooks.json, not a bare dir); app-server refuses a
// home that doesn't exist.
const scratch = async (): Promise<{ cwd: string; codexHome: string }> => {
    const root = await mkdtemp(join(tmpdir(), "codex-wire-"));
    const codexHome = join(root, "home");
    await writeCodexConfig(codexHome, "");
    return { cwd: root, codexHome };
};

interface TurnResult {
    readonly events: readonly AgentEvent[];
    readonly requests: readonly ResponsesRequest[];
    readonly bearers: readonly (string | undefined)[];
    readonly cwd: string;
    readonly codexHome: string;
}

// One real Codex turn against a scripted model; the adapter has no runner override, so it spawns and speaks JSON-RPC
// exactly as a live turn does.
// What a scenario changes about the turn, group by group; everything else is the plain turn below.
interface TurnOverrides {
    readonly spec?: Partial<Pick<TurnSpec, "prompt" | "systemPrompt" | "systemAppend">>;
    readonly policy?: Pick<TurnPolicy, "unattended">;
    readonly tools?: Pick<TurnTools, "cliEnv">;
}

const runTurn = async (modelId: string, script: readonly ScriptedStep[], overrides: TurnOverrides = {}): Promise<TurnResult> => {
    const { cwd, codexHome } = await scratch();
    const model = await startFakeModel({ script, requireKey: AUTH_TOKEN });
    const controller = new AbortController();
    const events: AgentEvent[] = [];
    const lease = rootExecution({ localCwd: cwd });
    try {
        const agent = createCodexAgent({ codexHome });
        for await (const event of agent({
            execution: lease.context,
            spec: { prompt: "do the thing", cwd, model: modelId, ...overrides.spec },
            policy: { ...overrides.policy },
            tools: { ...overrides.tools },
            credential: { kind: "codex-endpoint", baseUrl: model.baseUrl, authToken: AUTH_TOKEN },
            hooks: { cards },
            signal: controller.signal,
        })) {
            events.push(event);
        }
        return { events, requests: [...model.requests], bearers: [...model.bearers], cwd, codexHome };
    } finally {
        controller.abort();
        lease.release();
        await model.close();
    }
};

type ErrorFrame = Extract<AgentEvent, { kind: "error" }>;

const errorFrames = (events: readonly AgentEvent[]): readonly ErrorFrame[] => events.filter((event): event is ErrorFrame => event.kind === "error");

// Failures excluding codex-advisory frames, which the adapter lets a turn carry on past; conflating the two would hide
// a real failure or fail every scenario.
const errorsIn = (events: readonly AgentEvent[]): readonly string[] =>
    errorFrames(events)
        .filter((event) => event.code !== "codex-advisory")
        .map((event) => event.message);

const proseIn = (events: readonly AgentEvent[]): string =>
    events
        .filter((event) => event.kind === "delta")
        .map((event) => (event as Extract<AgentEvent, { kind: "delta" }>).text)
        .join("");

describe.skipIf(!tier.runs)(tier.title, () => {
    // Asked for but unable to run is a failure, not a skip; the thrown message names the fix.
    beforeAll(async () => {
        const binary = await codexBinary();
        if (binary === undefined) {
            throw new Error(
                "the codex conformance tier was asked for but no codex binary resolves: install the codex pack (image-packs/codex.Dockerfile), or unset INTENTIC_E2E_PROVIDERS to stand the tier down deliberately",
            );
        }
    });

    // Another provider's model on Codex (routes/model-routes.ts): an id outside OpenAI's catalog, on its own provider
    // block at the route's versioned root and bearer, with OpenAI's hosted tools left out of what the model is offered.
    test("a hosted route's model is reached on its own provider block, offered no OpenAI-only tool", async () => {
        const { cwd, codexHome } = await scratch();
        const model = await startFakeModel({ script: [{ text: "hosted answer" }], requireKey: "hosted-key" });
        const controller = new AbortController();
        const lease = rootExecution({ localCwd: cwd });
        const events: AgentEvent[] = [];
        try {
            for await (const event of createCodexAgent({ codexHome })({
                execution: lease.context,
                spec: { prompt: "do the thing", cwd, model: "glm-5.3" },
                policy: {},
                tools: {},
                credential: { kind: "codex-endpoint", baseUrl: model.baseUrl, authToken: "hosted-key", hosted: { id: "intentic-zai", path: "/v1", contextWindow: 200_000 } },
                hooks: { cards },
                signal: controller.signal,
            })) {
                events.push(event);
            }
            expect(errorsIn(events)).toEqual([]);
            expect(proseIn(events)).toContain("hosted answer");
            expect(model.requests[0]?.model).toBe("glm-5.3");
            expect(new Set(model.bearers)).toEqual(new Set(["hosted-key"]));
            expect(hasTool(model.requests[0]!, "web_search")).toBe(false);
            expect(hasTool(model.requests[0]!, "image_generation")).toBe(false);
            // Nor told where pictures it cannot make are filed.
            expect(JSON.stringify(model.requests[0])).not.toContain(IMAGEGEN_NOTE);
        } finally {
            controller.abort();
            lease.release();
            await model.close();
        }
    });

    // Codex counts 258,400 tokens for a model it does not know, whatever `model_context_window` says, unless the model has a
    // row of its own (startup/codex-model-row.ts), and that row must carry the base prompt Codex would have sent.
    test("a hosted model's whole window reaches Codex, and nothing else about the request changes", async () => {
        const askedWith = async (contextWindow: number | undefined): Promise<{ request: ResponsesRequest; window: number | undefined }> => {
            const { cwd, codexHome } = await scratch();
            const model = await startFakeModel({ script: [{ text: "hosted answer" }], requireKey: "hosted-key" });
            const controller = new AbortController();
            const lease = rootExecution({ localCwd: cwd });
            let window: number | undefined;
            try {
                for await (const event of createCodexAgent({ codexHome })({
                    execution: lease.context,
                    spec: { prompt: "do the thing", cwd, model: "glm-5.4" },
                    policy: {},
                    tools: {},
                    credential: { kind: "codex-endpoint", baseUrl: model.baseUrl, authToken: "hosted-key", hosted: { id: "intentic-zai", path: "/v1", ...opt("contextWindow", contextWindow) } },
                    hooks: { cards },
                    signal: controller.signal,
                })) {
                    window = event.kind === "context_usage" ? event.contextWindow : window;
                }
                return { request: model.requests[0]!, window };
            } finally {
                controller.abort();
                lease.release();
                await model.close();
            }
        };
        const unknown = await askedWith(undefined);
        const wide = await askedWith(1_048_576);
        expect([unknown.window, wide.window]).toEqual([258_400, 996_147]);
        expect(systemInstructions(unknown.request), "the pinned CLI's prompt moved: copy it into codex-unknown-model-prompt.ts").toContain(UNKNOWN_MODEL_PROMPT);
        expect(systemInstructions(wide.request).length).toBe(systemInstructions(unknown.request).length);
        expect(wide.request["tools"]).toEqual(unknown.request["tools"]);
    });

    describe.each([...MODELS])("$id ($surface)", ({ id: MODEL }) => {
        test("a plain turn reaches the model, streams prose back, and ends once", async () => {
            const { events, requests } = await runTurn(MODEL, [{ text: "the answer is 42" }]);

            expect(requests.length).toBeGreaterThan(0);
            expect(userMessages(requests[0]!).at(-1)).toBe("do the thing");
            expect(errorsIn(events)).toEqual([]);
            expect(events.map((event) => event.kind)).toContain("session");
            expect(events.filter((event) => event.kind === "done")).toHaveLength(1);
            expect(events.at(-1)?.kind).toBe("done");
            expect(proseIn(events)).toContain("the answer is 42");
        });

        // The fake model refuses any bearer but AUTH_TOKEN, so a successful turn already proves this; the assertion
        // pins which one.
        test("the turn's own bearer, and nothing else, authenticates the model call", async () => {
            const { bearers, events } = await runTurn(MODEL, [{ text: "ok" }]);
            expect(bearers.length).toBeGreaterThan(0);
            expect(new Set(bearers)).toEqual(new Set([AUTH_TOKEN]));
            expect(errorsIn(events)).toEqual([]);
        });

        // Writes a file too: an exit code and an actually-run command are different facts, only the second is the
        // capability.
        test("a scripted shell call is really executed, and its output returns to the model", async () => {
            const marker = "CONFORMANCE-MARKER-9F3A";
            const { events, requests, cwd } = await runTurn(
                MODEL,
                [{ shell: `/bin/echo ${marker} > proof.txt && /bin/echo ${marker}` }, { text: "ran it" }],
                { spec: { prompt: "run the marker" } },
            );

            const outputs = requests.flatMap((request) => [...toolOutputs(request).values()]);
            expect(outputs.join("\n"), "the command's own output must come back to the model").toContain(marker);
            expect(await readFile(join(cwd, "proof.txt"), "utf8"), "the command must have touched the real filesystem").toContain(marker);
            expect(
                events.some((event) => event.kind === "tool_call"),
                "the daemon must render it as a tool card",
            ).toBe(true);
        });

        // Both halves are asserted: presence alone would also pass for an appended prompt, so the stock prompt's
        // absence is checked across the whole request.
        test("a custom system prompt REPLACES Codex's base prompt rather than joining it", async () => {
            const OWN_PROMPT = "You are the conformance role. Say only what you are told.";

            const plain = await runTurn(MODEL, [{ text: "ok" }]);
            const stock = systemInstructions(plain.requests[0]!);
            expect(stock, "codex normally sends a base prompt of its own").toMatch(/You are (a coding agent|Codex)/);

            const replaced = await runTurn(MODEL, [{ text: "ok" }], { spec: { systemPrompt: OWN_PROMPT } });
            expect(systemInstructions(replaced.requests[0]!)).toBe(OWN_PROMPT);
            expect(
                JSON.stringify(replaced.requests[0]),
                "the base prompt must be GONE, not merely preceded: an append passes a presence check and is a different capability",
            ).not.toContain(stock.slice(0, 60));
        });

        test("systemAppend adds an instruction while Codex keeps its own base prompt", async () => {
            const APPENDED = "CONFORMANCE-APPEND-SENTINEL";
            const { requests } = await runTurn(MODEL, [{ text: "ok" }], { spec: { systemAppend: APPENDED } });
            const request = requests[0]!;
            expect(systemInstructions(request), "an append must leave the base prompt in place").toMatch(/You are (a coding agent|Codex)/);
            expect(JSON.stringify(request), "the appended text must reach the model").toContain(APPENDED);
            // A route whose image generation is on also says where Codex's pictures are filed (codex-instructions.ts).
            expect(JSON.stringify(request), "the picture note must reach the model").toContain(IMAGEGEN_NOTE);
        });

        // The table is written every turn, so a config Codex refuses shows up here; asserting requests.length first
        // catches the boolean-to-table regression before the tool check gets confusing. An unattended turn keeps the
        // tool: its question waits for the owner like any other card.
        test("the question tool is registered for every turn, attended or not", async () => {
            const attended = await runTurn(MODEL, [{ text: "ok" }]);
            expect(attended.requests.length, "a config Codex refuses never reaches the model at all").toBeGreaterThan(0);
            expect(hasTool(attended.requests[0]!, "request_user_input")).toBe(true);

            const unattended = await runTurn(MODEL, [{ text: "ok" }], { policy: { unattended: true } });
            expect(unattended.requests.length).toBeGreaterThan(0);
            expect(hasTool(unattended.requests[0]!, "request_user_input"), "an unattended turn's question waits for the owner").toBe(true);
        });

        // An omitted model field lets the SDK's own default leak through unnoticed.
        test("the selected model reaches the wire", async () => {
            const { requests } = await runTurn(MODEL, [{ text: "ok" }]);
            expect(requests[0]?.model).toBe(MODEL);
        });

        // holdsSession and resume are covered against a fake store elsewhere; only the real CLI shows app-server
        // actually resumes the captured thread id.
        test("a resumed turn continues the same thread and carries its history to the model", async () => {
            const { cwd, codexHome } = await scratch();
            const model = await startFakeModel({ script: [{ text: "first answer" }, { text: "second answer" }], requireKey: AUTH_TOKEN });
            const controller = new AbortController();
            const lease = rootExecution({ localCwd: cwd });
            try {
                const agent = createCodexAgent({ codexHome });
                const base: Omit<AgentRequest<CodexCredential>, "spec"> = {
                    execution: lease.context,
                    policy: {},
                    tools: {},
                    credential: { kind: "codex-endpoint", baseUrl: model.baseUrl, authToken: AUTH_TOKEN },
                    hooks: { cards },
                    signal: controller.signal,
                };

                let sessionId: string | undefined;
                for await (const event of agent({ ...base, spec: { cwd, model: MODEL, prompt: "remember the word banana" } })) {
                    if (event.kind === "session") {
                        sessionId = event.sessionId;
                    }
                }
                expect(sessionId, "a fresh turn must publish the thread it started").toEqual(expect.any(String));

                const before = model.requests.length;
                // Spread: an explicit undefined differs from absent here and would silently start a new thread.
                for await (const _ of agent({
                    ...base,
                    spec: { cwd, model: MODEL, prompt: "what was the word?", ...(sessionId === undefined ? {} : { sessionId }) },
                })) {
                    // Drained only; the assertion is about the resumed request.
                }
                expect(model.requests.length).toBeGreaterThan(before);
                const users = userMessages(model.requests[before]!);
                expect(users.at(-1)).toBe("what was the word?");
                expect(users.join("\n"), "a resumed thread must carry the earlier turn's message").toContain("remember the word banana");
            } finally {
                controller.abort();
                lease.release();
                await model.close();
            }
        });

        // A refusal becomes an error frame, never a throw past the loop. Only the status is pinned: Codex retries a 429
        // itself and reports its own exhaustion, swallowing the upstream message.
        test("a model-side refusal surfaces as an error frame naming the status, and the turn still ends", async () => {
            const { events } = await runTurn(MODEL, [
                { failWith: { status: 429, body: { error: { message: "conformance rate limit", type: "rate_limit_error" } } } },
            ]);
            const errors = errorsIn(events);
            expect(errors.length).toBeGreaterThan(0);
            expect(errors.join("\n")).toContain("429");
            expect(events.at(-1)?.kind).toBe("done");
        });

        // The prompt rides thread/start's own field (codex-instructions.ts) rather than a file Codex reads back, so
        // concurrent turns sharing one CODEX_HOME have nothing on disk to overwrite.
        test("a custom prompt reaches the model on the thread's own field, with no file written into the turn's CODEX_HOME", async () => {
            const OWN_PROMPT = "thread field conformance prompt";
            const { codexHome, requests } = await runTurn(MODEL, [{ text: "ok" }], { spec: { systemPrompt: OWN_PROMPT } });
            expect(systemInstructions(requests[0]!)).toBe(OWN_PROMPT);
            expect(existsSync(join(codexHome, "instructions"))).toBe(false);
        });

        // The same field rides thread/resume, so a resumed thread reads the wording the turn resuming it sends rather
        // than the one that started it.
        test("a resumed thread reads the custom prompt its resuming turn sends, not the one it started with", async () => {
            const { cwd, codexHome } = await scratch();
            const model = await startFakeModel({ script: [{ text: "first answer" }, { text: "second answer" }], requireKey: AUTH_TOKEN });
            const controller = new AbortController();
            const lease = rootExecution({ localCwd: cwd });
            try {
                const agent = createCodexAgent({ codexHome });
                const base: Omit<AgentRequest<CodexCredential>, "spec"> = {
                    execution: lease.context,
                    policy: {},
                    tools: {},
                    credential: { kind: "codex-endpoint", baseUrl: model.baseUrl, authToken: AUTH_TOKEN },
                    hooks: { cards },
                    signal: controller.signal,
                };

                let sessionId: string | undefined;
                for await (const event of agent({ ...base, spec: { cwd, model: MODEL, prompt: "first", systemPrompt: "The first wording." } })) {
                    if (event.kind === "session") {
                        sessionId = event.sessionId;
                    }
                }
                if (sessionId === undefined) {
                    throw new Error("a fresh turn must publish the thread it started");
                }

                const before = model.requests.length;
                for await (const _ of agent({ ...base, spec: { cwd, model: MODEL, prompt: "second", systemPrompt: "The second wording.", sessionId } })) {
                    // Drained only; the assertion is about the resumed request.
                }
                expect(systemInstructions(model.requests[0]!)).toBe("The first wording.");
                expect(model.requests.length).toBeGreaterThan(before);
                expect(userMessages(model.requests[before]!).at(-1), "the second turn must be the resumed thread's").toBe("second");
                expect(systemInstructions(model.requests[before]!)).toBe("The second wording.");
            } finally {
                controller.abort();
                lease.release();
                await model.close();
            }
        });

        // Proved from inside the process (the command prints the value) rather than trusting the adapter's env object.
        test("cliEnv reaches the spawned app-server's shell", async () => {
            const { requests } = await runTurn(MODEL, [{ shell: `/bin/echo "seen:$CONFORMANCE_TOKEN"` }, { text: "done" }], {
                spec: { prompt: "print the token" },
                tools: { cliEnv: { CONFORMANCE_TOKEN: "env-projection-works" } },
            });
            const outputs = requests.flatMap((request) => [...toolOutputs(request).values()]);
            expect(outputs.join("\n")).toContain("seen:env-projection-works");
        });

        // Proved from inside the process, not the adapter's env object, so a home mismatch would show up as a real
        // string.
        test("CODEX_HOME inside the running app-server is the turn's own home", async () => {
            const { requests, codexHome } = await runTurn(MODEL, [{ shell: `/bin/echo "home:$CODEX_HOME"` }, { text: "done" }]);
            const outputs = requests.flatMap((request) => [...toolOutputs(request).values()]);
            expect(outputs.join("\n")).toContain(`home:${codexHome}`);
        });
    });

    // Holds the advisory regex against the pinned CLI's actual wording; an unknown model id is the cheapest way to
    // provoke it, and the turn must still succeed since a non-fatal advisory is the contract.
    test("an unknown model id produces a tagged advisory, not a failure, and the turn still answers", async () => {
        const { events } = await runTurn("gpt-4-conformance-unknown", [{ text: "answered anyway" }]);

        const advisories = errorFrames(events).filter((event) => event.code === "codex-advisory");
        expect(advisories.length, "the CLI's fallback-metadata notice must still be recognized as an advisory").toBeGreaterThan(0);
        expect(advisories[0]!.message).toMatch(/fallback metadata/i);

        expect(errorsIn(events), "an advisory must not be accompanied by a real failure").toEqual([]);
        expect(proseIn(events)).toContain("answered anyway");
        expect(events.at(-1)?.kind).toBe("done");
    });
});
