import {
    accessFor,
    accountServesLoop,
    canonicalHarness,
    capabilitiesOf,
    clampMode,
    effortAllowed,
    endpointIdOf,
    endpointProvider,
    fastAllowed,
    HARNESSES,
    isEndpointProvider,
    limitationsOf,
    loopOf,
    loopSignedIn,
    loopsOf,
    modesFor,
    PROVIDERS,
    sendableEffort,
    sendableThinking,
    signedInHarness,
    termsOf,
} from "./agent-catalog.js";
import type { AgentCapabilities } from "./agent-runtimes.js";
import type { AgentHarness, AgentProvider } from "../schemas/agent.js";

const EVERY_PROVIDER: readonly AgentProvider[] = [...PROVIDERS.map((row) => row.value), "endpoint/x", "pi", "some-installed-agent"];
const PAIRS = EVERY_PROVIDER.flatMap((provider) => HARNESSES.map((harness) => ({ provider, harness: harness.value })));

const CEILING = capabilitiesOf("claude", "native");

test("a provider id no table knows is told by its shape: an endpoint's runs Claude Code at the full ceiling, any other is an ACP agent", () => {
    for (const { value: harness } of HARNESSES) {
        expect(capabilitiesOf("some-installed-agent", harness).runtime).toBe("acp");
        expect(capabilitiesOf("pi", harness).runtime).toBe("pi");
    }
    expect(capabilitiesOf("endpoint/goose", "native")).toEqual(CEILING);
    expect(endpointIdOf(endpointProvider("gpu-box"))).toBe("gpu-box");
    expect(isEndpointProvider("endpoints-r-us")).toBe(false);
    expect(endpointIdOf("claude")).toBeUndefined();
    expect(accessFor("endpoint/gpu-box")).toBeUndefined();
});

// A setting left over from another provider, or saved while this one still offered the loop, runs the default loop rather
// than refusing the turn.
test.each<[AgentProvider, AgentHarness, ReturnType<typeof loopOf>]>([
    ["codex", "native", "codex"],
    ["codex", "claude-code", "claude-code"],
    ["cursor", "claude-code", "vendor"],
    ["gemini", "claude-code", "opencode"],
    ["claude", "opencode", "claude-code"],
    ["meta", "claude-code", "muse"],
])("%s asked for %s runs %s", (provider, harness, loop) => {
    expect(loopOf(provider, harness)).toBe(loop);
    expect(termsOf(provider, harness)).toEqual(termsOf(provider, loop));
});

test("a turn naming its default loop is spelled as one naming none", () => {
    expect(canonicalHarness("codex", "codex")).toBe("native");
    expect(canonicalHarness("codex", undefined)).toBe("native");
    expect(canonicalHarness("codex", "claude-code")).toBe("claude-code");
    expect(canonicalHarness("cursor", "claude-code")).toBe("native");
});

// A runner on an older build is sent Claude Code turns alone (the daemon's runners/sign-ins/reach.ts), and one built before
// the enum widened knows just `native` and `claude-code`: every such turn must be spelled in those.
test("every Claude Code turn is spelled in the two values every runner build knows", () => {
    const strange = PAIRS.filter(({ provider, harness }) => capabilitiesOf(provider, harness).runtime === "claude-code")
        .map(({ provider, harness }) => canonicalHarness(provider, harness))
        .filter((spelled) => spelled !== "native" && spelled !== "claude-code");
    expect(strange).toEqual([]);
});

test("a runtime is offered only the modes it holds, and falls back to one it does", () => {
    const planOnly: AgentCapabilities = { ...CEILING, permissions: "plan" };
    expect(modesFor(planOnly)).toEqual(["plan", "bypassPermissions"]);
    expect(clampMode("default", planOnly)).toBe("bypassPermissions");
    expect(clampMode("plan", planOnly)).toBe("plan");
    expect(clampMode("default", CEILING)).toBe("default");
});

// Every answer short of the ceiling, by field; a field added to the record has to be placed here to compile. Left out:
// which loop it is, and what is no limit on the turn or is said elsewhere (fastAllowed, the shield's own refusal).
type Disclosed = Exclude<keyof AgentCapabilities, "runtime" | "fastMode" | "warm" | "privacy" | "skillDiscovery">;
const SHORT_OF_CEILING: { readonly [Field in Disclosed]: readonly AgentCapabilities[Field][] } = {
    steering: [false],
    permissions: ["plan"],
    questions: [false],
    mcp: ["tools", "http", "none"],
    execution: [["shell"]],
    effort: [false],
    isolation: ["cwd"],
    commands: [false],
    terminals: [false],
    recovery: [false],
    instructions: ["append", "none"],
    rulebook: ["approval", "refuse-only", "none"],
    secrets: ["shell", "none"],
    toolAllowlist: [false],
    editChecks: ["turn-end"],
};

test("each answer short of the ceiling is disclosed in one sentence of its own, and the ceiling discloses nothing", () => {
    expect(limitationsOf(CEILING)).toEqual([]);
    const said = Object.entries(SHORT_OF_CEILING).flatMap(([field, answers]) => answers.map((answer) => limitationsOf({ ...CEILING, [field]: answer })));
    expect(said.filter((sentences) => sentences.length !== 1)).toEqual([]);
    expect(new Set(said.flat()).size).toBe(said.length);
});

// The picker isn't the only assembler of a turn, so the rule is applied wherever one is built. Anthropic refuses (400)
// `max` with thinking explicitly off, and nothing else.
describe("the max-effort rule", () => {
    it("takes the top rung from one pair only: Claude with extended thinking switched off", () => {
        expect(effortAllowed("max", "claude", true)).toBe(true);
        expect(effortAllowed("max", "claude", false)).toBe(false);
        expect(effortAllowed("max", "claude", undefined)).toBe(true);
        expect(effortAllowed("max", "kimi", false)).toBe(true);
    });

    it("is repaired on the way to the API: the tier drops, the user's thinking choice does not", () => {
        expect(sendableEffort("max", false)).toBe("high");
        expect(sendableEffort("max", undefined)).toBe("max");
        expect(sendableEffort(undefined, false)).toBeUndefined();
        expect(sendableThinking("max", undefined)).toBe(true);
        expect(sendableThinking("max", false)).toBe(false);
        expect(sendableThinking("xhigh", undefined)).toBeUndefined();
    });
});

// A pair offered fast speed it cannot have fails silently: the turn runs at standard speed and only the bill shows it.
test.each<[AgentProvider, AgentHarness, Parameters<typeof fastAllowed>[2], boolean]>([
    ["claude", "native", ["reasoning", "fast"], true],
    ["claude", "native", ["reasoning"], false],
    ["claude", "native", undefined, false],
    // The Claude Code loop on a route that is not Anthropic's own.
    ["grok", "claude-code", ["fast"], false],
    ["endpoint/gpu-box", "native", ["fast"], false],
    ["codex", "native", ["fast"], true],
    ["grok", "native", ["fast"], false],
])("fast speed for %s on %s with badges %p: %p", (provider, harness, badges, allowed) => {
    expect(fastAllowed(capabilitiesOf(provider, harness), provider, badges)).toBe(allowed);
});

test("a vendor's note is on the loop it speaks of alone", () => {
    expect(termsOf("gemini", "native")?.status).toBe("against-terms");
    expect(termsOf("codex", "claude-code")?.status).toBe("unlisted");
    expect(termsOf("codex", "native")).toBeUndefined();
    expect(termsOf("some-installed-agent", "native")).toBeUndefined();
});

// The CLI loops sign in through a door variant of their own; the other loops spend the provider's default credential, so
// one account list serves both and the variant says which loop a row belongs to.
test("an account serves the loop whose door its variant names", () => {
    expect(accountServesLoop("grok", "vendor", { variant: "grok-build" })).toBe(true);
    expect(accountServesLoop("grok", "native", { variant: "grok-build" })).toBe(false);
    expect(accountServesLoop("grok", "opencode", {})).toBe(true);
    expect(accountServesLoop("grok", "vendor", {})).toBe(false);
    // Z.ai's variants are estates, not doors: every account serves every loop.
    expect(accountServesLoop("zai", "native", { variant: "bigmodel" })).toBe(true);
});

describe("a provider with a sign-in per loop runs on the one signed in", () => {
    const OPENCODE = {};
    const GROK_BUILD = { variant: "grok-build" };
    const SPENT = { ...GROK_BUILD, needsReauth: true };
    const held = (accounts: readonly { readonly variant?: string; readonly needsReauth?: boolean }[], subscriptions = 0) => ({ accounts, subscriptions });

    it("each sign-in serves its own loops alone", () => {
        const served = (signIns: ReturnType<typeof held>) => loopsOf("grok").filter((loop) => loopSignedIn("grok", loop, signIns));
        expect(served(held([OPENCODE]))).toEqual(["opencode"]);
        expect(served(held([GROK_BUILD]))).toEqual(["vendor"]);
        expect(served(held([], 1))).toEqual(["claude-code", "codex"]);
    });

    it.each<[string, AgentProvider, AgentHarness, ReturnType<typeof held>, AgentHarness]>([
        ["gives way to the loop signed in", "grok", "native", held([GROK_BUILD]), "vendor"],
        ["gives way to the subscription's loop", "grok", "native", held([], 1), "claude-code"],
        ["the vendor's own program first", "grok", "native", held([GROK_BUILD], 1), "vendor"],
        ["gives way to the default loop, spelled native", "grok", "vendor", held([OPENCODE]), "native"],
        ["holds for Kimi's CLI", "kimi", "native", held([{ variant: "kimi-cli" }]), "vendor"],
        ["keeps a loop that can run", "grok", "codex", held([OPENCODE, GROK_BUILD], 1), "codex"],
        ["keeps the choice where nothing is signed in", "grok", "claude-code", held([]), "claude-code"],
        ["keeps the choice of a provider with one sign-in", "codex", "claude-code", held([]), "claude-code"],
        ["a sign-in to be made again gives way to one that works", "grok", "vendor", held([SPENT], 1), "claude-code"],
        ["and stays where none does", "grok", "vendor", held([SPENT]), "vendor"],
    ])("%s", (_name, provider, harness, signIns, runs) => {
        expect(signedInHarness(provider, harness, signIns)).toBe(runs);
    });

    it("never onto a loop the daemon does not offer", () => {
        expect(signedInHarness("grok", "native", held([GROK_BUILD], 1), ["opencode", "claude-code"])).toBe("claude-code");
        expect(signedInHarness("grok", "native", held([GROK_BUILD]), ["opencode", "claude-code"])).toBe("native");
    });
});
