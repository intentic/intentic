import type { ComparePage } from "../types";

/** /compare/paseo/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "paseo",
        name: "Paseo",
        url: "https://paseo.sh/",
        navLabel: "intentic vs Paseo",
        menuBlurb: "Native desktop and phone apps for agents on your machine.",
        family: "orchestrators",
        heading: "Paseo vs intentic: agents on your machine, from every device",
        shortAnswer: "Choose Paseo for native apps and an end-to-end encrypted relay to agents running as you, and intentic for a Docker sandbox with review before merge.",
        sub: "The daemon runs on your laptop or a server you operate, using the agent CLIs already installed there.",
        theirPitch: "Paseo is an open source environment for coding agents you already installed. A daemon on your computer or server runs them, and desktop, phone, web and CLI clients connect to it.",
        verdict: [
            "The daemon runs as your user. A git worktree is optional, so an agent can edit the checkout you already have open. You review the diff in the app and merge from the desktop or the phone.",
            "intentic runs every agent in a Docker sandbox, on your computer or a hosted machine, in its own git worktree. The hosted machine keeps working after you close the browser, and the platform operates it. A sandbox on a laptop stops when the laptop sleeps. The model stays on your Claude, Codex, Gemini, or Grok plan, and intentic does not meter tokens.",
        ],
        overlap: { title: "A process on your computer keeps the agents working", body: "In both, that process keeps working after you close the client, and the model account is yours. It stops when that computer sleeps." },
        differences: [
            { title: "Native clients or one browser workspace", body: "Paseo ships desktop apps for macOS, Windows and Linux, native iOS and Android apps, a web app and a CLI. intentic's workspace is the browser, including on a phone." },
            { title: "How the remote connection is protected", body: "Paseo's relay stays off until you enable it. By default the handshake is end-to-end encrypted, and the relay sees IP addresses and ciphertext sizes, not your code. You can self-host it, or connect over SSH or Tailscale. intentic's relay decrypts browser traffic in memory to route it and stores none of it. A sandbox opened at its local address skips that relay." },
            { title: "Isolation and review", body: "Paseo runs agents as the daemon's user. A worktree is optional, and Docker is a boundary you add around the daemon. intentic runs every agent in its own Docker sandbox and git worktree, and merges only after you review the diff." },
        ],
        table: [
            { label: "Licence", intentic: "MIT. Free to self-host, with no feature tiers", them: "Apache-2.0 for the app, the relay and Hub. Third-party pieces keep their own licences" },
            { label: "Clients", intentic: "Browser workspace, including on a phone", them: "Desktop for macOS, Windows and Linux, native iOS and Android, web and CLI", theirs: true },
            { label: "Remote connection", intentic: "Relay decrypts browser traffic in memory to route it and stores none of it. A local address skips it", them: "SSH, Tailscale, direct, or an opt-in end-to-end encrypted relay you can self-host", theirs: true },
            { label: "Isolation", intentic: "Docker sandbox and a git worktree per agent", them: "Runs as the daemon's user. Worktrees are optional. Docker is optional" },
            { label: "Setup", intentic: "Docker on your computer, or a hosted machine", them: "Desktop app, npm, Nix or Docker. No telemetry and no account", theirs: true },
            { label: "Triggers", intentic: "Schedules, webhooks and service events, in the free software", them: "GitHub, Linear, Slack, Discord, schedules and webhooks, through Hub" },
            { label: "Teams", intentic: "Shared workspaces. Teammates join by email", them: "Hub shares daemons, triggers and run history. Sharing settings is still planned" },
        ],
        pickThem: "Pick Paseo if you want native apps on macOS, Windows, Linux, iOS and Android, a relay that cannot read your code, and the agents you already installed running as you, with no container. Voice stays on the device unless you add a cloud speech provider.",
        faq: [
            { question: "What is Paseo?", answer: "Paseo is an open source environment that runs coding agents you already installed, from desktop, phone, web and CLI clients. Mo maintains it, paid by sponsors and Paseo Hub." },
            { question: "Is Paseo free and open source?", answer: "Yes. The app is Apache-2.0, aside from third-party components under their own licences, and the relay and Hub are Apache-2.0 too. Hub has a free hosted plan, a paid Pro plan and a self-hosted option. intentic is MIT and free to self-host, with no feature tiers." },
            { question: "Is the Paseo relay end-to-end encrypted?", answer: "Yes. It stays off until you enable it, and current daemons then require the protected handshake unless you allow an older client. The relay sees IP addresses and ciphertext sizes, not your code. intentic's relay decrypts browser traffic in memory to route it and stores none of it. A sandbox opened at its local address skips that relay." },
            { question: "Does Paseo have mobile apps?", answer: "Yes. Paseo has native iOS and Android apps, a web app, and desktop apps for macOS, Windows and Linux. intentic's workspace runs in the browser, including on a phone." },
            { question: "Which agents does Paseo support?", answer: "Claude Code, Codex, OpenCode, Pi, OMP, Antigravity, Mistral Vibe and Muse Code have custom integrations, and any ACP agent can run, including Cursor, GitHub Copilot, Gemini CLI and Grok. intentic runs Claude, Codex, Gemini, and Grok on your own plan, each in a Docker sandbox." },
            { question: "Paseo vs Orca or Conductor: which should I choose?", answer: "Choose Paseo for a daemon you run and native clients over an encrypted relay, Orca for a free MIT desktop and phone IDE that can keep a worktree on a cloud VM after the laptop sleeps, and Conductor for Melty Labs' Mac app under its own customer terms. intentic runs each agent in a Docker sandbox and reviews the diff before merge." },
        ],
        sources: [
            { label: "Homepage", url: "https://paseo.sh/" },
            { label: "Security", url: "https://paseo.sh/docs/security" },
            { label: "Relay encryption", url: "https://paseo.sh/docs/security/relay-encryption" },
            { label: "Remote access", url: "https://paseo.sh/docs/connectivity" },
            { label: "Worktrees", url: "https://paseo.sh/docs/worktrees" },
            { label: "Supported agents", url: "https://paseo.sh/agents" },
            { label: "Paseo Hub", url: "https://paseo.sh/hub" },
            { label: "Downloads", url: "https://paseo.sh/download" },
            { label: "Maintainer", url: "https://paseo.sh/sponsor" },
            { label: "Source", url: "https://github.com/getpaseo/paseo" },
            { label: "App licence", url: "https://github.com/getpaseo/paseo/blob/main/LICENSE" },
            { label: "Relay licence", url: "https://raw.githubusercontent.com/getpaseo/paseo-relay/main/LICENSE" },
            { label: "Orca", url: "https://orca.dev/" },
            { label: "Conductor", url: "https://www.conductor.build/" },
            { label: "Conductor terms", url: "https://www.conductor.build/terms" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "Paseo Alternative: Sandboxed Agents, Any Browser | intentic", description: "Paseo reaches agents running as you from native desktop and phone apps over an encrypted relay. intentic runs each agent in a Docker sandbox and reviews the diff before merge.", datePublished: "2026-10-19" },
    } satisfies ComparePage;

export default page;
