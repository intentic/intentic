import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { CLAUDE_CODE_RUNTIME, type GuidanceFacts, guidanceBlock, otherRuntime } from "./guidance.js";

/* Budgets cover the tools, environment facts, boundaries and owner settings a turn cannot know otherwise.
   The daemon has one factual guidance form. Workflow prescriptions are excluded, not traded against a size budget.
   Limits are the sizes measured after the 2026-12-15 redesign plus about 5%. */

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

// The plain profile where nobody reads along.
const CLAUDE_UNATTENDED: GuidanceFacts = { ...CLAUDE_PLAIN, unattended: true };

// Codex, OpenCode and the other loops: their own seams, every daemon server mounted.
const OTHER_LOOP: GuidanceFacts = {
    ...CLAUDE_EVERYTHING,
    runtime: otherRuntime("shell"),
    terminal: false,
    uiAsk: true,
    watch: true,
    subagents: true,
};

const PROFILES: readonly { readonly name: string; readonly facts: GuidanceFacts; readonly stable: boolean; readonly budget: number }[] = [
    { name: "Claude Code, plain, capabilities in full", facts: CLAUDE_PLAIN, stable: false, budget: 7750 },
    { name: "Claude Code, plain, on-demand arm", facts: { ...CLAUDE_PLAIN, onDemand: true }, stable: false, budget: 5200 },
    { name: "Claude Code, everything lent, in full", facts: CLAUDE_EVERYTHING, stable: false, budget: 14700 },
    { name: "Claude Code, everything lent, on-demand arm", facts: { ...CLAUDE_EVERYTHING, onDemand: true }, stable: false, budget: 7000 },
    {
        name: "Claude Code, everything lent, on-demand arm, stable block",
        facts: { ...CLAUDE_EVERYTHING, onDemand: true },
        stable: true,
        budget: 5850,
    },
    { name: "another loop, everything lent", facts: OTHER_LOOP, stable: false, budget: 13650 },
    { name: "Claude Code, unattended, capabilities in full", facts: CLAUDE_UNATTENDED, stable: false, budget: 8000 },
    { name: "Claude Code, unattended, on-demand arm", facts: { ...CLAUDE_UNATTENDED, onDemand: true }, stable: false, budget: 5450 },
];

test.each(PROFILES.map((profile) => [profile.name, profile] as const))(
    "the guidance block stays inside its budget: %s",
    (_name, { facts, stable, budget }) => {
        const size = guidanceBlock(facts, stable).length;
        expect({ size, overBudget: size > budget }).toEqual({ size, overBudget: false });
    },
);
