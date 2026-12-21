import { STATE_DIR } from "@intentic/constants";
// The words of the two figures on /docs/architecture/: the system map (the platform, and the machine with its sandbox)
// and the four boxes an agent turn runs in, from the outside in. The page and the figures (`ArchitectureFigure.astro`,
// `SandboxingFigure.astro`) read from here, so a figure's names and the prose around it can't drift apart.
//
// Each layer says what it contains AND what enforces it. A diagram of nested boxes reads as "walls all the way down"
// unless something says which lines are walls and which are lanes: the figure draws a wall as an edge and a lane as a
// tint, and the page's "What the boxes do not split" lists what crosses them.

/** One of the four nested layers, outermost first. */
export interface SandboxingLayer {
    /** The page fragment the four-boxes table links to. */
    id: "machine" | "sandbox" | "area" | "agent";
    /** The box's short name: its boundary in the figure and its row in the table. */
    tab: string;
    /** What this layer is and does: the opening of the layer's section on the page. */
    body: string;
    /** What it holds, short enough to sit on one row of the four-boxes table. */
    holds: string;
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
    /** Spoken equivalent of the whole figure, for a reader who never sees it. Must name all four layers. */
    label: string;
}

export const sandboxingScene: SandboxingScene = {
    name: "The four boxes an agent turn runs in",
    layers: [
        {
            id: "machine",
            tab: "Machine",
            body: "Your laptop, a server you rent, or a machine intentic hosts. It runs Docker and provides processors, memory and disk. Several sandboxes can run on one machine, each in its own container with its own volumes.",
            holds: "Docker and several sandboxes, on your device or ours",
            keptBy: "Docker: separate containers, separate volumes",
        },
        {
            id: "sandbox",
            tab: "Sandbox",
            body: "One container where people and agents work on the same project with the same tools. Its image decides which tools exist. An agent can propose a tool, and it joins the image once the owner approves it.",
            holds: "Repositories, the tools in its image, skills, extensions, accounts and roles",
            keptBy: "the container, and the daemon inside it",
        },
        {
            id: "area",
            tab: "Area",
            body: "An area is a set of folders picked in a person's access. Holding none means the whole workspace. The daemon checks every file listing, read, write and search a person makes against their folders, and offers them only the roles homed inside those folders.",
            holds: "Chosen folders, the roles homed in them, and what the person may do there",
            keptBy: "the daemon, on every request",
        },
        {
            id: "agent",
            tab: "Agent",
            body: "A conversation keeps the areas of the people who ask it for turns, and a role can narrow them further. How far the turn is fenced depends on whose turn it is. Its edits go to the conversation's own branch.",
            holds: "Its allowed folders or the whole workspace, and its own branch",
            keptBy: "bubblewrap, for fenced and jailed turns",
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
    label:
        "Four nested boxes. The machine runs Docker and holds several sandboxes, each with its own container and volumes, and nothing crosses between them. " +
        "A sandbox is one project's container: its repositories, the tools its image provides, its accounts and roles, shared by the people and agents working in it. A tool the image lacks is added once the owner approves it. " +
        "Inside it a person's access chooses folders and the roles homed in them, and no area means the whole workspace. The daemon checks every request. The owner holds no area and reaches every folder. The sandbox's own settings are in no area. " +
        "An agent works with the access of the people who asked for turns in its conversation. A narrowed area gives a turn only those folders. A turn for someone below Full access without an area fence runs in the whole-workspace jail, with the vault and history masked. Unfenced owner and Full access turns otherwise run as root in the container. The conversation's work stays on its own branch until it is reviewed and landed.",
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
        "Your browser reaches a sandbox's public address over TLS through intentic's ingress. TLS ends there, so the ingress can read request contents in memory to route them. It stores none of that traffic. The sandbox dials out over a private tunnel, so no inbound port is needed. " +
        "The sandbox runs on hardware you choose and holds the agent, the workspace, its capabilities and its automations. " +
        "The sandbox announces its URL to the platform API, and your browser uses that API for account sign-in and discovery. The API does not relay ordinary agent turns or connect to the daemon. " +
        "A browser on the sandbox host can use its local address, which resolves to loopback and skips ingress. The editor is served from app.intentic.dev, so a platform compromise could serve a modified editor regardless of the transport. " +
        "If you use a hosted sandbox, its container and files run on a machine intentic rents instead of hardware you provide.",
};
