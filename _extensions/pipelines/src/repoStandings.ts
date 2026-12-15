import type { CiRepo, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { branchGoneQuiet, failureStreaks } from "./ciStreaks";
import { t } from "./i18n.js";

// Row order ranks how loudly a repository is asking, not discovery order:
// 0 failing: a branch's last run failed.
// 1 in flight: running or queued (queued is its own row number, not its own rank).
// 2 warned: `hookWarning` is set; often why a repo looks silent.
// 3 settled: has runs, nothing failing or moving.
// 4 silent: no runs at all.
// Ties break by newest run, then name.

export interface RepoStanding {
    readonly repo: CiRepo;
    readonly runs: readonly PipelineRun[];
    // Branches whose last commit failed, not failed runs; multiple failures in one breakage still count as one.
    readonly failing: number;
    readonly running: number;
    // Accepted by the forge, not yet picked up by a runner; kept separate from `running`.
    readonly queued: number;
    // Nothing to show: no runs, and no warning explaining why there are none.
    readonly silent: boolean;
    // The newest run's createdAt; 0 when the repository has never run one.
    readonly latest: number;
}

const rank = (standing: Omit<RepoStanding, `silent`>): number => {
    if (standing.failing > 0) {
        return 0;
    }
    if (standing.running > 0 || standing.queued > 0) {
        return 1;
    }
    if (standing.repo.hookWarning !== undefined) {
        return 2;
    }
    return standing.runs.length > 0 ? 3 : 4;
};

// `now` ages out a branch gone quiet (ciStreaks.ts), as the rail tile does: a merged pull request's last failed check does not
// keep its repository at the top. Absent, no branch ages out.
export const repoStandings = (repos: readonly CiRepo[], runs: readonly PipelineRun[], now?: number): RepoStanding[] => {
    // Computed once across all repos; scoping per repo first would repeat the same work N times.
    const quiet = now === undefined ? () => false : branchGoneQuiet(runs, now);
    const broken = failureStreaks(runs).filter((streak) => !quiet(streak.repo, streak.branch));
    return repos
        .map((repo) => {
            const mine = runs.filter((run) => run.repo === repo.repo);
            const standing = {
                repo,
                runs: mine,
                failing: broken.filter((streak) => streak.repo === repo.repo).length,
                running: mine.filter((run) => run.status === `running`).length,
                queued: mine.filter((run) => run.status === `queued`).length,
                latest: Math.max(0, ...mine.map((run) => run.createdAt)),
            };
            return { ...standing, silent: rank(standing) === 4 };
        })
        .toSorted((a, b) => rank(a) - rank(b) || b.latest - a.latest || a.repo.repo.localeCompare(b.repo.repo));
};

// Full-state hover text for a row that otherwise shows only a number and a tint; failing branches leads, matching what
// the row itself highlights.
export const standingNote = (standing: RepoStanding): string =>
    [
        standing.runs.length === 0
            ? t(`extension.noRunsYet`)
            : standing.failing === 0
              ? t(`extension.nothingFailing`)
              : t(`extension.branchCountFailing`, { count: standing.failing }, standing.failing),
        standing.running === 0 ? undefined : t(`extension.running`, { count: standing.running }),
        standing.queued === 0 ? undefined : t(`extension.queued`, { count: standing.queued }),
        standing.runs.length === 0 ? undefined : t(`extension.runCount`, { count: standing.runs.length }, standing.runs.length),
        standing.repo.hookWarning === undefined ? undefined : t(`extension.webhookNotRegistered`),
    ]
        .filter((clause) => clause !== undefined)
        .join(` · `);
