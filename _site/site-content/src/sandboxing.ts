import { STATE_DIR } from "@intentic/constants";
// The words of the two figures that say where work runs and what holds it: the four boxes of /docs/sandboxing/, from the
// outside in, and the two tiers of /docs/architecture/ (the platform, and the machine with its sandbox). The pages and
// the figures (`SandboxingFigure.astro`, `ArchitectureFigure.astro`) read from here, so a figure's names and the prose
// around it can't drift apart.
//
// Each layer says what it contains AND what enforces it. A diagram of nested boxes reads as "walls all the way down"
// unless something says which lines are walls and which are lanes. `lanes` covers that, and the page shows it in
// full rather than as a footnote; the figure draws a wall as an edge and a lane as a tint.

/** One of the four nested layers, outermost first. */
export interface SandboxingLayer {
    /** The page fragment the four-boxes table links to. */
    id: "machine" | "sandbox" | "area" | "agent";
    /** The box's short name: its boundary in the figure and its row in the table. */
    tab: string;
    /** One line: what this layer is for. */
    title: string;
    /** The longer statement: the opening of the layer's section on the page. */
    body: string;
    /** Three things it holds, short enough to sit on one row. */
    holds: readonly string[];
    /** What keeps the edge of this layer, in one clause. */
    keptBy: string;
}

/** A person in the figure's sample sandbox, and the area they hold (none: the whole workspace). */
interface SamplePerson {
    name: string;
    hue: number;
    tier: string;
    area?: { name: string; folders: readonly { path: string; role?: string }[] };
}

export interface SandboxingScene {
    /** The figure's short name; `label` is its complete equivalent. */
    name: string;
    layers: readonly SandboxingLayer[];
    /** One sandbox drawn concretely, so every box has something real in it. The first person with an area is the one
        whose agent the figure follows. */
    sample: {
        machine: string;
        engine: string;
        sandbox: string;
        volumes: string;
        image: { label: string; tools: readonly string[]; added: { tool: string; state: string } };
        workspace: string;
        people: readonly SamplePerson[];
        /** Folders in no one's area, and the sandbox's own settings, which no area may hold. */
        rest: readonly string[];
        settings: { path: string; note: string };
        agent: { title: string; detail: string; branch: string; lands: string };
        neighbours: { names: readonly string[]; detail: string; wall: string };
    };
    /** What a reader should NOT conclude from the nesting. */
    lanes: readonly { heading: string; body: string }[];
    /** Spoken equivalent of the whole figure, for a reader who never sees it. Must name all four layers. */
    label: string;
}

export const sandboxingScene: SandboxingScene = {
    name: "The four boxes an agent turn runs in",
    layers: [
        {
            id: "machine",
            tab: "Machine",
            title: "A machine runs your sandboxes",
            body: "Your laptop, a server you rent, or a machine we host. It runs Docker and provides processors, memory and disk. One machine runs several sandboxes side by side, and they share nothing: each has its own container and its own volumes.",
            holds: ["Your device or ours", "Docker", "Several sandboxes"],
            keptBy: "Docker: separate containers, separate volumes",
        },
        {
            id: "sandbox",
            tab: "Sandbox",
            title: "A sandbox is one project's space",
            body: "One container where people and agents work on the same problem in the same environment. Its image decides which tools exist, so every turn finds the same ones. The sandbox grows its own environment: an agent proposes a tool, the owner approves it, and it becomes part of the image. Repositories live on /work and the record on /history, so both survive updates.",
            holds: ["Repositories on /work", "Tools, skills, extensions", "Accounts and roles"],
            keptBy: "the container, and the daemon inside it",
        },
        {
            id: "area",
            tab: "Area",
            title: "An area narrows a person's folders",
            body: "An area is a set of folders chosen in a person's access answers; the tier label summarizes those answers. Holding no area means the whole workspace. The daemon checks every file listing, read, write and search a person makes against their folders. The roles a person may pick are the ones homed inside their area, each with its own accounts and powers; a guest talks only through those.",
            holds: ["Chosen folders", "Roles homed there", "Access answers: what they may do"],
            keptBy: "the daemon, on every request",
        },
        {
            id: "agent",
            tab: "Agent",
            title: "An agent works with its person's access",
            body: "A conversation keeps the areas of the people who ask it for turns; a role can narrow those folders further. A turn with narrowed folders runs fenced as uid 1000, with its own PID namespace, only those folders on disk and no git history. A turn acting for someone other than the owner or a Full access member runs in a whole-workspace jail when it has no area fence: every workspace folder and the repositories' git are visible, while /history, workspace secrets and identity files, and other runtimes' stores are masked. The owner and Full access members' unfenced turns run as root in the container unless private-conversation rules require the jail. The daemon commits work to the conversation's branch; a worktree tracks changes but is not a security boundary.",
            holds: ["Its allowed folders or the whole workspace", "No history or identity files when fenced or jailed", "Its own branch"],
            keptBy: "bubblewrap for fenced or jailed turns; container access otherwise",
        },
    ],
    sample: {
        machine: "ada-pc",
        engine: "Docker",
        sandbox: "acme-shop",
        volumes: "/work · /history",
        image: { label: "Image", tools: ["Node", "Python", "git", "rg", "skills", "extensions"], added: { tool: "ffmpeg", state: "approved" } },
        workspace: "Workspace",
        people: [
            { name: "You", hue: 32, tier: "owner, every folder" },
            {
                name: "Ada",
                hue: 200,
                tier: "writer",
                area: { name: "support", folders: [{ path: "support/", role: "Support desk" }, { path: "docs/help/" }] },
            },
            { name: "Kai", hue: 140, tier: "viewer", area: { name: "web", folders: [{ path: "web/", role: "Web dev" }] } },
        ],
        rest: ["finance/"],
        settings: { path: `${STATE_DIR}/`, note: "in no area" },
        agent: { title: "Agent", detail: "Ada · fenced to support/", branch: "its own branch", lands: "landed after review" },
        neighbours: { names: ["billing-ops", "research"], detail: "own container, own volumes", wall: "Nothing crosses" },
    },
    lanes: [
        {
            heading: "The sandbox is the wall. An area is a lane.",
            body: "Two sandboxes are separate containers with separate files, and nothing in one can reach the other. Areas divide one sandbox between people who work together. When access narrows a person's folders, requests outside them are refused and the turn runs fenced with nothing else of the tree on disk, so even a command the agent writes itself finds nothing of the rest there. No box splits the network: fenced and jailed turns share the sandbox's network and loopback, including services other conversations run there, such as a dev server or database. The optional `internet-only` egress fence blocks the LAN, host and private ranges, but not the internet. If someone must never see the rest of a workspace, give them a sandbox of their own that holds only what they may see.",
        },
        {
            heading: "The sandbox's own configuration is never in an area",
            body: "No area can include the sandbox's settings or its public outbox. So a grant below maintainer can never reach the files that decide what agents may do, who is invited, or what gets published.",
        },
        {
            heading: "Maintainers and the owner are not fenced",
            body: "An unfenced turn for the owner or a Full access maintainer runs as root in the container. It can read the daemon's files, including the vault and /history. Limits on a maintainer's agent access are rules for a trusted operator, not a boundary. A house rule that allows private conversations, or an existing private conversation, puts root-mode turns in the whole-workspace jail too.",
        },
        {
            heading: "Turns for people below Full access run in the whole-workspace jail",
            body: "When a turn acts for someone other than the owner or a Full access member, and no area fence applies, bubblewrap runs it as uid 1000 in its own PID namespace. It can see every workspace folder and the repositories' git, but not /history, workspace secrets or identity files, or other runtimes' stores. The same jail also applies to root-mode turns when private-conversation rules require it. Only Claude Code runs in this jail; other runtimes are refused. The jail cannot change a repository's git configuration, hooks or links, and the daemon's own git runs no repository hooks. It is still not a hard boundary: it shares the container's network with the daemon, and the daemon's git still trusts a repository the agent creates during the turn. Someone who must never reach this sandbox's credentials needs a sandbox of their own.",
        },
    ],
    label:
        "Four nested boxes. The machine runs Docker and holds several sandboxes, each with its own container and volumes, and nothing crosses between them. " +
        "A sandbox is one project's container: its repositories, the tools its image provides, its accounts and roles, shared by the people and agents working in it. A tool the image lacks is added once the owner approves it. " +
        "Inside it a person's access chooses folders and the roles homed in them; no area means the whole workspace. The daemon checks every request. The owner holds no area and reaches every folder; the sandbox's own settings are in no area. " +
        "An agent works with the access of the people who asked for turns in its conversation. A narrowed area gives a turn only those folders; a turn for someone below Full access without an area fence runs in the whole-workspace jail, with the vault and history masked. Unfenced owner and Full access turns otherwise run as root in the container. The conversation's work stays on its own branch until it is reviewed and landed.",
};

/** What a sandbox holds, one row each in the Architecture figure. */
export type ArchitectureContent = "agent" | "workspace" | "capabilities" | "automations";

export interface ArchitectureScene {
    /** The figure's short name; `label` is its complete equivalent. */
    name: string;
    browser: { title: string; detail: string };
    /** Browser-to-sandbox traffic: through ingress on the public address, or loopback on the sandbox host. */
    tunnel: { title: string; note: string };
    /** Browser to platform: where the sandbox is. */
    signIn: string;
    /** Sandbox to platform: the address it dialled out for. */
    announce: string;
    /** The account API and ingress have separate roles; ingress can read routed traffic in memory. */
    platform: { title: string; holds: string; never: string };
    machine: { title: string; detail: string };
    sandbox: { title: string; detail: string };
    contents: readonly { id: ArchitectureContent; title: string; detail: string }[];
    /** Spoken equivalent of the whole figure: every box and every line in it. */
    label: string;
}

export const architectureScene: ArchitectureScene = {
    name: "Where intentic runs",
    browser: { title: "Your browser", detail: "chat, files, editor, terminals" },
    tunnel: { title: "private tunnel", note: "TLS ends at ingress" },
    signIn: "sign in",
    announce: "announces its URL",
    platform: { title: "intentic platform", holds: "account and sandbox directory", never: "API does not relay turns" },
    machine: { title: "Your machine", detail: "your PC, your server, or one we host" },
    sandbox: { title: "Sandbox", detail: "one container, many agents" },
    contents: [
        { id: "agent", title: "Agent", detail: "Claude, Codex, Grok" },
        { id: "workspace", title: "Workspace", detail: "repos, editor, terminals" },
        { id: "capabilities", title: "Connections", detail: "GitHub, databases, SSH, MCP" },
        { id: "automations", title: "Automations", detail: "schedules, webhooks, events" },
    ],
    label:
        "Your browser reaches a sandbox's public address over TLS through intentic's ingress. TLS ends there; ingress can read request contents in memory to route them and stores none of that traffic. The sandbox dials out over a private tunnel, so no inbound port is needed. " +
        "The sandbox runs on hardware you choose and holds the agent, the workspace, its capabilities and its automations. " +
        "The sandbox announces its URL to the platform API, and your browser uses that API for account sign-in and discovery; the API does not relay ordinary agent turns or connect to the daemon. " +
        "A browser on the sandbox host can use its local address, which resolves to loopback and skips ingress. The editor is served from app.intentic.dev, so a platform compromise could serve a modified editor regardless of the transport. " +
        "If you use a hosted sandbox, its container and files run on a machine intentic rents instead of hardware you provide.",
};
