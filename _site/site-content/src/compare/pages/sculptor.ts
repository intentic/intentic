import type { ComparePage } from "../types";

/** /compare/sculptor/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "sculptor",
        name: "Sculptor",
        url: "https://imbue.com/product/sculptor",
        navLabel: "intentic vs Sculptor",
        menuBlurb: "Free Mac and Linux app for parallel Claude Code agents.",
        family: "orchestrators",
        heading: "Imbue Sculptor vs intentic: parallel Claude Code workspaces",
        shortAnswer: "Choose Sculptor for a free Mac or Linux app around Claude Code, and intentic when each agent runs in a Docker sandbox on your computer or a hosted machine.",
        sub: "Each workspace is a git worktree on the computer running the app. The Docker backend is experimental, and an older Imbue article that gives each agent its own container is out of date.",
        theirPitch: "Sculptor is Imbue's free desktop app for running coding agents in parallel on your Mac or Linux computer. Claude Code is the integrated agent, and you bring your own Claude plan.",
        verdict: [
            "Sculptor keeps the app and the repository on one Apple Silicon Mac or Linux computer. You review the diff and commit in that window.",
            "intentic runs each agent in a Docker sandbox, on your computer or a hosted machine, in its own git worktree. You review the change before it is merged. A hosted machine keeps working after you close the browser, and the platform operates it. A sandbox on a laptop stops when the laptop sleeps.",
        ],
        overlap: { title: "Free, MIT, and your own model account", body: "Both are MIT and free, and the model account is yours. Each task gets its own git worktree and a diff before you commit." },
        differences: [
            { title: "Desktop app or browser workspace", body: "Sculptor is a desktop app for Apple Silicon Macs and Linux, with no Windows or mobile app. intentic opens in a browser on Windows, macOS, and Linux, including on a phone. The sandbox runs on your computer or a hosted machine." },
            { title: "How agents are isolated", body: "A Sculptor workspace is a git worktree on your machine, and Claude Code approves its tools automatically. Docker, SSH, and VM backends are experimental, and the docs mark that interface unstable. intentic runs every agent in a Docker container, with a git worktree inside it." },
            { title: "Pull requests and CI", body: "Sculptor shows whether a pull request is open, merged, or closed, plus approvals and CI, in the window. The product page says a CI Babysitter sends an agent to fix a failing pipeline. intentic reviews the diff before the change merges into your checkout." },
        ],
        table: [
            { label: "Licence and price", intentic: "MIT and free to self-host. $0 with a cap on awake hours, or Standard at $20 a month, with the same software at every size", them: "MIT. The app is free. You bring a Claude or Claude Max plan" },
            { label: "Platforms", intentic: "Browser on Windows, macOS, and Linux", them: "Desktop app for Apple Silicon Macs and Linux" },
            { label: "Setup", intentic: "Docker sandbox on your computer or a hosted machine", them: "Desktop install. Docker is not required", theirs: true },
            { label: "Isolation", intentic: "Docker container and a git worktree per agent", them: "Git worktree on the host. Container backend experimental" },
            { label: "Remote access", intentic: "Browser on a machine that stays up", them: "Experimental SSH or VM backend. No mobile app" },
            { label: "Pull requests and CI", intentic: "Review the diff before it merges", them: "PR status, approvals, CI, and a CI Babysitter", theirs: true },
        ],
        pickThem: "Pick Sculptor if you want the native app on an Apple Silicon Mac or Linux, Claude Code in a git worktree, and pull request and CI status in that window, without a Docker install.",
        faq: [
            { question: "What is Imbue Sculptor?", answer: "Sculptor is Imbue's free desktop app for running coding agents in parallel. Each agent gets a git worktree, a branch, and a diff, and you commit and open a GitHub pull request from the window. The README calls it an experimental research preview. The product page says it is stable, used daily at Imbue, and not finished." },
            { question: "Is Sculptor a GUI for Claude Code?", answer: "Yes. Setup checks for the Claude CLI, and Claude Code is the integrated agent on your Claude or Claude Max plan. Pi is the other integrated agent, in experimental settings, and the app can run other terminal agents. intentic runs Claude Code, Codex, Gemini, and Grok on your own plan, each in a Docker sandbox." },
            { question: "Is Sculptor free and open source?", answer: "Yes. The licence is MIT, the app is free, and Imbue does not resell tokens. You bring a Claude plan, or another provider through Pi. Pull requests from outside contributors stay closed until a maintainer clears them. intentic is MIT and free to self-host." },
            { question: "Does Sculptor work on Windows?", answer: "No. Sculptor runs on Apple Silicon Macs and Linux. intentic opens in a browser on Windows." },
            { question: "Does Sculptor run agents in Docker containers?", answer: "No. Each workspace is a git worktree on your computer. An experimental setting can run the backend in Docker, over SSH, or in a VM, and the docs mark that interface unstable. An older Imbue article still describes a container per agent. intentic runs every agent in a Docker container." },
            { question: "Sculptor vs Conductor: which should I choose?", answer: "Choose Sculptor for a free MIT app on an Apple Silicon Mac or Linux. Choose Conductor for the proprietary Mac app, where paid cloud workspaces keep running after the app closes. Choose intentic for a Docker sandbox on your computer or a hosted machine, with review before merge." },
        ],
        sources: [
            { label: "Product and FAQ", url: "https://imbue.com/product/sculptor" },
            { label: "README", url: "https://github.com/imbue-ai/sculptor" },
            { label: "Licence", url: "https://raw.githubusercontent.com/imbue-ai/sculptor/main/LICENSE.md" },
            { label: "Workspaces", url: "https://raw.githubusercontent.com/imbue-ai/sculptor/main/docs/help/workspaces.md" },
            { label: "Pull requests", url: "https://raw.githubusercontent.com/imbue-ai/sculptor/main/docs/help/pull_requests.md" },
            { label: "Container backend", url: "https://raw.githubusercontent.com/imbue-ai/sculptor/main/docs/help/experimental/container_backend.md" },
            { label: "Claude Code and Pi", url: "https://raw.githubusercontent.com/imbue-ai/sculptor/main/docs/help/integrated_harnesses.md" },
            { label: "Getting started", url: "https://raw.githubusercontent.com/imbue-ai/sculptor/main/docs/help/getting_started.md" },
            { label: "Contributing", url: "https://raw.githubusercontent.com/imbue-ai/sculptor/main/CONTRIBUTING.md" },
            { label: "Older container article", url: "https://imbue.com/sculptor/" },
            { label: "Conductor", url: "https://www.conductor.build/" },
            { label: "Conductor terms", url: "https://www.conductor.build/terms" },
            { label: "Conductor Cloud FAQ", url: "https://www.conductor.build/docs/cloud/faq" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "Imbue Sculptor Alternative: Free & Open Source | intentic", description: "Sculptor is Imbue's free Mac and Linux app for parallel Claude Code agents in git worktrees. intentic runs each agent in a Docker sandbox on your computer or a hosted machine.", datePublished: "2026-10-06" },
    } satisfies ComparePage;

export default page;
