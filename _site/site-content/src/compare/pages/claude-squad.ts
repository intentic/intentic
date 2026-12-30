import type { ComparePage } from "../types";

/** /compare/claude-squad/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "claude-squad",
        name: "Claude Squad",
        url: "https://smtg-ai.github.io/claude-squad/",
        navLabel: "intentic vs Claude Squad",
        menuBlurb: "Free terminal app for CLI agents in tmux.",
        family: "orchestrators",
        heading: "Claude Squad vs intentic: terminal app or browser workspace",
        shortAnswer: "Choose Claude Squad to run several CLI agents in tmux on one computer, and intentic when each agent should run in a Docker sandbox, on your computer or a hosted machine, with review before merge.",
        sub: "The Claude Squad process runs as your user.",
        theirPitch: "Claude Squad is a terminal app that runs Claude Code, Codex, Gemini, Aider, and any other program you pass, each in a tmux session and its own git worktree. You review a diff, then commit and push the branch to GitHub.",
        verdict: [
            "Detach leaves those tmux sessions running on the computer where you started them, and that computer has to stay awake. An intentic sandbox on a laptop stops when the laptop sleeps. A hosted machine keeps running after you close the browser.",
            "Claude Squad is AGPL-3.0. intentic is MIT and free to self-host, with no feature tiers. Standard hosting is $20 a month, the $0 size allows 40 awake hours a month, and model use stays on your Claude, Codex, Gemini, or Grok plan.",
        ],
        overlap: { title: "Parallel agents on separate branches", body: "Both run coding CLIs you already pay for, with one git worktree per task. A worktree separates branches. It does not stop the agent from touching the rest of the machine." },
        differences: [
            { title: "A TUI on one machine or a browser workspace", body: "Claude Squad is one terminal. You attach to a tmux session, detach, and move between tasks with the keyboard. intentic shows the runs on a board in the browser, including from a phone, while the host stays up." },
            { title: "Windows support and requirements", body: "v1.0.20 includes Windows amd64 and arm64 zips. The install script still exits on Windows and tells you to install tmux through WSL, and to install the GitHub CLI yourself. intentic opens in a browser, and the sandbox needs a Docker host." },
            { title: "Review, permissions and recurring work", body: "Press s to commit and push to GitHub, or c to commit and pause. The --autoyes flag is experimental and only accepts prompts for Claude Code and Aider. The README describes no schedule. intentic runs agents on a schedule too, and you review the change before it is merged." },
        ],
        table: [
            { label: "Licence", intentic: "MIT, free to self-host", them: "AGPL-3.0, free" },
            { label: "Interface", intentic: "Browser, on your computer or a hosted machine", them: "Keyboard TUI. No Docker daemon to run", theirs: true },
            { label: "Agents", intentic: "Your Claude, Codex, Gemini, or Grok plan", them: "Any program you pass, or a saved profile", theirs: true },
            { label: "Isolation", intentic: "Docker sandbox and a git worktree per agent", them: "tmux session and a git worktree. Runs as your user" },
            { label: "Windows", intentic: "Browser on Windows. Sandbox on a Docker host", them: "Windows zips in v1.0.20. tmux through WSL" },
            { label: "Remote access", intentic: "The browser, including a phone, while the host stays up", them: "Not documented. SSH to that computer yourself" },
        ],
        pickThem: "Pick Claude Squad when you want several CLI agents in one terminal on the machine in front of you. Install the binary, tmux, and the GitHub CLI, then pass any program with -p.",
        faq: [
            { question: "What is a good Claude Squad alternative?", answer: "intentic, if the agent should run in a Docker sandbox you open in a browser and review before merge. Stay with Claude Squad when you want the terminal on one computer and no Docker daemon." },
            { question: "Claude Squad vs Conductor: what is the difference?", answer: "Claude Squad is a free AGPL terminal app with macOS, Linux, and Windows builds, and Windows still needs tmux. Conductor is a proprietary Mac app at Meta with paid Vercel sandboxes. intentic is MIT and opens in a browser." },
            { question: "Does Claude Squad work on Windows?", answer: "Yes, if you supply tmux. v1.0.20 includes Windows amd64 and arm64 zips, and the install script exits until tmux is available, pointing you at WSL. It also expects the GitHub CLI. intentic opens in a browser on Windows, and the sandbox needs a Docker host." },
            { question: "Is Claude Squad free and open source?", answer: "Yes. It is free under AGPL-3.0. A modified version that people use over a network has to offer them the source. intentic is MIT and free to self-host." },
            { question: "Can I use Claude Squad remotely or from my phone?", answer: "No phone or web client is documented. Claude Squad runs in tmux on one computer, and you can SSH there yourself. intentic opens the sandbox in a browser, including on a phone, while the host stays up." },
            { question: "Which agents does Claude Squad support?", answer: "Claude Code is the default. The README also names Codex, Gemini, and Aider, and -p runs any other program. You can save those commands as profiles." },
        ],
        sources: [
            { label: "README and usage", url: "https://github.com/smtg-ai/claude-squad" },
            { label: "Product site", url: "https://smtg-ai.github.io/claude-squad/" },
            { label: "Licence", url: "https://github.com/smtg-ai/claude-squad/blob/main/LICENSE.md" },
            { label: "Install script", url: "https://raw.githubusercontent.com/smtg-ai/claude-squad/main/install.sh" },
            { label: "v1.0.20", url: "https://github.com/smtg-ai/claude-squad/releases/tag/v1.0.20" },
            { label: "v1.0.20 assets", url: "https://api.github.com/repos/smtg-ai/claude-squad/releases/latest" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "Claude Squad Alternative: Browser, Windows & Remote | intentic", description: "Claude Squad runs CLI agents in tmux on your computer. intentic runs each in a Docker sandbox on your computer or a hosted machine, and you review before merge.", datePublished: "2026-10-06" },
    } satisfies ComparePage;

export default page;
