import { type Book, bookDestinations, bookHref, bookPages } from "./book";

// One book for everyone who reads the docs, shelved by the stage a reader is at: getting started, daily work with
// agents, wiring things in, running it safely, building on it, and the concepts underneath. A topic has one home, and
// using it and building on it are shelves of the same book (the separate /developers book was folded in on 2026-12-21:
// 0.6% of views, and every topic it held was split with a page here). No shelf run exceeds five rows; a longer one
// takes a sub-heading. Prev/next stays inside a shelf, so a shelf's order is its reading order.
export const docsBook: Book = {
    id: "docs",
    label: "Docs",
    sections: [
        {
            label: "Start",
            tagline: "Install, connect your AI plan, first task",
            icon: "sandbox",
            entry: "",
            groups: [
                {
                    items: [
                        {
                            // Every reader's first stop, so it is a picker by stage plus one picture, and nothing about TLS (that is Architecture & security).
                            id: "",
                            title: "Overview",
                            blurb: "What intentic is, and where to start",
                            meta: {
                                title: "intentic docs · Overview",
                                description:
                                    "What intentic is, in one picture, and where to start: installing it, daily work with agents, connections, running it safely and building on it.",
                                datePublished: "2026-07-23",
                            },
                        },
                        {
                            // The same four places to run as Product > Where it runs (`runOptions`), so the two can't offer different sets.
                            id: "quickstart",
                            title: "Quickstart",
                            blurb: "Pick where it runs and bring a sandbox up",
                            meta: {
                                title: "Quickstart: coding agents in a sandbox · intentic docs",
                                description:
                                    "Bring an intentic sandbox up four ways: in the cloud with nothing to install, the desktop app, one command on your own server, or Intentic OS on a spare PC.",
                                datePublished: "2026-07-23",
                            },
                        },
                        {
                            // In Start because connecting an AI plan is minute five of a new sandbox, not an orchestration topic.
                            id: "models",
                            title: "Your AI plan & models",
                            blurb: "Providers, harnesses, accounts and what they cost",
                            meta: {
                                title: "Claude Code, Codex, Gemini: models & accounts · intentic docs",
                                description:
                                    "Which model serves a turn: the provider, the connected account, the agentic loop it runs in, and where the spend is reported.",
                                datePublished: "2026-08-07",
                            },
                        },
                        {
                            // The core loop in one page; Review & land and Parallel agents go deeper.
                            id: "first-task",
                            title: "Your first task",
                            blurb: "Ask, follow the plan, read the diff, land it",
                            meta: {
                                title: "Your first task: ask, review, land · intentic docs",
                                description:
                                    "Give an agent its first task in intentic: write the ask, follow its plan, read the diff it made in its own checkout, and land the change in your tree.",
                                datePublished: "2026-12-21",
                            },
                        },
                        {
                            // For the invited person, who may never have installed anything; Access & sharing is the owner's side.
                            id: "joining",
                            title: "Joining someone's sandbox",
                            blurb: "What an invite lets you see and do",
                            meta: {
                                title: "Joining someone's sandbox · intentic docs",
                                description:
                                    "Invited into someone's intentic sandbox: accepting, what your access lets you do, whose AI plan your agents use, who reads your conversations, and leaving.",
                                datePublished: "2026-12-21",
                            },
                        },
                    ],
                },
            ],
        },
        {
            label: "Work with agents",
            tagline: "Parallel runs, review, guardrails, automations",
            icon: "agents",
            entry: "parallel-agents",
            groups: [
                {
                    items: [
                        {
                            id: "parallel-agents",
                            title: "Parallel agents",
                            blurb: "Isolated conversations, subagents and cross-provider children",
                            meta: {
                                title: "Parallel coding agents with git worktrees · intentic docs",
                                description:
                                    "Run isolated agents in parallel, let a turn supervise runtime subagents or full cross-provider child agents, and review every branch before it lands.",
                                datePublished: "2026-08-07",
                            },
                        },
                        {
                            // The docs half of Features > Approvals.
                            id: "review",
                            title: "Review & land",
                            blurb: "Read what changed, then land it in your tree",
                            meta: {
                                title: "Review and land an agent's changes · intentic docs",
                                description:
                                    "Read what an agent changed before it reaches your tree: the diff, the checks run on it, landing one conversation's work, and what happens on a conflict.",
                                datePublished: "2026-12-21",
                            },
                        },
                        {
                            id: "guardrails",
                            title: "Guardrails & approvals",
                            blurb: "What agents do alone, and what waits for your yes",
                            meta: {
                                title: "Guardrails & approvals: what agents may do alone · intentic docs",
                                description:
                                    "Pick Comfort or Secure to choose what agents do alone and what waits for your yes, then answer queued calls, posts and actions on the Asks page.",
                                datePublished: "2026-12-21",
                            },
                        },
                        {
                            id: "automations",
                            title: "Automations, workflows & loops",
                            blurb: "Work that starts without you, multi-step runs, and repeating until it's right",
                            meta: {
                                title: "Automations, workflows & loops · intentic docs",
                                description:
                                    "Wake an agent on a schedule, a webhook or a message; run several agents in order as a workflow; or loop one until the goal is met.",
                                datePublished: "2026-08-07",
                            },
                        },
                        {
                            id: "phone",
                            title: "On your phone",
                            blurb: "Follow, answer and approve away from the desk",
                            meta: {
                                title: "intentic on your phone · intentic docs",
                                description:
                                    "Steer agents from your phone's browser: add intentic to the Home Screen, turn on push, then answer, approve and land. What sends a push, and what a watch does.",
                                datePublished: "2026-12-21",
                            },
                        },
                    ],
                },
                {
                    label: "Scale out",
                    items: [
                        {
                            id: "remote-runners",
                            title: "Remote runners",
                            blurb: "Run a conversation on another computer, keep control here",
                            meta: {
                                title: "Remote runners · intentic docs",
                                description:
                                    "Place agent conversations on runner containers on your other devices while the parent sandbox keeps the transcript, branch, review and land workflow.",
                                datePublished: "2026-08-25",
                            },
                        },
                        {
                            id: "fleet",
                            title: "A fleet of sandboxes",
                            blurb: "Let an agent create the sandboxes a team of them needs",
                            meta: {
                                title: "A fleet of sandboxes · intentic docs",
                                description:
                                    "Connect one sandbox to your account so its agent can create the others: a provisioning token, a card in chat for every create, and sandbox.toml as the unit of work.",
                                datePublished: "2026-09-21",
                            },
                        },
                    ],
                },
                {
                    label: "Worked examples",
                    items: [
                        {
                            id: "visitor-chat",
                            title: "Visitor chat",
                            blurb: "Put a chat on your website, answered by your agent",
                            meta: {
                                title: "Visitor chat · put your agent on your website · intentic docs",
                                description:
                                    "Embed a chat widget on your site with one script tag. Visitors talk to your sandbox agent; you watch and take over from the fleet board.",
                                datePublished: "2026-08-01",
                            },
                        },
                        {
                            id: "bug-reports",
                            title: "Bug reports",
                            blurb: "Your users' crashes, fixed by your agent",
                            meta: {
                                title: "Bug reports · crashes fixed by your agent · intentic docs",
                                description:
                                    "Embed a crash reporter with one script tag. Reports are grouped, so a crash that hit a thousand people is one issue your agent investigates once.",
                                datePublished: "2026-08-30",
                            },
                        },
                        {
                            id: "autonomous-employees",
                            title: "Autonomous employees",
                            blurb: "Specialize a sandbox until it does a job alone",
                            meta: {
                                title: "Turn sandboxes into autonomous employees · intentic docs",
                                description:
                                    "Specialize a sandbox into an agent: its tools, systems and context. Give it work, make it event-driven, then scale to a team.",
                                datePublished: "2026-07-23",
                            },
                        },
                        {
                            id: "reference-architecture",
                            title: "Reference architecture",
                            blurb: "A whole company assembled from sandboxes",
                            meta: {
                                title: "Reference architecture · intentic docs",
                                description:
                                    "An entire company assembled from intentic sandboxes: one sandbox per role and team, connected to the services they share.",
                                datePublished: "2026-07-24",
                            },
                        },
                    ],
                },
            ],
        },
        {
            label: "Connect",
            tagline: "Services, your computer, your browser, extensions",
            icon: "integrations",
            entry: "capabilities",
            groups: [
                {
                    items: [
                        {
                            id: "capabilities",
                            title: "Connections",
                            blurb: "Give the agent tools, systems and machines",
                            meta: {
                                title: "Connections: tools & credentials for agents · intentic docs",
                                description:
                                    "Connect GitHub, databases, MCP servers, SSH hosts and more. Where the credentials live, and what the agent actually receives.",
                                datePublished: "2026-08-07",
                            },
                        },
                        {
                            id: "your-machine",
                            title: "Your own machine",
                            blurb: "Sync, host tools, runners and the editor bridge",
                            meta: {
                                title: "Your own machine · intentic docs",
                                description:
                                    "Sync a folder, let an agent operate your device, use its compute as a remote runner, or drive sandbox agents from Zed or JetBrains over ACP.",
                                datePublished: "2026-08-07",
                            },
                        },
                        {
                            id: "your-browser",
                            title: "Your own browser",
                            blurb: "The extension, the sites you allow, and watching it work",
                            meta: {
                                title: "Your own browser · intentic docs",
                                description:
                                    "Install the browser extension and let your sandbox work in the browser you are already signed into: on the sites you allow, one at a time, while you watch.",
                                datePublished: "2026-08-29",
                            },
                        },
                        {
                            id: "extensions",
                            title: "Extensions",
                            blurb: "Find one, read what it may touch, install and keep it",
                            meta: {
                                title: "Install & manage extensions · intentic docs",
                                description:
                                    "Browse the gallery, read what an extension may touch before you approve it, install it pinned to an exact commit, and stay in control of every update.",
                                datePublished: "2026-08-11",
                            },
                        },
                    ],
                },
            ],
        },
        {
            label: "Run and secure",
            tagline: "Setup, team access, security, updates",
            icon: "server",
            entry: "docker",
            groups: [
                {
                    items: [
                        {
                            id: "docker",
                            title: "Docker setup",
                            blurb: "Compose, docker run, and what each route creates",
                            meta: {
                                title: "Docker setup for sandboxed coding agents · intentic docs",
                                description:
                                    "Create an intentic sandbox with Docker Compose or plain docker run, and what every route creates: the container, volumes, network, capabilities and updates.",
                                datePublished: "2026-07-23",
                            },
                        },
                        {
                            id: "intentic-os",
                            title: "Intentic OS",
                            blurb: "A spare PC as a machine for sandboxes",
                            meta: {
                                title: "Intentic OS: install, pair, update and roll back · intentic docs",
                                description:
                                    "Install Intentic OS from a USB stick, pair it with a setup code, and keep it updated: disk encryption, recovery key, isolation policy, rollback and the ic os commands.",
                                datePublished: "2026-12-18",
                            },
                        },
                        {
                            id: "sandbox-definitions",
                            title: "Sandbox definitions",
                            blurb: "Export, review and reproduce an environment as TOML",
                            meta: {
                                title: "Sandbox definitions · intentic docs",
                                description:
                                    "Describe a sandbox as sandbox.toml: the workspace, repositories, connection shapes, secret names, environment overlay and agent settings, without credentials.",
                                datePublished: "2026-08-25",
                            },
                        },
                    ],
                },
                {
                    label: "Team & security",
                    items: [
                        {
                            id: "access",
                            title: "Access & sharing",
                            blurb: "One owner, invited people, enforced tiers",
                            meta: {
                                title: "Access & sharing · intentic docs",
                                description:
                                    "How the owner is decided, what each invited tier can do, how areas give someone part of the workspace, and why the daemon rather than the UI is what enforces it.",
                                datePublished: "2026-08-07",
                            },
                        },
                        {
                            // Absorbed Sandboxing and the old overview's transport section (2026-12-21). Keeps the `area` anchor other pages link to.
                            id: "architecture",
                            title: "Architecture & security",
                            blurb: "Where everything lives, and what keeps each part in its box",
                            meta: {
                                title: "Architecture & security: platform, sandboxes, areas, agents · intentic docs",
                                description:
                                    "How intentic is built and contained: the thin platform, where TLS ends, the sandbox daemon, areas fencing a person's folders, and agents held to their access.",
                                datePublished: "2026-07-23",
                            },
                        },
                        {
                            id: "data-protection",
                            title: "Data protection",
                            blurb: "Where data goes, and the documents a data protection officer files",
                            meta: {
                                title: "Data protection: data flows, GDPR documents and the public-office preset · intentic docs",
                                description:
                                    "See every way data can leave a sandbox, check its protections, download a record of processing, an impact assessment and the measures list filled in from its setup, and switch on stricter settings for a public office.",
                                datePublished: "2026-10-13",
                            },
                        },
                    ],
                },
                {
                    label: "Keep it running",
                    items: [
                        {
                            id: "updates",
                            title: "Updates & rollback",
                            blurb: "The promises every update keeps, and the way back",
                            meta: {
                                title: "Updates: what we promise never breaks · intentic docs",
                                description:
                                    "What an intentic update can never touch. Your files survive every update and rollback, updates are offered not forced, and breaking changes are flagged.",
                                datePublished: "2026-08-10",
                            },
                        },
                        {
                            id: "move-sandbox",
                            title: "Move to another computer",
                            blurb: "One sandbox from one of your computers to another, behind one card",
                            meta: {
                                title: "Move a sandbox to another computer · intentic docs",
                                description:
                                    "Move one sandbox, its files, history, credentials and keys, from one of your computers to another with `sandboxes move`: one owner card, no SSH, an encrypted copy, and the old copy kept for 7 days.",
                                datePublished: "2026-11-11",
                            },
                        },
                        {
                            id: "troubleshooting",
                            title: "Troubleshooting",
                            blurb: "What goes wrong, what causes it, what to do",
                            meta: {
                                title: "Troubleshooting · intentic docs",
                                description:
                                    "Fix a sandbox that never came up, a workspace that won't open, unattended runs that error, work that won't land, and extensions or capabilities that went quiet.",
                                datePublished: "2026-08-11",
                            },
                        },
                        {
                            id: "uninstall",
                            title: "Uninstall",
                            blurb: "Take Intentic off a device, with or without its sandboxes",
                            meta: {
                                title: "Uninstall Intentic · intentic docs",
                                description:
                                    "Remove Intentic from a Windows, Linux or macOS device: from Windows Settings, with your Linux package manager, or with one command. What each choice removes, what always stays, and the flags for unattended runs.",
                                datePublished: "2026-10-18",
                            },
                        },
                    ],
                },
            ],
        },
        {
            label: "Build on intentic",
            tagline: "Extensions, the API, the manifest",
            icon: "code",
            entry: "build",
            groups: [
                {
                    items: [
                        {
                            id: "build",
                            title: "What you can build",
                            blurb: "Extensions, programs against the API, the network protocol",
                            meta: {
                                title: "Build on intentic: extensions and the API · intentic docs",
                                description:
                                    "What you can build on intentic: an extension, written by you or your agent, a program that drives a sandbox over HTTP, or software for the network protocol.",
                                datePublished: "2026-07-31",
                            },
                        },
                        {
                            id: "build/extension",
                            title: "Build an extension",
                            blurb: "Author one end to end, in a repo or in your workspace",
                            meta: {
                                title: "Build an extension · intentic docs",
                                description:
                                    "Build an intentic extension from manifest to rail view, then install it by pinned commit or run it straight from your workspace.",
                                datePublished: "2026-07-31",
                            },
                        },
                    ],
                },
                {
                    label: "Publishing",
                    items: [
                        {
                            // Absorbed /docs/extensions/publish/, the installer-facing copy of the same flow.
                            id: "build/publish",
                            title: "Publish & registries",
                            blurb: "One repo topic gets you listed, or run your own registry",
                            meta: {
                                title: "Publish an extension · intentic docs",
                                description:
                                    "Add one topic to your extension's repo and a nightly job opens the pull request that lists it. A listing points at one commit. Or run a registry of your own.",
                                datePublished: "2026-07-31",
                            },
                        },
                        {
                            id: "build/verify",
                            title: "Verification & trust",
                            blurb: "What listed, verified and blocked each actually claim",
                            meta: {
                                title: "Verification & trust · intentic docs",
                                description:
                                    "What listed, verified and blocked each mean, the nightly check behind them, and what sha pinning and registry review do and do not guarantee.",
                                datePublished: "2026-08-11",
                            },
                        },
                        {
                            id: "build/maintain",
                            title: "Maintain & grow",
                            blurb: "Ship updates and stay ranked, release after release",
                            meta: {
                                title: "Maintain & grow an extension · intentic docs",
                                description:
                                    "Ship an extension update with one pull request, know when it re-asks for approval, stay ranked in discovery, and how maintenance turns into revenue.",
                                datePublished: "2026-08-11",
                            },
                        },
                    ],
                },
                {
                    label: "Reference",
                    items: [
                        {
                            id: "build/manifest",
                            title: "Manifest reference",
                            blurb: "Every field of intentic-extension.json",
                            meta: {
                                title: "Extension manifest reference · intentic docs",
                                description:
                                    "Every field of intentic-extension.json: views, viewers, commands, settings, capability cards, processes, listeners, agent plugins, the backend, permissions.",
                                datePublished: "2026-07-31",
                            },
                        },
                        {
                            id: "build/host",
                            title: "Host API",
                            blurb: "The IntenticApi an extension is handed",
                            meta: {
                                title: "Extension host API reference · intentic docs",
                                description:
                                    "Every member of the IntenticApi object: the typed daemon client, views, documents, commands, models and routing, plus the backend's activateServer surface.",
                                datePublished: "2026-08-07",
                            },
                        },
                        {
                            // A spec with a status, read by whoever implements it, so it sits with the build reference.
                            id: "network",
                            title: "Network protocol",
                            blurb: "Records your keys sign, of any kind, that anyone can hold and check",
                            meta: {
                                title: "The intentic network: keys, envelopes, shelters and registries · intentic docs",
                                description:
                                    "How intentic-network/4 works: authors named by the hash of their inception statement, envelopes each device signs, gaps that show, shelters, registries and guides. What runs today, and next.",
                                datePublished: "2026-12-05",
                            },
                        },
                    ],
                    // Another book's root, listed here so a builder finds it beside the other references.
                    links: [{ label: "Sandbox API", href: "/api/" }],
                },
            ],
        },
        {
            label: "Concepts",
            tagline: "How the parts fit together",
            icon: "learn",
            entry: "big-picture",
            groups: [
                {
                    items: [
                        {
                            // Absorbed The worksite (2026-12-21): one picture zoomed from the account down to an agent. Keeps the worksite's `ws-*` anchors.
                            id: "big-picture",
                            title: "How it fits together",
                            blurb: "Account, computers, sandboxes, roles and agents, in one picture",
                            meta: {
                                title: "How intentic fits together: account, computers, sandboxes, roles · intentic docs",
                                description:
                                    "How intentic fits together, zooming in: your account and screens, the computers you run on, a sandbox per project or part of your life, roles and agents.",
                                datePublished: "2026-11-23",
                            },
                        },
                        {
                            id: "between-sandboxes",
                            title: "Between your sandboxes",
                            blurb: "What your agents can carry from one of your sandboxes to another",
                            meta: {
                                title: "Between your sandboxes · intentic docs",
                                description:
                                    "How your agents carry reports, files, looks, tasks and out-of-credits heads-ups between the sandboxes you are in: one rule, one Allow, and keys that never travel.",
                                datePublished: "2026-11-24",
                            },
                        },
                        {
                            id: "glossary",
                            title: "Glossary",
                            blurb: "Every word these docs use as if you knew it",
                            meta: {
                                title: "Glossary · intentic docs",
                                description:
                                    "What intentic means by machine, sandbox, role, project, daemon, conversation, worktree, landing, harness, capability, runner and control token.",
                                datePublished: "2026-08-11",
                            },
                        },
                    ],
                },
            ],
        },
    ],
};

export const docsPages = bookPages(docsBook);
export const docsDestinations = bookDestinations(docsBook);

export function docsHref(id: string): string {
    return bookHref(docsBook, id);
}

// What a consumer outside this module reads directly; placement, neighbours and page lookups go through book.ts with
// docsBook.
export const docsSections = docsBook.sections;

// Six steps in order, each named for the page it links to (Publish, not "List"; Maintain, not "Update"). Discover is the
// gallery, Install the installer's page; the cycle repeats from Maintain. `what` is a chip's hover: a few words.
export const extensionLifecycle: readonly { step: string; href: string; what: string; audience: "author" | "user" }[] = [
    { step: "Build", href: docsHref("build/extension"), what: "Manifest in your repo", audience: "author" },
    { step: "Publish", href: docsHref("build/publish"), what: "One topic, auto PR", audience: "author" },
    { step: "Verify", href: docsHref("build/verify"), what: "Pointer checked", audience: "author" },
    { step: "Discover", href: "/extensions/", what: "Gallery, in-app browse", audience: "user" },
    { step: "Install", href: docsHref("extensions"), what: "One approved commit", audience: "user" },
    { step: "Maintain", href: docsHref("build/maintain"), what: "New sha, new cycle", audience: "author" },
];
