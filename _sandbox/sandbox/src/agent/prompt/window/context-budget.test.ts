import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../composition.js";
import { services } from "../../../harness/route-services.testing.js";
import { contextShortfall, declaredWindow, helperOverflow, helperPromptRoom, windowFloorShortfall } from "./context-budget.js";

// Whether a turn is sent at all, when a model has published how much context it will take.

// The two steps the planner takes, in this order and no other: resolve the window once, then measure what was composed
// against it. Joined here so each case below reads as the one question a turn asks.
const shortfallFor = async (
    sandbox: Services,
    turn: {
        readonly provider: AgentProvider;
        readonly runtime: AgentCapabilities["runtime"];
        readonly model: string | undefined;
        readonly prompt: string;
        readonly profile?: HarnessProfile;
    },
) => contextShortfall({ runtime: turn.runtime, profile: turn.profile, declared: await declaredWindow(sandbox, turn.provider, turn.model), prompt: turn.prompt });

// Id as the catalog holds it; its shape (llama-server's own labelling) does not matter here.
const LOCAL_MODEL = "Llama-3.2-3B-Instruct-Q4_K_M";

const withEndpoint = async (models: readonly { id: string; label: string; contextWindow?: number }[]): Promise<Services> => {
    const sandbox = services({
        endpointModels: { models: async () => ({ models: [...models], default: models[0]?.id ?? "" }), forget: async () => {} },
    });
    await sandbox.capabilities.upsert({
        id: "tiny",
        kind: "localmodel",
        config: { model: "meta-llama/x/Llama-3.2-3B-Instruct-Q4_K_M.gguf", context: "32768" },
    });
    return sandbox;
};

const turnOn = (model: string | undefined, prompt = "Are you there?") =>
    ({ provider: "endpoint/tiny", runtime: "claude-code", model, prompt }) as const;

test("a window that cannot hold the loop's own instructions refuses, naming the three numbers", async () => {
    const sandbox = await withEndpoint([{ id: LOCAL_MODEL, label: "Llama-3.2-3B-Instruct-Q4_K_M", contextWindow: 16_384 }]);

    const shortfall = await shortfallFor(sandbox, turnOn(LOCAL_MODEL));

    expect(shortfall?.window).toBe(16_384);
    // Names all three numbers: what the model takes, what the turn needs, what the loop costs.
    expect(shortfall?.message).toContain("16,384 tokens");
    expect(shortfall?.message).toContain("17,404");
    expect(shortfall?.message).toContain("15,400");
    // Points at the sandbox's own card, not a server flag, since this is a model the sandbox runs.
    expect(shortfall?.message).toContain("card");
    expect(shortfall?.message).not.toMatch(/server was started with/i);
});

test("a window on somebody else's server points at the server, not at a card", async () => {
    const sandbox = services({
        endpointModels: {
            models: async () => ({ models: [{ id: "tiny", label: "tiny", contextWindow: 16_384 }], default: "tiny" }),
            forget: async () => {},
        },
    });
    await sandbox.capabilities.upsert({
        id: "ollama",
        kind: "endpoint",
        config: { baseUrl: "http://host.docker.internal:11434/v1", protocol: "openai" },
    });

    const shortfall = await shortfallFor(sandbox, {
        provider: "endpoint/ollama",
        runtime: "claude-code",
        model: "tiny",
        prompt: "Are you there?",
    });

    expect(shortfall?.message).toMatch(/server was started with/i);
    expect(shortfall?.message).not.toContain("card");
});

// The owner never typed 4,096 anywhere: it is what Ollama gives a model nobody configured, assumed until the model
// loads. The refusal has to say so and name what raises it, or it reads as a mistake with no way out.
test("a window assumed for a model the owner's Ollama has not loaded says so, and names the ways to a larger one", async () => {
    const row = { id: "qwen3:32b", label: "qwen3:32b", contextWindow: 4_096, contextWindowSource: "assumed", contextWindowMax: 40_960, servedBy: "ollama" } as const;
    const sandbox = services({ endpointModels: { models: async () => ({ models: [row], default: row.id }), forget: async () => {} } });
    await sandbox.capabilities.upsert({ id: "ollama", kind: "endpoint", config: { baseUrl: "http://host.docker.internal:11434/v1", protocol: "openai" } });

    const declared = await declaredWindow(sandbox, "endpoint/ollama", row.id);
    const shortfall = contextShortfall({ runtime: "claude-code", declared, prompt: "Are you there?" });

    expect(shortfall?.window).toBe(4_096);
    expect(shortfall?.message).toContain("Ollama has not loaded qwen3:32b yet");
    expect(shortfall?.message).toContain("OLLAMA_CONTEXT_LENGTH=65536");
    expect(shortfall?.message).toContain("Sandbox ▸ Models ▸ Local models");
    expect(shortfall?.message).toContain("keep this one for the small jobs");
    // Its own steps stand in place of the general sentence, not beside it.
    expect(shortfall?.message).not.toMatch(/server was started with/i);
    // A one-shot helper that does not fit is told the same steps, then where a helper's model is set.
    const helper = helperOverflow("x".repeat(20_000), helperPromptRoom(declared), declared);
    expect(helper).toContain("OLLAMA_CONTEXT_LENGTH=65536");
    expect(helper).toContain("Or set a model with a larger window for this job in Sandbox ▸ Agent ▸ Models.");
});

test("a window with room for the loop is sent, not second-guessed", async () => {
    const sandbox = await withEndpoint([{ id: "qwen3-coder", label: "Qwen3 Coder", contextWindow: 131_072 }]);

    expect(await shortfallFor(sandbox, turnOn("qwen3-coder"))).toBeUndefined();
});

// Unknown is not small: no published window, no such concept for the provider, or a runtime with no measured floor must
// never gate a turn.

test("a server that published no window gates nothing", async () => {
    const sandbox = await withEndpoint([{ id: "mystery", label: "mystery" }]);

    expect(await shortfallFor(sandbox, turnOn("mystery"))).toBeUndefined();
});

test("a native provider is never measured against an endpoint's window", async () => {
    const sandbox = await withEndpoint([{ id: LOCAL_MODEL, label: "tiny", contextWindow: 16_384 }]);

    expect(await shortfallFor(sandbox, { provider: "claude", runtime: "claude-code", model: "claude-opus-5", prompt: "hi" })).toBeUndefined();
});

// `endpointModels` is left unstubbed on purpose: a catalog read here would throw rather than pass quietly.
test("the free trial is never measured, and never asked", async () => {
    const sandbox = services({});
    await sandbox.capabilities.upsert({
        id: "free-trial",
        kind: "endpoint",
        config: { baseUrl: "https://platform.test/trial/v1", protocol: "openai" },
    });

    expect(await shortfallFor(sandbox, { provider: "endpoint/free-trial", runtime: "claude-code", model: "auto", prompt: "hi" })).toBeUndefined();
});

test("a runtime with no measured floor gates nothing, whatever the window says", async () => {
    const sandbox = await withEndpoint([{ id: LOCAL_MODEL, label: "tiny", contextWindow: 16_384 }]);

    expect(await shortfallFor(sandbox, { provider: "endpoint/tiny", runtime: "acp", model: LOCAL_MODEL, prompt: "hi" })).toBeUndefined();
    // Muse runs endpoint turns, but has no driver to measure it on yet (harness-floors.ts).
    expect(await shortfallFor(sandbox, { provider: "endpoint/tiny", runtime: "muse", model: LOCAL_MODEL, prompt: "hi", profile: "lean" })).toBeUndefined();
});

// The floor is the loop's measured fixed cost on the turn's profile (harness-floors.ts): what a lean turn carries is a
// fraction of a standard one, so a window one profile cannot run in, another can.
test("each loop is measured against its own floor on the turn's profile", async () => {
    const sandbox = await withEndpoint([{ id: LOCAL_MODEL, label: "tiny", contextWindow: 16_384 }]);
    const on = (runtime: AgentCapabilities["runtime"], profile: HarnessProfile) => shortfallFor(sandbox, { ...turnOn(LOCAL_MODEL), runtime, profile });

    // Everything a standard turn loads up front does not fit 16k on any loop, each refusal naming that loop's floor.
    expect((await on("claude-code", "standard"))?.message).toContain("35,300");
    expect((await on("opencode", "standard"))?.message).toContain("32,200");
    expect((await on("pi", "standard"))?.message).toContain("25,200");
    expect((await on("codex", "standard"))?.message).toContain("31,200");
    // The core tools and the short prompt do, on every loop.
    expect(await on("claude-code", "lean")).toBeUndefined();
    expect(await on("opencode", "lean")).toBeUndefined();
    expect(await on("pi", "lean")).toBeUndefined();
    expect(await on("codex", "lean")).toBeUndefined();
});

// Falls back to the catalog default (routedModel) rather than the dropped pin's own window.
test("a stale pin is measured against the model the turn will really run on", async () => {
    const sandbox = await withEndpoint([{ id: "qwen3-coder", label: "Qwen3 Coder", contextWindow: 131_072 }]);

    expect(await shortfallFor(sandbox, turnOn("a-model-this-server-dropped"))).toBeUndefined();
});

// The prompt includes the map and retrieved-context capsule, so a short message and a long one can land on different
// sides of a borderline window.
test("what was composed counts: a big preamble is what tips a borderline window over", async () => {
    const sandbox = await withEndpoint([{ id: "mid", label: "mid", contextWindow: 19_000 }]);

    expect(await shortfallFor(sandbox, turnOn("mid", "hi"))).toBeUndefined();
    // Words, not one run of a letter: 12,000 characters of "word " are 2,401 tokens to o200k_base and to the estimate,
    // while 12,000 x's are one compressible run (1,500 real tokens) that only a flat four-characters rate called 3,000.
    expect(await shortfallFor(sandbox, turnOn("mid", "word ".repeat(2_400)))).toMatchObject({ window: 19_000 });
});

// a harness profile's floor (lean's 32k): judged on the window alone, before anything is composed

test("a window under a profile's floor refuses with the floor in the fix, for a card and for a server", () => {
    const onACard = windowFloorShortfall({ window: 16_384, onACard: true }, 32_000);
    const ownServer = windowFloorShortfall({ window: 16_384, onACard: false }, 32_000);

    expect(onACard).toMatchObject({ window: 16_384, needed: 32_000 });
    expect(onACard?.message).toContain("This model accepts 16,384 tokens in one request, and an agent turn needs at least 32,000");
    expect(onACard?.message).toContain(`Raise "Conversation window" on this model's card in Connections to 32,000 or more`);
    expect(ownServer?.message).toContain("Raise the context size the server was started with to 32,000 or more (OLLAMA_CONTEXT_LENGTH");
});

test("the owner's own Ollama or LM Studio steps stand in place of the general sentence under the floor", () => {
    const ownFix = "Start Ollama with OLLAMA_CONTEXT_LENGTH=65536 and send again.";

    const message = windowFloorShortfall({ window: 4_096, onACard: false, ownFix }, 32_000)?.message;

    expect(message).toContain(`so nothing was sent. ${ownFix} Or pick a model with a larger window`);
    expect(message).not.toContain("server was started with");
});

test("no floor, an undeclared window and one at the floor are all sent", () => {
    expect(windowFloorShortfall({ window: 16_384, onACard: false }, undefined)).toBeUndefined();
    expect(windowFloorShortfall(undefined, 32_000)).toBeUndefined();
    expect(windowFloorShortfall({ window: 32_000, onACard: false }, 32_000)).toBeUndefined();
});
