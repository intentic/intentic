import type { FaqEntry } from "../structured-data";

// The /compare/ hub's own words: its head, the two decisions, its questions and the correction note. The comparisons
// themselves live in ../compare.ts, which re-exports this, so a reader of the hub imports it from there.

/** The day the first comparisons went up; compare.ts dates its original pages with it. */
export const PUBLISHED = "2026-08-09";

/** One decision on the hub: a row per situation, and what it points to (a family's section when `family` is set). */
export interface CompareChoice {
    title: string;
    rows: { when: string; then: string; family?: string }[];
}

// Two decisions drawn as rows a reader scans: what the work is, and what a price or "local" leaves out. Each title is a
// researched answer location (docs/marketing/comparison-search-research.md).
const compareChoices: CompareChoice[] = [
    {
        title: "Choose the workflow first",
        rows: [
            { when: "Suggestions while you type", then: "An AI editor or completion tool", family: "editors" },
            { when: "Tasks that produce code changes", then: "A coding agent", family: "harnesses" },
            { when: "Several agents, shared reviews, recurring work", then: "A coding workspace", family: "orchestrators" },
        ],
    },
    {
        title: "Separate software, models and machines",
        rows: [
            { when: "Free software", then: "Check the model bill and hosting cost separately" },
            { when: "Local execution", then: "Not local inference: code may still reach a hosted model" },
            { when: "Before choosing", then: "Read the deployment and data policies" },
        ],
    },
];

export const compareIndex = {
    eyebrow: "AI coding tool comparisons",
    heading: "Compare AI coding tools and self-hosted alternatives",
    sub: "Compare pricing, open-source licences and remote work, including when another tool is the better choice.",
    axes: {
        heading: "How to choose an AI coding tool",
        items: compareChoices,
    },
    faq: [
        {
            question: "Which AI coding tool is best for developers?",
            answer: "There is no universal winner. Cursor and Copilot suit editor-first work. Claude Code, Codex and OpenCode suit agent-led tasks. Conductor, Superset, Claude Squad, Sculptor, T3 Code and intentic help manage multiple sessions. Compare the tools on a real task in your own repository.",
        },
        {
            question: "Are there free, open-source AI coding tools?",
            answer: "Yes. OpenCode, T3 Code, Synara and intentic use MIT licences; Codex CLI uses Apache 2.0. Nimbalyst's desktop and iOS code is MIT-licensed. Models, hosted services and collaboration backends can have different licences and charges. Check those separately.",
        },
        {
            question: "What is a self-hosted AI coding workspace?",
            answer: "It runs the workspace and agent tools on a machine you control, such as a laptop or server. intentic is free to self-host and gives you browser access to that machine. Hosted model requests can still leave it; self-hosting alone is not an offline guarantee.",
        },
        {
            question: "Can I run multiple coding agents in parallel?",
            answer: "Yes. Several agents and workspaces support parallel sessions. Separate Git worktrees give each task its own branch and working directory. They reduce accidental interference, but do not eliminate merge conflicts or replace operating-system sandboxing and review.",
        },
        {
            question: "What are the best free alternatives to Cursor and Copilot?",
            answer: "That depends on what you want to replace. Tabby provides self-hosted editor completion and is a closer match for inline suggestions. OpenCode or Codex CLI can handle agent-led tasks. intentic is a free workspace around supported agents, not a drop-in autocomplete extension.",
        },
        {
            question: "Should I use local or cloud coding agents?",
            answer: "Local tools work with your existing environment. Cloud agents offer managed, asynchronous jobs. An always-on self-hosted workspace is a third option. Compare setup effort, provider choice, execution location and data handling—not just the words local and cloud.",
        },
    ] satisfies FaqEntry[],
    correction: {
        title: "Found an outdated comparison?",
        body: "Each comparison lists its official sources and the date they were checked.",
        cta: "Report a correction",
    },
    meta: {
        title: "AI Coding Tools Compared: Open-Source Alternatives | intentic",
        description: "Compare AI coding agents, editors and workspaces. Find free, open-source and self-hosted alternatives to Cursor, Copilot, Claude Code, Devin and more.",
        datePublished: PUBLISHED,
    },
};
