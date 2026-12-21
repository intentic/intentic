// The words of the camp drawing on /docs/big-picture/ ("How it fits together"): one machine, the sandboxes on it, the
// roles that scope a turn and the projects agents are put on. `WorksiteFigure.astro` draws them, and the page reads the
// machine's and the sandbox's definitions from here too, so this file is the only place the four are worded.
//
// THE PRODUCT WORD ALWAYS LEADS. The camp is a gloss and never a synonym: messaging.md licenses no second word for
// "sandbox", and a figure that renamed one would undo that everywhere it is read. Every `literal` below therefore has
// to survive its `drawnAs` being deleted.

/** One labelled part: the product's noun, the part of the camp it is drawn as, and what it is with no camp in it. */
export interface WorksitePart {
    /** The figure's highlight key, and the fragment (`#ws-<id>`) its label links to. */
    id: "machine" | "sandbox" | "role" | "project";
    /** The product's own word, as the docs and the app write it. */
    word: string;
    /** What it is drawn as, in a few words. */
    drawnAs: string;
    /** The definition, with no camp in the sentence. */
    literal: string;
    /** The page that owns this word in full. */
    href: string;
    page: string;
}

export interface WorksiteScene {
    parts: readonly WorksitePart[];
    /** Spoken equivalent of the whole drawing, for a reader who never sees it. Must name all four parts. */
    label: string;
}

export const worksiteScene: WorksiteScene = {
    parts: [
        {
            id: "machine",
            word: "The machine",
            drawnAs: "the walled camp",
            literal:
                "The computer a sandbox runs on: your laptop, a server you own or rent, or a machine intentic hosts. It supplies processors, memory and disk. One machine can run several sandboxes that share nothing, and a sandbox can move to another machine and keep its address and name.",
            href: "/docs/move-sandbox/",
            page: "Move to another computer",
        },
        {
            id: "sandbox",
            word: "A sandbox",
            drawnAs: "a worker in a bay of its own",
            literal:
                "One workspace, kept for one project or one part of your life: its repositories, tools, keys, connections and agents, in a Docker container that keeps running after you close the screen. Two sandboxes share no files and no keys, and a sandbox reaches only what you connected to it.",
            href: "/docs/architecture/",
            page: "Architecture & security",
        },
        {
            id: "role",
            word: "A role",
            drawnAs: "the board in each bay",
            literal:
                "A card you write for one kind of work: which accounts a conversation on it signs in as, which folder it opens in, which repositories it carries, what it is told and which models it runs on. An account the card does not name is not in the turn at all. Which tools and folders the turn may touch is set in access, not on the card.",
            href: "/docs/autonomous-employees/#another-sandbox-or-another-role",
            page: "Another sandbox, or another role?",
        },
        {
            id: "project",
            word: "A project",
            drawnAs: "a building going up",
            literal:
                "A repository in the workspace. Any agent in the sandbox can be put on it, each on a branch of its own, and an agent started in a project wears that project's role unless you pick another. One of your sandboxes can claim a project, and your other sandboxes then send that project's problem reports to it.",
            href: "/docs/parallel-agents/",
            page: "Parallel agents",
        },
    ],
    label:
        "A carved relief of a building camp. The wall, the gate, the yard floor and the fire are the machine your work runs on: ground, " +
        "power and disk, deciding nothing. Inside the wall each sandbox is a worker in a bay of its own, with a locked kit at its feet that " +
        "no other bay has a key to. The board hanging in each bay is its role: the accounts it signs in as drawn as filled pegs beside the " +
        "empty ones it leaves out, and a line out to the project it works on. The buildings beyond the wall are your projects: one with one " +
        "worker on it, one with two, one with nobody, and one still pegged out on the ground.",
};
