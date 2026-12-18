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
            title: "Each person holds an area",
            body: "An area is a named set of folders. Access gives each person a tier and the areas they hold; holding no area means the whole workspace. The daemon checks every file listing, read, write and search a person makes against it. The roles a person may pick are the ones homed inside their area, each with its own accounts and powers; a guest talks only through those.",
            holds: ["Named folders", "Roles homed there", "A tier: what they may do"],
            keptBy: "the daemon, on every request",
        },
        {
            id: "agent",
            tab: "Agent",
            title: "An agent works with its person's access",
            body: "A conversation takes the areas of whoever started it and keeps them from its first turn. A role can narrow that further, never widen it. Each turn then runs in a box of its own inside the sandbox: an unprivileged user, its own processes, and a filesystem built from the folders it holds and the tools it needs, with no git history. The daemon commits its work to the conversation's own branch, where it waits until someone allowed to land it does.",
            holds: ["Its starter's areas", "Narrowed by its role", "Its own branch"],
            keptBy: "a per-turn sandbox: its own user, its own processes, only its folders on disk",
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
        agent: { title: "Agent", detail: "started by Ada", branch: "its own branch", lands: "landed after review" },
        neighbours: { names: ["billing-ops", "research"], detail: "own container, own volumes", wall: "Nothing crosses" },
    },
    lanes: [
        {
            heading: "The sandbox is the wall. An area is a lane.",
            body: "Two sandboxes are separate containers with separate files, and nothing in one can reach the other. Areas divide one sandbox between people who work together. A person's requests are refused outside their area, and their agent's turn runs with nothing else of the tree on disk, so even a command the agent writes itself finds nothing of the rest there. What an area doesn't split yet is the network: a fenced turn shares the sandbox's, including services other conversations run on it, such as a dev server or a database. If someone must never see the rest of a workspace, give them a sandbox of their own that holds only what they may see.",
        },
        {
            heading: "The sandbox's own configuration is never in an area",
            body: "No area can include the sandbox's settings or its public outbox. So a grant below maintainer can never reach the files that decide what agents may do, who is invited, or what gets published.",
        },
        {
            heading: "Maintainers and the owner are not fenced",
            body: "A maintainer holds the owner's operating authority: they read every credential and can drive every conversation. A folder fence on that tier would only be a line on a screen, so the daemon refuses to set one.",
        },
    ],
    label:
        "Four nested boxes. The machine runs Docker and holds several sandboxes, each with its own container and volumes, and nothing crosses between them. " +
        "A sandbox is one project's container: its repositories, the tools its image provides, its accounts and roles, shared by the people and agents working in it. A tool the image lacks is added once the owner approves it. " +
        "Inside it each person holds an area, a named set of folders plus the roles homed in them, enforced by the daemon on every request. The owner holds none and reaches every folder; the sandbox's own settings are in no area. " +
        "An agent works with the access of the person who started its conversation: each turn runs in its own box holding only that person's folders, and its work waits on its own branch until it is reviewed and landed.",
};

/** What a sandbox holds, one row each in the Architecture figure. */
export type ArchitectureContent = "agent" | "workspace" | "capabilities" | "automations";

export interface ArchitectureScene {
    /** The figure's short name; `label` is its complete equivalent. */
    name: string;
    browser: { title: string; detail: string };
    /** The direct command path, from the browser into the sandbox. */
    tunnel: { title: string; note: string };
    /** Browser to platform: where the sandbox is. */
    signIn: string;
    /** Sandbox to platform: the address it dialled out for. */
    announce: string;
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
    tunnel: { title: "private tunnel", note: "no open ports" },
    signIn: "sign in",
    announce: "announces its URL",
    platform: { title: "intentic platform", holds: "your identity and your sandbox's URL", never: "No code or commands" },
    machine: { title: "Your machine", detail: "your PC, your server, or one we host" },
    sandbox: { title: "Sandbox", detail: "one container, many agents" },
    contents: [
        { id: "agent", title: "Agent", detail: "Claude, Codex, Grok" },
        { id: "workspace", title: "Workspace", detail: "repos, editor, terminals" },
        { id: "capabilities", title: "Capabilities", detail: "GitHub, databases, SSH, MCP" },
        { id: "automations", title: "Automations", detail: "schedules, webhooks, events" },
    ],
    label:
        "intentic has two parts. Your browser connects directly to your sandbox through a private tunnel, with no ports to open. " +
        "The sandbox runs on hardware you choose and holds the agent, the workspace, its capabilities and its automations. " +
        "The sandbox announces its URL to the intentic platform, and your browser signs in there to find it. " +
        "The platform stores only your identity and the sandbox's URL. It does not receive your code, commands or credentials. " +
        "If you use a hosted sandbox, its container and files run on a machine intentic rents instead of hardware you provide.",
};
