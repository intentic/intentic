import type { ProviderBrand } from "@intentic/constants";

import { productHref, WHERE_IT_RUNS_PATH } from "./product";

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

/** One row in the tour, one per Features-menu page: a line plus a proof (`shot`, or `figure` for Automations, which has no honest screen to capture). */
export interface VerbTourItem {
    label: string;
    href: string;
    line: string;
    shot?: { name: string; alt: string; label: string };
    /** Switch, not content: picks the AutomateFigure.astro diagram over a screenshot; text lives in automate.ts. */
    figure?: "automate";
}

/** Workspace surfaces vs. */
export interface WorkspaceComparison {
    ours: { label: string; note: string; items: string[] };
    chat: { label: string; note: string; items: string[]; missing: string };
    footnote: string;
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
    economics: LandingSectionIntro & { accounts: { name: string; logo: ProviderBrand; detail: string }[]; points: string[] };
    // The claims live in about.ts (`trustClaims`), shared with /about/; counts come from git at build and must never render zero.
    trust: { eyebrow: string; cta: string };
    // The app is the primary path; `alternatives` are labelled as such (the one-command route and the hosted workspace).
    connect: LandingSectionIntro & {
        steps: LandingFact[];
        appCta: string;
        alternatives: {
            heading: string;
            command: { title: string; body: string; note: string; compare: { lead: string; cta: string } };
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
            note: "The real app, live, on a recorded workspace. Approve a plan, answer an agent, read a diff.",
        },
    },
    // Five rows, one screenful each: the Product menu's four features in its order, then the hub of the four machines.
    // Automations draws a diagram, not a screenshot.
    verbs: {
        eyebrow: "What you do",
        // One eyebrow ("Why a workspace" style); no heading below, the verbs and screenshots carry it.
        items: [
            {
                label: "Agent Workspace",
                href: productHref("run"),
                line: "One board shows every agent you have running, and puts the one that needs you first.",
                shot: {
                    name: "stage-run",
                    alt: "The intentic workspace on the agents board, over a misty forest: an agent asking a question in Attention, three at work in Active, and in Finished a change offering Land now above two already done. Every card carries its model, its branch, what it has cost and its diff stats. The chat docked beside the board holds the plan the Stripe checkout agent wrote, with Approve under it.",
                    label: "acme-shop · /agents",
                },
            },
            {
                label: "Integrations",
                href: productHref("connect"),
                line: "Connect an agent to GitHub, Postgres, Stripe, Discord or any MCP server. Your keys stay on your machine.",
                shot: {
                    name: "stage-connect",
                    alt: "The capability catalogue, grouped by what each is for: Docker, GitHub, GitLab, npm, Sentry, PostHog, PostgreSQL, MySQL, Discord, Slack, Notion and Stripe among them, the connected ones marked with a check.",
                    label: "acme-shop · /capabilities",
                },
            },
            {
                label: "Automations",
                href: productHref("automate"),
                // Two real jobs before the mechanism: the drawing beside this line is already abstract.
                line: "Start an agent on a failing pipeline, a new issue or a schedule. Every run opens on your board.",
                // Only stage with no screenshot: the diagram carries it. An event does not start an agent, your check
                // does.
                figure: "automate",
            },
            {
                label: "Approvals",
                href: productHref("review"),
                line: "The agent writes a plan and waits for your yes. Finished work sits on its branch until you read the diff.",
                shot: {
                    name: "stage-review",
                    alt: "A finished agent's work waiting for a yes: its branch, its four files grouped by repository, the users route as a diff in which the delete becomes an update, and a Land now button not yet pressed. Beside it, the agent's own report: four files, +210 / −55, held on agent/soft-deletes, and the one thing left to decide.",
                    label: "acme-shop · /agents",
                },
            },
            {
                label: "Where it runs",
                href: WHERE_IT_RUNS_PATH,
                line: "Move the workspace to a server so it runs without your laptop, and invite your team into the same one.",
                shot: {
                    name: "stage-host",
                    alt: "The Devices page: the three machines this account's sandboxes run on, a Windows desktop, an Ubuntu build server with 128 GiB and 32 cores, and a Mac, each live, with the sandboxes each one runs and the ports it mirrors to localhost.",
                    label: "acme-shop · /sandbox/devices",
                },
            },
        ],
        cta: "Every feature, in detail",
    },
    // Answers what the hero's "you approve" promise needs: a two-column comparison of what you approve with.
    workspace: {
        eyebrow: "Why a workspace",
        heading: "You cannot approve what you cannot read.",
        sub: "Agents write a lot of code, quickly. Checking it is the real work, so the tools for checking it are the product.",
        comparison: {
            ours: {
                label: "Here",
                note: "What you get to look at.",
                items: [
                    "The diff of every file, before any of it lands",
                    "The editor and the file tree, to look anywhere yourself",
                    "The same terminal the agent is typing into",
                    "The run as it happens, stoppable mid-thought",
                    "What every run cost, agent by agent",
                ],
            },
            // Two items and a short closing line: keep this card visibly shorter than `ours`.
            chat: {
                label: "In a chat box",
                note: "What you get instead.",
                items: ["A wall of text", "An assurance that it worked"],
                missing: "Nothing to open, and nothing to check.",
            },
            footnote: "Every agent works on its own branch, so nothing it writes touches the files you have open.",
        },
    },
    economics: {
        eyebrow: "What it costs",
        // "intentic" stays lowercase even at a sentence start, per messaging.md.
        heading: "intentic is free. Agents use AI plans you already pay for.",
        sub: "You bring the AI plans and your machine does the work. There is nothing to pay us, unless you would rather rent a machine of ours.",
        // `logo` is the provider's brand mark; paths live in @intentic/constants so this can't drift from the app.
        accounts: [
            { name: "Claude", logo: "claude", detail: "Opus, Sonnet and Haiku, on your Claude plan" },
            { name: "Codex", logo: "codex", detail: "on your ChatGPT plan" },
            { name: "Grok", logo: "grok", detail: "on your SuperGrok plan" },
            { name: "Kimi Code", logo: "kimi", detail: "on your Kimi Membership" },
            { name: "Google", logo: "gemini", detail: "Gemini, Claude and GPT-OSS, free on a Google sign-in" },
            // Named for the plan, not the account: a free Cursor sign-in still cannot run a turn without the paid tier.
            { name: "Cursor", logo: "cursor", detail: "Composer and the frontier models, on your Cursor Pro plan" },
            { name: "Devin", logo: "devin", detail: "SWE and the frontier models, on your Devin plan" },
            // These two rows connect by pasting a key, not signing in; the detail line says which, before clicking.
            { name: "Z.ai", logo: "zai", detail: "GLM, on your Coding Plan key" },
            { name: "Meta", logo: "meta", detail: "Muse Spark, on your Model API key" },
        ],
        points: [
            "We never meter your tokens or add a markup.",
            "No cloud compute to rent. Agents run on the machine you start them on.",
            "Everything is included. No feature tiers, no card.",
        ],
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
        sub: "Install the app, sign in, and click Run on this computer.",
        steps: [
            {
                title: "Install the app",
                body: "For Windows or Linux, about 1.9 GB and about 15 minutes. On Windows, setup installs intentic's own container engine; if Docker Desktop is already on the PC, intentic moves your existing sandboxes over and Docker Desktop keeps its copy for 7 days. On Linux, sandboxes run on your own Docker, installed if it's missing.",
            },
            {
                title: "Sign in with Google or email",
                body: "Google, or a code mailed to an address on any domain. No password and no card. We keep your email address and your workspace's address, and nothing else.",
            },
            {
                title: "Click Run on this computer",
                // Defines "sandbox" (not "container") in plain words: the product's only noun for the thing, first used
                // here.
                body: "The app starts your sandbox: the private room your agents live and work in, on your own machine. It gets its own web address, no Cloudflare account needed.",
            },
        ],
        appCta: "Download the app",
        alternatives: {
            heading: "No app? Two other ways in.",
            command: {
                title: "On any machine, with one command",
                body: "Sign in at app.intentic.dev, then paste this in a terminal. It starts the same sandbox on your own computer. If Docker is missing, it offers to install that first.",
                note: "Nothing is deployed anywhere and no ports are opened.",
                compare: { lead: "Your own machine is one of two places it can run.", cta: "Compare them" },
            },
            hosted: {
                title: "In your browser, on a machine we host",
                body: "Nothing to install. Sign in and start a hosted workspace.",
            },
        },
    },
};
