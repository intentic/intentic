import { EndpointConfigSchema } from "./capabilities.js";
import {
    decideEffort,
    directOnlySettings,
    EndpointReasoningSchema,
    jsonDepth,
    parseEndpointReasoning,
    profileEfforts,
    reasoningFor,
    reasoningTextIssues,
    type ResolvedReasoning,
    runtimeEfforts,
    templateArgsToSend,
    withReasoning,
} from "./endpoint-reasoning.js";
import { ModelSchema } from "./providers/provider-oauth.js";

// An endpoint's Reasoning field: what its models' templates accept, resolved per model, and the one verdict on a pin's
// effort that both the daemon's plan and the editor's picker read.

const profile = (fields: Partial<ResolvedReasoning>): ResolvedReasoning => ({ mode: "inherit", ...fields });

describe("the stored field", () => {
    test("an endpoint saved before the field existed still parses, with no profile", () => {
        const config = EndpointConfigSchema.parse({ baseUrl: "http://host.docker.internal:11434/v1", protocol: "openai" });
        expect(config.reasoning).toBeUndefined();
        expect(parseEndpointReasoning(config.reasoning)).toBeUndefined();
    });

    test("keeps the text as typed and reads the profile out of it", () => {
        const text = `{"allowedEfforts": ["low", "medium", "high"], "models": {"qwen3:32b": {"mode": "omit"}}}`;
        const config = EndpointConfigSchema.parse({ baseUrl: "http://localhost:8000/v1", reasoning: text });
        expect(config.reasoning).toBe(text);
        expect(parseEndpointReasoning(config.reasoning)).toEqual({ allowedEfforts: ["low", "medium", "high"], models: { "qwen3:32b": { mode: "omit" } } });
    });

    test("blank text is no profile", () => {
        expect(reasoningTextIssues("  \n")).toEqual([]);
        expect(parseEndpointReasoning("  ")).toBeUndefined();
    });

    test("text that is not JSON says what the field takes", () => {
        const parsed = EndpointConfigSchema.safeParse({ baseUrl: "http://localhost:8000/v1", reasoning: "{allowedEfforts: low}" });
        expect(parsed.success).toBe(false);
        expect(parsed.error?.issues[0]?.message).toMatch(/^Reasoning: Reasoning must be a JSON object/);
    });

    test("refuses a misspelt key and an effort no ladder names", () => {
        expect(reasoningTextIssues(`{"allowedEffort": ["low"]}`).join(" ")).toMatch(/allowedEffort/);
        expect(reasoningTextIssues(`{"allowedEfforts": ["27b"]}`)).not.toEqual([]);
    });

    test("refuses a profile that contradicts itself, at the endpoint and once merged for a model", () => {
        expect(reasoningTextIssues(`{"mode": "omit", "allowedEfforts": ["low"]}`).join(" ")).toMatch(/omit sends no effort/);
        expect(reasoningTextIssues(`{"allowedEfforts": ["low", "low"]}`).join(" ")).toMatch(/twice/);
        expect(reasoningTextIssues(`{"allowedEfforts": ["low"], "defaultEffort": "high"}`).join(" ")).toMatch(/not one of allowedEfforts/);
        expect(reasoningTextIssues(`{"allowedEfforts": ["low"], "models": {"m": {"defaultEffort": "high"}}}`).join(" ")).toMatch(/^models\.m: m: defaultEffort high/);
    });

    test("a model that omits effort drops its endpoint's list rather than contradicting it", () => {
        expect(reasoningTextIssues(`{"allowedEfforts": ["low"], "defaultEffort": "low", "models": {"m": {"mode": "omit"}}}`)).toEqual([]);
    });
});

describe("template arguments", () => {
    test("take nested JSON within the limits", () => {
        expect(EndpointReasoningSchema.safeParse({ templateArgs: { enable_thinking: false, opts: { a: [1, { b: "x" }] } } }).success).toBe(true);
    });

    test("refuse a key the request or the server already sets", () => {
        const parsed = EndpointReasoningSchema.safeParse({ templateArgs: { messages: [], reasoning_effort: "high" } });
        expect(parsed.error?.issues[0]?.message).toBe("Template arguments cannot set messages, reasoning_effort: the request or the server already sets them.");
    });

    test("refuse a value nested past the depth limit", () => {
        const parsed = EndpointReasoningSchema.safeParse({ templateArgs: { a: { b: { c: { d: { e: 1 } } } } } });
        expect(EndpointReasoningSchema.safeParse({ templateArgs: { a: { b: { c: 1 } } } }).success).toBe(true);
        expect(parsed.error?.issues[0]?.message).toMatch(/nest at most 4 levels/);
    });

    test("refuse arguments past the size limit", () => {
        const parsed = EndpointReasoningSchema.safeParse({ templateArgs: { blob: "x".repeat(5000) } });
        expect(parsed.error?.issues[0]?.message).toMatch(/at most 4096 bytes/);
    });

    test("are checked once a model's own merge over its endpoint's", () => {
        const half = "x".repeat(2500);
        expect(reasoningTextIssues(JSON.stringify({ templateArgs: { a: half }, models: { m: { templateArgs: { b: half } } } })).join(" ")).toMatch(/4096 bytes/);
    });

    test("a prototype key never reaches the parsed arguments", () => {
        const parsed = EndpointReasoningSchema.parse(JSON.parse(`{"templateArgs": {"__proto__": {"polluted": true}, "a": 1}}`));
        expect(parsed.templateArgs).toEqual({ a: 1 });
        expect(Object.getPrototypeOf(parsed.templateArgs)).toBe(Object.prototype);
    });

    test("depth is read off the text, brackets in strings not counted", () => {
        expect(jsonDepth(`{"a":"[[{{"}`)).toBe(1);
        expect(jsonDepth(`{"a":[{"b":"\\"["}]}`)).toBe(3);
        expect(jsonDepth(`1`)).toBe(0);
    });

    test("an explicit Thinking choice is written over a supplied enable_thinking", () => {
        expect(templateArgsToSend(profile({ thinking: false, templateArgs: { enable_thinking: true, k: 1 } }))).toEqual({ enable_thinking: false, k: 1 });
        expect(templateArgsToSend(profile({ templateArgs: { enable_thinking: true } }))).toEqual({ enable_thinking: true });
        expect(templateArgsToSend(profile({ thinking: true }))).toEqual({ enable_thinking: true });
        expect(templateArgsToSend(undefined)).toBeUndefined();
    });
});

describe("resolving one model's profile", () => {
    const reasoning = EndpointReasoningSchema.parse({
        allowedEfforts: ["low", "medium", "high"],
        templateArgs: { a: 1 },
        models: { "qwen3:32b": { mode: "omit", templateArgs: { b: 2 } }, "gpt-oss:20b": { defaultEffort: "medium" } },
    });

    test("a model with its own entry takes it over the endpoint's defaults, template arguments merged", () => {
        expect(reasoningFor(reasoning, "qwen3:32b")).toEqual({ mode: "omit", templateArgs: { a: 1, b: 2 } });
        expect(reasoningFor(reasoning, "gpt-oss:20b")).toEqual({ mode: "inherit", allowedEfforts: ["low", "medium", "high"], defaultEffort: "medium", templateArgs: { a: 1 } });
    });

    test("any other model runs on the endpoint's defaults", () => {
        expect(reasoningFor(reasoning, "llama3")).toEqual({ mode: "inherit", allowedEfforts: ["low", "medium", "high"], templateArgs: { a: 1 } });
    });

    test("a profile written for one model leaves the endpoint's other models unprofiled", () => {
        const only = EndpointReasoningSchema.parse({ models: { "qwen3:32b": { mode: "omit" } } });
        expect(reasoningFor(only, "qwen3:32b")).toEqual({ mode: "omit" });
        expect(reasoningFor(only, "llama3")).toBeUndefined();
        expect(reasoningFor(only, "constructor")).toBeUndefined();
    });

    test("is stamped on the catalog's rows as they are served, and a row no profile reaches is left as it was", () => {
        const rows = withReasoning(
            [
                { id: "qwen3:32b", label: "Qwen3 32B", efforts: ["low"] },
                { id: "llama3", label: "Llama 3", reasoning: { mode: "omit" } },
            ],
            `{"models": {"qwen3:32b": {"mode": "omit"}}}`,
        );
        expect(rows).toEqual([
            { id: "qwen3:32b", label: "Qwen3 32B", efforts: ["low"], reasoning: { mode: "omit" } },
            { id: "llama3", label: "Llama 3" },
        ]);
        expect(rows.every((row) => ModelSchema.safeParse(row).success)).toBe(true);
    });
});

describe("the effort a turn sends", () => {
    test("unprofiled routes keep the standard values their loop can send", () => {
        expect(decideEffort("high", undefined, "claude-code")).toEqual({ kind: "send", effort: "high" });
        expect(decideEffort("minimal", undefined, "codex")).toEqual({ kind: "send", effort: "minimal" });
        expect(decideEffort(undefined, undefined, "claude-code")).toEqual({ kind: "send", effort: undefined });
    });

    test("an unknown value is dropped before a request, as is a tier the loop has no spelling for", () => {
        expect(decideEffort("27b", undefined, "claude-code")).toEqual({ kind: "send", effort: undefined, dropped: "27b" });
        expect(decideEffort("27b", undefined, "opencode")).toEqual({ kind: "send", effort: undefined, dropped: "27b" });
        expect(decideEffort("minimal", undefined, "claude-code")).toEqual({ kind: "send", effort: undefined, dropped: "minimal" });
    });

    test("an ACP agent judges its own levels", () => {
        expect(runtimeEfforts("acp")).toBeUndefined();
        expect(decideEffort("think-hard", undefined, "acp")).toEqual({ kind: "send", effort: "think-hard" });
    });

    test("inherit with no list keeps the route's own behaviour", () => {
        expect(profileEfforts(profile({ templateArgs: { a: 1 } }), "claude-code")).toBeUndefined();
        expect(profileEfforts(profile({ allowedEfforts: [] }), "claude-code")).toBeUndefined();
        expect(decideEffort("max", profile({ allowedEfforts: [] }), "claude-code")).toEqual({ kind: "send", effort: "max" });
        expect(decideEffort("27b", profile({}), "claude-code")).toEqual({ kind: "send", effort: undefined, dropped: "27b" });
        expect(decideEffort(undefined, profile({ defaultEffort: "low" }), "claude-code")).toEqual({ kind: "send", effort: "low" });
    });

    test("a declared list holds an explicit effort to it, and names the choices when it is off it", () => {
        const listed = profile({ allowedEfforts: ["low", "medium", "high"] });
        expect(decideEffort("medium", listed, "claude-code")).toEqual({ kind: "send", effort: "medium" });
        expect(decideEffort("max", listed, "claude-code")).toEqual({ kind: "invalid", effort: "max", allowed: ["low", "medium", "high"] });
        expect(decideEffort("27b", listed, "opencode")).toEqual({ kind: "invalid", effort: "27b", allowed: ["low", "medium", "high"] });
    });

    test("no pinned effort sends the profile's default", () => {
        expect(decideEffort(undefined, profile({ allowedEfforts: ["low", "high"], defaultEffort: "high" }), "claude-code")).toEqual({ kind: "send", effort: "high" });
        expect(decideEffort(undefined, profile({ allowedEfforts: ["low", "high"] }), "claude-code")).toEqual({ kind: "send", effort: undefined });
    });

    test("tiers Claude Code cannot send are not offered on it", () => {
        const wide = profile({ allowedEfforts: ["minimal", "low", "high", "ultra"], defaultEffort: "minimal" });
        expect(profileEfforts(wide, "claude-code")).toEqual(["low", "high"]);
        expect(profileEfforts(wide, "opencode")).toEqual(["minimal", "low", "high", "ultra"]);
        expect(decideEffort("ultra", wide, "claude-code")).toEqual({ kind: "invalid", effort: "ultra", allowed: ["low", "high"] });
        expect(decideEffort(undefined, wide, "claude-code")).toEqual({ kind: "send", effort: undefined });
    });

    test("omit clears any effort", () => {
        expect(profileEfforts(profile({ mode: "omit" }), "claude-code")).toEqual([]);
        expect(decideEffort("high", profile({ mode: "omit" }), "claude-code")).toEqual({ kind: "send", effort: undefined, dropped: "high" });
        expect(decideEffort(undefined, profile({ mode: "omit" }), "opencode")).toEqual({ kind: "send", effort: undefined });
    });
});

test("names what only a loop speaking straight to the endpoint carries", () => {
    expect(directOnlySettings(profile({ allowedEfforts: ["low"] }))).toEqual([]);
    expect(directOnlySettings(profile({ thinking: false, templateArgs: { a: 1 }, budgetTokens: 2048 }))).toEqual(["thinking", "budgetTokens", "templateArgs"]);
    expect(directOnlySettings(undefined)).toEqual([]);
});
