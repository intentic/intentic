import type { ComparePage } from "../types";

/** /compare/orca/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "orca",
        name: "Orca",
        url: "https://orca.dev/",
        navLabel: "intentic vs Orca",
        menuBlurb: "Free desktop IDE. Agents run on a machine you keep.",
        family: "orchestrators",
        heading: "Orca vs intentic: agent IDE or a sandboxed browser workspace",
        shortAnswer: "Choose Orca when the agents should run on a computer you operate, and intentic when each agent runs in a Docker sandbox on your computer or a hosted machine.",
        sub: "Orca is Stably AI's agent IDE at orca.dev. onorca.dev redirects there.",
        theirPitch: "Orca is a free, MIT-licensed desktop IDE for macOS, Windows, and Linux. It runs Claude Code, Codex, and any other CLI agent in parallel, each in a git worktree on a computer you operate.",
        verdict: [
            "The repository stays on a machine you run: this desktop, an SSH host, or a Remote Orca Server, which is in beta. The iOS and Android apps are in beta and control that machine from the phone. A Cloud VM is experimental, and the bill goes to your cloud account. Orca does not sell the machine.",
            "You review the diff before it merges. Closing the browser leaves the sandbox running. A sandbox on a laptop stops when the laptop sleeps. A hosted machine, which the platform operates, keeps working after that, within its awake hours. There are no feature tiers. The model is your Claude, Codex, Gemini, or Grok plan, and intentic does not meter tokens.",
        ],
        overlap: { title: "MIT, and the plan you already pay for", body: "Both run several agents at once, each in its own git worktree, on a model plan you already pay for." },
        differences: [
            { title: "Desktop app or browser workspace", body: "Orca is a desktop app for macOS, Windows, and Linux. The iOS and Android apps, both in beta, pair with a desktop or server you keep running. intentic opens in a browser, including on a phone, and its desktop app covers Windows and Linux. The sandbox needs Docker." },
            { title: "Permission defaults and isolation", body: "Orca pre-fills each agent's permission-bypass flag on a new launch, and Manual is a setting. Its docs say the worktree isolates the checkout, while the agent can still reach the files and network available to its process. intentic runs that process in a Docker container. A conversation on its own branch starts without a prompt on each tool. A conversation on the shared tree starts in plan mode." },
            { title: "When the laptop sleeps", body: "Agents in the local Orca app stop with that computer. A Remote Orca Server, in beta, or an SSH host, keeps them running while that machine stays awake. intentic keeps the sandbox running after you close the browser. A sandbox on a laptop stops when the laptop sleeps. A hosted machine keeps working after that, within its awake hours." },
        ],
        table: [
            { label: "Licence", intentic: "MIT, free to self-host. No feature tiers. Hosted machine $0 for 40 awake hours, or Standard at $20 a month", them: "MIT. The app is free. Enterprise is a contact for rollout, and the page lists no price" },
            { label: "Clients", intentic: "Browser, including a phone. Desktop app on Windows and Linux", them: "Desktop app for macOS, Windows, and Linux. iOS and Android apps in beta", theirs: true },
            { label: "Agents", intentic: "Claude, Codex, Gemini, and Grok on your plan. Gemini goes through Antigravity, against Google's terms for third-party clients", them: "Any terminal agent. More than 40 agents ship preconfigured", theirs: true },
            { label: "Permission default", intentic: "Plan mode on the shared tree. A conversation on its own branch runs without a prompt on each tool, inside the container", them: "Permission-bypass flags pre-filled. Manual is in settings" },
            { label: "Isolation", intentic: "Docker container and a git worktree per agent", them: "Git worktree on the host. Cloud VM is experimental, on your cloud account" },
            { label: "Review", intentic: "Review the diff before it merges", them: "Line comments sent back to the agent. Commit and open a pull request in the app" },
        ],
        pickThem: "Pick Orca for the native IDE on macOS, Windows, and Linux, any CLI agent in a git worktree on a computer you already run, and line comments sent back to that agent. The phone apps control that computer, the app is free, and you do not install Docker. Bots can take a job from chat, email, or a schedule and run it there.",
        faq: [
            { question: "What is Orca ADE?", answer: "Orca is Stably AI's free, MIT-licensed agent development environment, a desktop IDE for coding agents. It runs those agents side by side in git worktrees on a computer you operate, with terminals, a diff viewer, an embedded browser, and a CLI. The app is for macOS, Windows, and Linux, and Y Combinator backs the company." },
            { question: "Is Orca free and open source?", answer: "Yes. The app is MIT and free, and Orca does not sell managed VPS hosting. The Enterprise page is a contact for rollout and self-hosting, and it lists no price. Agents use your own subscriptions. intentic is MIT and free to self-host, with no feature tiers. Its hosted machine is $0 for 40 awake hours a month, or Standard at $20 a month." },
            { question: "Does Orca have a mobile app?", answer: "Yes, in beta. iOS is on the App Store, and Android is on Google Play, with an APK when Play is unavailable. The phone controls a running Orca desktop or server, so you can reply to agents, read scrollback, and commit. intentic opens the same workspace in a phone's browser." },
            { question: "Does Orca skip permission prompts by default?", answer: "Yes, for new launches. Orca pre-fills each supported CLI's permission-bypass flag, and its docs say a worktree isolates the checkout while the process can still reach that computer's files and network. Settings switches launches to Manual. In intentic, a conversation on its own branch also runs without a prompt on each tool, inside a Docker container, and the diff merges only after review. A conversation on the shared tree starts in plan mode." },
            { question: "Can Orca keep agents running when my laptop sleeps?", answer: "Yes, when the agents run on a computer that stays awake. A Remote Orca Server, in beta, or an SSH host, keeps the session while that machine stays up. A Cloud VM is experimental and billed to your cloud account. Orca does not sell the machine. intentic's sandbox keeps running after you close the browser. A sandbox on a laptop stops when the laptop sleeps, and a hosted machine keeps working after that, within its awake hours." },
            { question: "Orca vs Paseo or Conductor: what is the difference?", answer: "Orca is a desktop IDE for macOS, Windows, and Linux, with phone apps that control a computer you run. Paseo is a daemon with desktop, web, mobile, and CLI clients and an end-to-end encrypted relay. Conductor is a proprietary Mac app with managed cloud workspaces. intentic runs each agent in a Docker sandbox on your computer or a hosted machine, and you review the diff before it merges." },
        ],
        sources: [
            { label: "Homepage", url: "https://orca.dev/" },
            { label: "Supported agents and permissions", url: "https://orca.dev/docs/agents/supported" },
            { label: "Ways to run", url: "https://orca.dev/docs/ways-to-run" },
            { label: "Remote Orca Servers", url: "https://orca.dev/docs/remote-servers" },
            { label: "Mobile", url: "https://orca.dev/docs/mobile" },
            { label: "Diff comments", url: "https://orca.dev/docs/review/annotate-ai-diff" },
            { label: "Enterprise", url: "https://orca.dev/enterprise" },
            { label: "Source", url: "https://github.com/stablyai/orca" },
            { label: "Licence", url: "https://github.com/stablyai/orca/blob/main/LICENSE" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "Orca ADE Alternative: Sandboxed Agent Workspace | intentic", description: "Orca runs CLI agents in git worktrees on a computer you operate. intentic runs each agent in a Docker sandbox on your computer or a hosted machine, and you review the diff before it merges.", datePublished: "2026-10-19" },
    } satisfies ComparePage;

export default page;
