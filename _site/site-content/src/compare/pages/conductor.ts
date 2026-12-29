import type { ComparePage } from "../types";
import { PUBLISHED } from "../hub";

/** /compare/conductor/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "conductor",
        name: "Conductor",
        url: "https://www.conductor.build/",
        navLabel: "intentic vs Conductor",
        menuBlurb: "Mac app at Meta for parallel agents and cloud sandboxes.",
        family: "orchestrators",
        heading: "Conductor vs intentic: a free, open-source alternative",
        shortAnswer: "Choose Conductor for the Mac app and paid cloud sandboxes, and intentic for an MIT workspace in the browser, on your computer or a hosted machine.",
        sub: "The coding app at conductor.build, now at Meta.",
        theirPitch: "Conductor runs Claude Code, Codex, Cursor, OpenCode, Muse Code, and Antigravity in parallel on a Mac. Each task gets its own git worktree, and Conductor Cloud keeps the agent in a Vercel sandbox after you close the app.",
        verdict: [
            "Conductor joined Meta, announced a wind-down, then said it would keep developing the app. A local session ends when you close the app or shut the Mac down. Paid Cloud keeps going in a Vercel sandbox.",
            "intentic runs each agent in a Docker sandbox. You review the change before it is merged. The software is MIT, with no feature tiers, and model use stays on your Claude, Codex, Gemini, or Grok plan.",
        ],
        overlap: { title: "A worktree and a diff", body: "Both give each task its own git worktree and a diff before the work lands. A worktree is a checkout. It is not a sandbox." },
        differences: [
            { title: "Mac app or browser workspace", body: "The Conductor app is macOS only. Windows and Linux are not available yet. intentic opens in a browser on Windows, macOS, and Linux. The sandbox is a Docker container on your computer or a hosted machine." },
            { title: "Pricing: local work and cloud work", body: "The Mac app is free, and you bring your own agent subscriptions. The last public prices were Pro at $50 a month and Teams at $60 a user a month. That page now redirects home. Teams is invite-only. intentic's software is free. Standard hosting is $20 a month per sandbox, and a $0 size caps awake hours." },
            { title: "Managed cloud or your own machine", body: "Paid Conductor Cloud is a Vercel sandbox, 4 vCPU and 8 GB, that keeps working after the Mac app closes. There is no extra compute fee yet, and you cannot point it at your own machines. An intentic sandbox on a laptop stops while the laptop sleeps. A hosted machine keeps running, and the platform operates it." },
        ],
        table: [
            { label: "Licence", intentic: "MIT, including shared workspaces", them: "Proprietary terms from Melty Labs. No copying or modification" },
            { label: "Operating systems", intentic: "Browser on Windows, macOS, and Linux", them: "macOS. Windows and Linux not available" },
            { label: "Local pricing", intentic: "Free software. Your own AI account", them: "Free Mac app. Your own AI account" },
            { label: "Cloud execution", intentic: "Your computer, or a hosted machine", them: "Vercel sandboxes on a paid plan. No extra compute fee yet", theirs: true },
            { label: "Review workflow", intentic: "You review the diff before it merges", them: "Diff, pull request, and merge in the Mac app" },
            { label: "Remote access", intentic: "The browser, on a machine that stays up", them: "iOS app paired to a Mac that stays awake, or Cloud" },
        ],
        pickThem: "Pick Conductor if you want the Mac app, the iOS remote, and paid cloud sandboxes that keep running after the laptop is closed.",
        faq: [
            { question: "Is Conductor free, and what does Pro cost?", answer: "The Mac app is free. Pro was $50 a month and Teams $60 a user a month on the last public pricing page, which now redirects home. Teams is invite-only, and the paid plans add cloud. Model use stays on your provider. intentic's software is free. Standard hosting is $20 a month per sandbox." },
            { question: "Does Conductor work on Windows or Linux?", answer: "No. The install docs limit Conductor to macOS. intentic opens in a browser on Windows and Linux." },
            { question: "Is Conductor open source?", answer: "No. The terms, last modified 3 November 2026, are a proprietary licence from Melty Labs, Inc. and bar copying, modification, and reverse engineering. intentic is MIT." },
            { question: "Conductor vs Superset: what is the main difference?", answer: "Superset is now Paradev: MIT, on macOS and Linux, with cloud on paid seats. Conductor is a proprietary Mac app at Meta, with paid Vercel sandboxes. intentic is MIT, and the agent runs in a Docker sandbox." },
            { question: "Conductor vs T3 Code: which should I choose?", answer: "Choose T3 Code for a free open-source client with iOS and Android. Choose Conductor for the Mac app and paid cloud sandboxes. Choose intentic for a Docker sandbox and review before merge." },
            { question: "Can Conductor run remotely, and is cloud compute extra?", answer: "Yes. The iOS app pairs to a Mac that stays awake, and paid Cloud keeps working after the Mac app closes. Compute has no extra fee for now, and usage-based pricing is planned. Cloud cannot run on your own machines yet." },
        ],
        sources: [
            { label: "Product", url: "https://www.conductor.build/" },
            { label: "Joining Meta", url: "https://www.conductor.build/announcement" },
            { label: "Installation", url: "https://www.conductor.build/docs/installation" },
            { label: "Cloud FAQ", url: "https://www.conductor.build/docs/cloud/faq" },
            { label: "Terms", url: "https://www.conductor.build/terms" },
            { label: "Worktrees", url: "https://www.conductor.build/docs/guides/git-worktrees/run-claude-code-with-git-worktrees" },
            { label: "Remote control", url: "https://www.conductor.build/changelog/0.106.0-remote-control" },
            { label: "Paradev, formerly Superset", url: "https://paradev.com/" },
            { label: "T3 Code", url: "https://t3.codes/" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "Conductor Alternative: Free & Open Source | intentic", description: "Conductor is a Mac app, now at Meta, for parallel coding agents and paid Vercel sandboxes. intentic is MIT, in the browser, on your computer or a hosted machine.", datePublished: PUBLISHED },
    } satisfies ComparePage;

export default page;
