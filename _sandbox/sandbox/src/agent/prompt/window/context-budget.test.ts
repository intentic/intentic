import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { services } from "../../../harness/route-services.testing.js";
import { contextShortfall, type DeclaredWindow, declaredWindow, helperOverflow, helperPromptRoom, windowFloorShortfall } from "./context-budget.js";

// Whether a turn is sent at all, when a model has published how much context it will take. Unknown is not small: a wrong
// refusal is a turn the owner cannot send, so everything nobody declared or measured is let through.

const card = (window: number): DeclaredWindow => ({ window, onACard: true });

test.each<[string, { window?: number; runtime?: AgentCapabilities["runtime"]; profile?: HarnessProfile; prompt?: string }, boolean]>([
    ["a window under the loop's own floor", { window: 15_000 }, true],
    ["a window with room", { window: 131_072 }, false],
    ["no published window", {}, false],
    ["a runtime nothing measured", { window: 15_000, runtime: "acp" }, false],
    // The same window holds one profile's fixed cost and not another's.
    ["a standard turn in 16k", { window: 16_384, profile: "standard" }, true],
    ["a lean turn in 16k", { window: 16_384, profile: "lean" }, false],
    // The map and the notes are in the prompt measured, so what was composed tips a borderline window.
    ["a short message in 16k", { window: 16_384, prompt: "hi" }, false],
    ["a big preamble in 16k", { window: 16_384, prompt: "word ".repeat(2_400) }, true],
])("%s: refused %p", (_what, { window, runtime = "claude-code", profile, prompt = "Are you there?" }, refused) => {
    const shortfall = contextShortfall({ runtime, profile, declared: window === undefined ? undefined : card(window), prompt });
    expect(shortfall !== undefined).toBe(refused);
    expect(shortfall?.window).toBe(refused ? window : undefined);
});

test.each<[string, DeclaredWindow | undefined, number | undefined, number | undefined]>([
    ["under the profile's floor", card(16_384), 32_000, 32_000],
    ["at the floor", card(32_000), 32_000, undefined],
    ["an undeclared window", undefined, 32_000, undefined],
    ["a profile with no floor", card(16_384), undefined, undefined],
])("a profile's floor, %s", (_what, declared, floor, needed) => {
    expect(windowFloorShortfall(declared, floor)?.needed).toBe(needed);
});

// A one-shot helper carries no tools, so its room is the window less the reply, never the turn's floor.
test.each<[string, DeclaredWindow | undefined, number]>([
    ["unknown is unlimited", undefined, Number.POSITIVE_INFINITY],
    ["the window less the reply", card(16_384), 15_384 * 4],
    ["never negative", card(500), 0],
])("a helper's room: %s", (_what, declared, room) => {
    expect(helperPromptRoom(declared)).toBe(room);
    if (declared === undefined) {
        expect(helperOverflow("x".repeat(1_000_000), room, declared)).toBeUndefined();
    } else {
        expect(helperOverflow("x".repeat(room), room, declared)).toBeUndefined();
        expect(helperOverflow("x".repeat(room + 1), room, declared)).toEqual(expect.any(String));
    }
});

// The fix is where the window is set: this app's card, the server's own flag, or the steps of the owner's own Ollama.
test("every refusal sends the owner to the place that raises that window", () => {
    const refusals = (declared: DeclaredWindow): (string | undefined)[] => [
        contextShortfall({ runtime: "claude-code", declared, prompt: "hi" })?.message,
        windowFloorShortfall(declared, 32_000)?.message,
        helperOverflow("x".repeat(100_000), helperPromptRoom(declared), declared),
    ];
    const own = "Start Ollama with OLLAMA_CONTEXT_LENGTH=65536.";
    for (const [declared, said, unsaid] of [
        [card(4_096), "model's card in Connections", "server was started with"],
        [{ window: 4_096, onACard: false }, "server was started with", "card in Connections"],
        [{ window: 4_096, onACard: false, ownFix: own }, own, "server was started with"],
    ] as const) {
        for (const message of refusals(declared)) {
            expect(message).toContain(said);
            expect(message).not.toContain(unsaid);
        }
    }
});

describe("the window a turn is measured against", () => {
    const CATALOG = {
        models: [
            { id: "qwen3-coder", label: "Qwen3 Coder", contextWindow: 131_072 },
            { id: "tiny", label: "tiny", contextWindow: 15_000 },
        ],
        default: "qwen3-coder",
    };
    const sandboxWith = async () => {
        const sandbox = services({ endpointModels: { models: async () => CATALOG, voices: async () => [], forget: async () => {} } });
        await sandbox.capabilities.upsert({ id: "tiny", kind: "localmodel", config: { model: "x/tiny.gguf", context: "32768" } });
        await sandbox.capabilities.upsert({ id: "ollama", kind: "endpoint", config: { baseUrl: "http://host.docker.internal:11434/v1", protocol: "openai" } });
        return sandbox;
    };

    test.each([
        ["the named model's, off its card", "endpoint/tiny", "tiny", { window: 15_000, onACard: true }],
        ["the named model's, off the owner's server", "endpoint/ollama", "tiny", { window: 15_000, onACard: false }],
        // The turn falls back to the catalog's default, so the dropped pin's own window is not the one that matters.
        ["the default's, for a pin the server dropped", "endpoint/tiny", "gone", { window: 131_072, onACard: true }],
        ["none, for a native provider", "claude", "claude-opus-5", undefined],
    ] as const)("%s", async (_what, provider, model, declared) => {
        const read = await declaredWindow(await sandboxWith(), provider, model);
        expect(read === undefined ? undefined : { window: read.window, onACard: read.onACard }).toEqual(declared);
    });

    // Nobody typed 4,096 anywhere: it is what Ollama gives a model it has not loaded, so the refusal must say so.
    test("a window assumed for a model Ollama has not loaded carries Ollama's own steps", async () => {
        const row = { id: "qwen3:32b", label: "qwen3:32b", contextWindow: 4_096, contextWindowSource: "assumed", contextWindowMax: 40_960, servedBy: "ollama" } as const;
        const sandbox = await sandboxWith();
        const endpointModels = { models: async () => ({ models: [row], default: row.id }), voices: async () => [], forget: async () => {} };
        expect((await declaredWindow({ capabilities: sandbox.capabilities, endpointModels }, "endpoint/ollama", row.id))?.ownFix).toContain("OLLAMA_CONTEXT_LENGTH");
    });
});
