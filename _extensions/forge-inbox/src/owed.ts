import { bumpsVersions } from "@intentic/sandbox-contract/state/fixes/version-bump";
import type { Item } from "./wire";

/* WHAT AN ITEM OWES THE READER, the one rule the badge, the view's sections and the agent's tool all count by, the rule
   Pipelines and Problems count by: a tile that stays red over work an agent is already doing teaches the reader to
   stop looking. So an item counts only when its next move is the reader's: an issue nobody is on, or whose agent gave it
   back; its agent waiting on an answer or a review; its fix landed and still to ship, or shipped and the issue still
   open; a pull request whose checks fail with nobody on it, whose review is asked of the connected account, or that is
   green and ready to merge. An agent at work, a draft, a pull request waiting on its author or on other people, an issue
   assigned to somebody else, and a failing run the Pipelines board already owes are shown, never counted. */

export type Owed =
    // An issue nobody is on.
    | `unowned`
    // Its agent ended without a fix.
    | `handed-back`
    // A pull request's checks fail and nobody is on it (only when the Pipelines board does not already show that run).
    | `checks`
    // Its agent waits on the reader: a question, a plan, a permission.
    | `answer`
    // A fix is held on its agent's branch, waiting to be reviewed and landed.
    | `held`
    // The fix is in the workspace or committed: commit and push it.
    | `ship`
    // The fix is pushed and the issue still open: close it, naming the commit.
    | `close`
    // A review asked of the connected account.
    | `review`
    // Green, mergeable, not a draft.
    | `merge`;

/** Whether an agent is on the item and the next move is its own. */
export const atWork = (item: Item): boolean => item.agent?.stance === `working` || item.agent?.stance === `waiting`;

export const owedOf = (item: Item): Owed | undefined => {
    if (item.lane === `closed`) {
        return undefined;
    }
    const stance = item.agent?.stance;
    if (atWork(item)) {
        return undefined;
    }
    if (stance === `needs-you`) {
        return `answer`;
    }
    if (stance === `ready`) {
        return `held`;
    }
    // Blocked: nobody is asked to look at what somebody was blocked for. Pressing an agent onto it stays in its row.
    if (item.blocked !== undefined) {
        return undefined;
    }
    if (item.kind !== `pull`) {
        if (item.fixedBy !== undefined) {
            return item.fixedBy.pushed ? `close` : `ship`;
        }
        if (stance === `landed`) {
            return `ship`;
        }
        if (item.lane !== `fix`) {
            return undefined;
        }
        return stance === `ended` ? `handed-back` : `unowned`;
    }
    // A pull request's review agent that ended or landed leaves the pull request where its own state puts it.
    switch (item.lane) {
        case `checks`:
            return `checks`;
        case `review`:
            return `review`;
        case `merge`:
            return `merge`;
        default:
            return undefined;
    }
};

// The owed kinds that are trouble rather than routine: what tints the badge a warning.
const TROUBLE: ReadonlySet<Owed> = new Set([`checks`, `answer`, `handed-back`]);

// A version bump that fails with no agent tried on it waits for the next one (version-bump.ts).
const failedBump = ({ pull, agent, labels }: Item, owes: Owed): boolean =>
    owes === `checks` && agent === undefined && pull !== undefined && (bumpsVersions(pull.head) || labels.includes(`dependencies`));

// A package that ships with a hole its advisory calls critical. Not a scanner's own critical: of 42 of those, 36 were
// dismissed as not real (server/alerts.ts).
const holed = ({ kind, alerts = [] }: Item, owes: Owed): boolean => kind === `dependabot` && owes === `unowned` && alerts.some(({ severity, dev }) => severity === `critical` && dev !== true);

// Somebody else's issue that nobody has started on (2026-12-31, the owner): they wait for an answer, and unless they may
// write to the repository no agent starts on it by itself (server/problems.ts), so filed with what can wait it is seen by
// nobody. Not the reader's own, which is a note to themselves, nor an app's, whose dashboard stays open for good.
const asked = ({ kind, own, bot }: Item, owes: Owed): boolean => kind === `issue` && owes === `unowned` && !own && bot !== true;

/** How bad an item is, which is also whether it can wait: danger for malware nobody is on; a warning for trouble (a failing
 *  check nobody is on, an agent waiting on an answer, one that gave an issue back, a critical hole in what ships) and for
 *  somebody else's issue nobody is on; the resting tone for the routine (the reader's own issue to start on, a review, a
 *  merge, a version bump that failed), and where nothing is owed. */
export const severityOf = (item: Item): `danger` | `warning` | `info` => {
    const owes = owedOf(item);
    if (owes === undefined || failedBump(item, owes)) {
        return `info`;
    }
    if (item.kind === `malware` && (owes === `unowned` || owes === `handed-back`)) {
        return `danger`;
    }
    return TROUBLE.has(owes) || holed(item, owes) || asked(item, owes) ? `warning` : `info`;
};

/** Whether the agent press takes the accent: for trouble only, since it repeats down the list. Not on an issue nobody has
 *  started on, whose words are somebody's to read before an agent acts on them. */
export const loudPress = (item: Item): boolean => {
    const owes = owedOf(item);
    return severityOf(item) !== `info` && (owes === `checks` || owes === `handed-back` || (owes === `unowned` && item.kind !== `issue`));
};

export interface Attention {
    readonly owed: number;
    // Agents at work on the rest: shown beside the count, never in it.
    readonly handled: number;
    readonly tone: `warning` | `info`;
}

/** The badge's reading: how many items owe the reader, how many agents are on the rest, and how loud to be: a warning for
 *  what cannot wait (severityOf), the resting tone for the routine. Never danger: Pipelines speaks for a broken main. */
export const attentionOf = (items: readonly Item[]): Attention => {
    let owed = 0;
    let handled = 0;
    let tone: Attention[`tone`] = `info`;
    for (const item of items) {
        const owes = owedOf(item);
        if (owes === undefined) {
            handled += atWork(item) ? 1 : 0;
            continue;
        }
        owed += 1;
        if (severityOf(item) !== `info`) {
            tone = `warning`;
        }
    }
    return { owed, handled, tone };
};

// An agent is in play while it works, waits, asks or holds a fix: no second press until it is done.
export const agentFree = (item: Item): boolean => item.agent === undefined || item.agent.stance === `ended` || item.agent.stance === `landed`;

/** Whether the agent press is the one an item's state asks for: an open issue nobody has fixed, a pull request to review
 *  or whose checks fail, and no agent in play on it. The row's button and the Inbox's read it alike. */
export const agentAsked = (item: Item): boolean => {
    if (item.lane === `closed` || item.blocked !== undefined || !agentFree(item)) {
        return false;
    }
    return item.kind !== `pull` ? item.lane === `fix` && item.fixedBy === undefined : item.lane === `review` || item.lane === `checks`;
};
