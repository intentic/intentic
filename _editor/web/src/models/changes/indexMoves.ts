import { sandboxShallowRef } from "@intentic/extension-api";
import { changeIsFrom } from "@intentic/sandbox-contract/schemas/git/git-scope";
import { type GitChange, isScratch, type RepoChanges, type WorkingChange } from "@intentic/sandbox-contract/schemas/git/git";
import { scopeKey, type ViewScope } from "../../app/workspaceScope";

// AN INDEX MOVE, SHOWN AS IT IS PRESSED. Staging a chip's or a row's files touches no file and is all but certain to
// go, yet the panel used to say so only once the daemon had staged them AND a scan of every repository had come back:
// 1 to 7 s of the owner's presses on 2026-12-22, with Commit greyed out through all of it. Each move is laid over the
// review here from its press until a read asked after it has answered, so the rows, the counts and Commit read as the
// index is about to be. Laid over, never written into the review: a read that comes back mid-move, still from before
// it, changes nothing on screen, and a move that fails is lifted off with nothing to undo.

/** The rows one path had, on either side of the index. */
interface RowSides {
    readonly staged?: GitChange;
    readonly unstaged?: GitChange;
}

export interface IndexMove {
    readonly repo: string;
    /** Into the index, or out of it. */
    readonly into: boolean;
    /** The rows it moves, by their path. */
    readonly paths: ReadonlySet<string>;
    /** Out of it: what a path's rows were before the chip took them, half-staged ones included; one not here moves whole. */
    readonly before?: ReadonlyMap<string, RowSides>;
    /**
     * Not a press but a commit of this index that has ended: what a read from before it says is still being committed is
     * not. `recorded` is one whose files that read still lists as staged; `settled` one refused, or already in the rows.
     */
    readonly commit?: `recorded` | `settled`;
}

// `git status` order: what git tracks by path, then what it does not.
const inOrder = (rows: readonly GitChange[], untrackedLast: boolean): GitChange[] => {
    const rank = (change: GitChange): number => (untrackedLast && change.status === `added` ? 1 : 0);
    return rows.toSorted((a, b) => rank(a) - rank(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
};
const joined = (held: readonly GitChange[], arriving: readonly GitChange[], untrackedLast: boolean): GitChange[] => {
    const there = new Set(held.map((change) => change.path));
    return inOrder([...held, ...arriving.filter((change) => !there.has(change.path))], untrackedLast);
};

// On its new side a row's diff compares other things, so the version it named on the old one is not its own.
const unversioned = ({ revision: _revision, ...change }: WorkingChange): GitChange => change;

const movedIn = (repo: RepoChanges, { paths }: IndexMove): RepoChanges => {
    const taken = repo.unstaged.filter((change) => paths.has(change.path)).map(unversioned);
    return taken.length === 0
        ? repo
        : { ...repo, staged: joined(repo.staged, taken, false), unstaged: repo.unstaged.filter((change) => !paths.has(change.path)) };
};
const movedOut = (repo: RepoChanges, { paths, before }: IndexMove): RepoChanges => {
    const taken = repo.staged.filter((change) => paths.has(change.path));
    if (taken.length === 0) {
        return repo;
    }
    const names = new Set(taken.map((change) => change.path));
    const sides = taken.map((change): RowSides => before?.get(change.path) ?? { unstaged: unversioned(change) });
    const rest = (rows: readonly GitChange[]): GitChange[] => rows.filter((change) => !names.has(change.path));
    return {
        ...repo,
        staged: joined(rest(repo.staged), sides.flatMap(({ staged }) => staged ?? []), false),
        unstaged: joined(rest(repo.unstaged), sides.flatMap(({ unstaged }) => unstaged ?? []), true),
    };
};

// The whole index went into the commit, the rows past the list's budget included.
const recordedOut = (repo: RepoChanges): RepoChanges => {
    const left = { ...repo, staged: [] };
    return repo.truncated === undefined ? left : { ...left, truncated: { ...repo.truncated, staged: 0 } };
};
const moved = (repo: RepoChanges, move: IndexMove): RepoChanges => {
    if (move.commit !== undefined) {
        return move.commit === `recorded` ? recordedOut(repo) : repo;
    }
    return move.into ? movedIn(repo, move) : movedOut(repo, move);
};

/** `repos` as `moves` will have left them, in the order they were pressed; a review that already shows one is unchanged by it. */
export const withMoves = (repos: readonly RepoChanges[], moves: readonly IndexMove[]): readonly RepoChanges[] =>
    moves.length === 0
        ? repos
        : repos.map((repo) =>
              moves.filter((move) => move.repo === repo.repo).reduce(moved, repo),
          );

// A move on screen: `went` is the tick it was done at, and only a read asked after that one shows it.
interface ShownMove extends IndexMove {
    went?: number;
}
const shown = sandboxShallowRef<ReadonlyMap<string, readonly ShownMove[]>>(() => new Map());
// Reads and finished moves on one clock, which only ever goes up; and the newest read answered, by copy. Not reactive on
// purpose: a read notes itself here just before its answer replaces the review, and lifting the move then, a frame ahead
// of the rows that say the same, would draw the review from before it.
let clock = 0;
const answered = new Map<string, number>();

const replace = (view: ViewScope, moves: readonly ShownMove[]): void => {
    shown.value = new Map([...shown.value, [scopeKey(view), moves]]);
};

/** The moves still laid over `view`'s review. Reactive to a move, and read again whenever the review is. */
export const movesIn = (view: ViewScope): readonly IndexMove[] => {
    const key = scopeKey(view);
    const seen = answered.get(key) ?? 0;
    const moves = shown.value.get(key) ?? [];
    return moves.length === 0 ? moves : moves.filter(({ went }) => went === undefined || went > seen);
};

/** Notes a read of `view`'s review as it is asked; the answer is noted by calling what this returns. */
export const readingReview = (view: ViewScope): (() => void) => {
    clock += 1;
    const asked = clock;
    return () => {
        const key = scopeKey(view);
        answered.set(key, Math.max(asked, answered.get(key) ?? 0));
    };
};

/** One press's moves on screen: over once their review has been read again, or taken off a repository that refused. */
export interface ShownMoves {
    readonly refused: (repo: string) => void;
    /** Done: they stay until a read asked from now on answers. */
    readonly went: () => void;
    /** Lifts whatever was never sent. */
    readonly lift: () => void;
}
export const showMoves = (view: ViewScope, moves: readonly IndexMove[]): ShownMoves => {
    const mine = moves.map((move): ShownMove => ({ ...move }));
    const standing = (keep: (move: ShownMove) => boolean): void => {
        const all = shown.value.get(scopeKey(view)) ?? [];
        replace(view, all.filter((move) => !mine.includes(move) || keep(move)));
    };
    // What earlier presses left that a read has since shown goes here, so the list never grows.
    replace(view, [...(movesIn(view) as readonly ShownMove[]), ...mine]);
    return {
        refused: (repo) => standing((move) => move.repo !== repo),
        went: () => {
            clock += 1;
            for (const move of mine) {
                move.went = clock;
            }
            standing(() => true);
        },
        lift: () => standing((move) => move.went !== undefined),
    };
};

/** A commit's own answer replaced `repo`'s row: whatever was laid over it before is in that answer or gone with it. */
export const settledBy = (view: ViewScope, repo: string): void => {
    replace(view, ((shown.value.get(scopeKey(view)) ?? []) as readonly ShownMove[]).filter((move) => move.repo !== repo || move.went === undefined));
};

/**
 * A commit of `repos` has ended: shown at once, until a read asked after it answers. The scan that
 * would say so takes seconds, through which the committed files stood listed and the press span on with nothing running.
 */
export const commitEndedIn = (view: ViewScope, repos: readonly string[], commit: NonNullable<IndexMove[`commit`]>): void =>
    showMoves(view, repos.map((repo) => ({ repo, into: false, paths: new Set<string>(), commit }))).went();

/** The repositories whose commit is known here to have ended since the review was last read. Reactive. */
export const commitsEndedIn = (view: ViewScope): ReadonlySet<string> => new Set(movesIn(view).flatMap((move) => (move.commit === undefined ? [] : [move.repo])));

// What a lit chip found at each path it took, by copy, repository and origin, as the daemon keeps it for the index itself
// (chip-staging.ts): clearing shows exactly that back. Forgotten by a reload, after which a cleared chip's rows move whole
// until the read says otherwise.
const lit = new Map<string, ReadonlyMap<string, RowSides>>();
const litKey = (view: ViewScope, repo: string, origin: string): string => JSON.stringify([scopeKey(view), repo, origin]);

/** Lighting `origin`'s chip in `repo`: its unstaged rows, scratch left out, go in. */
export const chipLit = (view: ViewScope, repo: RepoChanges, origin: string): IndexMove => {
    const from = (change: GitChange): boolean => changeIsFrom(change, origin, repo.origins ?? {});
    const staged = new Map(repo.staged.filter(from).map((change) => [change.path, change]));
    const unstaged = new Map(repo.unstaged.filter((change) => from(change) && !isScratch(change.path, repo.scratch ?? [])).map((change) => [change.path, change]));
    lit.set(
        litKey(view, repo.repo, origin),
        new Map([...new Set([...staged.keys(), ...unstaged.keys()])].map((path) => {
            const sides: { staged?: GitChange; unstaged?: GitChange } = {};
            const [index, tree] = [staged.get(path), unstaged.get(path)];
            if (index !== undefined) { sides.staged = index; }
            if (tree !== undefined) { sides.unstaged = tree; }
            return [path, sides];
        })),
    );
    return { repo: repo.repo, into: true, paths: new Set(unstaged.keys()) };
};

/** Clearing it: every staged row of the origin's goes back to what the chip found there. */
export const chipCleared = (view: ViewScope, repo: RepoChanges, origin: string): IndexMove => {
    const key = litKey(view, repo.repo, origin);
    const before = lit.get(key);
    lit.delete(key);
    const paths = new Set(repo.staged.filter((change) => changeIsFrom(change, origin, repo.origins ?? {})).map((change) => change.path));
    return before === undefined ? { repo: repo.repo, into: false, paths } : { repo: repo.repo, into: false, paths, before };
};
