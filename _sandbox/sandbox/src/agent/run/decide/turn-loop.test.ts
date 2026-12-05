import { TRIAL_PROVIDER } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import { profileHarness, type TurnLoopDeps, withProfileLoop } from "./turn-loop.js";

// The loop a turn's harness profile picks: a lean endpoint turn runs on Pi where this sandbox can run it, and on Claude
// Code otherwise; a loop picked outright, the free trial and every other profile keep the loop they named.

test("a lean endpoint turn on its default loop runs on Pi where Pi can run, else stays on Claude Code", () => {
    const turn = { agent: "endpoint/ollama", harness: "native" } as const;
    expect(profileHarness(turn, { profile: "lean", pi: true })).toBe("pi");
    expect(profileHarness(turn, { profile: "lean", pi: false })).toBe("native");
});

test("a loop picked outright, the free trial, a native provider and a profile that lists Claude Code first are left alone", () => {
    expect(profileHarness({ agent: "endpoint/ollama", harness: "opencode" }, { profile: "lean", pi: true })).toBe("opencode");
    expect(profileHarness({ agent: TRIAL_PROVIDER, harness: "native" }, { profile: "lean", pi: true })).toBe("native");
    expect(profileHarness({ agent: "claude", harness: "native" }, { profile: "lean", pi: true })).toBe("native");
    expect(profileHarness({ agent: "endpoint/ollama", harness: "native" }, { profile: "standard", pi: true })).toBe("native");
    expect(profileHarness({ agent: "endpoint/ollama", harness: "native" }, { profile: "strong", pi: true })).toBe("native");
});

// The daemon as the decision reads it: one endpoint card, its catalog, the roles, the image's Pi and the shield.
const OLLAMA: Capability = { id: "ollama", kind: "endpoint", config: { baseUrl: "http://host.docker.internal:11434", protocol: "openai" } };
const HOSTED: Capability = { id: "together", kind: "endpoint", config: { baseUrl: "https://api.together.xyz/v1", protocol: "openai" } };

const depsOf = (facts: { readonly pi?: string; readonly refused?: boolean; readonly roles?: readonly Role[] } = {}) => {
    const piAsked: number[] = [];
    const deps: TurnLoopDeps = {
        capabilities: unstubbed<Services["capabilities"]>("capabilities", {
            list: async () => [OLLAMA, HOSTED],
            get: async (id: string) => [OLLAMA, HOSTED].find((card) => card.id === id),
        }),
        endpointModels: unstubbed<Services["endpointModels"]>("endpointModels", {
            // A hosted model's window is a large one: under 64k a turn is lean whatever serves it.
            models: async (id: string) => ({
                models: [{ id: "qwen3.5:9b", label: "Qwen 3.5 9B", contextWindow: id === "ollama" ? 32_768 : 262_144 }],
                default: "qwen3.5:9b",
            }),
        }),
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [...(facts.roles ?? [])] }),
        piVersion: async (installed) => {
            piAsked.push(installed.length);
            return facts.pi;
        },
        privacyShield: unstubbed<Services["privacyShield"]>("privacyShield", {
            refusal: async () => (facts.refused === true ? { sentence: "Not by this route." } : undefined),
        }),
    };
    return { deps, piAsked };
};

const turnOf = (agent: string, harness: RoutedTurn["harness"], extra: Partial<RoutedTurn> = {}): RoutedTurn => ({ prompt: "hi", agent, harness, model: "qwen3.5:9b", ...extra });

test("a local endpoint's turn moves to the image's Pi, asked of what is installed", async () => {
    const { deps, piAsked } = depsOf({ pi: "1.7.0" });
    await expect(withProfileLoop(deps, turnOf("endpoint/ollama", "native"))).resolves.toMatchObject({ harness: "pi" });
    expect(piAsked).toEqual([2]);
});

test("no Pi in the image, or a shield that refuses Pi's route, keeps the turn on Claude Code", async () => {
    await expect(withProfileLoop(depsOf({}).deps, turnOf("endpoint/ollama", "native"))).resolves.toMatchObject({ harness: "native" });
    await expect(withProfileLoop(depsOf({ pi: "1.7.0", refused: true }).deps, turnOf("endpoint/ollama", "native"))).resolves.toMatchObject({ harness: "native" });
});

test("a hosted endpoint is not lean, so Pi is never asked about", async () => {
    const { deps, piAsked } = depsOf({ pi: "1.7.0" });
    await expect(withProfileLoop(deps, turnOf("endpoint/together", "native"))).resolves.toMatchObject({ harness: "native" });
    expect(piAsked).toEqual([]);
});

test("the role card's own profile wins: a card that runs strong keeps a local turn on Claude Code", async () => {
    const trusted: Role = { id: "trusted", capabilities: [], harnessProfile: "strong" };
    const { deps } = depsOf({ pi: "1.7.0", roles: [trusted] });
    await expect(withProfileLoop(deps, turnOf("endpoint/ollama", "native", { actsAs: "trusted" }))).resolves.toMatchObject({ harness: "native" });
});

test("a loop the person picked, and the free trial, are never moved", async () => {
    const { deps, piAsked } = depsOf({ pi: "1.7.0" });
    await expect(withProfileLoop(deps, turnOf("endpoint/ollama", "codex"))).resolves.toMatchObject({ harness: "codex" });
    await expect(withProfileLoop(deps, turnOf(TRIAL_PROVIDER, "native"))).resolves.toMatchObject({ harness: "native" });
    expect(piAsked).toEqual([]);
});
