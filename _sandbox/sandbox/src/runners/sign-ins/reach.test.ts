import { unstubbed } from "@intentic/testing";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { RunnerHub } from "../runner-peer.js";
import { signInLends, unreachedOn } from "./reach.js";

const hub = (capabilities: string[] | undefined): { readonly runnerHub: Pick<RunnerHub, "state"> } => ({
    runnerHub: unstubbed<RunnerHub>("runnerHub", {
        state: () => ({ online: true, ...(capabilities === undefined ? {} : { announced: { version: "test", image: "dev", capabilities } }) }),
    }),
});
const lending = hub(["sync-keeps-work", "lent-sign-ins", "lent-program-sign-ins"]);
const older = hub(["sync-keeps-work"]);

// Which sign-ins a runner is lent: every one this sandbox keeps, whatever the provider and the loop. That each then plans
// there is sign-ins.integration.test.ts, which walks the whole table.
test.each<[AgentProvider, AgentHarness, ReturnType<typeof unreachedOn>, ReturnType<typeof unreachedOn>]>([
    // The Claude Code loop's credential is asked for per turn, on any build.
    ["claude", "native", undefined, undefined],
    ["codex", "claude-code", undefined, undefined],
    ["endpoint/local", "native", undefined, undefined],
    // 2026-12-27, cart-r4pe: refused on "omen" as not connected. Reached from the build that lends on.
    ["gemini", "native", undefined, "older"],
    ["codex", "native", undefined, "older"],
    ["cursor", "native", undefined, "older"],
    ["devin", "native", undefined, "older"],
    ["zai", "opencode", undefined, "older"],
    ["endpoint/local", "muse", undefined, "older"],
    // A program that can be handed one access token at a time.
    ["grok", "vendor", undefined, "older"],
    // A vendor's program keeps these in its own home, on any build.
    ["grok", "native", "program", "program"],
    ["kimi", "vendor", "program", "program"],
    ["pi", "native", "program", "program"],
    ["an-installed-agent", "native", "program", "program"],
])("%s on %s: unreached %s, and %s on an older build", (agent, harness, now, before) => {
    expect(unreachedOn(lending, "omen", { agent, harness })).toBe(now);
    expect(unreachedOn(older, "omen", { agent, harness })).toBe(before);
    expect(signInLends(agent, harness)).toBe(now !== "program");
});

test("a runner that lends the sandbox's own sign-ins is not one that lends a program's", () => {
    const between = hub(["sync-keeps-work", "lent-sign-ins"]);
    expect(unreachedOn(between, "omen", { agent: "grok", harness: "vendor" })).toBe("older");
    expect(unreachedOn(between, "omen", { agent: "gemini", harness: "native" })).toBeUndefined();
});

test("a runner that has not said hello yet is judged once it has", () => {
    expect(unreachedOn(hub(undefined), "omen", { agent: "gemini", harness: "native" })).toBeUndefined();
});
