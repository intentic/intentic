import type { ProviderBrand } from "@intentic/constants";

import { docsHref } from "./docs";
import { WHERE_IT_RUNS_PATH } from "./product";

export interface LandingFact {
    title: string;
    body: string;
}

export interface LandingSectionIntro {
    eyebrow: string;
    heading: string;
    sub: string;
}

/** Name of a screenshot captured by `_tools/e2e/shots/capture.mts`. */
export interface ShotImage {
    name: string;
    alt: string;
}

// THE HERO IS THE APP ITSELF: the demo, running live in the hero's frame (Landing.astro, landing/live-demo.ts). Until
// it has drawn, and wherever it is not loaded on its own (a phone, a reader saving data, no JavaScript), the frame
// shows `poster`, a screenshot of the very view the live frame opens on, so the swap is a cross-fade between two
// pictures of one screen. The poster is also the page's LCP.
export interface HeroDemo {
    /** Screenshot of the view the live frame opens on (capture.mts, taken at the frame's own 1792×1008). */
    poster: ShotImage;
    /** The live frame's accessible name. */
    frameTitle: string;
    /** On the poster, where the frame waits for a press: a phone, a reader saving data. */
    startLabel: string;
    /** Opens the live frame over the whole window, where it keeps its state. */
    expandLabel: string;
    /** Puts it back in the page. */
    closeLabel: string;
    /** Passes the frame by for a keyboard reader, who would otherwise tab through the whole app. */
    skipLabel: string;
    /** Under the frame: what the visitor is looking at, and that it answers. */
    note: string;
}

/** One row in the tour: a line plus a proof (`shot`, or `figure` for Automations, which has no honest screen to capture),
 *  and the docs page that explains it. */
export interface VerbTourItem {
    label: string;
    href: string;
    /** Glyph key (site/src/lib/navIcons.ts), the one its subject wears in the app. */
    icon: string;
    line: string;
    shot?: { name: string; alt: string };
    /** Switch, not content: picks the AutomateFigure.astro diagram over a screenshot; text lives in automate.ts. */
    figure?: "automate";
}

/** What you review with here, against what a chat box gives you: two lists, the chat's visibly shorter. */
export interface WorkspaceComparison {
    ours: { label: string; items: string[] };
    chat: { label: string; items: string[] };
}

/** A provider named in the hero's subhead, drawn with its own mark (paths live in @intentic/constants). */
export interface HeroProvider {
    name: string;
    logo: ProviderBrand;
}

/** The hero's subhead: a sentence whose providers are drawn as marks, so the plans it runs on are seen before they are read. */
export interface HeroPitch {
    lead: string;
    /** Joined as "A, B, C or D" between `lead` and `tail`. */
    providers: HeroProvider[];
    tail: string;
}

/** The line over the headline: what it costs and where it runs, the two things a stranger checks before reading on. */
export interface HeroChip {
    label: string;
    /** Where it runs, each with a mark: the desktop builds and the browser. */
    platforms: { name: string; mark: "windows" | "linux" | "browser" }[];
}

export interface LandingContent {
    meta: { title: string; description: string };
    hero: {
        headlineLines: string[];
        chip: HeroChip;
        pitch: HeroPitch;
        demo: HeroDemo;
    };
    // The Product menu's four features, then where it runs; no `sub` (showcase). Its old branch claim now closes `workspace`.
    verbs: Omit<LandingSectionIntro, "sub" | "heading"> & { heading?: string; items: VerbTourItem[]; cta: string };
    workspace: LandingSectionIntro & { comparison: WorkspaceComparison };
    // `plan` is what a tile shows (the plan you pay for); `detail` adds the models, for /facts/ and the temple roster.
    economics: LandingSectionIntro & { accounts: { name: string; logo: ProviderBrand; plan: string; detail: string }[]; points: string[] };
    // The claims live in about.ts (`trustClaims`), shared with /about/; counts come from git at build and must never render zero.
    trust: { eyebrow: string; cta: string };
    // The app is the primary path; `alternatives` are labelled as such (the one-command route and the hosted workspace).
    connect: LandingSectionIntro & {
        steps: LandingFact[];
        appCta: string;
        alternatives: {
            heading: string;
            command: { title: string; body: string };
            hosted: { title: string; body: string };
        };
    };
}

// One claim shown once: agents keep running, resumable anywhere; the tour shows it, bands answer objections.
export const landingContent: LandingContent = {
    meta: {
        title: "intentic · Open-source workspace for shared AI agents",
        description:
            "Share AI agents with your team to draft replies, organize files and build software. Run them on your computer or in the cloud with your existing AI plan.",
    },
    hero: {
        headlineLines: ["Shared AI agents."],
        chip: {
            label: "Free and open source",
            platforms: [
                { name: "Windows", mark: "windows" },
                { name: "Linux", mark: "linux" },
                { name: "Browser", mark: "browser" },
            ],
        },
        // The headline's "Shared" answered in the first clause, the plans it runs on named with their marks.
        pitch: {
            lead: "Your team can draft replies, organize files and build apps with your",
            providers: [
                { name: "Claude", logo: "claude" },
                { name: "Codex", logo: "codex" },
                { name: "Gemini", logo: "gemini" },
                { name: "Grok", logo: "grok" },
            ],
            tail: "plan.",
        },
        demo: {
            poster: {
                name: "hero-home",
                alt: "The real intentic agents board: nothing waiting in Attention, the Stripe checkout agent at work in Active and the release notes finished, each card showing its model, its branch and its diff stats. Beside it, the checkout agent's chat: the task it was given, the pricing page it read, and its four-step plan waiting on Keep planning or Approve.",
            },
            frameTitle: "intentic, live: the real app on a recorded workspace",
            startLabel: "Try it live",
            expandLabel: "Full screen",
            closeLabel: "Back to the page",
            skipLabel: "Skip the live demo",
            note: "The real app, live: approve a plan or read a diff.",
        },
    },
    // Five rows, one screenful each: four things you do in the one workspace, then the hub of the four machines. Each
    // links the docs page that explains it, named as that page is. Automations draws a diagram, not a screenshot.
    verbs: {
        eyebrow: "What you do",
        // One eyebrow ("Why a workspace" style); no heading below, the verbs and screenshots carry it.
        items: [
            {
                label: "Parallel agents",
                href: docsHref("parallel-agents"),
                icon: "agents",
                line: "One board for every agent, the one that needs you first.",
                shot: {
                    name: "stage-run",
                    alt: "The intentic workspace on the agents board, over a misty forest: an agent asking a question in Attention, three at work in Active, and in Finished a change offering Land now above two already done. Every card carries its model, its branch, what it has cost and its diff stats. The chat docked beside the board holds the plan the Stripe checkout agent wrote, with Approve under it.",
                },
            },
            {
                label: "Connections",
                href: docsHref("capabilities"),
                icon: "integrations",
                line: "Give an agent GitHub, Postgres, Stripe, Discord or any MCP server.",
                shot: {
                    name: "stage-connect",
                    alt: "The capability catalogue, grouped by what each is for: Docker, GitHub, GitLab, npm, Sentry, PostHog, PostgreSQL, MySQL, Discord, Slack, Notion and Stripe among them, the connected ones marked with a check.",
                },
            },
            {
                label: "Automations",
                href: docsHref("automations"),
                icon: "automations",
                // Two real jobs before the mechanism: the drawing beside this line is already abstract.
                line: "Start an agent on a failing pipeline, a new issue or a schedule.",
                // Only stage with no screenshot: the diagram carries it. An event does not start an agent, your check
                // does.
                figure: "automate",
            },
            {
                label: "Review & land",
                href: docsHref("review"),
                icon: "approvals",
                line: "Nothing lands until you approve the plan and read the diff.",
                shot: {
                    name: "stage-review",
                    alt: "A finished agent's work waiting for a yes: its branch, its four files grouped by repository, the users route as a diff in which the delete becomes an update, and a Land now button not yet pressed. Beside it, the agent's own report: four files, +210 / −55, held on agent/soft-deletes, and the one thing left to decide.",
                },
            },
            {
                label: "Where it runs",
                href: WHERE_IT_RUNS_PATH,
                icon: "self-hosting",
                line: "Run it on a server, and invite your team into it.",
                shot: {
                    name: "stage-host",
                    alt: "The Devices page: the four machines this account's sandboxes run on, a Windows desktop, an Ubuntu build server with 128 GiB and 32 cores, a Debian mini server and a Mac, each live.",
                },
            },
        ],
        cta: "How it all works, in the docs",
    },
    // Answers what the hero's "you approve" promise needs: a two-column comparison of what you approve with.
    workspace: {
        eyebrow: "Why a workspace",
        heading: "You cannot approve what you cannot read.",
        sub: "Checking agent work is the real job, so that is what we built for.",
        comparison: {
            ours: {
                label: "Here",
                items: [
                    "The diff of every file, before any of it lands",
                    "The editor and the file tree, to look anywhere yourself",
                    "The same terminal the agent is typing into",
                    "The run as it happens, stoppable mid-thought",
                    "What every run cost, agent by agent",
                ],
            },
            // Two items: keep this card visibly shorter than `ours`.
            chat: {
                label: "In a chat box",
                items: ["A wall of text", "An assurance that it worked"],
            },
        },
    },
    economics: {
        eyebrow: "What it costs",
        // "intentic" stays lowercase even at a sentence start, per messaging.md.
        heading: "intentic is free. Agents use AI plans you already pay for.",
        sub: "Nothing to pay us, unless you rent a machine of ours.",
        // `logo` is the provider's brand mark; paths live in @intentic/constants so this can't drift from the app.
        accounts: [
            { name: "Claude", logo: "claude", plan: "Claude plan", detail: "Opus, Sonnet and Haiku, on your Claude plan" },
            { name: "Codex", logo: "codex", plan: "ChatGPT plan", detail: "on your ChatGPT plan" },
            { name: "Grok", logo: "grok", plan: "SuperGrok plan", detail: "on your SuperGrok plan" },
            { name: "Kimi Code", logo: "kimi", plan: "Kimi Membership", detail: "on your Kimi Membership" },
            { name: "Google", logo: "gemini", plan: "Free Google sign-in", detail: "Gemini, Claude and GPT-OSS, free on a Google sign-in" },
            // Named for the plan, not the account: a free Cursor sign-in still cannot run a turn without the paid tier.
            { name: "Cursor", logo: "cursor", plan: "Cursor Pro plan", detail: "Composer and the frontier models, on your Cursor Pro plan" },
            { name: "Devin", logo: "devin", plan: "Devin plan", detail: "SWE and the frontier models, on your Devin plan" },
            // These two rows connect by pasting a key, not signing in; the detail line says which, before clicking.
            { name: "Z.ai", logo: "zai", plan: "Coding Plan key", detail: "GLM, on your Coding Plan key" },
            { name: "Meta", logo: "meta", plan: "Model API key", detail: "Muse Spark, on your Model API key" },
        ],
        // The flat terms, as short as a chip: the heading and lede already say it is free.
        points: ["No token markup", "No compute to rent", "No feature tiers"],
    },
    // Name, bio, links and cards live in about.ts, shared with /about/; only this band's framing is here.
    trust: {
        eyebrow: "About the creator",
        cta: "More about the creator",
    },
    connect: {
        eyebrow: "Getting started",
        heading: "Three steps to your first agent.",
        // Same sequence as /download/ and the quickstart; the command and the hosted workspace are labelled alternatives.
        sub: "Install the app, sign in, and press Create sandbox.",
        steps: [
            {
                title: "Install the app",
                body: "Windows or Linux, about 1.9 GB and 15 minutes.",
            },
            {
                title: "Sign in with Google or email",
                body: "No password and no card.",
            },
            {
                title: "Press Create sandbox",
                // Defines "sandbox" (not "container") in plain words: the product's only noun for the thing, first used
                // here.
                body: "Your sandbox, the room your agents work in, starts on your machine.",
            },
        ],
        appCta: "Download the app",
        alternatives: {
            heading: "No app? Two other ways in.",
            command: {
                title: "On any machine, with one command",
                body: "Sign in at app.intentic.dev, then paste this in a terminal.",
            },
            hosted: {
                title: "In your browser, on a machine we host",
                body: "Nothing to install.",
            },
        },
    },
};
