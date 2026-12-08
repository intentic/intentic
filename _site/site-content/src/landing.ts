import type { ProviderBrand } from "@intentic/constants";

import { productHref } from "./product";
import { DEMO_PATH, DESK_PATH } from "./site";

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
    /** Set in the frame's ledge once the live frame has drawn, as the gold thread closes round it: it answers clicks now. */
    liveLabel: string;
    /** Puts it back in the page. */
    closeLabel: string;
    /** Passes the frame by for a keyboard reader, who would otherwise tab through the whole app. */
    skipLabel: string;
    /** On /desk/'s hero, which still opens the demo in its own page. */
    playLabel: string;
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
    // Same five rows as the Features menu; no `sub` (showcase). Its old branch claim now closes `workspace`.
    verbs: Omit<LandingSectionIntro, "sub" | "heading"> & { heading?: string; items: VerbTourItem[]; cta: string };
    workspace: LandingSectionIntro & { comparison: WorkspaceComparison };
    economics: LandingSectionIntro & { accounts: { name: string; logo: ProviderBrand; detail: string }[]; points: string[] };
    // Cards live in about.ts, shared with /about/; counts come from git at build and must never render zero.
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
    /** The other product, named under the hero: the one line a reader in the wrong place needs. */
    crossLink: CrossLink;
}

export interface CrossLink {
    lead: string;
    label: string;
    href: string;
}

// One claim shown once: agents keep running, resumable anywhere; the tour shows it, bands answer objections.
export const landingContent: LandingContent = {
    meta: {
        // Title ≤60 chars, description ≤160 (search truncates past that); title spends its room on the filter word.
        title: "intentic · Open-source workspace for parallel coding agents",
        // Providers appear here only as plural examples (messaging.md); "parallel" and "sandbox" are the searched words.
        description:
            "An orchestrator for coding agents. Run Claude Code, Codex and more in parallel, each in a sandbox on your machine. They keep running when you close the browser.",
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
            lead: "Agents that do anything you ask, shared with your team, on your",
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
            liveLabel: "Live · click anything",
            closeLabel: "Back to the page",
            skipLabel: "Skip the live demo",
            playLabel: "Open the live workspace",
            note: "The real app, live, on a recorded workspace. Approve a plan, answer an agent, read a diff.",
        },
    },
    // Five rows, one screenful each, order matches the Features menu; Automations draws a diagram, not a screenshot.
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
                label: "Self-hosting",
                href: productHref("host"),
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
        cta: "More about who builds this",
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
    crossLink: { lead: "Not a programmer?", label: "intentic desk, the same assistant for your documents", href: DESK_PATH },
};

/** A picture in the light set: a shot of the desk recording (`capture.mts --desk`), or a default shot's light twin. */
export interface DeskShot {
    name: string;
    alt: string;
}

/** One row of the desk page's tour. Links to the shared feature page; a row with no shot draws the Automations figure. */
export interface DeskTourItem {
    label: string;
    href: string;
    line: string;
    shot?: DeskShot & { label: string };
    figure?: "automate";
}

export interface DeskFaqItem {
    /** Anchor id, its own namespace so it can never collide with the developer page's questions. */
    id: string;
    question: string;
    answer: string[];
    more?: { label: string; href: string };
}

// INTENTIC DESK: the same assistant sold to the reader who does not write code, as a product page of its own at
// /desk/ (site pages/desk.astro, DeskLanding.astro). Its own words from the first line to the last question, its
// own pictures (the desk recording, _site/demo/src/fixture/desk.ts), its own title and description, its own place in
// the sitemap. What it shares with the developer page is the shell and the parts that are true of both products —
// the nav and footer, the cost band's account list, the trust band — never a paragraph of copy, so search never
// meets the same page twice under two addresses. Nothing here names git, a repository or a terminal.
export interface DeskLandingContent {
    meta: { title: string; description: string };
    hero: {
        headlineLines: string[];
        subhead: string;
        screens: { app: (DeskShot & { frameLabel: string })[]; plan: DeskShot; chat: DeskShot & { frameLabel: string } };
        /** Where the frame's press goes: the desk recording, not the code one. */
        demoHref: string;
        /** The two doors: browser first for this reader; download stays for Windows and Linux. */
        actions: { download: string; browser: string };
    };
    tour: { eyebrow: string; items: DeskTourItem[]; cta: string };
    workspace: LandingSectionIntro & { comparison: WorkspaceComparison; cta: { label: string; href: string } };
    /** The account list is shared with the developer page (landingContent.economics.accounts): the plans are the same plans. */
    economics: LandingSectionIntro & { flatLabel: string; points: string[] };
    // Browser first: for this reader the app is the way in, and the install is optional.
    connect: LandingSectionIntro & {
        zones: { computer: string; app: string };
        computerStep: LandingFact;
        appSteps: LandingFact[];
        browser: { lead: string; note: string; cta: string };
    };
    faq: { eyebrow: string; heading: string; lede: string; items: DeskFaqItem[] };
    crossLink: CrossLink;
}

export const deskLanding: DeskLandingContent = {
    meta: {
        title: "intentic desk · An assistant for your documents",
        description:
            "An assistant that writes, edits and files your documents on your own computer. Every change is saved, so you can always go back. Free.",
    },
    hero: {
        headlineLines: ["More work. Less AI waste.", "Same subscriptions."],
        subhead: "An assistant for your documents, on your own computer.",
        screens: {
            app: [
                {
                    name: "desk-hero-agents",
                    alt: "The intentic board on a desk of documents: an Attention lane holding an assistant waiting on a question about a supplier letter, an Active lane where one is rewriting the October newsletter, and a Finished lane with a draft of the September newsletter to read and a receipts sort already accepted.",
                    frameLabel: "my-desk · Assistants",
                },
                {
                    name: "desk-hero-files",
                    alt: "The desk's files with the newsletter folder open, and last month's newsletter, September at the studio, open beside it as a document rather than as code.",
                    frameLabel: "my-desk · Files",
                },
            ],
            plan: {
                name: "desk-hero-plan",
                alt: "The chat beside the desk, holding the plan the assistant wrote for rewriting the October newsletter around the sale, with Approve and No, keep planning under it.",
            },
            chat: {
                name: "desk-hero-chat",
                alt: "The chat about a finished draft: the September newsletter moved into the new template, then a Word copy to print for the counter and a page for the shop's website, both ready to open.",
                frameLabel: "Chat · September newsletter",
            },
        },
        demoHref: `${DEMO_PATH}agents?mode=desk`,
        actions: { download: "Download the app", browser: "Use it in the browser" },
    },
    tour: {
        eyebrow: "What you do",
        items: [
            {
                label: "Your assistant",
                href: productHref("run"),
                line: "One board shows everything you have asked for, and puts the one that needs you first.",
                shot: {
                    name: "desk-stage-run",
                    alt: "The intentic workspace on the board: one assistant rewriting the October newsletter, one waiting on a question about a letter to the supplier, a finished draft of the September newsletter, and the docked chat holding the plan with Approve under it.",
                    label: "my-desk · Assistants",
                },
            },
            {
                label: "Connections",
                href: productHref("connect"),
                line: "Give it your mail, your calendar, your files or your shop. Your passwords stay on your computer.",
                shot: {
                    name: "desk-stage-connect",
                    alt: "The connections for mail and messages: Google Workspace, Microsoft 365, any inbox over IMAP, Telegram and WhatsApp, each with what it lets the assistant do.",
                    label: "my-desk · Connections",
                },
            },
            {
                label: "On a schedule",
                href: productHref("automate"),
                line: "Have it read your inbox every morning, or answer a message the moment one arrives. Every run shows up on your board.",
                figure: "automate",
            },
            {
                label: "Your say",
                href: productHref("review"),
                line: "It writes a plan first and waits for your yes. Every change is saved as a version, so you can always go back.",
                shot: {
                    name: "desk-stage-review",
                    alt: "A finished draft waiting for a yes, opened to check before accepting it: the September newsletter as a page in the shop's own style, made from the new template, over the review with its Accept button and the assistant's chat.",
                    label: "my-desk · Ready to accept",
                },
            },
            {
                label: "Anywhere",
                href: productHref("host"),
                line: "Keep it on your computer, or move it to a server so it works while your laptop is closed.",
                shot: {
                    name: "desk-stage-host",
                    alt: "The Devices page: the computers the desk can run on, a Windows desktop, a Linux server and a Mac, each live, with what each one is running.",
                    label: "my-desk · Devices",
                },
            },
        ],
        cta: "Every feature, in detail",
    },
    workspace: {
        eyebrow: "Why a workspace",
        heading: "You can see exactly what it changed.",
        sub: "An assistant that edits your files has to show you what it did. Here, every change is on screen before you accept it.",
        comparison: {
            ours: {
                label: "Here",
                note: "What you get to look at.",
                items: [
                    "What changed in every document, before you accept it",
                    "Your files, in folders you can open any time",
                    "The work as it happens, stoppable at any moment",
                    "A saved version of every accepted change, to go back to",
                    "What every task cost",
                ],
            },
            chat: {
                label: "In a chat box",
                note: "What you get instead.",
                items: ["A wall of text", "An assurance that it worked"],
                missing: "Nothing to open, and nothing to check.",
            },
            footnote: "Every task works on its own copy, so nothing touches the file you have open until you say so.",
        },
        cta: { label: "How accepting a change works", href: productHref("review") },
    },
    economics: {
        eyebrow: "What it costs",
        heading: "intentic is free. It uses the AI plan you already pay for.",
        sub: "Bring your Claude, ChatGPT or Google account. Your computer does the work, and there is nothing to pay us unless you rent one of our machines instead.",
        flatLabel: "Flat, not metered",
        points: [
            "We never meter what it uses or add a markup.",
            "Nothing to rent. The assistant runs on the computer you start it on.",
            "Everything is included. No feature tiers, no card.",
        ],
    },
    connect: {
        eyebrow: "Getting started",
        heading: "Three steps to your first task.",
        sub: "Download the app, sign in, and ask for something.",
        zones: { computer: "on your computer", app: "in the app" },
        computerStep: {
            title: "Download the app",
            body: "Windows and Linux. It installs what it needs, asks before it does, and opens your workspace when it is done.",
        },
        appSteps: [
            {
                title: "Sign in with Google or email",
                body: "Google, or a code mailed to an address on any domain. No password and no card. We keep your email address and your workspace's address, and nothing else.",
            },
            {
                title: "Ask for something",
                body: "Type what you want done, in your own words. The plan comes back first, and nothing changes until you say yes.",
            },
        ],
        browser: {
            lead: "Rather not install anything?",
            note: "Sign in from your browser and it walks you through the same setup, one command included.",
            cta: "Use it in the browser",
        },
    },
    faq: {
        eyebrow: "FAQ",
        heading: "Before you install it.",
        lede: "What it costs, where your files stay, and what is not built yet.",
        items: [
            {
                id: "desk-what-do-i-need",
                question: "What do I need to run it?",
                answer: [
                    "A Windows or Linux computer, and a Google account or any email address to sign in with. The app installs everything else it needs, and asks before it does.",
                    "It works with the AI plan you already have: Claude, ChatGPT, or a free Google sign-in.",
                ],
                more: { label: "Download the app", href: "/download/" },
            },
            {
                id: "desk-where-are-my-files",
                question: "Where do my files live?",
                answer: [
                    "On your own computer, in an ordinary folder you can open with anything else. Nothing is uploaded to us.",
                    "The assistant works on a copy of its own, and nothing touches your file until you accept the change. Every accepted change is saved as a version, so you can always go back.",
                ],
            },
            {
                id: "desk-what-does-it-cost",
                question: "What does it cost?",
                answer: [
                    "Nothing. intentic is free and open source. The assistant runs on the AI plan you bring, and we never meter or mark up what it uses.",
                ],
            },
            {
                id: "desk-can-it-read-my-mail",
                question: "Can it read my mail or my calendar?",
                answer: [
                    "Only if you connect them, and you can disconnect them at any time. Your passwords stay on your computer; the assistant is handed what it needs for one task at a time, and every connection is listed where you can see it.",
                ],
                more: { label: "What it can connect to", href: productHref("connect") },
            },
            {
                id: "desk-do-i-need-to-learn-anything",
                question: "Do I need to learn anything technical?",
                answer: [
                    "No. You type what you want in your own words, read the plan it writes back, and say yes or no. The words on screen are plain ones: a draft, a version, what changed.",
                    "If you do write code, the same product has a developer edition, with the file tree and every panel.",
                ],
                more: { label: "The developer edition", href: "/?variant=default" },
            },
            {
                id: "desk-is-there-a-mac-version",
                question: "Is there a Mac version?",
                answer: [
                    "Not yet. On a Mac, use it in the browser: sign in at app.intentic.dev and it walks you through the setup, one command included.",
                ],
            },
        ],
    },
    crossLink: { lead: "Write code?", label: "The developer edition of intentic", href: "/?variant=default" },
};
