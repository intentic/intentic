// The words of the camp drawing on /docs/machines/ (One machine, up close): one machine, the sandboxes on it, the agents
// in them, the role each reads and the projects they work on. `WorksiteFigure.astro` draws them, and this file is the only
// place the five are worded.
//
// THE PRODUCT WORD ALWAYS LEADS. The camp is a gloss and never a synonym: messaging.md licenses no second word for
// "sandbox", and a figure that renamed one would undo that everywhere it is read. Every `literal` below therefore has
// to survive its `drawnAs` being deleted.

/** One labelled part: the product's noun, the part of the camp it is drawn as, and what it is with no camp in it. */
export interface WorksitePart {
    /** The figure's highlight key, and the fragment (`#ws-<id>`) its label links to. */
    id: "machine" | "sandbox" | "agent" | "role" | "project";
    /** The product's own word, as the docs and the app write it. */
    word: string;
    /** What it is drawn as, in a few words. */
    drawnAs: string;
    /** The definition, with no camp in the sentence. */
    literal: string;
    /** The page that owns this word in full. */
    href: string;
}

export interface WorksiteScene {
    parts: readonly WorksitePart[];
    /** Spoken equivalent of the whole drawing, for a reader who never sees it. Must name every part. */
    label: string;
}

export const worksiteScene: WorksiteScene = {
    parts: [
        {
            id: "machine",
            word: "The machine",
            drawnAs: "the walled camp",
            literal: "The computer it all runs on: yours, a server, or one we host. One machine can run several sandboxes.",
            href: "/docs/machines/",
        },
        {
            id: "sandbox",
            word: "A sandbox",
            drawnAs: "a bay with a locked kit",
            literal: "The agents' own computer, in a Docker container. Two sandboxes on one machine share no files and no keys.",
            href: "/docs/sandbox/",
        },
        {
            id: "agent",
            word: "An agent",
            drawnAs: "a worker",
            literal: "It works on one conversation, in its own copy of the project. Several can work in one sandbox at once.",
            href: "/docs/agents/",
        },
        {
            id: "role",
            word: "A role",
            drawnAs: "the board in each bay",
            literal: "What an agent is told before it starts, and which accounts it signs in as. It gets no others.",
            href: "/docs/roles/",
        },
        {
            id: "project",
            word: "A project",
            drawnAs: "a building going up",
            literal: "A repository your agents work on. The work is done on a copy in the sandbox, then pushed to your Git host.",
            href: "/docs/workspace/",
        },
    ],
    label:
        "A carved relief of a building camp. The wall, the gate, the yard floor and the fire are the machine: one computer, giving power " +
        "and disk to all of it. Inside the wall stand three bays, and each bay is a sandbox with a locked kit of its own that no other bay " +
        "has a key to. The workers are agents: one in the first bay, two in the second, one in the third. The board hanging in each bay is " +
        "the role its workers read: filled pegs for the accounts it names, empty ones for those it leaves out. The buildings beyond the " +
        "wall are your projects, and a dotted line leads from each worker to the one it works on. One plot is pegged out with nobody on it.",
};
