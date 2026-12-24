import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import { LEAN_PROMPT } from "../../../prompt/system-prompt.js";
import * as harnessCredentialsOriginal from "../../../providers/harness-credentials.js";
import { context, servicesWith, turn } from "../turn-plan.testing.js";
import { opt } from "../../../../opt.js";
import { planTurn } from "../turn-plan.js";

// A turn's harness profile (contract models/harness/harness-profile.ts) from the cards and the catalog to the request its loop
// is handed: which profile planning resolves, and what the Claude Code arm then mounts for it. What each profile
// composes is decide/harness-profile.test.ts's; this holds the wiring, which only a planned turn shows.

// Only the resolution is faked, as in turn-plan.test.ts: the rest of the module stands.
const credentials = jest.fn<(...args: unknown[]) => Promise<Record<string, unknown>>>();
jest.doMock("../../../providers/harness-credentials.js", async () => ({
    ...harnessCredentialsOriginal,
    resolveHarnessCredentials: (...args: unknown[]) => credentials(...args),
}));
const browserServers = jest.fn();
jest.doMock("../../../../browser/tools/browser-tools.js", () => ({
    ROUTED_BROWSER_SERVER: "browser",
    ANONYMOUS_BROWSER_SERVER: "web",
    browserServersOf: (...args: unknown[]) => browserServers(...args),
    prepareBrowserOwner: jest.fn(),
}));

beforeEach(() => {
    credentials.mockReset();
    credentials.mockResolvedValue({ ok: true, credentials: { oauthToken: "***", account: "acc-1" } });
    browserServers.mockReset();
    browserServers.mockResolvedValue({ servers: [], accounts: {}, ports: {}, passkeys: {} });
});

const OLLAMA: Capability = { id: "ollama", kind: "endpoint", config: { baseUrl: "http://host.docker.internal:11434/v1", protocol: "openai" } };
const TOGETHER: Capability = { id: "together", kind: "endpoint", config: { baseUrl: "https://api.together.xyz/v1", protocol: "openai" } };
const LINEAR: Capability = { id: "linear", kind: "mcp", config: { url: "https://mcp.linear.app/mcp" } };

// A sandbox holding these cards, whose endpoints each serve one model with the window given.
const planned = async (installed: readonly Capability[], agent: string, window: number | undefined) => {
    const services = servicesWith({
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {} }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", {
            list: async () => [...installed],
            get: async (id: string) => installed.find((capability) => capability.id === id),
        }),
        endpointModels: {
            models: async () => ({ models: [{ id: "qwen3:30b", label: "Qwen3 30B", ...opt("contextWindow", window) }], default: "qwen3:30b" }),
            voices: async () => [],
            forget: async () => {},
        },
    });
    const plan = await planTurn(services, turn({ agent, ...opt("model", agent === "claude" ? undefined : "qwen3:30b") }), context);
    if (!plan.ok) {
        throw new Error(`refused: ${plan.message}`);
    }
    return plan;
};

const mounted = (plan: Awaited<ReturnType<typeof planned>>): string[] => Object.keys(plan.request.tools.sdkServers ?? {}).toSorted();

test("an endpoint on this machine is planned lean: the short prompt, and only what the core tools need is mounted", async () => {
    const plan = await planned([OLLAMA, LINEAR], "endpoint/ollama", 65_536);
    const { spec, tools, policy } = plan.request;

    expect(spec.harnessProfile).toBe("lean");
    expect(spec.declaredWindow).toBe(65_536);
    expect(spec.systemPrompt).toStartWith(LEAN_PROMPT);
    expect(spec.contextTrim).toEqual({ guidance: true, base: true });
    // Of the daemon's own servers only the one `wait` rides on: no dependency tools, no records, no watch.
    expect(mounted(plan)).toEqual(["subagents"]);
    expect(tools.diagnostics).toBeUndefined();
    expect(tools.watch).toBe(false);
    // No pages, no JS backend, no connected MCP server, no browser.
    expect(tools.pages).toBeUndefined();
    expect(tools.jsExecution).toBeUndefined();
    expect(tools.remote).toBeUndefined();
    // The browser stack is asked for the cards it was granted (none of them an account) and no credential-free browser.
    expect(browserServers.mock.calls.map((call) => [call[0], call[3]])).toEqual([[[OLLAMA], false]]);
    expect(policy.toolSearch).toBe(false);
    // What the transcript is told.
    expect(plan.contextTrim?.trim).toEqual({ window: 65_536, profile: "lean", notes: false, guidance: true, base: true });
});

test("a hosted endpoint nothing is known about is planned standard: everything mounted, nothing swapped", async () => {
    const plan = await planned([TOGETHER], "endpoint/together", undefined);
    const { spec, tools, policy } = plan.request;

    expect(spec.harnessProfile).toBe("standard");
    expect(spec.systemPrompt).toBeUndefined();
    expect(spec.contextTrim).toBeUndefined();
    expect(spec.guidanceOnDemand).toBe(true);
    expect(spec.stablePrompt).toBe(true);
    expect(policy.toolSearch).toBe(false);
    expect(mounted(plan)).toEqual(["deps", "diagnostics", "subagents", "watch"]);
    expect(tools.diagnostics).toBe(true);
    expect(Object.keys(tools)).toContain("pages");
    expect(browserServers.mock.calls.map((call) => call[3])).toEqual([true]);
    expect(plan.contextTrim?.trim).toEqual({ profile: "standard", notes: false, guidance: false, base: false });
});

test("a first-party Claude turn is planned as it always was: the full profile, nothing trimmed, nothing said", async () => {
    const plan = await planned([OLLAMA], "claude", undefined);
    const { spec, tools } = plan.request;

    expect(spec.harnessProfile).toBe("strong");
    expect(spec.declaredWindow).toBeUndefined();
    expect(spec.systemPrompt).toBeUndefined();
    expect(spec.contextTrim).toBeUndefined();
    expect(plan.contextTrim).toBeUndefined();
    expect(mounted(plan)).toEqual(["deps", "diagnostics", "subagents", "watch"]);
    expect(Object.keys(tools)).toContain("pages");
});

// The owner knows better than the address: the card's text for one model wins over its own for the endpoint, which
// wins over what the sandbox works out.
test("the endpoint card's overrides are read from its text, the model's own first", async () => {
    const pinned = (harness: string): Capability => ({ ...OLLAMA, config: { ...OLLAMA.config, harness } });

    expect((await planned([pinned(`{"profile": "standard"}`)], "endpoint/ollama", 65_536)).request.spec.harnessProfile).toBe("standard");
    expect((await planned([pinned(`{"profile": "standard", "models": {"qwen3:30b": "strong"}}`)], "endpoint/ollama", 65_536)).request.spec.harnessProfile).toBe("strong");
    expect((await planned([pinned(`{"models": {"some-other-model": "strong"}}`)], "endpoint/ollama", 65_536)).request.spec.harnessProfile).toBe("lean");
});
