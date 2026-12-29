import type { ComparePage } from "../types";

/** /compare/docker-sandboxes/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "docker-sandboxes",
        name: "Docker Sandboxes",
        url: "https://www.docker.com/products/docker-sandboxes/",
        navLabel: "intentic vs Docker Sandboxes",
        menuBlurb: "MicroVMs for coding agents, on your machine or Docker's cloud.",
        family: "sandboxes",
        heading: "Docker Sandboxes vs intentic: isolation or a full workspace?",
        shortAnswer: "Choose Docker Sandboxes for a microVM with its own kernel, and intentic when the diff should wait for review before it merges.",
        sub: "sbx installs without Docker Desktop. Local sandboxes run on Apple silicon, Windows 11, or Ubuntu 24.04 with KVM.",
        theirPitch: "Docker Sandboxes runs coding agents such as Claude Code, Codex, Copilot, and Gemini in a microVM on your computer or on Docker's cloud. You use the sbx CLI or a web console, with your own model key or Docker inference priced per token.",
        verdict: [
            "A proxy-managed API key stays on the Docker host. intentic's sandbox is a Docker container, not a microVM. It runs on your computer or on a hosted machine the platform operates.",
            "A direct mount writes into your checkout as the agent goes. Clone mode keeps a private copy you fetch back. intentic puts each agent on its own git worktree. The software is MIT, with no feature tiers.",
        ],
        overlap: { title: "Both take the agent off the host shell", body: "Claude Code, Codex, and other agents get a separate environment. Local use is free on both sides." },
        differences: [
            { title: "MicroVM or container", body: "Each Docker sandbox is a microVM with its own kernel and its own Docker engine. Outbound TCP is blocked unless a rule allows the destination. intentic's sandbox is a container on the host kernel." },
            { title: "Terminal dashboard or browser workspace", body: "sbx is a terminal CLI, and the web console runs a cloud agent in the browser. Review is a git diff, or a fetch from clone mode. intentic shows each agent in the browser, on its own git worktree, and keeps it running after you close the tab." },
            { title: "Local, cloud and pricing", body: "The sbx CLI and local sandboxes are free, including commercial work. sbx flex has no monthly fee and meters cloud compute at $0.07 per vCPU-hour. On the CLI, a flex sandbox lasts one hour unless you set another lifetime. sbx+ is $20 a month for a limited time and includes one cloud sandbox. On the CLI, that included sandbox has no deadline by default. A Docker cloud sandbox keeps working while your computer is offline. A sandbox on a laptop stops when the laptop sleeps. intentic is MIT and free to self-host. A hosted machine keeps working while your computer is offline. It is $0 for 40 awake hours a month, or $20 a month for Standard. Model use stays on your Claude, Codex, Gemini, or Grok account, and intentic does not meter tokens." },
        ],
        table: [
            { label: "Isolation", intentic: "Docker container on the host kernel, one git worktree per agent", them: "MicroVM per sandbox, with its own kernel and Docker engine", theirs: true },
            { label: "Network and secrets", intentic: "You connect services, and the agent uses those keys in the sandbox", them: "Outbound TCP blocked unless a rule allows it. Proxy-managed API keys stay on the host", theirs: true },
            { label: "Interface", intentic: "Browser workspace with the diff and a terminal", them: "sbx CLI, plus a web console for cloud sandboxes" },
            { label: "Review", intentic: "You review the diff before merge", them: "git diff on a direct mount, or fetch a branch from clone mode" },
            { label: "Licence and price", intentic: "MIT and free to self-host. Hosted machine $0 for 40 awake hours, or Standard at $20 a month", them: "Proprietary. Free local CLI. Cloud at $0.07 per vCPU-hour, or sbx+ at $20 a month" },
            { label: "Platforms", intentic: "A browser, with the sandbox on a Docker host", them: "Apple silicon macOS 14 or later, Windows 11, Ubuntu 24.04 or later with KVM" },
        ],
        pickThem: "Pick Docker Sandboxes when the agent needs its own kernel, outbound TCP blocked unless you allow it, and proxy-managed API keys kept on the host. Use the cloud microVM when the run should continue after the laptop sleeps and a git diff is enough review.",
        faq: [
            { question: "What are Docker Sandboxes?", answer: "Docker Sandboxes runs coding agents in microVMs, on your machine or in Docker's cloud. You manage them with the standalone sbx CLI, which does not need Docker Desktop, or from the web console. An earlier experimental release used a docker sandbox command inside Docker Desktop." },
            { question: "Are Docker Sandboxes free?", answer: "Yes, on your own machine. The sbx CLI and local sandboxes are free, including commercial work. Cloud compute is sbx flex, with no monthly fee, at $0.07 per vCPU-hour, or sbx+ at $20 a month for a limited time. Organization-wide policy is a separate subscription. intentic is MIT and free to self-host, and a hosted machine is $0 for 40 awake hours a month or $20 a month for Standard." },
            { question: "How do I run Claude Code in a Docker sandbox?", answer: "Install sbx, sign in to Docker, and run sbx run claude in the project directory. The sandbox starts Claude Code with --dangerously-skip-permissions, and you sign in with a Claude subscription, an API key stored on the host, or Docker inference credits. In intentic, that agent runs in a container on its own git worktree, and you review the diff before merge." },
            { question: "Do Docker Sandboxes work on Linux and Windows?", answer: "Yes, with limits on local sandboxes. Linux needs Ubuntu 24.04 or later and KVM, and Docker does not support Ubuntu derivatives. Windows needs Windows 11 and the Windows Hypervisor Platform, and macOS needs Apple silicon on Sonoma or later. Cloud sandboxes do not need that hypervisor. intentic runs its sandbox on a Docker host and opens in a browser." },
            { question: "Is there a Docker Sandboxes alternative with a web UI?", answer: "Yes. intentic opens in a browser on your computer or a hosted machine. Docker's own web console also runs a cloud agent in the browser and can keep it going after you close the tab. Local Docker sandboxes stay on the sbx CLI." },
            { question: "Docker sandbox vs devcontainer: what is the difference?", answer: "A dev container shares the host kernel, and a Docker sandbox is a microVM with its own kernel, a network policy, and a credential proxy. intentic's sandbox is a container." },
            { question: "Can Docker Sandboxes run agents in parallel?", answer: "Yes. Run several named sandboxes, or one sandbox in clone mode with a worktree per task. A host worktree mounted as the only workspace has no Git access inside the sandbox. intentic gives each agent its own git worktree." },
        ],
        sources: [
            { label: "Product", url: "https://www.docker.com/products/docker-sandboxes/" },
            { label: "Overview", url: "https://docs.docker.com/sandboxes/" },
            { label: "Isolation", url: "https://docs.docker.com/sandboxes/security/isolation/" },
            { label: "Install and requirements", url: "https://docs.docker.com/sandboxes-cli/install/" },
            { label: "Git workflows", url: "https://docs.docker.com/sandboxes-cli/workflows/git/" },
            { label: "FAQ", url: "https://docs.docker.com/sandboxes/faq/" },
            { label: "Pricing", url: "https://www.docker.com/pricing/" },
            { label: "Web console", url: "https://docs.docker.com/sandboxes-web/" },
            { label: "Claude Code", url: "https://docs.docker.com/sandboxes-cli/agents/claude-code/" },
            { label: "Cloud lifetimes", url: "https://docs.docker.com/sandboxes-cli/cloud/lifetimes/" },
            { label: "Licence", url: "https://github.com/docker/sbx-releases" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "Docker Sandboxes Alternative for Coding Agents | intentic", description: "Docker Sandboxes put each agent in a microVM with its own kernel. intentic uses a Docker container and reviews the diff before merge.", datePublished: "2026-10-06" },
    } satisfies ComparePage;

export default page;
