import type { ComparePage } from "./compare/types";
import conductor from "./compare/pages/conductor";
import superset from "./compare/pages/superset";
import t3Code from "./compare/pages/t3-code";
import synara from "./compare/pages/synara";
import nimbalyst from "./compare/pages/nimbalyst";
import cursor from "./compare/pages/cursor";
import claudeCode from "./compare/pages/claude-code";
import opencode from "./compare/pages/opencode";
import openclaw from "./compare/pages/openclaw";
import hermes from "./compare/pages/hermes";
import cloudAgents from "./compare/pages/cloud-agents";
import devin from "./compare/pages/devin";
import githubCopilot from "./compare/pages/github-copilot";
import codex from "./compare/pages/codex";
import claudeSquad from "./compare/pages/claude-squad";
import vibeKanban from "./compare/pages/vibe-kanban";
import sculptor from "./compare/pages/sculptor";
import openhands from "./compare/pages/openhands";
import dockerSandboxes from "./compare/pages/docker-sandboxes";
import agentor from "./compare/pages/agentor";
import emdash from "./compare/pages/emdash";
import orca from "./compare/pages/orca";
import paseo from "./compare/pages/paseo";
import pane from "./compare/pages/pane";
import warp from "./compare/pages/warp";
import factory from "./compare/pages/factory";
import intent from "./compare/pages/intent";

// Plain-language comparisons. Each page lives in compare/pages so one rewrite
// does not touch the others. Keep competitor strengths, qualify deployment and
// model claims, and update verifiedOn only after opening every retained official
// source. Search priorities and their visible answers are recorded in
// docs/marketing/comparison-search-research.md.
export type { ComparePage, CompareRow, CompareSection } from "./compare/types";

export const compareHref = (slug: string): string => (slug ? `/compare/${slug}/` : "/compare/");

export interface CompareFamily {
    id: string;
    label: string;
    verdict: string;
    /** The one sentence the hub shows under the family's name; `body` folds under it. */
    line: string;
    body: string;
    examples: string[];
}

export const compareFamilies: CompareFamily[] = [
    {
        id: "harnesses",
        label: "Coding agents and CLI tools",
        verdict: "run them in intentic",
        line: "intentic runs the agent in a Docker sandbox, on its own git worktree, and you review the diff before merge.",
        body: "Claude Code, Codex, and OpenCode edit the repository and run commands. You keep those CLIs. intentic adds the browser workspace, on your computer or a hosted machine, on your Claude, Codex, Gemini, or Grok plan.",
        examples: ["Claude Code", "Codex", "OpenCode", "Kimi Code"],
    },
    {
        id: "editors",
        label: "AI code editors and Copilot",
        verdict: "keep your editor",
        line: "Keep the editor for the code you type. intentic runs agents beside it.",
        body: "Grok Build, the editor Cursor became, and GitHub Copilot complete lines and also run agents. Use intentic when each agent should run in a Docker sandbox on your computer or a hosted machine.",
        examples: ["Grok Build", "GitHub Copilot", "Zed", "JetBrains AI"],
    },
    {
        id: "assistants",
        label: "Self-hosted AI assistants",
        verdict: "a different job",
        line: "The unit of work is a reply in chat. intentic's is a repository diff you review before merge.",
        body: "OpenClaw and Hermes Agent keep memory and talk through chat apps, and they can edit code. Khoj is a self-hosted assistant you run yourself. Pick them when the job is that conversation.",
        examples: ["OpenClaw", "Hermes Agent", "Khoj"],
    },
    {
        id: "orchestrators",
        label: "Multi-agent coding workspaces",
        verdict: "the closest alternatives",
        line: "These run several coding agents in one app. Compare the desktop, the licence, and whether the process is sandboxed.",
        body: "Paradev, Conductor, T3 Code, and the others usually give each task a git worktree on your machine. intentic runs each agent in a Docker sandbox, on your computer or a hosted machine. intentic is MIT, with no feature tiers, and a desktop app runs the sandbox on Windows and Linux.",
        examples: ["Conductor", "Paradev", "T3 Code", "Synara", "Nimbalyst", "Claude Squad", "Vibe Kanban", "Sculptor", "Agentor", "Emdash", "Orca", "Paseo", "Pane", "Intent"],
    },
    {
        id: "cloud",
        label: "Cloud coding agents",
        verdict: "whose computer",
        line: "A managed agent keeps the repository on the vendor's computers and works after your laptop sleeps.",
        body: "Devin, OpenHands Cloud, Warp, and Factory do that. intentic can keep working on a hosted machine from $20 a month, or on a computer you leave on. intentic is MIT and free to self-host, and your model plan stays separate.",
        examples: ["Devin", "OpenHands", "Warp", "Factory", "Codex cloud", "Claude Code on the web", "Grok Build cloud agents", "Replit Agent"],
    },
    {
        id: "sandboxes",
        label: "Agent sandboxes",
        verdict: "isolation, then workflow",
        line: "These give the agent an isolated machine. intentic does that, then you review a git worktree before merge.",
        body: "Docker Sandboxes, E2B, and Daytona isolate the run. Docker Sandboxes is a microVM with its own kernel. intentic is a Docker container on your computer or a hosted machine.",
        examples: ["Docker Sandboxes", "E2B", "Daytona"],
    },
];

export const comparePages: ComparePage[] = [
    conductor,
    superset,
    t3Code,
    synara,
    nimbalyst,
    cursor,
    claudeCode,
    opencode,
    openclaw,
    hermes,
    cloudAgents,
    devin,
    githubCopilot,
    codex,
    claudeSquad,
    vibeKanban,
    sculptor,
    openhands,
    dockerSandboxes,
    agentor,
    emdash,
    orca,
    paseo,
    pane,
    warp,
    factory,
    intent,
];

export const familyPages = (id: string): ComparePage[] => comparePages.filter((page) => page.family === id);

export { type CompareChoice, compareIndex } from "./compare/hub";
