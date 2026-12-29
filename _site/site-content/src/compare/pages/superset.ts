import type { ComparePage } from "../types";
import { PUBLISHED } from "../hub";

/** /compare/superset/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "superset",
        name: "Paradev",
        url: "https://paradev.com/",
        navLabel: "intentic vs Paradev",
        menuBlurb: "A Mac app for parallel agents, with paid cloud and phone apps.",
        family: "orchestrators",
        heading: "Superset vs intentic: compare coding workspaces",
        shortAnswer: "Choose Paradev for a Mac app that runs any CLI agent, and intentic for a Docker sandbox the team opens in a browser.",
        sub: "Superset is now Paradev at paradev.com, and it is not Apache Superset.",
        theirPitch: "Paradev, formerly Superset, runs CLI coding agents in a Mac app, with one git worktree per task.",
        verdict: [
            "A Paradev task is a git worktree on your Mac, on a computer joined through its relay, or in a paid cloud workspace. Agents on that host share its processes and network. intentic runs the agent in a Docker sandbox, on your computer or a hosted machine. You review the change before it is merged.",
            "Paradev is free for one local user. Remote access, automations, phone apps, and cloud hours are a paid seat. intentic has no feature tiers.",
        ],
        overlap: { title: "Parallel tasks on worktrees", body: "Both run several agents on one repo, each on its own git worktree. intentic uses your Claude, Codex, Gemini, or Grok plan." },
        differences: [
            { title: "Superset pricing and licensing", body: "Paradev left Elastic License 2.0 for MIT on 4 November 2026. Pro is $20 a user a month, or $192 a year, for at most five members, with 40 cloud hours a seat, shared by the team, on a 4 vCPU, 8 GB workspace. A larger team is $60 a user a month. intentic charges no seats. Standard hosting is $20 a month for 220 awake hours." },
            { title: "Windows, Linux and browser access", body: "Paradev's desktop is macOS, with an experimental Linux AppImage and no Windows app or web dashboard. intentic opens in a browser. A desktop app starts the sandbox on Windows and Linux." },
            { title: "Mobile work and connected machines", body: "Pro includes iPhone, iPad, and Android apps. They follow agents on a cloud workspace, or on a computer that stays connected to the relay. intentic has no native phone app. A sandbox on a laptop stops when the laptop sleeps. A hosted sandbox keeps running." },
        ],
        table: [
            { label: "Licence", intentic: "MIT", them: "MIT since 4 November 2026" },
            { label: "Free plan", intentic: "Software and sharing included", them: "One local user, desktop app and CLI" },
            { label: "Desktop workflow", intentic: "Browser. A Windows and Linux app starts the sandbox", them: "Mac app with terminals, diffs, and pull requests", theirs: true },
            { label: "Linux and Windows", intentic: "Browser, plus a desktop app on Windows and Linux", them: "macOS app. Experimental Linux AppImage. No Windows app" },
            { label: "Mobile access", intentic: "The workspace in a mobile browser", them: "iPhone, iPad, and Android on Pro", theirs: true },
            { label: "Automation", intentic: "Included, on a host that is running", them: "Pro. An online host, or paid cloud hours" },
        ],
        pickThem: "Pick Paradev for the Mac app, with the diff and pull request beside any CLI agent, and for the iPhone, iPad, and Android apps on Pro.",
        faq: [
            { question: "Is superset.sh free, and what does Pro cost?", answer: "Yes. superset.sh redirects to Paradev. One local user is free, and Pro is $20 per user a month, or $192 a year, for up to five members. intentic's software has no seat fee." },
            { question: "Is Superset an open-source coding workspace?", answer: "Yes. Superset was renamed Paradev and moved from Elastic License 2.0 to MIT on 4 November 2026. The source is on GitHub. This product is not Apache Superset, and intentic is MIT too." },
            { question: "Does Superset support Windows or Linux?", answer: "The supported desktop is macOS. The Linux AppImage is experimental and untested, and the CLI runs on Linux. Windows is not available. intentic opens in a browser on Windows and Linux, with a desktop app for both. Windows sandboxes run through WSL2." },
            { question: "Does Superset have remote access or a mobile app?", answer: "Yes. Remote access and apps for iPhone, iPad, and Android come with Pro. The Apple apps need iOS 26 or iPadOS 26, and there is no web dashboard. A workspace on your computer needs that computer awake. A cloud workspace does not." },
            { question: "Superset vs Conductor: which is better?", answer: "Both are Mac desktops for parallel agents. Paradev's phone apps and cloud hours are on Pro. intentic runs the agent in a Docker sandbox you open in a browser, including on Windows." },
            { question: "Superset vs T3 Code: what should I compare?", answer: "Compare desktops, phone apps, and where the agent runs. Paradev is a Mac app with phone apps on Pro. T3 Code's apps are free, and the computer running the agents has to stay awake. intentic puts the agent in a Docker sandbox." },
        ],
        sources: [
            { label: "Homepage", url: "https://paradev.com/" },
            { label: "Pricing", url: "https://paradev.com/pricing" },
            { label: "FAQ", url: "https://docs.paradev.com/faq" },
            { label: "MIT announcement", url: "https://paradev.com/blog/paradev-is-now-mit" },
            { label: "Rename", url: "https://paradev.com/blog/superset-is-now-paradev" },
            { label: "Licence", url: "https://github.com/ParadevAI/Paradev/blob/main/LICENSE.md" },
        ],
        verifiedOn: "2026-12-28",
        meta: { title: "Superset Alternative: Pricing & Open Source | intentic", description: "Superset is now Paradev, an MIT Mac app for parallel CLI agents. Pro is $20 a user. intentic runs the agent in a Docker sandbox you open in a browser.", datePublished: PUBLISHED },
    } satisfies ComparePage;

export default page;
