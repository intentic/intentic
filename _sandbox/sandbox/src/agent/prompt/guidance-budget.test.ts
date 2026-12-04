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
   measured 14,913 / 11,930 / 21,946 / 18,963 / 14,294 / 20,147 characters, in the order below. */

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

// Codex, OpenCode and the other loops: their own seams, every daemon server mounted.
const OTHER_LOOP: GuidanceFacts = { ...CLAUDE_EVERYTHING, runtime: otherRuntime("shell"), terminal: false, uiAsk: true, watch: true, subagents: true };

const PROFILES: readonly { readonly name: string; readonly facts: GuidanceFacts; readonly stable: boolean; readonly budget: number }[] = [
    { name: "Claude Code, plain, capabilities in full", facts: CLAUDE_PLAIN, stable: false, budget: 13_060 },
    { name: "Claude Code, plain, on-demand arm", facts: { ...CLAUDE_PLAIN, onDemand: true }, stable: false, budget: 9_840 },
    { name: "Claude Code, everything lent, in full", facts: CLAUDE_EVERYTHING, stable: false, budget: 20_450 },
    { name: "Claude Code, everything lent, on-demand arm", facts: { ...CLAUDE_EVERYTHING, onDemand: true }, stable: false, budget: 11_760 },
    { name: "Claude Code, everything lent, on-demand arm, stable block", facts: { ...CLAUDE_EVERYTHING, onDemand: true }, stable: true, budget: 10_030 },
    { name: "another loop, everything lent", facts: OTHER_LOOP, stable: false, budget: 18_590 },
];

test.each(PROFILES.map((profile) => [profile.name, profile] as const))("the guidance block stays inside its budget: %s", (_name, { facts, stable, budget }) => {
    const size = guidanceBlock(facts, stable).length;
    expect({ size, overBudget: size > budget }).toEqual({ size, overBudget: false });
});
