import {
    endpointHarnessOverride,
    endpointHarnessText,
    endpointHarnessTextIssues,
    explainHarnessProfile,
    HARNESS_PROFILE_SETTINGS,
    HARNESS_PROFILES,
    isLocalModelServer,
    LEAN_MINIMUM_WINDOW,
    LEAN_WINDOW_BELOW,
    parseEndpointHarness,
    resolveHarnessProfile,
} from "./harness-profile.js";
import { TurnBriefingNoteIdSchema } from "../../schemas/roles.js";
import { EndpointConfigSchema, LocalModelConfigSchema } from "../../schemas/capabilities.js";

const HOSTED = { baseUrl: "https://api.together.xyz/v1" };

test("a server on this machine or its own network is a local model server", () => {
    for (const url of [
        "http://host.docker.internal:11434/v1",
        "http://localhost:1234/v1",
        "http://127.0.0.1:8080/v1",
        "http://[::1]:8080/v1",
        "http://10.0.0.7:8000/v1",
        "http://172.16.4.2/v1",
        "http://172.31.255.1/v1",
        "http://192.168.1.50:11434",
        "http://100.64.0.3:11434/v1",
        "http://100.127.255.254/v1",
        "http://169.254.10.10/v1",
        "http://[fe80::1]:11434/v1",
        "http://[fd12:3456:789a::1]/v1",
        "http://[::ffff:192.168.1.5]:11434/v1",
        "http://ollama:11434/v1",
        "http://gpu-box/v1",
        "http://studio.local:1234/v1",
        "http://llm.home.arpa/v1",
    ]) {
        expect([url, isLocalModelServer(url)]).toEqual([url, true]);
    }
});

test("a hosted server, a public address and text that is no URL are not", () => {
    for (const url of [
        "https://api.together.xyz/v1",
        "https://openrouter.ai/api/v1",
        "http://8.8.8.8/v1",
        "http://172.32.0.1/v1",
        "http://100.128.0.1/v1",
        "http://192.169.1.1/v1",
        "http://[2606:4700::1111]/v1",
        "https://localhost.example.com/v1",
        "not a url",
        "",
    ]) {
        expect([url, isLocalModelServer(url)]).toEqual([url, false]);
    }
});

test("a turn with no facts is first-party and runs strong", () => {
    expect(explainHarnessProfile({})).toEqual({ profile: "strong", reason: "first-party" });
});

test("the sandbox's own local model runs lean", () => {
    expect(explainHarnessProfile({ endpoint: { baseUrl: "http://127.0.0.1:8123/v1", managed: true }, window: 131_072 })).toEqual({
        profile: "lean",
        reason: "local-model",
    });
});

test("an endpoint on a local address runs lean whatever window it declares", () => {
    expect(explainHarnessProfile({ endpoint: { baseUrl: "http://host.docker.internal:11434/v1" }, window: 200_000 })).toEqual({
        profile: "lean",
        reason: "local-server",
    });
});

test("a declared window under 64k runs lean, on a hosted endpoint too", () => {
    expect(explainHarnessProfile({ endpoint: HOSTED, window: LEAN_WINDOW_BELOW - 1 })).toEqual({ profile: "lean", reason: "small-window" });
    expect(resolveHarnessProfile({ endpoint: HOSTED, window: LEAN_WINDOW_BELOW })).toBe("standard");
});

test("a model that failed its tool-call test runs lean; one that passed, or was never tested, does not for that", () => {
    expect(explainHarnessProfile({ endpoint: HOSTED, toolCalls: "failed" })).toEqual({ profile: "lean", reason: "tool-calls-failed" });
    expect(resolveHarnessProfile({ endpoint: HOSTED, toolCalls: "verified" })).toBe("standard");
    expect(resolveHarnessProfile({ endpoint: HOSTED })).toBe("standard");
});

test("any other endpoint and a hosted open-weight provider run standard", () => {
    expect(explainHarnessProfile({ endpoint: HOSTED, window: 131_072 })).toEqual({ profile: "standard", reason: "endpoint" });
    expect(explainHarnessProfile({ openWeight: true })).toEqual({ profile: "standard", reason: "open-weight" });
});

test("an override wins over resolution: the role's, then the model's, then the endpoint's", () => {
    const local = { baseUrl: "http://localhost:11434/v1" };
    expect(explainHarnessProfile({ endpoint: local, overrides: { endpoint: "standard" } })).toEqual({ profile: "standard", reason: "override" });
    expect(resolveHarnessProfile({ endpoint: local, overrides: { endpoint: "standard", model: "strong" } })).toBe("strong");
    expect(resolveHarnessProfile({ endpoint: local, overrides: { endpoint: "standard", model: "strong", role: "lean" } })).toBe("lean");
    // A first-party turn takes a role's override too.
    expect(resolveHarnessProfile({ overrides: { role: "lean" } })).toBe("lean");
    // An override left unset decides nothing.
    expect(resolveHarnessProfile({ endpoint: local, overrides: { role: undefined, model: undefined, endpoint: undefined } })).toBe("lean");
});

test("an endpoint card's override for one model wins over the endpoint's own", () => {
    const harness = { profile: "standard", models: { "qwen3:30b": "lean" } } as const;
    expect(endpointHarnessOverride(harness, "qwen3:30b")).toBe("lean");
    expect(endpointHarnessOverride(harness, "glm-4.6")).toBe("standard");
    expect(endpointHarnessOverride(harness, undefined)).toBe("standard");
    expect(endpointHarnessOverride(undefined, "qwen3:30b")).toBeUndefined();
});

test("the override fields are optional, so a card written before them still parses", () => {
    expect(EndpointConfigSchema.parse({ baseUrl: "http://localhost:11434/v1" }).harness).toBeUndefined();
    const stored = EndpointConfigSchema.parse({ baseUrl: "http://localhost:11434/v1", harness: `{"models": {"a": "standard"}}` }).harness;
    expect(parseEndpointHarness(stored)).toEqual({ models: { a: "standard" } });
    expect(LocalModelConfigSchema.parse({ model: "x/y/z.gguf" }).profile).toBeUndefined();
    expect(LocalModelConfigSchema.parse({ model: "x/y/z.gguf", profile: "standard" }).profile).toBe("standard");
});

test("an endpoint card stores its override as JSON text, refused where it names no profile", () => {
    const base = { baseUrl: "http://localhost:11434/v1" };
    // A card's config is flat scalars on the wire, so the override is text there, like the Reasoning field.
    expect(EndpointConfigSchema.safeParse({ ...base, harness: { profile: "lean" } }).success).toBe(false);
    expect(EndpointConfigSchema.safeParse({ ...base, harness: `{"profile": "tiny"}` }).success).toBe(false);
    expect(EndpointConfigSchema.safeParse({ ...base, harness: "lean" }).success).toBe(false);
    expect(endpointHarnessTextIssues(`{"profile": "lean"`)).toEqual(['Harness must be a JSON object, such as {"profile": "lean"}.']);
    expect(EndpointConfigSchema.safeParse({ ...base, harness: "" }).success).toBe(true);
    // Round trip: what the editor writes is what the daemon reads.
    const override = { profile: "standard", models: { "qwen3:30b": "lean" } } as const;
    expect(parseEndpointHarness(endpointHarnessText(override))).toEqual(override);
    // Nothing named clears the field; text nothing here can read overrides nothing.
    expect(endpointHarnessText({})).toBeUndefined();
    expect(endpointHarnessText({ models: {} })).toBeUndefined();
    expect(parseEndpointHarness(undefined)).toBeUndefined();
    expect(parseEndpointHarness("  ")).toBeUndefined();
    expect(parseEndpointHarness(`{"profile": "from-a-newer-daemon"}`)).toBeUndefined();
});

test("the table holds every profile, each a step down from the one before", () => {
    expect(HARNESS_PROFILES).toEqual(["strong", "standard", "lean"]);
    expect(HARNESS_PROFILES.map((profile) => HARNESS_PROFILE_SETTINGS[profile].label)).toEqual(["Full", "Standard", "Lean"]);
    const { strong, standard, lean } = HARNESS_PROFILE_SETTINGS;
    // What a profile drops, the one under it drops too.
    expect(lean.briefingOmit).toEqual(expect.arrayContaining([...standard.briefingOmit]));
    expect(strong.briefingOmit).toEqual([]);
    // Essential keeps the landing checks; minimal drops them. Neither names the skill index, which its own row caps.
    expect(standard.briefingOmit).not.toContain("checks");
    expect(lean.briefingOmit).toContain("checks");
    expect([...standard.briefingOmit, ...lean.briefingOmit]).not.toContain("skills");
    for (const id of lean.briefingOmit) {
        expect(TurnBriefingNoteIdSchema.options).toContain(id);
    }
    expect([strong.promptBudgetTokens, standard.promptBudgetTokens, lean.promptBudgetTokens]).toEqual([undefined, 20_000, 8_000]);
    expect([standard.compactAt, standard.toolResultShare, lean.compactAt, lean.toolResultShare]).toEqual([0.85, 0.3, 0.75, 0.15]);
    expect(lean.minimumWindow).toBe(LEAN_MINIMUM_WINDOW);
    expect([strong.orchestration, standard.orchestration, lean.orchestration]).toEqual([true, true, false]);
    expect([strong.sideCalls, standard.sideCalls, lean.sideCalls]).toEqual([true, true, false]);
});
