// The shelves the daemon's groups (groups.ts) are read under, hand-written like them: neither their order nor their
// audience is in the contract.

/** The shelves the reference rail is built from, in reading order. */
export interface SpecShelf {
    /** Stable id, used as the shelf's key wherever one is needed. */
    name: string;
    /** The rail heading and the nav row's label. */
    label: string;
    /** Who arrives at this shelf and what they want: rendered under the label and in the nav menu. */
    audience: string;
}

export const SPEC_SHELVES: readonly SpecShelf[] = [
    {
        name: "agents",
        label: "Agents",
        audience: "Say something to an agent, watch it work, and decide what happens to what it wrote.",
    },
    {
        name: "workspace",
        label: "The workspace",
        audience: "The files and repos the agents work on, and the history of both.",
    },
    {
        name: "kit",
        label: "Agent setup",
        audience: "The instructions, characters and add-ons that decide how an agent behaves.",
    },
    {
        name: "connections",
        label: "Connected systems",
        audience: "The outside world: accounts, credentials, tunnels and the infrastructure you declared.",
    },
    {
        name: "models",
        label: "Models and accounts",
        audience: "Which models are available, whose subscription pays for them, and what has been spent.",
    },
    {
        name: "ship",
        label: "Ship and share",
        audience: "Checks before code leaves the machine, and the ways work reaches other people.",
    },
    {
        name: "daemon",
        label: "The sandbox itself",
        audience: "The daemon's own identity, its live event stream, and the record it keeps.",
    },
];
