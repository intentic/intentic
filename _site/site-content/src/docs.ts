import { type Book, bookDestinations, bookHref, bookPages } from "./book";

// One book, shelved by the product's own parts, each named as the editor names it: a reader with a question about the
// Agents board, Connections or Guardrails finds a shelf with that word, and an agent finds a concept by the word it sees
// in its tools. The first shelf is the map of those parts (2026-12-21: stage names like "Work with agents" and
// "Connect" did not tell a reader where anything was, since everything in intentic is work with agents). A topic has
// one home. No shelf run exceeds five rows; a longer one takes a sub-heading. Prev/next stays inside a shelf, so a
// shelf's order is its reading order.
export const docsBook: Book = {
    id: "docs",
    label: "Docs",
    sections: [
        // Every reader's first stop: the map of the product's parts, each a link to its shelf, then a sandbox in minutes.
        {
            label: "Get started",
            tagline: "The map of intentic, then your first sandbox",
            icon: "learn",
            entry: "",
            groups: [
                {
                    items: [
                        // The docs' front door is the product drawn as a map: every part is a link to the page that explains it. Absorbed How it fits together (2026-12-21).
                        {
                            id: "",
                            title: "How intentic works",
                            blurb: "The map: every part of intentic, and where its page is",
                            meta: {
                                title: "How intentic works · intentic docs",
                                description:
                                    "Shared AI agents for your team, on one map: you, the sandbox on a machine you pick, its agents, guardrails, connections and automations, and the page that explains each part.",
                                datePublished: "2026-07-23",
                            },
                        },
                        // Absorbed Your first task (2026-12-21): the whole first loop on one page. Offers the same four places to run as Product > Where it runs (`runOptions`).
                        {
                            id: "quickstart",
                            title: "Quickstart",
                            blurb: "Create a sandbox, connect your AI plan, land a first change",
                            meta: {
                                title: "Quickstart: AI agents in a sandbox · intentic docs",
                                description:
                                    "Bring an intentic sandbox up four ways: in the cloud with nothing to install, the desktop app, one command on your own server, or Intentic OS on a spare PC.",
                                datePublished: "2026-07-23",
                            },
                        },
                        {
                            id: "glossary",
                            title: "Glossary",
                            blurb: "Every intentic word, in one line",
                            meta: {
                                title: "Glossary · intentic docs",
                                description:
                                    "What intentic means by sandbox, agent, land, connection, guardrails, role, runner and the rest: one line each, with the page that explains it.",
                                datePublished: "2026-08-11",
                            },
                        },
                    ],
                },
            ],
        },
        // The editor's Agents board and Chat: who does the work, on what, and how it reaches your tree.
        {
            label: "Agents",
            tagline: "Parallel conversations, review & land, models, roles",
            icon: "agents",
            entry: "parallel-agents",
            groups: [
                {
                    items: [
                        {
                            id: "parallel-agents",
                            title: "Parallel agents",
                            blurb: "Every conversation is an agent on its own branch",
                            meta: {
                                title: "Parallel coding agents with git worktrees · intentic docs",
                                description:
                                    "Run isolated agents in parallel, let a turn supervise runtime subagents or full cross-provider child agents, and review every branch before it lands.",
                                datePublished: "2026-08-07",
                            },
                        },
                        {
                            id: "review",
                            title: "Review & land",
                            blurb: "Read what an agent changed, then land it in your tree",
                            meta: {
                                title: "Review and land an agent's changes · intentic docs",
                                description:
                                    "Read what an agent changed before it reaches your tree: the diff, the checks run on it, landing one conversation's work, and what happens on a conflict.",
                                datePublished: "2026-12-21",
                            },
                        },
                        {
                            id: "models",
                            title: "Models & AI plans",
                            blurb: "Which AI runs each agent, and on whose plan",
                            meta: {
                                title: "Claude Code, Codex, Gemini: models & accounts · intentic docs",
                                description:
                                    "Which model serves a turn: the provider, the connected account, the agentic loop it runs in, and where the spend is reported.",
                                datePublished: "2026-08-07",
                            },
                        },
                        // Split out of How it fits together (2026-12-21): the editor has a Roles page, and an agent reading the docs asks what a role is by that word.
                        {
                            id: "roles",
                            title: "Roles",
                            blurb: "The kind of work a conversation does: its accounts, folder, model and skills",
                            meta: {
                                title: "Roles: the kind of work each agent does · intentic docs",
                                description:
                                    "A role is the kind of work a conversation does in intentic: the accounts it speaks through, the folder it starts in, its model, instructions and skills.",
                                datePublished: "2026-12-21",
                            },
                        },
                        {
                            id: "phone",
                            title: "From your phone",
                            blurb: "Follow, answer and approve away from the desk",
                            meta: {
                                title: "intentic from your phone · intentic docs",
                                description:
                                    "Steer agents from your phone's browser: add intentic to the Home Screen, turn on push, then answer, approve and land. What sends a push, and what a watch does.",
                                datePublished: "2026-12-21",
                            },
                        },
                    ],
                },
            ],
        },
        // The editor's Connections page: everything a sandbox's agents can reach beyond the sandbox itself.
        {
            label: "Connections",
            tagline: "Services, your computers, your browser, extensions",
            icon: "integrations",
            entry: "capabilities",
            groups: [
                {
                    items: [
                        {
                            id: "capabilities",
                            title: "Connections",
                            blurb: "Services, accounts and secrets your agents use",
                            meta: {
                                title: "Connections: tools & credentials for agents · intentic docs",
                                description:
                                    "Connect GitHub, databases, MCP servers, SSH hosts and more. Where the credentials live, and what the agent actually receives.",
                                datePublished: "2026-08-07",
                            },
                        },
                        {
                            id: "your-machine",
                            title: "Your computers",
                            blurb: "Let agents run commands and apps on your own machines",
                            meta: {
                                title: "Your computers: let agents use your own machines · intentic docs",
                                description:
                                    "Sync a folder, let an agent operate your device, use its compute as a remote runner, or drive sandbox agents from Zed or JetBrains over ACP.",
                                datePublished: "2026-08-07",
                            },
                        },
                        {
                            id: "your-browser",
                            title: "Your browser",
                            blurb: "Let agents act in your own signed-in browser",
                            meta: {
                                title: "Your browser: agents in your signed-in browser · intentic docs",
                                description:
                                    "Install the browser extension and let your sandbox work in the browser you are already signed into: on the sites you allow, one at a time, while you watch.",
                                datePublished: "2026-08-29",
                            },
                        },
                        {
                            id: "between-sandboxes",
                            title: "Your other sandboxes",
                            blurb: "What agents carry from one sandbox to another",
                            meta: {
                                title: "Your other sandboxes · intentic docs",
                                description:
                                    "How your agents carry reports, files, looks, tasks and out-of-credits heads-ups between the sandboxes you are in: one rule, one Allow, and keys that never travel.",
                                datePublished: "2026-11-24",
                            },
                        },
                        {
                            id: "extensions",
                            title: "Extensions",
                            blurb: "Add views, tools and connectors to a sandbox",
                            meta: {
                                title: "Install & manage extensions · intentic docs",
                                description:
                                    "Browse the gallery or install from git, read what an extension may touch, then choose how it updates: by itself when it asks for nothing new, or with your yes.",
                                datePublished: "2026-08-11",
                            },
                        },
                    ],
                },
            ],
        },
        // Work that starts without you, the machines it can spread to, and whole setups built from it.
        {
            label: "Automations",
            tagline: "Schedules, events, loops, more machines",
            icon: "automations",
            entry: "automations",
            groups: [
                {
                    items: [
                        {
                            id: "automations",
                            title: "Automations",
                            blurb: "Schedules, events, workflows and loops",
                            meta: {
                                title: "Automations, workflows & loops · intentic docs",
                                description:
                                    "Wake an agent on a schedule, a webhook or a message; run several agents in order as a workflow; or loop one until the goal is met.",
                                datePublished: "2026-08-07",
                            },
                        },
                        {
                            id: "remote-runners",
                            title: "Remote runners",
                            blurb: "Run a conversation on another computer",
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
                            blurb: "Let an agent create the sandboxes a team needs",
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
                    label: "Examples",
                    items: [
                        {
                            id: "visitor-chat",
                            title: "Visitor chat",
                            blurb: "A chat on your website, answered by your agent",
                            meta: {
                                title: "Visitor chat · put your agent on your website · intentic docs",
                                description:
                                    "Embed a chat widget on your site with one script tag. Visitors talk to your sandbox agent; you watch and take over from the Agents board.",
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
                        // Absorbed Reference architecture (2026-12-21): the company is the same idea at full size.
                        {
                            id: "autonomous-employees",
                            title: "Autonomous employees",
                            blurb: "Sandboxes that each do one job alone, up to a whole company",
                            meta: {
                                title: "Turn sandboxes into autonomous employees · intentic docs",
                                description:
                                    "Specialize a sandbox into an agent: its tools, systems and context. Give it work, make it event-driven, then scale to a team.",
                                datePublished: "2026-07-23",
                            },
                        },
                    ],
                },
            ],
        },
        // The editor's Privacy & safety and Access pages: what agents may do without you, who else gets in, and why it holds.
        {
            label: "Guardrails & access",
            tagline: "What agents do alone, who gets in, security",
            icon: "approvals",
            entry: "guardrails",
            groups: [
                {
                    items: [
                        {
                            id: "guardrails",
                            title: "Guardrails & asks",
                            blurb: "What agents do alone, and what waits on the Asks page for your yes",
                            meta: {
                                title: "Guardrails & asks: what agents may do alone · intentic docs",
                                description:
                                    "Pick Comfort or Secure to choose what agents do alone and what waits for your yes, then answer queued calls, posts and actions on the Asks page.",
                                datePublished: "2026-12-21",
                            },
                        },
                        // Absorbed Joining someone's sandbox (2026-12-21): the same access, read from the invited side.
                        {
                            id: "access",
                            title: "People & access",
                            blurb: "Invite people, share, and what an invite lets you do",
                            meta: {
                                title: "People & access: invite, share and join · intentic docs",
                                description:
                                    "Invite people by e-mail, set what each person reaches, share read-only links, add passkeys, and what an invited person can do.",
                                datePublished: "2026-08-07",
                            },
                        },
                        // Absorbed Sandboxing and the old overview's transport section. Keeps the `area` anchor other pages link to.
                        {
                            id: "architecture",
                            title: "Security model",
                            blurb: "Where everything runs, and what keeps each part in its box",
                            meta: {
                                title: "Security model: platform, sandboxes, areas, agents · intentic docs",
                                description:
                                    "How intentic is built and contained: the thin platform, where TLS ends, the sandbox daemon, areas fencing a person's folders, and agents held to their access.",
                                datePublished: "2026-07-23",
                            },
                        },
                        {
                            id: "data-protection",
                            title: "Data protection",
                            blurb: "Where data goes, the privacy shield, and the documents a DPO files",
                            meta: {
                                title: "Data protection: data flows, GDPR documents and the public-office preset · intentic docs",
                                description:
                                    "See every way data can leave a sandbox, check its protections, download a record of processing, an impact assessment and the measures list filled in from its setup, and switch on stricter settings for a public office.",
                                datePublished: "2026-10-13",
                            },
                        },
                    ],
                },
            ],
        },
        // Running the machine side: installing a sandbox yourself, and keeping it up.
        {
            label: "Sandboxes",
            tagline: "Install, update, move, fix",
            icon: "server",
            entry: "docker",
            groups: [
                {
                    items: [
                        {
                            id: "docker",
                            title: "Docker setup",
                            blurb: "Run sandboxes on your own server or computer",
                            meta: {
                                title: "Docker setup for sandboxed coding agents · intentic docs",
                                description:
                                    "Create an intentic sandbox with Docker Compose or plain docker run, and what every route creates: the container, volumes, network, privileges and updates.",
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
                            blurb: "An environment as a TOML file you review and reproduce",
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
                    label: "Keep it running",
                    items: [
                        {
                            id: "updates",
                            title: "Updates & rollback",
                            blurb: "What every update keeps, and the way back",
                            meta: {
                                title: "Updates: what we promise never breaks · intentic docs",
                                description:
                                    "What an update never touches, and the way back: updates install at a quiet moment, breaking ones wait for you, and a failed one undoes itself.",
                                datePublished: "2026-08-10",
                            },
                        },
                        {
                            id: "move-sandbox",
                            title: "Move to another computer",
                            blurb: "One sandbox, from one of your computers to another",
                            meta: {
                                title: "Move a sandbox to another computer · intentic docs",
                                description:
                                    "Move one sandbox, with its files, history and keys, to another of your computers from Devices ▸ Placement. Encrypted end to end; the old copy is kept 7 days.",
                                datePublished: "2026-11-11",
                            },
                        },
                        {
                            id: "troubleshooting",
                            title: "Troubleshooting",
                            blurb: "What goes wrong, why, and what to do",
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
                            blurb: "Take intentic off a device, with or without its sandboxes",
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
        // For builders and the agents they ask: extensions, programs against the API, the network protocol.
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
                        // A spec with a status, read by whoever implements it, so it sits with the build reference.
                        {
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
