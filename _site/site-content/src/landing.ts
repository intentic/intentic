import type { ProviderBrand } from "@intentic/constants";

import type { RunOptionId } from "./product";
import { ORG_HEADLINE, PITCH, type Pitch } from "./site";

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

/** One way to start: a machine a sandbox runs on. Its price and its hours are `runOptions`', never restated here. */
export interface StartDoor {
    id: Extract<RunOptionId, "desktop" | "cloud" | "server">;
    title: string;
    line: string;
    /** The one thing this way starts from, as the reader meets it: the systems the app installs on, an address, a command. */
    from: { systems: ("windows" | "linux")[] } | { address: string } | { command: string };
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
        pitch: Pitch;
        demo: HeroDemo;
    };
    // `plan` is what the roster shows (the plan you pay for); `detail` adds the models, for /facts/.
    economics: LandingSectionIntro & {
        accounts: { name: string; logo: ProviderBrand; plan: string; detail: string }[];
        /** The roster's accessible name. */
        accountsLabel: string;
        /** The flat terms, listed on /pricing/. */
        points: string[];
        cta: { label: string; href: string };
    };
    // The claims live in about.ts (`trustClaims`), shared with /about/; counts come from git at build and must never render zero.
    trust: { eyebrow: string; cta: string };
    // The page's close: which machine. `away` and `awake` say whether it goes on with the reader's laptop shut.
    start: LandingSectionIntro & { doors: StartDoor[]; away: string; awake: string; compare: string };
}

// The page's own words. A band drawn from a scene keeps its words beside the scene: the day (day.ts), what a review shows
// (review-scene.ts), who reaches what (access-map.ts), the measurements (benchmarks.ts), the creator's claims (about.ts).
export const landingContent: LandingContent = {
    meta: {
        title: "intentic · Open-source workspace for shared AI agents",
        description:
            "Share AI agents with your team to automate routine work, organize files and build apps. Run them on your computer or in the cloud with your existing AI plan.",
    },
    hero: {
        headlineLines: [ORG_HEADLINE],
        chip: {
            label: "Free and open source",
            platforms: [
                { name: "Windows", mark: "windows" },
                { name: "Linux", mark: "linux" },
                { name: "Browser", mark: "browser" },
            ],
        },
        // The headline's "Shared" answered in the first clause, the plans it runs on named with their marks.
        pitch: PITCH,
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
    economics: {
        eyebrow: "What it costs",
        // "intentic" stays lowercase even at a sentence start, per messaging.md.
        heading: "intentic is free. Agents use plans you already pay for.",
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
        accountsLabel: "Plans agents run on",
        // The flat terms, as short as a chip: the heading and lede already say it is free.
        points: ["No token markup", "No compute to rent", "No feature tiers"],
        cta: { label: "See pricing", href: "/pricing/" },
    },
    // Name, bio, links and cards live in about.ts, shared with /about/; only this band's framing is here.
    trust: {
        eyebrow: "About the creator",
        cta: "More about the creator",
    },
    start: {
        eyebrow: "Getting started",
        heading: "Where should your agents live?",
        // The sequence /download/ and the quickstart walk through, in one line.
        sub: "Sign in, pick a machine, and your first agent starts on it.",
        doors: [
            { id: "desktop", title: "On this computer", line: "Install the app, in about 15 minutes.", from: { systems: ["windows", "linux"] } },
            { id: "cloud", title: "In your browser", line: "A machine we host, with nothing to install.", from: { address: "app.intentic.dev" } },
            {
                id: "server",
                title: "On your server",
                line: "One command, once you have signed in.",
                from: { command: "curl -fsSL https://intentic.dev/connect | sh" },
            },
        ],
        away: "Works with your laptop shut",
        awake: "Works while the computer is awake",
        compare: "Compare all four machines",
    },
};
