import type { ComparePage } from "../types";

/** /compare/vibe-kanban/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "vibe-kanban",
        name: "Vibe Kanban",
        url: "https://www.vibekanban.com/",
        navLabel: "intentic vs Vibe Kanban",
        menuBlurb: "Local agent workspaces. The board needs a server you host.",
        family: "orchestrators",
        heading: "Vibe Kanban alternatives after the bloop shutdown",
        shortAnswer: "Keep Vibe Kanban to run agents on your machine with its review tools, and choose intentic when the agent should run in a Docker sandbox on your computer or on a hosted machine that stays up.",
        sub: "bloop closed in April 2026. Releases continued through 0.1.48.",
        theirPitch: "Vibe Kanban runs coding agents in local git worktrees, with inline comments on the diff and a preview browser. The kanban board and remote access need a server you host, because bloop's hosted cloud has shut down.",
        verdict: [
            "The company closed and the app kept shipping. Local workspaces start an agent on your computer, with diffs and a preview, and no account. The board, organisations and device pairing stay off until you host the server. The current release is 0.1.48.",
            "Each intentic agent runs in a Docker container, on your computer or on a hosted machine the platform operates. A sandbox on a laptop stops when the laptop sleeps. You review the change before it is merged. The software is MIT, with no feature tiers. Model use stays on your Claude, Codex, Gemini or Grok plan.",
        ],
        overlap: { title: "Git worktrees in the browser", body: "Both open in a browser, put each task on its own git worktree, and show a diff before you merge. The worktree is a second checkout of the repo." },
        differences: [
            { title: "What the shutdown changes", body: "On 10 April 2026 bloop closed, refunded invoices from the previous 30 days and ended subscriptions. The post said hosted issues, comments, projects and organisations would go after 30 days, and that local workspaces would keep working. Release 0.1.47, on 29 November 2026, dropped that cloud. The board returns when you point the app at a server you host. 0.1.48 shipped on 5 December 2026." },
            { title: "Remote access and where agents run", body: "The agent runs on the machine where you start Vibe Kanban. Pairing a phone or another browser goes through a relay you host, and that machine has to stay on. Docker Compose deploys the server and the relay. intentic runs that process in a Docker container, on your computer or a hosted machine." },
            { title: "Board planning or review controls", body: "With no server, Vibe Kanban is a workspace. You pick repositories, prompt an agent, comment on the diff, preview the app, then merge locally or open a pull request. The kanban board is the server you host. In intentic you review the change before it is merged." },
        ],
        table: [
            { label: "Project status", intentic: "Actively developed, MIT", them: "bloop closed. Apache-2.0, latest release 0.1.48" },
            { label: "Planning", intentic: "One conversation per task", them: "Kanban issues on a server you host", theirs: true },
            { label: "Supported agents", intentic: "Claude Code, Codex and Grok on your accounts. Gemini only through Antigravity, against Google's terms", them: "Claude Code, Codex, Gemini CLI, Copilot, Amp, Cursor, OpenCode, Droid, Claude Code Router, Qwen, plus the ACP registry", theirs: true },
            { label: "Isolation", intentic: "Docker container and a git worktree per agent", them: "Git worktree on the host. Docker deploys their server" },
            { label: "Review", intentic: "You review the diff before it merges", them: "Inline comments, a preview browser with devtools, then a local merge or a pull request", theirs: true },
            { label: "Pricing", intentic: "Free to self-host. Standard hosting is $20 a month. A $0 size caps how long it stays awake.", them: "Free to run. The pricing page still lists Pro at $30 a user. Subscriptions were ended." },
        ],
        pickThem: "Pick Vibe Kanban when you want inline comments on the diff and a preview browser with devtools, and the agent can run on your machine. Host their server if you still want the kanban board or a paired phone.",
        faq: [
            { question: "Is Vibe Kanban shutting down?", answer: "bloop shut down on 10 April 2026, and the project kept shipping. Subscriptions ended, the hosted cloud is gone, and local workspaces kept working. Release 0.1.48 shipped on 5 December 2026." },
            { question: "What is the best Vibe Kanban alternative?", answer: "For an agent in a Docker sandbox, on your computer or a hosted machine, compare intentic. For a Mac app that runs parallel Claude Code, Codex and Cursor agents, compare Conductor. Stay with Vibe Kanban if the local preview and inline comments are the part you use." },
            { question: "Is Vibe Kanban free and open source?", answer: "Yes. The repository is Apache-2.0, and npx vibe-kanban runs on your machine with no account. The pricing page still lists a free plan, Pro at $30 a user a month, and Enterprise. The shutdown post says those subscriptions were ended and refunded, and current releases do not connect to the hosted service. Agent subscriptions stay yours. intentic is MIT and free to self-host." },
            { question: "Can Vibe Kanban run remotely or in Docker?", answer: "Remote access pairs another device to the computer running the app, through a relay you host, and that computer has to stay on. Docker Compose deploys that server and relay. The agent stays on the host, in a git worktree. A tunnel can expose the local page if you allow the hostname. intentic runs the agent in a Docker container." },
            { question: "Vibe Kanban vs Conductor: what is different?", answer: "Vibe Kanban is an Apache-2.0 web app that runs the agent on your computer, and the company behind it has closed. Conductor is a Mac app for parallel Claude Code, Codex and Cursor agents, and its site lists release 0.107.1." },
            { question: "Which agents does Vibe Kanban support?", answer: "The docs list Claude Code, Codex, Gemini CLI, GitHub Copilot, Amp, Cursor Agent CLI, OpenCode, Droid, Claude Code Router and Qwen Code. Release 0.1.46 also installs agents from the ACP registry. intentic runs Claude Code, Codex and Grok on your accounts. Its Gemini path is an Antigravity sign-in, which Google's terms forbid for a third-party client, and Google has suspended accounts for it." },
        ],
        sources: [
            { label: "Product", url: "https://www.vibekanban.com/" },
            { label: "Shutdown announcement", url: "https://www.vibekanban.com/blog/shutdown" },
            { label: "Repository", url: "https://github.com/BloopAI/vibe-kanban" },
            { label: "Licence", url: "https://github.com/BloopAI/vibe-kanban/blob/main/LICENSE" },
            { label: "Releases", url: "https://github.com/BloopAI/vibe-kanban/releases" },
            { label: "Supported agents", url: "https://www.vibekanban.com/docs/supported-coding-agents" },
            { label: "Workspaces", url: "https://www.vibekanban.com/docs/getting-started" },
            { label: "Remote access", url: "https://www.vibekanban.com/docs/remote-access" },
            { label: "Self-hosting", url: "https://www.vibekanban.com/docs/self-hosting/overview" },
            { label: "Docker Compose server", url: "https://www.vibekanban.com/docs/self-hosting/deploy-docker" },
            { label: "Pricing", url: "https://www.vibekanban.com/pricing" },
            { label: "Conductor", url: "https://www.conductor.build/" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "Vibe Kanban Alternative After the Shutdown | intentic", description: "bloop closed in April 2026. Vibe Kanban 0.1.48 still runs agents on your machine. The board needs a server you host. intentic runs each agent in a Docker sandbox.", datePublished: "2026-10-06" },
    } satisfies ComparePage;

export default page;
