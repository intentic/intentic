import {
    endpointHarnessOverride,
    endpointHarnessText,
    explainHarnessProfile,
    HARNESS_PROFILE_SETTINGS,
    type HarnessProfileFacts,
    isLocalModelServer,
    LEAN_WINDOW_BELOW,
    parseEndpointHarness,
    type ResolvedHarnessProfile,
} from "./harness-profile.js";
import { EndpointConfigSchema } from "../../schemas/capabilities.js";

test("a server on this machine or its own network is a local model server, and no other", () => {
    const local = [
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
        "http://studio.local:1234/v1",
        "http://llm.home.arpa/v1",
    ];
    const hosted = [
        "https://api.together.xyz/v1",
        "http://8.8.8.8/v1",
        "http://172.32.0.1/v1",
        "http://100.128.0.1/v1",
        "http://192.169.1.1/v1",
        "http://[2606:4700::1111]/v1",
        "https://localhost.example.com/v1",
        "not a url",
        "",
    ];
    expect(local.filter((url) => !isLocalModelServer(url))).toEqual([]);
    expect(hosted.filter(isLocalModelServer)).toEqual([]);
});

const HOSTED = { baseUrl: "https://api.together.xyz/v1" };
const LOCAL = { baseUrl: "http://localhost:11434/v1" };

test.each<[string, HarnessProfileFacts, ResolvedHarnessProfile]>([
    ["no facts", {}, { profile: "strong", reason: "first-party" }],
    ["the sandbox's own model, whatever its window", { endpoint: { ...HOSTED, managed: true }, window: 131_072 }, { profile: "lean", reason: "local-model" }],
    ["a local address, whatever window it declares", { endpoint: LOCAL, window: 200_000 }, { profile: "lean", reason: "local-server" }],
    ["a small window on a hosted endpoint", { endpoint: HOSTED, window: LEAN_WINDOW_BELOW - 1 }, { profile: "lean", reason: "small-window" }],
    ["a window at the line", { endpoint: HOSTED, window: LEAN_WINDOW_BELOW }, { profile: "standard", reason: "endpoint" }],
    ["a failed tool-call test", { endpoint: HOSTED, toolCalls: "failed" }, { profile: "lean", reason: "tool-calls-failed" }],
    ["a passed one", { endpoint: HOSTED, toolCalls: "verified" }, { profile: "standard", reason: "endpoint" }],
    ["a hosted open-weight provider", { openWeight: true }, { profile: "standard", reason: "open-weight" }],
    ["the endpoint's override", { endpoint: LOCAL, overrides: { role: undefined, endpoint: "standard" } }, { profile: "standard", reason: "override" }],
    ["the model's, over it", { endpoint: LOCAL, overrides: { endpoint: "standard", model: "strong" } }, { profile: "strong", reason: "override" }],
    ["the role's, over both", { overrides: { endpoint: "standard", model: "strong", role: "lean" } }, { profile: "lean", reason: "override" }],
])("a turn's profile from %s", (_name, facts, resolved) => {
    expect(explainHarnessProfile(facts)).toEqual(resolved);
});

test("an endpoint card's override for one model wins over the endpoint's own", () => {
    const harness = { profile: "standard", models: { "qwen3:30b": "lean" } } as const;
    expect(["qwen3:30b", "glm-4.6", undefined].map((model) => endpointHarnessOverride(harness, model))).toEqual(["lean", "standard", "standard"]);
    expect(endpointHarnessOverride(undefined, "qwen3:30b")).toBeUndefined();
});

// A card's config is flat scalars on the wire, so the override is JSON text there.
test("an endpoint card's override is refused where it names no profile, reads back as written, and overrides nothing where it cannot be read", () => {
    const stores = (harness: unknown) => EndpointConfigSchema.safeParse({ ...LOCAL, harness }).success;
    expect([undefined, "", `{"models": {"a": "standard"}}`].map(stores)).toEqual([true, true, true]);
    expect([{ profile: "lean" }, `{"profile": "tiny"}`, `{"profile": "lean"`, "lean"].map(stores)).toEqual([false, false, false, false]);
    const override = { profile: "standard", models: { "qwen3:30b": "lean" } } as const;
    expect(parseEndpointHarness(endpointHarnessText(override))).toEqual(override);
    expect(endpointHarnessText({ models: {} })).toBeUndefined();
    for (const text of [undefined, "  ", "{", `{"profile": "from-a-newer-daemon"}`]) {
        expect(parseEndpointHarness(text), text).toBeUndefined();
    }
});

test("what a profile's notes drop, the one under it drops too", () => {
    const { strong, standard, lean } = HARNESS_PROFILE_SETTINGS;
    expect(strong.briefingOmit).toEqual([]);
    expect(lean.briefingOmit).toEqual(expect.arrayContaining([...standard.briefingOmit]));
});
