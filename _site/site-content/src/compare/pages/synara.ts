import type { ComparePage } from "../types";
import { PUBLISHED } from "../hub";

/** /compare/synara/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "synara",
        name: "Synara",
        url: "https://www.trysynara.com/",
        navLabel: "intentic vs Synara",
        menuBlurb: "Desktop app for coding agents already installed on your machine.",
        family: "orchestrators",
        heading: "Synara vs intentic: open-source agent workspaces",
        shortAnswer: "Choose Synara when the agents should run on the desktop where they are already installed, and intentic when each agent should run in a Docker sandbox and wait for review before its changes merge.",
        sub: "Synara is the desktop workspace at trysynara.com. This page compares where the agents run, what stays free, and how remote access and schedules work.",
        theirPitch: "Synara is a free, MIT-licensed desktop app that runs coding agent CLIs already installed on your computer. Each task keeps its terminal, diff, browser and optional git worktree there, and a paid Alto plan adds remote control of that same computer.",
        verdict: [
            "Synara's agents run on the computer where those CLIs are signed in. A handoff continues the same task on another installed agent. Swarms, still marked beta, split a git project into separate worktrees after you approve the plan, and share the folder when the project has no git.",
            "intentic puts each agent in a Docker sandbox on your computer or on a hosted machine, in its own git worktree. The turn keeps running after you close the browser, and you review the diff before it merges. Model use stays on your Claude, Codex, Gemini or Grok plan. A sandbox on a laptop stops when the laptop sleeps.",
        ],
        overlap: { title: "Your accounts, your repos, and scheduled runs", body: "Both run coding agents on accounts you already pay for, and both can schedule another turn. Synara schedules it on the computer where the app is open. intentic schedules it on a sandbox you leave running. The provider still receives the prompt and the files that turn needs." },
        differences: [
            { title: "Task handoffs and workspace management", body: "Synara can hand a task to another installed agent and keep the same terminal, files and diff. intentic's workspace is the sandbox around the agent: its container, the connected accounts, who can open it, and a review before the change lands in the owner's checkout." },
            { title: "Desktop or self-hosted browser access", body: "Synara ships native apps for macOS, Windows and Linux, including a Linux ARM64 AppImage, and a headless server you bind yourself. Alto adds remote control from another computer or the iPhone and iPad beta, and the computer running the agents has to stay on. intentic's desktop app covers Windows and Linux, and the same workspace opens in a browser." },
            { title: "Scheduled work is not unique to intentic", body: "Synara automations repeat on a schedule or as a heartbeat that stops when a condition you wrote is met. You can pause them, and they run only while that host is up. intentic starts turns from schedules and events on a sandbox you leave running." },
        ],
        table: [
            { label: "Price and licence", intentic: "MIT, no feature tiers, no token meter. A hosted machine is the only paid option.", them: "MIT. The local app is free and needs no account. Alto is a paid plan." },
            { label: "Desktop platforms", intentic: "Desktop app on Windows and Linux. Browser on macOS. The sandbox needs Docker.", them: "Native apps for macOS, Windows and Linux, including Linux ARM64.", theirs: true },
            { label: "Agent portability", intentic: "Claude Code, Codex, Grok Build and other agents inside the sandbox.", them: "Ten installed agents, including Antigravity and Cursor, with handoffs in one task.", theirs: true },
            { label: "Remote access", intentic: "Browser or desktop app, to a sandbox on your computer or a hosted machine.", them: "Alto remote control of the computer running Synara, or a headless server you host." },
            { label: "Automation", intentic: "Schedules and events on a sandbox you leave running.", them: "Recurring and heartbeat runs, with pause and failure policies, while the host is up." },
            { label: "Review boundary", intentic: "Review the diff before it merges into the owner's checkout.", them: "Diffs, terminal, browser and pull requests in the task, on your machine." },
        ],
        pickThem: "Pick Synara if your coding CLIs are already signed in on a Mac, Windows or Linux machine and you want to hand one task between them on that desktop. The local app needs no Synara account. Remote control of that computer, including the iPhone and iPad beta, is the Alto plan, and the computer has to stay awake.",
        faq: [
            { question: "Is Synara free and open source?", answer: "Yes. The desktop app is MIT-licensed, free, and local use needs no Synara account. Alto is a paid plan for remote control of that computer, the Mac Notch island and design canvases. You still pay your agent providers. intentic is MIT as well, with no feature tiers, and the only thing it sells is a hosted machine." },
            { question: "Does Synara run on Windows and Linux?", answer: "Yes. Stable 2.7.1 ships a Windows x64 installer, Linux x86_64 and ARM64 AppImages, and Mac builds for Apple silicon and Intel on macOS 13 or later. The Windows installer for that release is unsigned. The same GitHub release includes a headless server package." },
            { question: "Can Synara be used remotely?", answer: "Yes. Alto includes Remote Connections, so another computer, or the iPhone and iPad beta, can control the machine running Synara while that machine stays online. The headless server is separate: you bind it yourself and set an authentication token. Neither one is a cloud sandbox Synara operates." },
            { question: "Does Synara support scheduled automations?", answer: "Yes. You can schedule a run or use a heartbeat that stops when a condition you wrote is met, and you can pause it or set how many failures disable it. The automation uses the same provider and task as a normal chat, and it runs only while that Synara host is up. intentic also starts turns from schedules and events on a sandbox you leave running." },
            { question: "Synara vs T3 Code: what should I compare?", answer: "Compare the clients and where the agents run. Synara is a desktop app with handoffs and scheduled automations, and its phone app is an Alto beta for iPhone and iPad. T3 Code publishes its source and ships desktop, browser, iOS and Android clients. intentic runs each agent in a Docker sandbox and reviews the diff before it merges." },
            { question: "Synara vs Superset: which has a free open-source licence?", answer: "Both do. Synara's local app is free and the source is MIT. Superset is now Paradev, which has been MIT since 4 November 2026. intentic is MIT too, and it has no feature tiers." },
        ],
        sources: [
            { label: "Product", url: "https://www.trysynara.com/" },
            { label: "Pricing", url: "https://www.trysynara.com/pricing" },
            { label: "Installation", url: "https://www.trysynara.com/docs/getting-started/installation" },
            { label: "Remote Connections", url: "https://www.trysynara.com/docs/features/remote-connections" },
            { label: "Headless server", url: "https://www.trysynara.com/docs/workflows/headless-server" },
            { label: "Automations", url: "https://www.trysynara.com/docs/workflows/automations" },
            { label: "MIT licence", url: "https://github.com/Emanuele-web04/synara/blob/main/LICENSE" },
            { label: "Paradev licence", url: "https://paradev.com/blog/paradev-is-now-mit" },
            { label: "T3 Code", url: "https://t3.codes/" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "Synara vs intentic: Free Open-Source Agent Workspaces", description: "Synara runs coding agents on the desktop where they are installed. intentic runs each one in a Docker sandbox and reviews the diff before it merges.", datePublished: PUBLISHED },
    } satisfies ComparePage;

export default page;
