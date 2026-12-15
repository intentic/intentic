import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { CLAUDE_CODE_RUNTIME, type GuidanceFacts, guidanceBlock, otherRuntime } from "./guidance.js";

/* THE GUIDANCE BLOCK'S SIZE, HELD.

   Every character of the block is read on every request of every turn, as a cache read, and prompts like this one grow
   back once nobody is watching: this block went from ~4K characters in mid-September to a median of 17.3K by October
   (stored system prompts, 2026-12-04), Hermes regrew 3.4K tokens in six weeks after its own diet, and T3 Code and
   OpenClaw each hold theirs with a budget CI fails on. So does this file: each profile below renders the block a real
   turn gets, and a change that grows one past its budget fails here.

   Raising a budget is allowed, and it is a decision: say in the commit what the new words buy and what measured it. The
   budgets are the sizes measured on 2026-12-04 plus about 5%, OpenClaw's margin. Before that day's cut the same profiles
   measured 14,913 / 11,930 / 21,946 / 18,963 / 14,294 / 20,147 characters, in the order below.

   The two lean profiles (2026-12-07, decide/experiments.ts guidanceLean) are an unattended Claude Code turn on a frontier
   model with the plain profile's mounts, its block in full and under the on-demand arm: measured that day at 9,582 and
   6,945 characters, against 12,937 and 9,865 for the same turn's full block (stable blocks: 8,686 and 6,049 against
   11,888 and 8,816). The same day batching and context-reuse went back in, said as what a round trip costs (the arm
   that lost in 2026-09 had dropped exactly those two; guidance.ts): 9,928 and 7,291, the budgets below.

   2026-12-15: every budget rose by what the `finish` entry and the go-ahead's sentence on offers added, so each profile
   keeps the margin it had: 613 characters in a full block (525 in the stable one, where the go-ahead is not said), 364
   in a lean one. What they buy (guidance/guidance-finish.ts): 65 of 750 conversations in two weeks closed on a "Still
   open" list of work they could have done, and the owner spent at least five turns asking for it to be finished. */

const BROWSER_DIR = `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser`;

// The most common turn: Claude Code, a person at the composer, the page tools on, the owner's go-ahead and guardrails.
const CLAUDE_PLAIN: GuidanceFacts = {
    runtime: CLAUDE_CODE_RUNTIME,
    unattended: false,
    browserOutputDir: BROWSER_DIR,
    browserAccounts: true,
    desktop: true,
    diagnostics: true,
    terminal: true,
    hostDevices: undefined,
    ownBrowsers: undefined,
    pages: true,
    proceed: true,
    posture: "comfort",
};

// A turn holding everything the owner can lend: two Windows computers with WSL, their browser, sound and cameras.
const CLAUDE_EVERYTHING: GuidanceFacts = {
    ...CLAUDE_PLAIN,
    audio: true,
    camera: true,
    hostDevices: {
        ids: ["z440", "rog", "omen", "marta"],
        self: "rog",
        onDemand: true,
        machines: [
            {
                id: "rog",
                environments: [
                    { key: "native", shell: "PowerShell 7", home: "C:\\Users\\radar" },
                    { key: "wsl:archlinux", distro: "archlinux", shell: "/usr/bin/zsh", home: "/home/radarsu" },
                ],
            },
            {
                id: "omen",
                environments: [
                    { key: "native", shell: "PowerShell 7", home: "C:\\Users\\radar" },
                    { key: "wsl:archlinux", distro: "archlinux", shell: "/usr/bin/zsh", home: "/home/radarsu" },
                    { key: "wsl:itest-arch", distro: "itest-arch" },
                ],
            },
        ],
    },
    ownBrowsers: { browsers: [{ id: "chrome", what: "Brave on Windows" }], unlisted: [] },
};

// The plain turn where nobody reads along on a frontier model: the lean form (guidance.ts) is what it is sent.
const CLAUDE_LEAN: GuidanceFacts = { ...CLAUDE_PLAIN, unattended: true, lean: true };

// Codex, OpenCode and the other loops: their own seams, every daemon server mounted.
const OTHER_LOOP: GuidanceFacts = { ...CLAUDE_EVERYTHING, runtime: otherRuntime("shell"), terminal: false, uiAsk: true, watch: true, subagents: true };

const PROFILES: readonly { readonly name: string; readonly facts: GuidanceFacts; readonly stable: boolean; readonly budget: number }[] = [
    { name: "Claude Code, plain, capabilities in full", facts: CLAUDE_PLAIN, stable: false, budget: 13_680 },
    { name: "Claude Code, plain, on-demand arm", facts: { ...CLAUDE_PLAIN, onDemand: true }, stable: false, budget: 10_460 },
    { name: "Claude Code, everything lent, in full", facts: CLAUDE_EVERYTHING, stable: false, budget: 21_070 },
    { name: "Claude Code, everything lent, on-demand arm", facts: { ...CLAUDE_EVERYTHING, onDemand: true }, stable: false, budget: 12_380 },
    { name: "Claude Code, everything lent, on-demand arm, stable block", facts: { ...CLAUDE_EVERYTHING, onDemand: true }, stable: true, budget: 10_560 },
    { name: "another loop, everything lent", facts: OTHER_LOOP, stable: false, budget: 19_210 },
    { name: "Claude Code, unattended on a frontier model, lean form, capabilities in full", facts: CLAUDE_LEAN, stable: false, budget: 10_790 },
    { name: "Claude Code, unattended on a frontier model, lean form, on-demand arm", facts: { ...CLAUDE_LEAN, onDemand: true }, stable: false, budget: 8_030 },
];

test.each(PROFILES.map((profile) => [profile.name, profile] as const))("the guidance block stays inside its budget: %s", (_name, { facts, stable, budget }) => {
    const size = guidanceBlock(facts, stable).length;
    expect({ size, overBudget: size > budget }).toEqual({ size, overBudget: false });
});
