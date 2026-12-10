import { type AccountGraph, type GraphEdge, type GraphSandbox, YOU_ID } from "./accountGraph";

// ONE THING'S TIES, IN THE ORDER A READER ASKS ABOUT THEM: for a sandbox, what its agents reach out to, then who reaches
// in, then where it runs; for a computer or a server, which sandboxes reach it, then which run on it; for the account,
// the sandboxes it is in. The words are the view's (accessMapWords.ts); this only says which tie is which.

export type TieVerb = `in` | `handsTo` | `reaches` | `signsIn` | `takesFrom` | `runsOn` | `reachedFrom` | `signedInFrom` | `hosts`;

export interface Tie {
    readonly verb: TieVerb;
    readonly edge: GraphEdge;
    /** The node at the tie's other end. */
    readonly other: string;
}

const ORDER: readonly TieVerb[] = [`in`, `handsTo`, `reaches`, `signsIn`, `takesFrom`, `runsOn`, `reachedFrom`, `signedInFrom`, `hosts`];

const outward = (edge: GraphEdge): TieVerb | undefined => {
    switch (edge.kind) {
        case `member`:
            return `in`;
        case `link`:
            return `handsTo`;
        case `device`:
            return `reaches`;
        case `server`:
            return `signsIn`;
        case `runs`:
            return `runsOn`;
        default:
            return undefined;
    }
};

const inward = (edge: GraphEdge): TieVerb | undefined => {
    switch (edge.kind) {
        case `link`:
            return `takesFrom`;
        case `device`:
            return `reachedFrom`;
        case `server`:
            return `signedInFrom`;
        case `runs`:
            return `hosts`;
        default:
            // The account's way into a sandbox is said on the account, not as something reaching the sandbox.
            return undefined;
    }
};

export const tiesOf = (graph: AccountGraph, id: string): Tie[] => {
    const ties: Tie[] = [];
    for (const edge of graph.edges) {
        const out = edge.from === id ? outward(edge) : undefined;
        const into = edge.to === id && id !== YOU_ID ? inward(edge) : undefined;
        if (out !== undefined) {
            ties.push({ verb: out, edge, other: edge.to });
        }
        if (into !== undefined) {
            ties.push({ verb: into, edge, other: edge.from });
        }
    }
    return ties.sort((a, b) => ORDER.indexOf(a.verb) - ORDER.indexOf(b.verb));
};

// WHERE A SANDBOX RUNS, AS A WAY TO MOVE IT (2026-12-10). A `runs` tie onto one of the owner's computers opens Devices ▸
// Placement, where the sandbox can be carried to another; the map itself stays read-only. Only for a sandbox of the
// reader's own on a computer (a cloud sandbox moves nowhere from there, and someone else's is not the reader's to move),
// and in that sandbox, since its Devices view is sure to list the computer it runs on.

const ownSandbox = (graph: AccountGraph, id: string): GraphSandbox | undefined => {
    const node = graph.nodes.get(id);
    return node !== undefined && `standing` in node && node.standing === `yours` && node.sandboxId !== undefined ? node : undefined;
};

const onComputer = (graph: AccountGraph, id: string): boolean => {
    const node = graph.nodes.get(id);
    return node !== undefined && !(`standing` in node) && node.kind === `computer`;
};

/** The sandbox whose Devices ▸ Placement a `runs` tie opens, by its platform id; undefined where the tie offers none. */
export const placementSandbox = (graph: AccountGraph, edge: GraphEdge): string | undefined =>
    edge.kind === `runs` && onComputer(graph, edge.to) ? ownSandbox(graph, edge.from)?.sandboxId : undefined;

/** The same from the computer's side: the first of the reader's own sandboxes that runs on it. */
export const computerPlacementSandbox = (graph: AccountGraph, id: string): string | undefined =>
    graph.edges.filter((edge) => edge.to === id).map((edge) => placementSandbox(graph, edge)).find((sandbox) => sandbox !== undefined);
