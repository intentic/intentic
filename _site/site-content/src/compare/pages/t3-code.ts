import type { ComparePage } from "../types";
import { PUBLISHED } from "../hub";

/** /compare/t3-code/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "t3-code",
        name: "T3 Code",
        url: "https://t3.codes/",
        navLabel: "intentic vs T3 Code",
        menuBlurb: "Native phone and desktop apps for agents on your computers.",
        family: "orchestrators",
        heading: "T3 Code vs intentic: free coding workspaces compared",
        shortAnswer: "Choose T3 Code to drive agents from a native app while your computer stays on, and intentic when a sandbox should keep working after that computer sleeps.",
        sub: "Both are free, each source is MIT, and model use stays on your agent account.",
        theirPitch: "T3 Code is a free interface for coding agents already installed on your computer. Desktop, browser, iOS and Android clients show the same threads, and the host has to stay awake.",
        verdict: [
            "T3 Code is the client. The agents run on a computer you operate. Closing the phone leaves them running. Sleeping that computer stops them.",
            "intentic runs each agent in a Docker sandbox, on your computer or a hosted machine, in its own git worktree. The run continues after you close the browser. You review the change before it is merged. A sandbox on a laptop still stops when the laptop sleeps.",
        ],
        overlap: { title: "A worktree and a diff", body: "Both put a task in its own git worktree and show the diff." },
        differences: [
            { title: "Desktop and mobile, or a shared browser", body: "T3 Code has desktop apps for macOS, Windows and Linux, plus iOS and Android apps that approve a step, read a diff and open a terminal. intentic opens in a browser on any device, including a phone, and has a desktop app for Windows and Linux." },
            { title: "Remote hosts are supported by both", body: "T3 Code runs the agents on a desktop, server or VPS you keep awake, reached by T3 Connect, a LAN or Tailscale pairing, or SSH to Linux or an Apple Silicon Mac. intentic can use a computer you run, or a hosted sandbox that stays up when your laptop sleeps." },
            { title: "What happens around the coding session", body: "T3 Code shows the turn's diff, then commits, pushes and opens a pull request from the thread. intentic runs the agent in the sandbox and reviews the change before merging it into the owner's checkout." },
        ],
        table: [
            { label: "Software price", intentic: "Free on your own computer. A hosted machine is optional", them: "Free apps. T3 Connect includes 3 hosts" },
            { label: "Licence", intentic: "MIT", them: "MIT for the source" },
            { label: "Clients", intentic: "Browser on any device, plus a Windows and Linux desktop app", them: "macOS, Windows, Linux, web, iOS and Android", theirs: true },
            { label: "Remote machines", intentic: "Your computer, or a hosted sandbox", them: "T3 Connect, LAN, Tailscale or SSH" },
            { label: "Multiple machines", intentic: "You choose the sandbox", them: "Load balancing: prefer, normal, less often or manual", theirs: true },
            { label: "Code review", intentic: "Review, then merge into the owner's checkout", them: "Turn diffs, commits, push and pull requests" },
        ],
        pickThem: "Pick T3 Code if you want the iOS or Android app, or a Mac desktop app, on a computer you leave running. You approve the next command and open the pull request from that app.",
        faq: [
            { question: "Is T3 Code free and open source?", answer: "Yes. The apps are free, and the MIT grant covers the source, not the name or logos. You still pay your agent provider. T3 Connect includes three hosts per account, and phones and browsers are not in that count. Linking T3 Chat Pro raises the cap to 10, and Premier to 100. intentic is MIT with no feature tiers, and sells only a hosted machine." },
            { question: "Does T3 Code work on Windows and Linux?", answer: "Yes. The desktop app and the t3 command run on macOS, Windows and Linux. SSH from the desktop reaches Linux and Apple Silicon Macs. On Windows the agents can also run inside WSL." },
            { question: "Can I access T3 Code remotely or from my phone?", answer: "Yes. The iOS and Android apps, a browser at app.t3.codes, and another desktop can drive the host over T3 Connect, a LAN, Tailscale or SSH. The phone is a remote control. The computer running the agents has to stay awake." },
            { question: "T3 Code vs Codex or OpenCode: are they alternatives?", answer: "No. Codex and OpenCode are coding agents, and T3 Code is an interface that drives them. It needs at least one agent installed. intentic runs Codex and OpenCode in a sandbox and reviews the change before it is merged." },
            { question: "T3 Code vs Conductor: what is the main difference?", answer: "T3 Code runs on Windows and Linux as well as a Mac, and its iOS and Android apps are free with the software. Conductor is a Mac app for parallel agents, each in its own workspace. It joined Meta in November 2026 and then said it is not shutting down. intentic runs the agent in a Docker sandbox on your computer or a hosted machine." },
            { question: "T3 Code vs Superset: which is open source?", answer: "Both. Superset was renamed to Paradev, and that source is MIT, as T3 Code's is. intentic is MIT too." },
        ],
        sources: [
            { label: "Product", url: "https://t3.codes/" },
            { label: "Licence", url: "https://github.com/pingdotgg/t3code/blob/main/LICENSE" },
            { label: "Pricing, platforms and phone", url: "https://t3.codes/docs/faq" },
            { label: "Remote access", url: "https://t3.codes/docs/remote-access" },
            { label: "Source control", url: "https://t3.codes/docs/source-control" },
            { label: "Conductor", url: "https://www.conductor.build/docs" },
            { label: "Conductor joined Meta", url: "https://www.conductor.build/changelog/0.93.0-conductor-is-joining-meta" },
            { label: "Paradev, formerly Superset", url: "https://github.com/superset-sh/superset" },
        ],
        verifiedOn: "2026-12-28",
        meta: { title: "T3 Code vs intentic: Free Coding Workspaces Compared", description: "T3 Code drives agents from native desktop and phone apps while your computer stays on. intentic runs them in a sandbox that can stay up after that computer sleeps.", datePublished: PUBLISHED },
    } satisfies ComparePage;

export default page;
