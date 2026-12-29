import type { FaqEntry } from "../structured-data";

// The /compare/ hub's own words: its head, the two decisions, its questions and the correction note. The comparisons
// themselves live in ./pages, assembled by ../compare.ts, which re-exports this.

/** The day the first comparisons went up; compare.ts dates its original pages with it. */
export const PUBLISHED = "2026-08-09";

/** One decision on the hub: a row per situation, and what it points to (a family's section when `family` is set). */
export interface CompareChoice {
    title: string;
    rows: { when: string; pick: string; family?: string }[];
}

// Two decisions drawn as rows a reader scans: what the work is, and what a price or "local" leaves out. Each title is a
// researched answer location (docs/marketing/comparison-search-research.md).
const compareChoices: CompareChoice[] = [
    {
        title: "Choose the workflow first",
        rows: [
            { when: "You type the code", pick: "An editor", family: "editors" },
            { when: "An agent edits the repo", pick: "A coding agent", family: "harnesses" },
            { when: "Several agents, one review", pick: "A workspace", family: "orchestrators" },
            { when: "Chat and messaging", pick: "An assistant", family: "assistants" },
            { when: "The vendor holds the repo", pick: "A cloud agent", family: "cloud" },
            { when: "An isolated machine for the run", pick: "A sandbox", family: "sandboxes" },
        ],
    },
    {
        title: "Separate software, models and machines",
        rows: [
            { when: "Free software", pick: "The model bill and the machine are separate" },
            { when: "Local execution", pick: "The model can still be hosted" },
            { when: "Before choosing", pick: "Read where the code runs and what is stored" },
        ],
    },
];

export const compareIndex = {
    eyebrow: "AI coding tool comparisons",
    heading: "Compare AI coding tools and self-hosted alternatives",
    sub: "Sort the tools into six kinds, then compare where the agent runs, what the licence covers, and when the other product fits better.",
    axes: {
        heading: "How to choose an AI coding tool",
        items: compareChoices,
    },
    faq: [
        {
            question: "Which AI coding tool is best for developers?",
            answer: "No tool wins every job. Keep Grok Build, the editor Cursor became, or GitHub Copilot when you type the code. Use Claude Code, Codex, or OpenCode when an agent should make the change. Use Conductor, Paradev, T3 Code, or intentic when several agents share one review. Run the same task in your own repository.",
        },
        {
            question: "Are there free, open-source AI coding tools?",
            answer: "Yes. OpenCode, T3 Code, Synara's local app, and intentic are MIT. The Codex CLI is Apache 2.0. Nimbalyst's desktop and iOS apps are MIT. The model bill is separate. intentic sells no feature tiers. A hosted machine is $0 for 40 awake hours a month, or from $20 a month.",
        },
        {
            question: "What is a self-hosted AI coding workspace?",
            answer: "The workspace and the agents run on a computer you operate. intentic is MIT and free to self-host, and you open it in a browser. Each agent runs in a Docker sandbox on its own git worktree, and you review the diff before merge. The model you pick can still be hosted. A sandbox on a laptop stops when the laptop sleeps.",
        },
        {
            question: "Can I run multiple coding agents in parallel?",
            answer: "Yes. intentic gives each agent its own git worktree inside a Docker sandbox, and you review the diff before merge. Other workspaces run parallel sessions too. Separate worktrees keep agents off the same checkout. They do not remove merge conflicts, and a worktree is not a sandbox.",
        },
        {
            question: "What are the best free alternatives to Cursor and Copilot?",
            answer: "For completions while you type, Copilot's free plan and Grok Build's free login stay in the editor. Grok Build is the editor Cursor became. For an agent that edits the repository, OpenCode is MIT and the Codex CLI is Apache 2.0. intentic is a free MIT workspace around agents you already run. It does not complete lines in the editor.",
        },
        {
            question: "Should I use local or cloud coding agents?",
            answer: "Run the agent on a computer you operate when the repository should stay there. A managed cloud agent keeps working after that computer sleeps, and the vendor holds the checkout. intentic uses a Docker sandbox on your computer, or on a hosted machine the platform operates. A sandbox on a laptop stops when the laptop sleeps. The model you choose still receives the prompt.",
        },
    ] satisfies FaqEntry[],
    correction: {
        title: "Found an outdated comparison?",
        body: "Each page lists the official sources it used and the date those pages were opened. Open an issue if a name, price, or licence is wrong.",
        cta: "Report a correction",
    },
    meta: {
        title: "AI Coding Tools Compared: Open-Source Alternatives | intentic",
        description: "Compare AI coding agents, editors and workspaces. Find free, open-source and self-hosted alternatives to Cursor, Copilot, Claude Code, Devin and more.",
        datePublished: PUBLISHED,
    },
};
