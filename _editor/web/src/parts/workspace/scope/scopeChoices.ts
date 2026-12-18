import type { FleetLane } from "../../../models/agent-status/agentStatus-lanes";
import { cardKey, foldChildren, nest, startersIn, type TrayLine } from "../../../models/fleet/board/childFold";
import { type FleetAgent, laneGroups } from "../../../models/fleet/useAgents-fleet";

// What the scope switcher lists: every conversation in this sandbox that has a private copy to show, folded into
// families the way the board folds them (childFold.foldChildren): a conversation another one started rides under the
// card it rides on /agents, a step in, and one a rider started a step further (childFold.nest), each card in the lane
// its family stands in there. Inside a lane the order is the switcher's own, latest activity first, a family dated by its
// latest member, since the copy someone reaches for is nearly always one that just did something; the board orders
// Active by when each turn started, which would bury the newest. Each lane folds to a few cards and each family to its
// latest few copies, because a busy sandbox holds dozens of copies (one per conversation ever run, a failed fan-out's
// children all at once) and a list that long was the switcher's whole problem. A search reaches every copy, folded or
// not, and the copy on screen is always listed.

/** Cards a folded lane shows: the board's own Finished window, enough to see the latest without scrolling. */
export const SCOPE_WINDOW = 6;

/** Copies a folded family shows under its card. */
export const FAMILY_WINDOW = 3;

/** One line of a lane: a copy, as many steps in as the board nests it, or the press that unfolds a family. */
export type ScopeRow =
    | { readonly kind: `copy`; readonly agent: FleetAgent; readonly depth: number }
    | { readonly kind: `more`; readonly family: string; readonly hidden: number };

export interface ScopeGroup {
    readonly lane: FleetLane;
    readonly rows: readonly ScopeRow[];
    /** Every copy filed in this lane, folded ones included. */
    readonly total: number;
    /** Cards past the fold. Zero while searching, and once the lane is unfolded. */
    readonly hidden: number;
}

const LANES: readonly FleetLane[] = [`attention`, `active`, `finished`];

/** This sandbox's conversations with a checkout to switch to: no branch means no copy, and another box's copy is not this tree's. */
export const switchableCopies = (fleet: readonly FleetAgent[]): FleetAgent[] =>
    fleet.filter((agent) => agent.branch !== undefined && agent.sandboxId === undefined);

/** Whether a copy answers a typed query: every word of it somewhere in the title or branch, case aside. */
export const copyMatches = (agent: Pick<FleetAgent, "title" | "branch">, query: string): boolean => {
    const words = query
        .toLowerCase()
        .split(/\s+/u)
        .filter((word) => word !== ``);
    const haystack = `${agent.title ?? ``} ${agent.branch ?? ``}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
};

const byLatest =
    (at: (agent: FleetAgent) => number) =>
    (a: FleetAgent, b: FleetAgent): number =>
        at(b) - at(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const latestFirst = byLatest((agent) => agent.updatedAt);

// A card's line, then its riders': the latest few (and the copy on screen) unless the family is open, nested as the
// board's tray nests them, a step in under the card and one more under the rider that started them.
const familyRows = (
    card: FleetAgent,
    riders: readonly FleetAgent[],
    fold: { readonly open: boolean; readonly current: string | undefined },
): ScopeRow[] => {
    const latest = riders.toSorted(latestFirst);
    const shown = fold.open ? latest : latest.filter((rider, index) => index < FAMILY_WINDOW || rider.id === fold.current);
    const lines = new Map<string, TrayLine>();
    const nested = nest(shown, startersIn(riders), lines);
    const hidden = latest.length - shown.length;
    return [
        { kind: `copy`, agent: card, depth: 0 },
        ...nested.map((rider): ScopeRow => ({ kind: `copy`, agent: rider, depth: 1 + (lines.get(rider.id)?.depth ?? 0) })),
        ...(hidden > 0 ? [{ kind: `more`, family: cardKey(card), hidden } as const] : []),
    ];
};

export const scopeGroups = (
    copies: readonly FleetAgent[],
    {
        current,
        query = ``,
        unfolded = new Set(),
        opened = new Set(),
    }: {
        readonly current: string | undefined;
        readonly query?: string;
        readonly unfolded?: ReadonlySet<FleetLane>;
        /** Families unfolded past their fold, by their card's cardKey. */
        readonly opened?: ReadonlySet<string>;
    },
): ScopeGroup[] => {
    const searching = query.trim() !== ``;
    const matching = searching ? copies.filter((agent) => copyMatches(agent, query)) : copies;
    // Folded among the copies listed: a child whose parent has no copy here, or did not answer the query, is a card.
    const fold = foldChildren(laneGroups(matching));
    const ridersOf = (card: FleetAgent): readonly FleetAgent[] => fold.children.get(cardKey(card)) ?? [];
    const familyAt = (card: FleetAgent): number => Math.max(card.updatedAt, ...ridersOf(card).map((rider) => rider.updatedAt));
    const holdsCurrent = (card: FleetAgent): boolean => card.id === current || ridersOf(card).some((rider) => rider.id === current);
    return LANES.map((lane): ScopeGroup => {
        const cards = fold.lanes[lane].toSorted(byLatest(familyAt));
        const total = cards.reduce((sum, card) => sum + 1 + ridersOf(card).length, 0);
        // The lane's head, plus the family holding the copy on screen where the order puts it when it falls past the fold.
        const shown = searching || unfolded.has(lane) ? cards : cards.filter((card, index) => index < SCOPE_WINDOW || holdsCurrent(card));
        const rows = shown.flatMap((card) => familyRows(card, ridersOf(card), { open: searching || opened.has(cardKey(card)), current }));
        return { lane, rows, total, hidden: cards.length - shown.length };
    }).filter((group) => group.rows.length > 0);
};

// BRANCHES: what else the switcher offers besides the copies, one list per repository. The shared checkout stays on its
// main line, so another branch is looked at here (read from a checkout the daemon keeps of it) or started from, never
// switched to. Each repository's local branches and the remotes' ones it has no local for, newest first, leaving out the
// main line (the shared workspace itself, the list's first row) and the agents' own `agent/*` branches (their copies,
// listed under the lanes). A remote-only branch goes by its short name: the daemon makes the local one when it is needed.

/** Branches a folded repository shows before "Show more". */
export const BRANCH_WINDOW = 5;

/** One branch of one repository, as the switcher offers it. */
export interface BranchChoice {
    readonly repo: string;
    readonly branch: string;
    /** When its tip was committed, in milliseconds. */
    readonly at: number;
    /** The remote it was seen on, when it is only there. */
    readonly remote?: string;
}

export interface BranchGroup {
    readonly repo: string;
    readonly branches: readonly BranchChoice[];
    /** Branches past the fold. Zero while searching, and once the repository is unfolded. */
    readonly hidden: number;
}

/** The one remote whose branches the daemon takes by their short name. */
const STARTABLE_REMOTE = `origin`;

/** The prefix every conversation's own branch carries (the daemon's `agent/<id>`). */
const AGENT_BRANCH_PREFIX = `agent/`;

interface Listing {
    readonly branches: readonly { readonly name: string; readonly current: boolean; readonly at: number }[];
    readonly remotes: readonly { readonly remote: string; readonly branch: string; readonly at: number }[];
}

/** A repository's branches as choices: locals and remote-only ones, main line and agents' branches left out. */
export const branchChoices = (repo: string, listing: Listing, mainBranch?: string): BranchChoice[] => {
    const current = listing.branches.find((branch) => branch.current)?.name;
    const offered = (name: string): boolean => !name.startsWith(AGENT_BRANCH_PREFIX) && name !== current && name !== mainBranch && name !== `HEAD`;
    const locals = new Set(listing.branches.map((branch) => branch.name));
    const choices: BranchChoice[] = listing.branches.filter((branch) => offered(branch.name)).map((branch) => ({ repo, branch: branch.name, at: branch.at }));
    // A remote-only branch is offered from `origin` alone: the daemon makes the local branch from origin's tip when it is
    // first viewed or started from (its branch-checkouts.ts), and a branch only another remote holds has none to make.
    const remoteOnly = new Map<string, BranchChoice>();
    for (const seen of listing.remotes) {
        if (seen.remote === STARTABLE_REMOTE && offered(seen.branch) && !locals.has(seen.branch) && !remoteOnly.has(seen.branch)) {
            remoteOnly.set(seen.branch, { repo, branch: seen.branch, at: seen.at, remote: seen.remote });
        }
    }
    return [...choices, ...remoteOnly.values()].toSorted((a, b) => b.at - a.at || (a.branch < b.branch ? -1 : a.branch > b.branch ? 1 : 0));
};

/** Whether a branch answers a typed query: every word of it somewhere in its name or its repository's. */
const branchMatches = (choice: Pick<BranchChoice, "repo" | "branch">, query: string): boolean => {
    const words = query
        .toLowerCase()
        .split(/\s+/u)
        .filter((word) => word !== ``);
    const haystack = `${choice.repo} ${choice.branch}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
};

/** The branches grouped by repository in the order given, each folded to its newest few unless searched or unfolded. */
export const branchGroups = (
    choices: readonly BranchChoice[],
    {
        current,
        query = ``,
        unfolded = new Set(),
    }: { readonly current: { readonly repo: string; readonly branch: string } | undefined; readonly query?: string; readonly unfolded?: ReadonlySet<string> },
): BranchGroup[] => {
    const searching = query.trim() !== ``;
    const repos = [...new Set(choices.map((choice) => choice.repo))];
    return repos
        .map((repo): BranchGroup => {
            const branches = choices.filter((choice) => choice.repo === repo && (!searching || branchMatches(choice, query)));
            if (searching || unfolded.has(repo)) {
                return { repo, branches, hidden: 0 };
            }
            // The newest few, plus the branch on screen where the order puts it when it falls past the fold.
            const isCurrent = (choice: BranchChoice): boolean => current?.repo === choice.repo && current.branch === choice.branch;
            const shown = branches.filter((choice, index) => index < BRANCH_WINDOW || isCurrent(choice));
            return { repo, branches: shown, hidden: branches.length - shown.length };
        })
        .filter((group) => group.branches.length > 0);
};
