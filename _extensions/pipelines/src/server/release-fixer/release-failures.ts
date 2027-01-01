import { ciFixBase, fixAttemptOf, latestFixAttempt } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { type CiOwnerStep, isPipelineInFlight, type PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { fixStance } from "@intentic/sandbox-contract/state/fix-stance";
import type { ReleaseAgent } from "../../backendRoutes.js";
import { isTagRef, releaseFailures, releaseKey } from "../../ciStreaks.js";
import { ownerStepOf } from "../../fixes/ciFixes.js";
import type { ReadEvidence } from "../ci-fix.js";
import { ownerSteps } from "../owner-steps/owner-steps.js";
import type { Repair } from "../repair.js";
import type { RepairStore } from "../repair-store.js";

/* A RELEASE THAT FAILED, AND THE RELEASES BEFORE IT (2027-01-01). Until then no agent started by itself on a release's run:
   a tag is no branch, so a failed `webstore publish` waited in the Inbox for a press. It now gets one as a failing branch
   does (branch-fixer.ts). But each release is a run of its own, so once per failure would not have held: that publish failed
   on one missing field of the store's dashboard for forty releases in a row, six a day, and each would have paid an agent to
   find the same field again.

   So a workflow's releases are one failure until one of them passes. What failed since is kept here, since the board's list
   holds a repository's newest few runs and the release before has left it by the time the next one fails. While a fix for an
   earlier release is still going, it holds the later ones. And where an earlier release's agent left the owner a step, a
   later release that names the same errors is that failure still: that agent speaks for it, step and all, and nobody is
   started. One that names others is a new failure, and gets an agent told of the earlier ones. */

type Releases = Awaited<ReturnType<RepairStore["releases"]>>;
type Kept = Releases[string][number];

// Release runs kept per workflow, newest first, beside any a later one failed the same as.
const RELEASES_KEPT = 20;

// A workflow's failed releases once `run` has been heard of.
const heardBy = (held: readonly Kept[], run: PipelineRun): readonly Kept[] => {
    if (run.status === "success") {
        return held.filter((each) => each.at > run.createdAt);
    }
    const own = held.find((each) => each.runId === run.runId);
    // Going again under the id it failed with: what it fails on this time is yet to be read.
    if (isPipelineInFlight(run.status) && own?.sameAs !== undefined) {
        const { sameAs: _before, ...rest } = own;
        return held.map((each) => (each === own ? rest : each));
    }
    if (run.status !== "failed" || own !== undefined) {
        return held;
    }
    const all = [{ runId: run.runId, branch: run.branch, at: run.createdAt }, ...held].toSorted((a, b) => b.at - a.at);
    return all.filter((each, index) => index < RELEASES_KEPT || all.some((other) => other.sameAs === each.runId));
};

/** The failed releases once these runs have been heard of, the same object when nothing moved. A fork's is never kept. */
export const withReleaseRuns = (releases: Releases, runs: readonly PipelineRun[]): Releases => {
    const next = new Map(Object.entries(releases));
    let moved = false;
    for (const run of runs.filter((each) => isTagRef(each.branch) && each.fork !== true).toSorted((a, b) => a.createdAt - b.createdAt)) {
        const key = releaseKey(run);
        const held = next.get(key) ?? [];
        const left = heardBy(held, run);
        if (left.length === held.length && left.every((each, index) => each === held[index])) {
            continue;
        }
        moved = true;
        if (left.length === 0) {
            next.delete(key);
        } else {
            next.set(key, [...left]);
        }
    }
    return moved ? Object.fromEntries(next) : releases;
};

/** The failed releases with `run` known to have failed on what the release of run `sameAs` did. */
export const withSameFailure = (releases: Releases, run: PipelineRun, sameAs: number): Releases => {
    const key = releaseKey(run);
    return { ...releases, [key]: (releases[key] ?? []).map((each) => (each.runId === run.runId ? { ...each, sameAs } : each)) };
};

// The errors a release's run named, without the one word two releases failing alike differ in: their version.
const errorsOf = ({ named }: Pick<ReadEvidence, "named">, tag: string): Set<string> => new Set(named.map((said) => said.replaceAll(tag.slice(1), "<version>")));

/** Whether two releases failed on the same thing: each names errors, and the same ones. */
export const sameFailure = (
    one: { readonly evidence: Pick<ReadEvidence, "named">; readonly branch: string },
    other: { readonly evidence: Pick<ReadEvidence, "named">; readonly branch: string },
): boolean => {
    const [errors, others] = [errorsOf(one.evidence, one.branch), errorsOf(other.evidence, other.branch)];
    return errors.size > 0 && errors.size === others.size && [...errors].every((said) => others.has(said));
};

export interface ReleasePicture {
    readonly releases: Releases;
    // The live roster, and every other conversation id the sandbox knows: the archive's.
    readonly roster: readonly AgentSummary[];
    readonly archivedIds: readonly string[];
}

// The fix attempts at a repository's release runs: every one made, and the live one that answers for the run.
const attemptsIn = ({ roster, archivedIds }: ReleasePicture, repo: string) => {
    const known = [...roster.map((agent) => agent.id), ...archivedIds];
    const baseOf = (runId: number): string => ciFixBase(repo, runId, known);
    return {
        baseOf,
        made: (runId: number): string[] => known.filter((id) => fixAttemptOf(baseOf(runId), id) !== undefined),
        live: (runId: number): AgentSummary | undefined => latestFixAttempt(baseOf(runId), roster)?.agent,
    };
};

// The releases of the run's workflow that failed before it, newest first.
const before = ({ releases }: Pick<ReleasePicture, "releases">, run: PipelineRun): readonly Kept[] =>
    (releases[releaseKey(run)] ?? []).filter((each) => each.runId !== run.runId && each.at <= run.createdAt);

/** The fix agent of an earlier release that speaks for this failed one: whose fix is still going, or whose step stands
 *  since this one failed on the same thing. Undefined once the run has had an agent of its own. `base` is the id that
 *  agent's attempts share. */
export const earlierReleaseAgent = (picture: ReleasePicture, run: PipelineRun): { readonly base: string; readonly agent: AgentSummary } | undefined => {
    const attempts = attemptsIn(picture, run.repo);
    if (attempts.made(run.runId).length > 0) {
        return undefined;
    }
    const sameAs = picture.releases[releaseKey(run)]?.find((each) => each.runId === run.runId)?.sameAs;
    const speaking = before(picture, run).find(({ runId }) => {
        const agent = attempts.live(runId);
        return agent !== undefined && (runId === sameAs || fixStance(agent).ongoing);
    });
    const agent = speaking === undefined ? undefined : attempts.live(speaking.runId);
    return speaking === undefined || agent === undefined ? undefined : { base: attempts.baseOf(speaking.runId), agent };
};

// A failed release an agent may start on: the id its attempts derive from, and who came before.
export interface ReleaseOwed {
    readonly id: string;
    readonly run: PipelineRun;
    // The fix agents put on the workflow's releases since one of them passed, by conversation id.
    readonly earlier: readonly string[];
    // The newest of those releases whose agent left a step that still stands: failing on the same thing, this one needs
    // that step and no agent.
    readonly stepFrom: Pick<Kept, "runId" | "branch"> | undefined;
}

/** The failed releases an agent may start on without a press, one candidate a workflow: the newest release run of it that
 *  failed. Left out: a fork's, one an agent was ever put on, one an earlier release's agent speaks for, one a newer
 *  release is already running, and one whose workflow had an agent on `tries` releases since it last passed. */
export const releasesOwed = (picture: ReleasePicture & { readonly runs: readonly PipelineRun[]; readonly steps: readonly CiOwnerStep[] }, tries: number): ReleaseOwed[] =>
    [...releaseFailures(picture.runs)].flatMap((run) => {
        const { baseOf, made, live } = attemptsIn(picture, run.repo);
        const newerGoing = picture.runs.some(
            (other) => isTagRef(other.branch) && isPipelineInFlight(other.status) && releaseKey(other) === releaseKey(run) && other.createdAt > run.createdAt,
        );
        const tried = before(picture, run).filter(({ runId }) => made(runId).length > 0);
        if (run.fork === true || newerGoing || tried.length >= tries || made(run.runId).length > 0 || earlierReleaseAgent(picture, run) !== undefined) {
            return [];
        }
        return [
            {
                id: baseOf(run.runId),
                run,
                earlier: tried.flatMap(({ runId }) => made(runId)),
                stepFrom: tried.find(({ runId }) => ownerStepOf(live(runId), picture.steps) !== undefined),
            },
        ];
    });

const pictureOf = async (repair: Pick<Repair, "daemon" | "store">): Promise<ReleasePicture> => {
    const [releases, roster, archivedIds] = await Promise.all([repair.store.releases(), repair.daemon.roster(), repair.daemon.archivedIds()]);
    return { releases, roster, archivedIds };
};

/** What is owed on releases now, with what the board's runs say of them kept first. */
export const releasesOwedNow = async (
    repair: Pick<Repair, "store">,
    { runs, roster, archivedIds }: { readonly runs: readonly PipelineRun[] } & Omit<ReleasePicture, "releases">,
    tries: number,
): Promise<ReleaseOwed[]> => {
    const [releases, steps] = await Promise.all([repair.store.changeReleases((current) => withReleaseRuns(current, runs)), ownerSteps(repair)]);
    return releasesOwed({ releases, roster, archivedIds, runs, steps }, tries);
};

/** Each failed release on the board that an earlier one's fix agent speaks for, as the board's runs read serves it. */
export const releaseAgents = async (repair: Pick<Repair, "daemon" | "store">, runs: readonly PipelineRun[]): Promise<ReleaseAgent[]> => {
    const failed = [...releaseFailures(runs)];
    if (failed.length === 0) {
        return [];
    }
    const picture = await pictureOf(repair);
    return failed.flatMap((run) => {
        const earlier = earlierReleaseAgent(picture, run);
        return earlier === undefined ? [] : [{ repo: run.repo, runId: run.runId, conversationId: earlier.agent.id }];
    });
};

/** The id a press on a failed release continues where an earlier one's agent speaks for it; undefined where its own does. */
export const releaseBaseFor = async (repair: Pick<Repair, "daemon" | "store">, run: PipelineRun): Promise<string | undefined> =>
    isTagRef(run.branch) ? earlierReleaseAgent(await pictureOf(repair), run)?.base : undefined;
