import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import type { GitPushes } from "@intentic/sandbox-contract/schemas/git/git-pushes";
import type { GitView } from "@intentic/sandbox-contract/schemas/git/git-view";
import type { GitActionResult, GitPublishFileResult } from "@intentic/sandbox-contract/schemas/git/git-history";
import { REMOTE_REPOS, writeFile } from "../../fixture/workspace";
import { demoState } from "../../states";
import { checkpoint } from "./checkpoints";
import { gitView, viewKey } from "./gitView";
import { addCommit, graphOf, isAncestor, moveHead, onlyIn, REMOTE, refsMoved, type Repo, tipOf } from "./gitGraph";
import { mergeOf, replay } from "./gitRewrite";

// The remote side of git against a simulated `origin`: fetch brings down what it holds, pull levels the branch onto it,
// a push runs as the daemon runs one (push-run.ts: started, answered at once, polled until it settles) at a pace a
// person can watch, and the remote takes it or refuses it the way a real one would. Tag pushes and the one-file publish
// go the same way. Ahead and behind move with every one of them.

/** How long a push takes, pre-push hook included: long enough to watch the row say it is pushing. */
const PUSH_MS = 2_800;
/** Why no push here runs its hook (`?hooks=`), as the daemon says it on the run; undefined where the hook runs. */
const hooksSkipped = demoState(`hooks`);
/** A network round trip for fetch, pull and a tag push. */
const NETWORK_MS = 900;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const remoteUrl = (id: string): string => {
    const project = REMOTE_REPOS.find((entry) => entry.repo === id);
    return project === undefined ? `${REMOTE}` : `${project.host}:${project.project}.git`;
};

const NO_REMOTE = `fatal: '${REMOTE}' does not appear to be a git repository`;

/** Brings the remote's branches down into the remote-tracking ones; answers whether anything moved. */
const fetchInto = (repo: Repo): boolean => {
    let moved = false;
    for (const [branch, sha] of repo.server) {
        moved ||= repo.fetched.get(branch) !== sha;
        repo.fetched.set(branch, sha);
    }
    return moved;
};

export const fetch = async (id: string): Promise<GitActionResult> => {
    const repo = graphOf(id);
    await wait(NETWORK_MS);
    if (!repo.hasRemote) {
        return { ok: false, reason: NO_REMOTE };
    }
    if (fetchInto(repo)) {
        refsMoved(id);
    }
    return { ok: true } as const;
};

// Fetch, then level the branch onto its upstream: a fast-forward, or the local commits replayed on top, or merged where they
// already hold a merge (the daemon's git/remote/remote.ts `pullRemote`), refused when both sides changed the same file.
export const pull = async (id: string): Promise<GitActionResult> => {
    const repo = graphOf(id);
    checkpoint(`user`, `before pull`);
    await wait(NETWORK_MS);
    const branch = repo.head.branch;
    const upstream = branch === undefined ? undefined : repo.upstreams.get(branch);
    if (branch === undefined || upstream === undefined) {
        return { ok: false, reason: branch === undefined ? `no branch checked out` : `${branch} has no upstream to pull from` };
    }
    fetchInto(repo);
    const theirs = repo.fetched.get(upstream.slice(REMOTE.length + 1));
    const head = tipOf(repo);
    if (theirs === undefined || isAncestor(repo, theirs, head)) {
        return { ok: true } as const;
    }
    if (isAncestor(repo, head, theirs)) {
        moveHead(repo, theirs, `pull: Fast-forward`);
    } else {
        const mine = onlyIn(repo, head, theirs);
        const merges = mine.some((commit) => commit.parents.length > 1);
        const tip = merges ? mergeOf(repo, head, theirs) : replay(repo, mine, theirs);
        if (tip === undefined) {
            return { ok: false, reason: `${branch} and ${upstream} conflict; ${merges ? `merge` : `rebase`} in a terminal to resolve them` };
        }
        moveHead(repo, tip, merges ? `pull: ${upstream}: Fast-forward` : `pull: replayed ${String(mine.length)} onto ${upstream}`);
    }
    refsMoved(id);
    return { ok: true } as const;
};

// Each copy's pushes are its own, as the daemon keeps a set per view: keyed by the copy, then the repository, with the
// copy each was pushed from for `git.pushes`.
const runKey = (id: string): string => `${viewKey()}\0${id}`;
const runs = new Map<string, PushRun>();
const pushedFrom = new Map<string, GitView | undefined>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

const idle = (repo: string): PushRun => ({ status: `idle`, repo, command: ``, output: `` });

// The remote's newer commits brought into the branch checked out, as a push the remote refused for want of them does by
// itself before it goes again (push-run.ts, follow-origin.ts `catchUp`): how many came in, or the files both sides
// changed. Undefined where nothing is tried: a push from another copy, or of a branch that is not checked out.
const caughtUp = (repo: Repo, branch: string, view: string): { readonly broughtIn: number } | { readonly clash: readonly string[] } | undefined => {
    const held = repo.server.get(branch);
    const head = tipOf(repo);
    if (view !== `` || repo.head.branch !== branch || held === undefined || !repo.upstreams.has(branch)) {
        return undefined;
    }
    fetchInto(repo);
    const theirs = onlyIn(repo, held, head);
    const tip = mergeOf(repo, head, held);
    if (tip === undefined) {
        const mine = new Set(onlyIn(repo, head, held).flatMap((commit) => commit.files.map((file) => file.path)));
        return { clash: [...new Set(theirs.flatMap((commit) => commit.files.map((file) => file.path)))].filter((path) => mine.has(path)) };
    }
    checkpoint(`user`, `before following ${REMOTE}/${branch} in ${repo.id}`);
    moveHead(repo, tip, `follow ${REMOTE}/${branch}: Fast-forward`);
    return { broughtIn: theirs.length };
};

// What the remote says to a push: it takes a branch whose tip descends from what it holds, and refuses the rest until
// they pull, as any forge does.
const settle = (repo: Repo, branch: string, running: PushRun, view: string): PushRun => {
    const held = repo.server.get(branch);
    const behind = held !== undefined && !isAncestor(repo, held, repo.branches.get(branch) ?? ``);
    const caught = behind ? caughtUp(repo, branch, view) : undefined;
    const tip = repo.branches.get(branch) ?? ``;
    const url = remoteUrl(repo.id);
    const hook = hooksSkipped === undefined ? `pre-push: checks passed\n` : ``;
    const finished = { ...running, finishedAt: Date.now() };
    if (held !== undefined && !isAncestor(repo, held, tip)) {
        const reason = `! [rejected] ${branch} -> ${branch} (fetch first)`;
        const output = `${hook}To ${url}\n ${reason}\nerror: failed to push some refs to '${url}'\nhint: Updates were rejected because the remote contains work that you do not\nhint: have locally. Pull before pushing again.\n`;
        const stopped = caught !== undefined && `clash` in caught ? caught.clash : undefined;
        return {
            ...finished,
            status: `failed`,
            exitCode: 1,
            output,
            refusedBy: `remote`,
            ...(stopped === undefined ? { reason } : { reason: `the remote has changes that clash with yours in ${stopped.join(`, `)}`, stoppedBy: { kind: `clash`, paths: [...stopped] } }),
        };
    }
    const fresh = held === undefined;
    const line = held === tip ? `Everything up-to-date` : fresh ? ` * [new branch]      ${branch} -> ${branch}` : `   ${(held ?? ``).slice(0, 7)}..${tip.slice(0, 7)}  ${branch} -> ${branch}`;
    repo.server.set(branch, tip);
    repo.fetched.set(branch, tip);
    if (!repo.upstreams.has(branch)) {
        repo.upstreams.set(branch, `${REMOTE}/${branch}`);
    }
    const tracking = fresh ? `branch '${branch}' set up to track '${REMOTE}/${branch}'.\n` : ``;
    const broughtIn = caught !== undefined && `broughtIn` in caught ? { broughtIn: caught.broughtIn } : {};
    return { ...finished, ...broughtIn, status: `passed`, exitCode: 0, output: `${hook}To ${url}\n${line}\n${tracking}` };
};

const refused = (id: string, reason: string): PushRun => {
    const now = Date.now();
    return { status: `error`, repo: id, command: `git push`, startedAt: now, finishedAt: now, output: ``, reason, sentBy: `push` };
};

/** POST /git/{repo}/push: starts the run and answers at once; a second start while one runs joins it. */
export const startPush = (id: string, branch: string | undefined) => {
    const repo = graphOf(id);
    const key = runKey(id);
    if (runs.get(key)?.status === `running`) {
        return { ok: true } as const;
    }
    const view = viewKey();
    pushedFrom.set(key, gitView());
    const name = branch ?? repo.head.branch;
    if (name === undefined || !repo.branches.has(name)) {
        runs.set(key, refused(id, name === undefined ? `no branch checked out` : `${name} is not a local branch`));
        return { ok: true } as const;
    }
    if (!repo.hasRemote) {
        runs.set(key, refused(id, `no remote configured`));
        return { ok: true } as const;
    }
    const command = `git ${hooksSkipped === undefined ? `` : `-c core.hooksPath=/dev/null `}push ${repo.upstreams.has(name) ? `` : `-u `}${REMOTE} ${name}`;
    const running: PushRun = { status: `running`, repo: id, command, startedAt: Date.now(), output: ``, sentBy: `push`, hooksSkipped };
    runs.set(key, running);
    timers.set(
        key,
        setTimeout(() => {
            timers.delete(key);
            runs.set(key, settle(repo, name, running, view));
            refsMoved(id);
        }, PUSH_MS),
    );
    return { ok: true } as const;
};

export const pushState = (id: string): PushRun => runs.get(runKey(id)) ?? idle(id);

/** Every copy's last push of each repository, running or settled (`git.pushes`); none before the first. */
export const everyPush = (): GitPushes => ({
    pushes: [...runs].map(([key, run]) => {
        const view = pushedFrom.get(key);
        return view === undefined ? { run } : { view, run };
    }),
});

/** Stops a push still going; nothing reaches the remote. A settled one is left as it settled. */
export const cancelPush = (id: string) => {
    const key = runKey(id);
    const timer = timers.get(key);
    const running = runs.get(key);
    if (timer !== undefined && running !== undefined) {
        clearTimeout(timer);
        timers.delete(key);
        runs.set(key, { ...running, status: `cancelled`, finishedAt: Date.now() });
    }
    return { ok: true } as const;
};

/** One tag to the remote, never every unpushed one. */
export const pushTag = async (id: string, name: string, remote: string): Promise<GitActionResult> => {
    const repo = graphOf(id);
    await wait(NETWORK_MS);
    if (!repo.hasRemote || remote !== REMOTE || !repo.tags.has(name)) {
        return { ok: false, reason: `push failed` };
    }
    repo.pushedTags.add(name);
    refsMoved(id);
    return { ok: true } as const;
};

const DEFAULT_BRANCH = `main`;

/** Write, commit that path alone, push: each step reported, a side branch or a missing remote said rather than raised. */
export const publishFile = async (id: string, path: string, content: string, message: string): Promise<GitPublishFileResult> => {
    const repo = graphOf(id);
    const branch = repo.head.branch;
    const steps = { wrote: false, committed: false, pushed: false, branch: branch ?? `HEAD`, defaultBranch: DEFAULT_BRANCH };
    if (branch !== DEFAULT_BRANCH) {
        return { ok: false, ...steps, reason: `on ${branch ?? `a detached HEAD`}, not ${DEFAULT_BRANCH}; switch to ${DEFAULT_BRANCH} to publish` };
    }
    writeFile(id === `root` ? path : `${id}/${path}`, content);
    const head = tipOf(repo);
    const made = addCommit(repo, { parents: head === `` ? [] : [head], subject: message, files: [{ path, after: content }] });
    moveHead(repo, made.sha, `commit: ${message}`);
    refsMoved(id);
    if (!repo.hasRemote) {
        return { ok: false, ...steps, wrote: true, committed: true, reason: `no remote configured` };
    }
    await wait(NETWORK_MS);
    const held = repo.server.get(branch);
    if (held !== undefined && !isAncestor(repo, held, made.sha)) {
        return { ok: false, ...steps, wrote: true, committed: true, reason: `the remote has commits this branch does not; pull, then publish again` };
    }
    repo.server.set(branch, made.sha);
    repo.fetched.set(branch, made.sha);
    refsMoved(id);
    return { ok: true, ...steps, wrote: true, committed: true, pushed: true };
};

