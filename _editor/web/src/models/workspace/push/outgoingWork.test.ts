import type { RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { outgoingWork, syncable, unpublished } from "./outgoingWork";

// The rule the rail tile, workspace banner and review panel share: a clean tree isn't the same as nothing to do.
type Remote = NonNullable<RepoChanges["remote"]>;
const repo = (remote?: Remote, over: Partial<RepoChanges> = {}): RepoChanges => ({ repo: `intentic`, conflicted: [], staged: [], unstaged: [], ...(remote === undefined ? {} : { remote }), ...over });
const tracked = (ahead: number, behind = 0): Remote => ({ remote: `origin`, branch: `main`, upstream: `origin/main`, ahead, behind });

it.each<[string, RepoChanges[], ReturnType<typeof outgoingWork>]>([
    [`level with its upstream`, [repo(tracked(0))], undefined],
    // `behind` is only as fresh as the last fetch, so it is never announced.
    [`only behind`, [repo(tracked(0, 7))], undefined],
    [`with nowhere to send`, [repo()], undefined],
    // The daemon names no branch for an unborn one (a clone of an empty repository) or a detached HEAD.
    [`on a branch with no commit yet`, [repo({ remote: `origin`, ahead: 0, behind: 0 })], undefined],
    [`git could not scan`, [repo(tracked(4), { error: `not a git repository` })], undefined],
    [`on a branch never published`, [repo({ remote: `origin`, branch: `feature`, ahead: 0, behind: 0 })], { commits: 0, repos: 1, publish: true }],
    [`ahead, summed over two`, [repo(tracked(2)), repo(tracked(3, 9))], { commits: 5, repos: 2, publish: false }],
])(`what a repo %s owes its remote`, (_, repos, owed) => {
    expect(outgoingWork(repos)).toEqual(owed);
});

it(`offers a purely local repo neither a push nor a publish`, () => {
    expect([syncable(repo()), unpublished(repo())]).toEqual([false, false]);
});
