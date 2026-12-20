import { type Book, bookDestinations, bookHref, bookPages } from "./book";

// /docs is written for someone using intentic, not authoring it (that's /developers). Sections are shelved by what the
// reader is asking (what is this, running the machine, wiring outside systems in, daily work), not by lifecycle stage.
// No shelf run exceeds five rows; a longer one takes a sub-heading.
export const docsBook: Book = {
    id: "docs",
    label: "Docs",
    sections: [
        {
            label: "Learn",
            tagline: "How the parts fit together",
            icon: "learn",
            entry: "",
            groups: [
                {
                    items: [
                        {
                            id: "",
                            title: "Overview",
                            blurb: "What intentic is and where to start",
                            meta: {
                                title: "intentic docs · Overview",
                                description:
                                    "How intentic gives agents a specialized sandbox workspace on hardware you choose, and where to start in the docs.",
                                datePublished: "2026-07-23",
                            },
                        },
                        {
                            // The widest view, so it comes first: the account and every sandbox it is in. The worksite
                            // zooms in to one machine, Sandboxing to one sandbox.
                            id: "big-picture",
                            title: "The big picture",
                            blurb: "One account, a sandbox for each part of your life, and what each reaches",
                            meta: {
                                title: "The big picture: one account, many sandboxes · intentic docs",
                                description:
                                    "How intentic fits together for one person: the screens you sign in from, what intentic.dev holds and relays, a sandbox for each part of your life with its own agents and keys, and what each one reaches.",
                                datePublished: "2026-11-23",
                            },
                        },
                        {
                            // Straight after the big picture, which draws the sandboxes: this one draws what passes
                            // between them. Pictures first, as few words as each needs.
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
                            // Before Architecture on purpose: that page is a system map, and this is the vocabulary it
                            // is drawn in. Owns "role" and "project", which no other page defined.
                            id: "worksite",
                            title: "The worksite",
                            blurb: "Machine, sandbox, role and project, in one picture",
                            meta: {
                                title: "The worksite · intentic docs",
                                description:
                                    "The four words these docs assume, drawn as a building camp: the machine your work runs on, a sandbox, the role that scopes a turn, and the projects agents are put on.",
                                datePublished: "2026-09-15",
                            },
                        },
                    ],
                },
                {
                    // Six rows would break the shelf rule above: the closer views take a sub-heading.
                    label: "Closer in",
                    items: [
                        {
                            id: "architecture",
                            title: "Architecture",
                            blurb: "Where identity, code, control, state and compute live",
                            meta: {
                                title: "Architecture · intentic docs",
                                description:
                                    "How intentic fits together: the thin platform, the sandbox daemon, direct browser control, durable state, agent execution, child agents and remote runners.",
                                datePublished: "2026-07-23",
                            },
                        },
                        {
                            // After Architecture: that page says where things live, this one says what keeps each part
                            // inside its box, and the Access page leans on it for areas.
                            id: "sandboxing",
                            title: "Sandboxing",
                            blurb: "Machine, sandbox, area and agent, from the outside in",
                            meta: {
                                title: "Sandboxing: machines, sandboxes, areas and agents · intentic docs",
                                description:
                                    "How intentic contains agent work: sandboxes on a machine that share nothing, areas that give each person a slice of a workspace, and agents that work with exactly their person's access.",
                                datePublished: "2026-10-06",
                            },
                        },
                        {
                            // After Sandboxing: that page draws the walls around one sandbox, this one what sandboxes
                            // publish to each other across them. Drawn like Between your sandboxes, each part marked
                            // as working today, in the protocol only, or planned.
                            id: "network",
                            title: "The network",
                            blurb: "Records your keys sign, of any kind, that anyone can hold and check",
                            meta: {
                                title: "The intentic network: keys, envelopes, shelters and registries · intentic docs",
                                description:
                                    "How intentic-network/4 works: authors named by the hash of their inception statement, envelopes each device signs, gaps that show, shelters, registries and guides. What runs today, and next.",
                                datePublished: "2026-12-05",
                            },
                        },
                        {
                            // First shelf: later pages rely on these words (daemon, land, worktree, harness) from early
                            // on.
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
        {
            label: "Run a sandbox",
            tagline: "Install, update, move it",
            icon: "sandbox",
            entry: "quickstart",
            groups: [
                {
                    items: [
                        {
                            id: "quickstart",
                            title: "Quickstart",
                            blurb: "Four ways to bring a sandbox up, end to end",
                            meta: {
                                title: "Quickstart: coding agents in a sandbox · intentic docs",
                                description:
                                    "Bring a live agent workspace up on your own machine four ways: the desktop app, one setup command, Docker Compose, or plain docker run.",
                                datePublished: "2026-07-23",
                            },
                        },
                        {
                            id: "docker",
                            title: "Docker setup",
                            blurb: "What gets created, and how to live with it",
                            meta: {
                                title: "Docker setup for sandboxed coding agents · intentic docs",
                                description:
                                    "The anatomy every install path shares: the containers, volumes and network created, the capability posture, the nested engine, overlays and updates.",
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
                    label: "Keep it",
                    items: [
                        {
                            // Kept short so the rail row doesn't wrap; the promise lives in meta.description instead.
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
                            // After Access: who may reach the box, then where its data may go and what an officer files.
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
                        {
                            // Beside keeping a sandbox running: where it runs is part of keeping it.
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
                            // Includes agent-side symptoms too: a reader here often cannot tell which half broke.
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
                            // Last on the shelf: the way out, after every page about keeping a sandbox running.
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
            // The app's own word for the page these pages document (Connections since 2026-12-19; the address keeps
            // `capabilities`); "Integrations" is the feature page's.
            label: "Connections",
            tagline: "Services, accounts and computers",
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
                            // The installer's half of the extension lifecycle; building one is the other half, in
                            // /developers.
                            id: "extensions",
                            title: "Extensions",
                            blurb: "Find one, read what it may touch, install and keep it",
                            meta: {
                                title: "Install & manage extensions · intentic docs",
                                description:
                                    "Browse the gallery, read what an extension may touch before you approve it, install it pinned to an exact commit, and stay in control of every update.",
                                datePublished: "2026-08-11",
                            },
                            children: [
                                {
                                    // Linked from Sandbox → Extensions → Discover; the listing step for a workspace
                                    // extension, without sending installers through the developer book.
                                    id: "extensions/publish",
                                    title: "Publish an extension",
                                    blurb: "One repo topic; a nightly job opens the listing pull request",
                                    meta: {
                                        title: "Publish an extension · intentic docs",
                                        description:
                                            "List an extension in the official gallery: add the intentic-extension topic on your repository and a nightly job opens the registry pull request. No account, upload or cut.",
                                        datePublished: "2026-08-11",
                                    },
                                },
                            ],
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
                    ],
                },
            ],
        },
        {
            label: "Agent Orchestration",
            tagline: "Parallel agents, automations, models",
            icon: "orchestration",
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
                            // After Remote runners on purpose: that page moves a turn's compute to another machine,
                            // this one gives the work its own machine outright, and the fork between them is the
                            // question a reader arrives with.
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
                        {
                            id: "automations",
                            // Names all three (automations, workflows, loops); still the longest row, but fits on one
                            // line.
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
                            id: "models",
                            title: "Models & accounts",
                            blurb: "Providers, harnesses, accounts and what they cost",
                            meta: {
                                title: "Claude Code, Codex, Gemini: models & accounts · intentic docs",
                                description:
                                    "Which model serves a turn: the provider, the connected account, the agentic loop it runs in, and where the spend is reported.",
                                datePublished: "2026-08-07",
                            },
                        },
                    ],
                },
                {
                    // Worked examples: a whole thing built from the pages above, not one surface explained alone.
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
    ],
};

// What a consumer outside this module reads directly; placement, neighbours and page lookups go through book.ts with
// docsBook.
export const docsSections = docsBook.sections;
export const docsPages = bookPages(docsBook);
export const docsDestinations = bookDestinations(docsBook);

export function docsHref(id: string): string {
    return bookHref(docsBook, id);
}
