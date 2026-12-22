import { resetSandboxScope } from "@intentic/extension-api";
import type { GitChange, RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { SHARED_SCOPE } from "../../app/workspaceScope";
import { chipCleared, chipLit, commitEndedIn, commitsEndedIn, type IndexMove, movesIn, readingReview, settledBy, showMoves, withMoves } from "./indexMoves";

// What the panel shows between a press that stages and the read that says it staged. It has to be the index as it is
// about to be, or Commit's count lies for a moment and the rows jump twice; and it has to survive a read that comes back
// from before the press, which a workspace being written to sends about once a second.

const row = (path: string, status: GitChange["status"] = `modified`, additions = 1): GitChange => ({ path, status, additions, deletions: 0 });
const repo = (over: Partial<RepoChanges>): RepoChanges => ({ repo: `root`, branch: `main`, conflicted: [], staged: [], unstaged: [], ...over });
const paths = (rows: readonly GitChange[]): string[] => rows.map((change) => change.path);
const after = (held: RepoChanges, ...moves: IndexMove[]): RepoChanges => withMoves([held], moves)[0]!;

beforeEach(() => resetSandboxScope());

test(`a lit chip's rows read as staged at once, its scratch and everyone else's left, and cleared they are back as they were`, () => {
    const held = repo({
        staged: [row(`half.ts`, `modified`, 3), row(`mine.ts`)],
        unstaged: [row(`agent.ts`), row(`half.ts`, `modified`, 9), row(`theirs.ts`), row(`new.ts`, `added`), row(`debug.log`, `added`)],
        origins: { "agent.ts": [`a1`], "half.ts": [`a1`], "new.ts": [`a1`], "debug.log": [`a1`], "theirs.ts": [`a2`] },
        scratch: [{ path: `debug.log`, reason: `byproduct` }],
    });
    const lit = after(held, chipLit(SHARED_SCOPE, held, `a1`));
    expect(paths(lit.staged)).toEqual([`agent.ts`, `half.ts`, `mine.ts`, `new.ts`]);
    expect(paths(lit.unstaged)).toEqual([`theirs.ts`, `debug.log`]);
    // A derived file the daemon staged for the chip meanwhile was not on either list when it was lit: it moves whole.
    const later = { ...lit, staged: [row(`derived.json`), ...lit.staged], origins: { ...lit.origins, "derived.json": [`a1`] } };
    const cleared = after(later, chipCleared(SHARED_SCOPE, later, `a1`));
    expect(cleared.staged).toEqual([row(`half.ts`, `modified`, 3), row(`mine.ts`)]);
    expect(paths(cleared.unstaged)).toEqual([`agent.ts`, `derived.json`, `half.ts`, `theirs.ts`, `debug.log`, `new.ts`]);
    expect(cleared.unstaged.find((change) => change.path === `half.ts`)?.additions).toBe(9);
});

test(`a chip this window never lit clears to unstaged whole, and a review that already shows a move is left alone`, () => {
    const held = repo({ staged: [row(`agent.ts`), row(`mine.ts`)], origins: { "agent.ts": [`a1`] } });
    const move = chipCleared(SHARED_SCOPE, held, `a1`);
    const cleared = after(held, move);
    expect([paths(cleared.staged), paths(cleared.unstaged)]).toEqual([[`mine.ts`], [`agent.ts`]]);
    expect(after(cleared, move)).toBe(cleared);
    const other = repo({ repo: `web`, unstaged: [row(`agent.ts`)] });
    expect(withMoves([other], [{ repo: `root`, into: true, paths: new Set([`agent.ts`]) }])).toEqual([other]);
});

test(`a move stays on the review through reads asked before it was done, and goes with the first one asked after`, () => {
    const move: IndexMove = { repo: `root`, into: true, paths: new Set([`a.ts`]) };
    const early = readingReview(SHARED_SCOPE);
    const shown = showMoves(SHARED_SCOPE, [move]);
    early();
    expect(movesIn(SHARED_SCOPE)).toHaveLength(1);
    // Asked while git was still staging: what it read may be from before.
    const during = readingReview(SHARED_SCOPE);
    shown.went();
    during();
    expect(movesIn(SHARED_SCOPE)).toHaveLength(1);
    // Nothing was left unsent, so there is nothing to lift.
    shown.lift();
    expect(movesIn(SHARED_SCOPE)).toHaveLength(1);
    readingReview(SHARED_SCOPE)();
    expect(movesIn(SHARED_SCOPE)).toHaveLength(0);
});

test(`a repository that refuses its move shows its rows as they stand again, the others keep theirs, and one never sent comes off whole`, () => {
    const moveOf = (name: string): IndexMove => ({ repo: name, into: true, paths: new Set([`a.ts`]) });
    const shown = showMoves(SHARED_SCOPE, [moveOf(`root`), moveOf(`web`)]);
    shown.refused(`root`);
    shown.went();
    expect(movesIn(SHARED_SCOPE).map((move) => move.repo)).toEqual([`web`]);
    showMoves(SHARED_SCOPE, [moveOf(`api`)]).lift();
    expect(movesIn(SHARED_SCOPE).map((move) => move.repo)).toEqual([`web`]);
    // Its commit's own answer is the row as it stands.
    settledBy(SHARED_SCOPE, `web`);
    expect(movesIn(SHARED_SCOPE)).toEqual([]);
});

// The scan that shows a commit takes seconds, and the review from before it lists what is already in history.
test(`a commit that ended empties its index and is not under way, until a read asked after it answers`, () => {
    const held = [repo({ staged: [row(`a.ts`)], unstaged: [row(`mine.ts`)], truncated: { staged: 40, unstaged: 2 } }), repo({ repo: `web`, staged: [row(`b.ts`)] })];
    const before = readingReview(SHARED_SCOPE);
    commitEndedIn(SHARED_SCOPE, [`root`], `recorded`);
    before();
    const [root, web] = withMoves(held, movesIn(SHARED_SCOPE));
    expect([paths(root!.staged), paths(root!.unstaged)]).toEqual([[], [`mine.ts`]]);
    expect(root!.truncated).toEqual({ staged: 0, unstaged: 2 });
    expect(paths(web!.staged)).toEqual([`b.ts`]);
    expect([...commitsEndedIn(SHARED_SCOPE)]).toEqual([`root`]);
    readingReview(SHARED_SCOPE)();
    expect(commitsEndedIn(SHARED_SCOPE).size).toBe(0);
});

test(`a commit git refused leaves its files staged, and is not under way either`, () => {
    commitEndedIn(SHARED_SCOPE, [`root`], `settled`);
    const held = repo({ staged: [row(`a.ts`)] });
    expect(withMoves([held], movesIn(SHARED_SCOPE))).toEqual([held]);
    expect([...commitsEndedIn(SHARED_SCOPE)]).toEqual([`root`]);
});
