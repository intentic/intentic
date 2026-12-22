import type { LandConflictReason } from "@intentic/sandbox-contract/schemas/agents";
import { mapPool } from "@intentic/base/async";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { parentOfActor } from "../../auth/principal.js";
import { feedHeadSha, statusPaths } from "../../git/changes/changes.js";
import { onlyIgnoredAdditions } from "../../git/paths/ignored-paths.js";
import type { IsolatedAgent, RepoRecord } from "../registry/agents-store.js";
import { absorbedIn, anchorOf, carriesContent, portedInto } from "./agent-changes.js";
import { UNDERIVED } from "./rederive.js";
import { uncommittedAt } from "./patch/classify-delta.js";
import { agentBranchTips, type AgentTips } from "../../git/agent-refs.js";
import type { AgentWorktrees } from "../worktrees/worktrees.js";

// Whether an agent has an outstanding delta, asked of git live, not remembered from the last land: a stored verdict has
// no invalidation, so a hand-merge or another agent's land could leave a stale `conflict` pointing at nothing left to
// resolve. Turn lifecycle events (`error`, `interrupted`) stay persisted instead (agents-store.ts).

// `landed` and `idle` are both 'nothing outstanding' (the board's Finished lane): one reached main, one never had
// anything to land.
export type LandStanding = "conflict" | "ready" | "landed" | "idle";

// Fixed order, so a cache key built from a cause set is stable however the report listed its paths.
const CAUSES: readonly LandConflictReason[] = ["workspace", "diverged", "binary"];

// What a stored refusal still amounts to today. `stands` is the gate the verdict reads; `causes` is who can clear what
// is left, which the board needs to offer a press that can actually work.
interface Refusal {
    readonly stands: boolean;
    readonly causes: readonly LandConflictReason[];
}

const NOTHING: Refusal = { stands: false, causes: [] };

// One repo of a composition as this pass read it.
interface RepoShas {
    readonly composed: RepoRecord;
    readonly head: string | undefined;
    readonly tip: string | undefined;
    // The tip of the parent's branch in this repo, for a child whose parent this pass probes too. Held work its parent
    // brought in by hand may be there.
    readonly parentTip?: string | undefined;
}

export interface LandStandings {
    // The current verdict; `idle` for an agent no pass has reached yet, the same lane `landed` places a card in.
    readonly of: (id: string) => LandStanding;
    // Which causes of a refused land still hold, in report order; empty for every standing but `conflict`.
    readonly causesOf: (id: string) => readonly LandConflictReason[];
    // Fed the board alone: an archived agent's standing is stamped on its record as it is filed away (registry
    // archivedStanding), since this cache is memory and a restart empties it, so refreshing a fleet of them costs nothing.
    // Branch-backed only: a workspace conversation owns no ref, so it rests at `idle`. `missing` says whose landed work
    // has since left the main tree (landed-presence.ts): what a refused Land again is about (awayRefused).
    readonly refresh: (entries: readonly IsolatedAgent[], missing?: (id: string) => boolean) => Promise<boolean>;
    readonly forget: (ids: readonly string[]) => void;
}

// Every input to the verdict, not just the two shas: a land moves only `landedTip`, not HEAD or the tip, so keying on
// shas alone re-served a stale verdict right after a land. The refusal is keyed by what still stands, not by the stored
// report's presence: a `workspace` blocker the user has since cleared moves no sha, so nothing else here would notice.
const keyOf = (refusal: Refusal, away: boolean, repos: readonly RepoShas[]): string =>
    [
        refusal.stands ? `refused:${refusal.causes.join("+")}${away ? ":away" : ""}` : "-",
        ...repos.map(
            ({ composed, head, tip, parentTip }) => `${composed.repo}@${head ?? "-"}:${tip ?? "-"}:${composed.landedTip ?? "-"}:${composed.base}:${parentTip ?? "-"}`,
        ),
    ].join("|");

// Whether one path of the main checkout still holds uncommitted work; what a `workspace` blocker's premise amounts to.
type DirtyRead = (path: string) => boolean;

// One status read per repo turned into that question: every path the status names, both names of a rename, read as a
// land's own check reads them (classify-delta.ts dirtyPaths, uncommittedAt), kept per generation of the checkout
// (git/feed). A read that failed answers yes to everything: an unreadable tree is no proof the user's edits went, and
// clearing a refusal on no evidence is the failure this whole module guards.
const readDirty = async (main: string, git: GitRunner): Promise<DirtyRead> => {
    const listed = await statusPaths(main, git).catch(() => undefined);
    if (listed === undefined) {
        return () => true;
    }
    const paths = new Set(listed);
    return (path) => uncommittedAt(paths, path);
};

// Whether this agent's standing reads the main checkout's files at all: only a stored `workspace` blocker does, whose
// premise is the user's uncommitted edits (refusalOf). Every other input is a sha or the agent's own record, so a file
// changing moves nothing here for an agent without one.
export const standingReadsFiles = (entry: IsolatedAgent): boolean =>
    (entry.landing.conflicts ?? []).some((conflict) => conflict.paths.some((blocked) => blocked.reason === "workspace"));

// Which of a stored report's blockers still have their premise. `diverged` and `binary` are premised on the two shas
// this standing already keys on, so they stand until a land re-judges them; a `workspace` blocker is premised on the
// user's uncommitted edits, which move with nothing keyed here, so it is the one re-read live. A report with no paths
// at all is a repo the land could not reach, which nothing here can re-probe, so it stands.
// A premise, not a verdict: land itself is the only thing that decides whether a patch applies, and it re-judges on the
// next pass. Leaning towards clearing is deliberate — a wrong `ready` costs one refused land, which arms the report
// again, while a wrong `conflict` is the dead end this exists to end.
const refusalOf = async (entry: IsolatedAgent, dirtyAt: (repo: string, path: string) => Promise<boolean>): Promise<Refusal> => {
    const conflicts = entry.landing.conflicts ?? [];
    if (conflicts.length === 0) {
        return NOTHING;
    }
    const held = new Set<LandConflictReason>();
    let unreachable = false;
    for (const conflict of conflicts) {
        unreachable ||= conflict.paths.length === 0;
        for (const blocked of conflict.paths) {
            if (blocked.reason !== "workspace" || (await dirtyAt(conflict.repo, blocked.path))) {
                held.add(blocked.reason);
            }
        }
    }
    const causes = CAUSES.filter((cause) => held.has(cause));
    return { stands: unreachable || causes.length > 0, causes };
};

// The per-repo reads one pass shares across the whole fleet, each spawned at most once: a fleet sees the same workspace
// shas and the same branch-tip sweep, and the dirty read is reached only from a stored `workspace` blocker, so an
// ordinary board never pays for it at all. Each is also kept across passes per generation of the main checkout
// (git/feed), so a pass over repos nothing touched since spawns no git.
const passReaders = (worktrees: AgentWorktrees, git: GitRunner) => {
    const heads = new Map<string, Promise<string | undefined>>();
    const sweeps = new Map<string, Promise<AgentTips>>();
    const dirt = new Map<string, Promise<DirtyRead>>();
    const memo = <T>(cache: Map<string, Promise<T>>, repo: string, read: () => Promise<T>): Promise<T> => {
        let held = cache.get(repo);
        if (held === undefined) {
            held = read();
            cache.set(repo, held);
        }
        return held;
    };
    return {
        headOf: (repo: string): Promise<string | undefined> => memo(heads, repo, () => feedHeadSha(worktrees.mainDir(repo), git)),
        tipOf: async (repo: string, branch: string): Promise<string | undefined> =>
            (await memo(sweeps, repo, () => agentBranchTips(worktrees.mainDir(repo), git))).get(branch),
        dirtyAt: async (repo: string, path: string): Promise<boolean> =>
            (await memo(dirt, repo, () => readDirty(worktrees.mainDir(repo), git)))(path),
    };
};

// One agent's repos as a pass reads them, ref reads in the main repo either way: the shared object store covers a
// retired worktree too. `branches` holds each probed conversation's branch, so a child's parent among them is read as
// well. The parent is whoever started the child, not the checkout it was cut from, since a child on a runner is cut
// from the main line and still works for its parent.
const shasOf = (readers: ReturnType<typeof passReaders>, entry: IsolatedAgent, branches: ReadonlyMap<string, string>): Promise<RepoShas[]> => {
    const parent = parentOfActor(entry.identity.startedBy);
    const parentBranch = parent === undefined ? undefined : branches.get(parent);
    return Promise.all(
        entry.placement.repos.map(async (composed) => ({
            composed,
            head: await readers.headOf(composed.repo),
            tip: await readers.tipOf(composed.repo, entry.placement.branch),
            parentTip: parentBranch === undefined ? undefined : await readers.tipOf(composed.repo, parentBranch),
        })),
    );
};

// Whether the branch still carries content the main line has not absorbed, and whether it ever carried any: the two
// halves of "outstanding" that the stored refusal is only ever an explanation of. `refused`: a stored refusal stands,
// so the work may have been brought in by hand onto a main line that moved on, which only a merge can tell (absorbedIn).
// Asked of nothing else, since a refusal is the one verdict here nothing but a land re-judges: on 2026-10-20 a parent
// applied a held child's diff with `git apply -3`, landed, and the child read `conflict` (its parent's card with it)
// for good. A child's refused work is also read against its parent's branch, which is where a parent that brings it in
// by hand puts it. That reading accepts work edited on the way in (portedInto), so a parent that forgot `settle` no
// longer leaves the child calling the owner.
const repoOutstanding = async (
    worktrees: AgentWorktrees,
    placement: { readonly parent?: string | undefined },
    { composed, head, parentTip }: RepoShas,
    tip: string,
    git: GitRunner,
    refused: boolean,
): Promise<boolean> => {
    const main = worktrees.mainDir(composed.repo);
    // Both halves matter: a rebase can leave a branch ahead of an anchor that already holds all of it.
    const anchor = await anchorOf(placement, main, main, tip, composed.landedTip, composed.base, git);
    if (anchor === tip || !(await carriesContent(main, anchor, tip, git))) {
        return false;
    }
    // Rewriting main (a rebase, a force-push) drags the anchor back behind content main already holds, which would
    // re-offer the whole delta; measured against main's own tree instead, a tip main already holds has nothing left.
    // The review keeps listing those paths as absorbed, which is why this reading lives here and not in the anchor.
    if (head !== undefined && !(await carriesContent(main, head, tip, git))) {
        return false;
    }
    if (!refused) {
        return true;
    }
    if (head !== undefined && (await absorbedIn(main, anchor, head, tip, git))) {
        return false;
    }
    // A refused delta made solely of newly added files `main` now ignores (e.g. build output captured while a
    // `.gitignore` was absent) has nothing to land and must not keep the card stuck on "resolve" (GitHub issue #76).
    // allow(silent-catch): an unread answer keeps the work outstanding, the side no work is lost on.
    if (await onlyIgnoredAdditions(main, anchor, tip, UNDERIVED, git).catch(() => false)) {
        return false;
    }
    return !(parentTip !== undefined && (await portedInto(main, anchor, parentTip, tip, git)));
};

// One repo's half of the verdict is a function of shas alone (the anchor, tree comparisons and the merge read immutable
// objects), so a repo found with nothing outstanding is kept by them across passes: the agent's key above spans all its repos, and a main line moving in
// one repo used to re-read every repo of every agent composed over it (2026-11-05: `agents.standings` spawned 40k git
// processes in 13 h). Only a parent's presence matters to the anchor, not who it is. Bounded, oldest first out.
const REPO_DELTAS_KEPT = 4_096;

type RepoOutstanding = (placement: { readonly parent?: string | undefined }, shas: RepoShas, tip: string, refused: boolean) => Promise<boolean>;

const keptRepoOutstanding = (worktrees: AgentWorktrees, git: GitRunner): RepoOutstanding => {
    const kept = new Map<string, Promise<boolean>>();
    return (placement, shas, tip, refused) => {
        const { composed, head, parentTip } = shas;
        const key = [
            composed.repo,
            placement.parent === undefined ? "line" : "child",
            head ?? "-",
            tip,
            composed.landedTip ?? "-",
            composed.base,
            refused ? "refused" : "-",
            parentTip ?? "-",
        ].join("\u0000");
        const held = kept.get(key);
        if (held !== undefined) {
            return held;
        }
        const reading = repoOutstanding(worktrees, placement, shas, tip, git, refused);
        kept.set(key, reading);
        // Only "nothing outstanding" is kept. A git read that failed under load answers as content still there
        // (carriesContent, absorbedIn), so a kept yes could hold a card at ready for work that has landed until a sha
        // moved, where the next pass used to correct it; the repos this saves re-reading are the idle ones anyway.
        const forget = (): void => void (kept.get(key) === reading && kept.delete(key));
        void reading.then((outstanding) => {
            if (outstanding) {
                forget();
            }
        }, forget);
        for (const [oldest] of kept) {
            if (kept.size <= REPO_DELTAS_KEPT) {
                break;
            }
            kept.delete(oldest);
        }
        return reading;
    };
};

const deltaOf = async (
    placement: { readonly parent?: string | undefined },
    repos: readonly RepoShas[],
    refused: boolean,
    outstandingIn: RepoOutstanding,
): Promise<{ outstanding: boolean; produced: boolean }> => {
    let outstanding = false;
    let produced = false;
    for (const shas of repos) {
        const { composed, tip } = shas;
        if (tip === undefined) {
            continue; // The branch is gone: nothing of this agent's is left in this repo.
        }
        // Asked of the branch: hand-merged work shows here though it never landed via `landedTip`.
        produced ||= tip !== composed.base;
        // One outstanding repo settles it; the rest are not read.
        outstanding ||= await outstandingIn(placement, shas, tip, refused);
    }
    return { outstanding, produced };
};

// A refusal with nothing outstanding past the last land, over landed work that has since left the main tree: the
// verdict of a Land again (the `cumulative` span, from base), which a moved main line refused. Measured from the last
// land's tip the branch owes nothing, so without this the refusal sat on a Finished card offering the same Land again,
// and never the Resolve that clears it: the agent's rebase moves its tip off the landed one, and the next land carries
// the whole of it again. Ends as its premise does: the work back in the tree, or a land that runs to a new verdict.
const awayRefused = (refusal: Refusal, away: boolean): boolean => refusal.stands && away;

interface Verdict {
    readonly standing: LandStanding;
    readonly causes: readonly LandConflictReason[];
}

// One card's verdict as last read, what it was read from, and the pass that read it or found it unchanged.
interface Reading extends Verdict {
    readonly key: string;
    pass: number;
}

// The report explains a refusal, it does not create one: nothing outstanding, nothing to be about. Causes ride only their
// own verdict: a report that outlived its delta says nothing about the card.
const verdictOf = (refusal: Refusal, outstanding: boolean, produced: boolean): Verdict => {
    if (!outstanding) {
        return { standing: produced ? "landed" : "idle", causes: [] };
    }
    return refusal.stands ? { standing: "conflict", causes: refusal.causes } : { standing: "ready", causes: [] };
};

// Agents probed at once: each is a handful of short git reads, and a board after a restart probes every live one.
const PROBES = 8;

export const createLandStandings = (worktrees: AgentWorktrees, git: GitRunner = defaultGit): LandStandings => {
    // `pass` is the refresh a reading came from: a land reads its own card while a pass over the board that began before
    // it is still reading (agents-registry.ts recordLanded), and that pass must not put the older reading back over it.
    const cache = new Map<string, Reading>();
    let passes = 0;
    // Files a card's reading unless a later pass has read it since; answers whether the card says something else for it.
    const keep = (id: string, reading: Reading): boolean => {
        const cached = cache.get(id);
        if (cached !== undefined && cached.pass > reading.pass) {
            return false;
        }
        cache.set(id, reading);
        return cached?.standing !== reading.standing || cached.causes.join("+") !== reading.causes.join("+");
    };
    const outstandingIn = keptRepoOutstanding(worktrees, git);
    return {
        of: (id) => cache.get(id)?.standing ?? "idle",
        causesOf: (id) => cache.get(id)?.causes ?? [],
        forget: (ids) => {
            for (const id of ids) {
                cache.delete(id);
            }
        },
        refresh: async (entries, missing = () => false) => {
            passes += 1;
            const pass = passes;
            const readers = passReaders(worktrees, git);
            const branches = new Map(entries.map((entry) => [entry.id, entry.placement.branch]));
            let moved = false;
            await mapPool(entries, PROBES, async (entry) => {
                const shas = await shasOf(readers, entry, branches);
                const refusal = await refusalOf(entry, readers.dirtyAt);
                const away = missing(entry.id);
                const key = keyOf(refusal, away, shas);
                const known = cache.get(entry.id);
                if (known?.key === key) {
                    known.pass = Math.max(known.pass, pass);
                    return;
                }
                const delta = await deltaOf(entry.placement, shas, refusal.stands, outstandingIn);
                const verdict = verdictOf(refusal, delta.outstanding || awayRefused(refusal, away), delta.produced);
                moved = keep(entry.id, { key, ...verdict, pass }) || moved;
            });
            return moved;
        },
    };
};
