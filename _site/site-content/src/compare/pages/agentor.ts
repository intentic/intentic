import type { ComparePage } from "../types";

/** /compare/agentor/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "agentor",
        name: "Agentor",
        url: "https://github.com/lonetis/agentor",
        navLabel: "intentic vs Agentor",
        menuBlurb: "Docker workers with a desktop and VS Code each.",
        family: "orchestrators",
        heading: "Self-hosted Claude Code web alternatives: Agentor vs intentic",
        shortAnswer: "Choose Agentor for a desktop and VS Code in each worker on a Docker host you run, and intentic when you review each git worktree before merge, on your computer or a hosted machine.",
        sub: "Antigravity replaced the Gemini CLI in the worker image. The dashboard can be installed on a phone once it is served over HTTPS.",
        theirPitch: "Agentor is a self-hosted dashboard that runs Claude Code, Codex and Google Antigravity in Docker containers. Each worker has a terminal, VS Code, a virtual desktop, and port and domain mapping.",
        verdict: [
            "You take Agentor's shipped defaults with that desktop. The network is open, Docker-in-Docker is on, and the worker is a privileged container. Images rebuild daily, and GitHub has no release.",
            "intentic is MIT and free to self-host, with no feature tiers. A hosted machine is $0 for 40 awake hours a month, or Standard at $20 a month, and the platform operates it. Model use stays on your Claude, Codex, Gemini or Grok account. A sandbox on a laptop stops when the laptop sleeps.",
        ],
        overlap: { title: "Browser access to agents in Docker", body: "Both run agents in Docker on your Claude and Codex accounts, and both let several people sign in. The work continues after you close the browser while the machine stays up." },
        differences: [
            { title: "A container per worker or a worktree per conversation", body: "Agentor gives each worker its own container, with cloned repos, a terminal, VS Code and a virtual desktop. intentic runs one Docker sandbox and gives each conversation a git worktree inside it." },
            { title: "Defaults that decide safety", body: "The agent user has passwordless sudo, and the default environment lets the worker act as its owner on the platform. Claude's default mode skips permission prompts. A sandbox conversation in intentic starts with permissions bypassed on its own worktree. You review the diff before it merges." },
            { title: "Remote access without a domain", body: "The dashboard binds to localhost. Reaching it from another network takes your domain on Traefik, or a proxy you run. Rex can use SSH or your Tailscale tailnet. intentic opens the sandbox in a browser through a tunnel, including on a phone, without a domain of yours." },
        ],
        table: [
            { label: "Licence and price", intentic: "MIT and free to self-host. Hosted machine $0 for 40 awake hours a month, or $20 a month", them: "MIT and free. No hosted machine" },
            { label: "Per-agent environment", intentic: "One sandbox, a git worktree per conversation", them: "A container per worker, with VS Code, a terminal and a desktop", theirs: true },
            { label: "Agents", intentic: "Claude, Codex, Gemini and Grok on your account. Gemini in OpenCode is against Antigravity's terms", them: "Claude Code, Codex and the Antigravity CLI" },
            { label: "Review", intentic: "You review the diff before it merges", them: "VS Code and the terminal" },
            { label: "Remote access", intentic: "A browser tunnel, including on a phone, with no domain of yours", them: "Localhost, your domain on Traefik, or Rex over SSH or Tailscale" },
            { label: "Ops tooling", intentic: "Sandbox API", them: "OpenAPI, MCP, logs, live usage and worker export", theirs: true },
        ],
        pickThem: "Pick Agentor if you already run a Docker host and want each agent in its own container, with a virtual desktop, browser VS Code, port mapping and Google's Antigravity CLI.",
        faq: [
            { question: "What is a self-hosted alternative to Claude Code on the web?", answer: "Run Claude Code on hardware you control and open it in a browser. Agentor does that with a Docker worker and a web dashboard on a host you keep awake. intentic runs Claude Code in a Docker sandbox, on your computer or a hosted machine, and you review the diff before it merges. Both use your Claude account." },
            { question: "Is Agentor free and open source?", answer: "Yes. The licence is MIT, there is no paid tier, and there is no hosted service. GitHub has no release, and container images rebuild daily as dated tags. intentic is also MIT and free to self-host. You bring your own model account either way." },
            { question: "How does Agentor isolate agents?", answer: "Each worker is a Docker container, not a microVM. The default makes that container privileged, with passwordless sudo, and leaves the network open unless you choose a firewall mode. intentic's sandbox is a Docker container too." },
            { question: "Can I reach Agentor from my phone or another network?", answer: "Yes. Install the dashboard on a phone once it is on HTTPS, which takes your domain on Traefik or a proxy you run. Rex on your tailnet needs no inbound port. intentic opens in a phone browser through its tunnel." },
            { question: "Agentor vs Docker Sandboxes: which isolates better?", answer: "Docker Sandboxes isolates more strongly. Each agent runs in a microVM, and outbound TCP is blocked unless a rule allows it. A default run still mounts your current directory into that VM. Agentor uses a normal container and leaves the network open unless you set a firewall. intentic uses a Docker container and reviews the diff before merge." },
            { question: "Does Agentor support Codex and Gemini?", answer: "Yes for Codex, and Antigravity replaced the Gemini CLI. Every worker includes that CLI, signed in with your Google account or a Gemini API key. intentic runs Claude, Codex, Gemini and Grok on your account. Its Gemini path is OpenCode with an Antigravity sign-in, which Google's terms do not allow outside the Antigravity runtime." },
        ],
        sources: [
            { label: "README", url: "https://github.com/lonetis/agentor" },
            { label: "Licence", url: "https://github.com/lonetis/agentor/blob/main/LICENSE" },
            { label: "Releases", url: "https://github.com/lonetis/agentor/releases" },
            { label: "Worker image", url: "https://github.com/lonetis/agentor/blob/main/docs/worker.md" },
            { label: "Environments and firewall", url: "https://github.com/lonetis/agentor/blob/main/docs/environments.md" },
            { label: "Networking", url: "https://github.com/lonetis/agentor/blob/main/docs/networking.md" },
            { label: "Docker Sandboxes isolation", url: "https://docs.docker.com/ai/sandboxes/security/isolation/" },
            { label: "Docker Sandboxes defaults", url: "https://docs.docker.com/sandboxes/security/defaults/" },
            { label: "Antigravity terms", url: "https://antigravity.google/terms/" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "Agentor vs intentic: Self-Hosted Claude Code Web Options", description: "Agentor runs Claude Code, Codex and Antigravity in Docker workers with a desktop and VS Code on a host you operate. intentic reviews each git worktree before merge, on your computer or a hosted machine.", datePublished: "2026-10-06" },
    } satisfies ComparePage;

export default page;
