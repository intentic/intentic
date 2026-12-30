import type { CiForgetParam, CiMainFailure, CiOwnerStep, CiRepo, CiRunsResponse, PipelineJob, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { API_MAIN_FIXER_ID, WEB_MAIN_FIXER_ID } from "./fleet";

// acme-shop's two repos on two hosts (web/GitHub, api/GitLab) as one board. Runs are a healthy afternoon: one running,
// five passing, one mixed failure (`test:integration` failed, deploy skipped). The whole recording adds main failing on
// both (MAIN FAILING below). GitLab jobs carry a `stage`; GitHub's don't, so the view layers them by `needs`.

const minutes = (count: number): number => count * 60_000;

const CI_REPOS: CiRepo[] = [
    { repo: `web`, host: `github`, project: `acme/shop-web`, url: `https://github.com/acme/shop-web` },
    { repo: `api`, host: `gitlab`, project: `acme/shop-api`, url: `https://gitlab.com/acme/shop-api` },
];

const ciRuns = (now: number): PipelineRun[] => [
    {
        repo: `web`,
        host: `github`,
        project: `acme/shop-web`,
        runId: 4_821,
        title: `Add Stripe checkout to the pricing page`,
        authorName: `Ada Lovelace`,
        trigger: `push`,
        branch: `agent/checkout-stripe`,
        sha: `c41f9ab`,
        status: `running`,
        url: `https://github.com/acme/shop-web/actions/runs/4821`,
        createdAt: now - minutes(2),
    },
    {
        repo: `web`,
        host: `github`,
        project: `acme/shop-web`,
        runId: 4_820,
        title: `Fix the flaky signup e2e test`,
        authorName: `Ada Lovelace`,
        trigger: `push`,
        branch: `agent/flaky-signup`,
        sha: `19a7e55`,
        status: `success`,
        url: `https://github.com/acme/shop-web/actions/runs/4820`,
        createdAt: now - minutes(48),
        durationSeconds: 268,
    },
    {
        repo: `web`,
        host: `github`,
        project: `acme/shop-web`,
        runId: 4_819,
        title: `Tighten the pricing page bundle budget`,
        authorName: `Ada Lovelace`,
        trigger: `push`,
        branch: `agent/bundle-budget`,
        sha: `0c33d81`,
        status: `success`,
        url: `https://github.com/acme/shop-web/actions/runs/4819`,
        createdAt: now - minutes(96),
        durationSeconds: 254,
    },
    // The only failed run on the board.
    {
        repo: `api`,
        host: `gitlab`,
        project: `acme/shop-api`,
        runId: 90_312,
        title: `Soft-delete the users table`,
        authorName: `Ada Lovelace`,
        trigger: `merge_request_event`,
        branch: `agent/soft-deletes`,
        sha: `7bd2c04`,
        status: `failed`,
        url: `https://gitlab.com/acme/shop-api/-/pipelines/90312`,
        createdAt: now - minutes(26),
        durationSeconds: 412,
        failedJobs: [`test:integration`],
    },
    {
        repo: `api`,
        host: `gitlab`,
        project: `acme/shop-api`,
        runId: 90_308,
        title: `Draft the release notes for 2.4`,
        authorName: `Ada Lovelace`,
        trigger: `push`,
        branch: `main`,
        sha: `4f1c8ab`,
        status: `success`,
        url: `https://gitlab.com/acme/shop-api/-/pipelines/90308`,
        createdAt: now - minutes(140),
        durationSeconds: 388,
    },
    {
        repo: `web`,
        host: `github`,
        project: `acme/shop-web`,
        runId: 4_817,
        title: `Nightly dependency audit`,
        authorName: `intentic automation`,
        trigger: `schedule`,
        branch: `main`,
        sha: `4f1c8ab`,
        status: `success`,
        url: `https://github.com/acme/shop-web/actions/runs/4817`,
        createdAt: now - minutes(392),
        durationSeconds: 231,
    },
    // The long one: a release run that calls other workflows, so its jobs carry `caller / job` names, fans one stage out
    // to a dozen jobs, and runs forty minutes. What a job graph has to stay readable for.
    {
        repo: `web`,
        host: `github`,
        project: `acme/shop-web`,
        runId: 4_814,
        title: `Release 2.4`,
        authorName: `Grace Hopper`,
        trigger: `workflow_dispatch`,
        branch: `main`,
        sha: `5be0d13`,
        status: `success`,
        url: `https://github.com/acme/shop-web/actions/runs/4814`,
        createdAt: now - minutes(400),
        durationSeconds: RELEASE_SECONDS,
    },
    {
        repo: `api`,
        host: `gitlab`,
        project: `acme/shop-api`,
        runId: 90_301,
        title: `Refactor the auth middleware onto the new session store`,
        authorName: `Ada Lovelace`,
        trigger: `web`,
        branch: `agent/auth-middleware`,
        sha: `a90bb17`,
        status: `success`,
        url: `https://gitlab.com/acme/shop-api/-/pipelines/90301`,
        createdAt: now - minutes(410),
        durationSeconds: 356,
    },
];

// MAIN FAILING, in the whole recording only, since its two fix agents are on no other roster. The release notes' push
// failed `web`'s main at its unit job, and the sandbox put one fix agent on it there and then (ci/main-fixer.ts); the
// next push to main failed too, and went to the same agent, which is working on both. On `api`, main has been failing
// test:integration for most of an hour: its fix agent read the logs, found the failure outside the code and finished
// without changing anything, so it waits for you. `web`'s Nightly failed its Safari e2e job in between, in a run the
// board does not list: a push does not run it, so the banner names it and links its run.
const mainFailureRuns = (now: number): PipelineRun[] => [
    // Yesterday's scheduled Nightly, which no push runs: the failure names it, so its block holds it and offers Run now.
    {
        repo: `web`,
        host: `github`,
        project: `acme/shop-web`,
        runId: 4_809,
        workflow: `Nightly`,
        title: `Nightly`,
        authorName: `intentic automation`,
        trigger: `schedule`,
        branch: `main`,
        sha: `4f1c8ab`,
        status: `failed`,
        url: `https://github.com/acme/shop-web/actions/runs/4809`,
        createdAt: now - minutes(26 * 60),
        durationSeconds: 1_312,
        failedJobs: [`e2e (chromium)`, `e2e (firefox)`, `bundle-size`],
    },
    {
        repo: `web`,
        host: `github`,
        project: `acme/shop-web`,
        runId: 4_822,
        title: `Tighten the changelog page copy`,
        authorName: `Ada Lovelace`,
        trigger: `push`,
        branch: `main`,
        sha: `e7d41c2`,
        status: `failed`,
        url: `https://github.com/acme/shop-web/actions/runs/4822`,
        createdAt: now - minutes(9),
        durationSeconds: 214,
        failedJobs: [`typecheck`, `unit`],
    },
    {
        repo: `web`,
        host: `github`,
        project: `acme/shop-web`,
        runId: 4_818,
        title: `Draft the release notes for 2.4`,
        authorName: `Ada Lovelace`,
        trigger: `push`,
        branch: `main`,
        sha: `9d20f6b`,
        status: `failed`,
        url: `https://github.com/acme/shop-web/actions/runs/4818`,
        createdAt: now - minutes(34),
        durationSeconds: 163,
        failedJobs: [`unit`],
    },
    {
        repo: `api`,
        host: `gitlab`,
        project: `acme/shop-api`,
        runId: 90_314,
        title: `Bump the Stripe SDK to 17`,
        authorName: `Grace Hopper`,
        trigger: `push`,
        branch: `main`,
        sha: `b3e9a07`,
        status: `failed`,
        url: `https://gitlab.com/acme/shop-api/-/pipelines/90314`,
        createdAt: now - minutes(58),
        durationSeconds: 431,
        failedJobs: [`test:integration`],
    },
];

const mainFailures = (now: number): CiMainFailure[] => [
    {
        repo: `web`,
        branch: `main`,
        since: now - minutes(26 * 60),
        runId: 4_822,
        jobs: [`typecheck`, `unit`, `e2e (chromium)`, `e2e (firefox)`, `bundle-size`],
        // CI fails on the push; the Nightly has failed since yesterday's schedule, which no push runs, so only its next
        // scheduled run (or Run now) can measure it.
        workflows: [
            { name: `CI`, runId: 4_822, jobs: [`typecheck`, `unit`], since: now - minutes(32), trigger: `push` },
            {
                name: `Nightly`,
                runId: 4_809,
                jobs: [`e2e (chromium)`, `e2e (firefox)`, `bundle-size`],
                since: now - minutes(26 * 60),
                failedAt: now - minutes(26 * 60),
                trigger: `schedule`,
            },
        ],
        attempts: 2,
        fixer: WEB_MAIN_FIXER_ID,
        decision: {
            kind: `fix-up`,
            conversationId: WEB_MAIN_FIXER_ID,
            at: now - minutes(32),
            detail: `Its first failed job, unit, put a fix agent on it; every later failure goes to the same one.`,
        },
    },
    {
        repo: `api`,
        branch: `main`,
        since: now - minutes(51),
        runId: 90_314,
        jobs: [`test:integration`],
        workflows: [{ name: `ci`, runId: 90_314, jobs: [`test:integration`] }],
        fixer: API_MAIN_FIXER_ID,
        attempts: 3,
        decision: {
            kind: `spent`,
            reason: `no-change`,
            conversationId: API_MAIN_FIXER_ID,
            at: now - minutes(19),
            detail: `Its fix agent finished without changing anything.`,
        },
    },
];

// Every run the fixture has, whichever recording lists it: a row asks for its jobs by id, and only lists what it drew.
// A quiet recording's board (mode.ts `demoQuiet`): the feature branch's one failure passed instead, so nothing is red.
const passed = ({ failedJobs: _failedJobs, ...run }: PipelineRun): PipelineRun => (run.status === `failed` ? { ...run, status: `success` } : run);
const branchRuns = (now: number, green: boolean): PipelineRun[] => (green ? ciRuns(now).map(passed) : ciRuns(now));

const allRuns = (now: number, green = false): PipelineRun[] => [...branchRuns(now, green), ...mainFailureRuns(now)];

// Both forges give every job its own page, so the fixture mints one per job rather than only for the interesting ones:
// the graph draws each job name as a link out, and a fixture without them would under-draw the view.
const withJobPages = (page: (index: number) => string, jobs: PipelineJob[]): PipelineJob[] =>
    jobs.map((job, index) => ({ ...job, webUrl: page(index) }));

// Both forges give every job its own page: the job graph draws each name as a link out to it.
const gitlabJobPage = (index: number): string => `https://gitlab.com/acme/shop-api/-/jobs/${771_204 + index}`;
const githubJobPage = (runId: number, index: number): string => `https://github.com/acme/shop-web/actions/runs/${runId}/job/${12_907 + index}`;

// One job as the pipeline declares it: when it starts after the run does and how long it takes, in seconds.
interface JobSpec {
    readonly name: string;
    readonly at: number;
    readonly took: number;
}

// A job that ran: its verdict and its clock, from the run's own start.
const ran = (base: number, spec: JobSpec, failed: readonly string[]): PipelineJob => ({
    name: spec.name,
    status: failed.includes(spec.name) ? `failed` : `success`,
    startedAt: base + spec.at * 1000,
    finishedAt: base + (spec.at + spec.took) * 1000,
    durationSeconds: spec.took,
});

// One run's jobs, fetched when a row expands; keyed by repo + the vendor's run id, same pair rerun/cancel use. GitLab
// runs stage by stage, so a stage after a failed one never starts.
const GITLAB_STAGES = [`build`, `test`, `deploy`] as const;
const GITLAB_JOBS: readonly (JobSpec & { readonly stage: (typeof GITLAB_STAGES)[number] })[] = [
    { name: `lint`, stage: `build`, at: 0, took: 41 },
    { name: `build`, stage: `build`, at: 0, took: 96 },
    { name: `test:unit`, stage: `test`, at: 100, took: 114 },
    { name: `test:integration`, stage: `test`, at: 100, took: 312 },
    { name: `deploy:staging`, stage: `deploy`, at: 420, took: 62 },
];
const gitlabJobs = (base: number, failed: readonly string[]): PipelineJob[] => {
    const broke = Math.min(...GITLAB_JOBS.filter((spec) => failed.includes(spec.name)).map((spec) => GITLAB_STAGES.indexOf(spec.stage)));
    return withJobPages(
        gitlabJobPage,
        GITLAB_JOBS.map((spec) =>
            GITLAB_STAGES.indexOf(spec.stage) > broke
                ? { name: spec.name, status: `skipped`, stage: spec.stage }
                : { ...ran(base, spec, failed), stage: spec.stage },
        ),
    );
};

// Branching workflow: install fans out, e2e is a matrix, deploy waits on all of them, drawn from `needs`. Timestamps
// run one after another on purpose, so the graph must use `needs`, not wave-layering, to render right. A job waiting
// on one that failed, or on one that never ran, is skipped with no clock of its own.
const GITHUB_JOBS: readonly (JobSpec & { readonly needs: readonly string[] })[] = [
    { name: `install`, needs: [], at: 0, took: 31 },
    { name: `typecheck`, needs: [`install`], at: 33, took: 74 },
    { name: `lint`, needs: [`install`], at: 34, took: 41 },
    { name: `unit`, needs: [`install`], at: 35, took: 119 },
    { name: `build`, needs: [`typecheck`, `lint`], at: 110, took: 112 },
    { name: `e2e (chromium)`, needs: [`build`], at: 225, took: 143 },
    { name: `e2e (firefox)`, needs: [`build`], at: 226, took: 129 },
    { name: `bundle-size`, needs: [`build`], at: 227, took: 48 },
    // Fan-in: a single failing leg means the deploy step never runs.
    { name: `deploy preview`, needs: [`e2e (chromium)`, `e2e (firefox)`, `bundle-size`, `unit`], at: 370, took: 62 },
];
const githubJobs = (base: number, failed: readonly string[], runId: number): PipelineJob[] => {
    const stopped = new Set<string>();
    return withJobPages(
        (index) => githubJobPage(runId, index),
        GITHUB_JOBS.map((spec) => {
            if (spec.needs.some((need) => stopped.has(need))) {
                stopped.add(spec.name);
                return { name: spec.name, status: `skipped`, needs: [...spec.needs] };
            }
            if (failed.includes(spec.name)) {
                stopped.add(spec.name);
            }
            return { ...ran(base, spec, failed), needs: [...spec.needs] };
        }),
    );
};

// A release run the size of a real monorepo's: two roots fan out to a dozen checks, a called `release` workflow builds,
// smokes and publishes (its jobs named `release / …`, one of them two calls deep), and the images wait on all of it.
// Its shape is this repository's own ci.yml and release.yml.
const RELEASE_JOBS: readonly (JobSpec & { readonly needs: readonly string[] })[] = [
    { name: `changes`, needs: [], at: 0, took: 53 },
    { name: `preflight`, needs: [], at: 0, took: 55 },
    { name: `ci-base`, needs: [`changes`], at: 54, took: 96 },
    { name: `quick`, needs: [`changes`, `preflight`], at: 56, took: 82 },
    { name: `migrations`, needs: [`changes`, `preflight`], at: 56, took: 43 },
    { name: `local-face`, needs: [`changes`, `preflight`], at: 56, took: 37 },
    { name: `e2e-billing`, needs: [`changes`, `preflight`], at: 56, took: 138 },
    { name: `e2e-signin`, needs: [`changes`, `preflight`], at: 56, took: 202 },
    { name: `e2e-compat`, needs: [`changes`, `preflight`], at: 56, took: 96 },
    { name: `verify-platform / verify`, needs: [`preflight`], at: 56, took: 651 },
    { name: `verify-providers`, needs: [`preflight`], at: 56, took: 188 },
    { name: `e2e-hermetic`, needs: [`preflight`], at: 56, took: 171 },
    { name: `platform-image-smoke`, needs: [`preflight`], at: 56, took: 233 },
    { name: `ci-desktop`, needs: [`changes`, `ci-base`], at: 151, took: 64 },
    { name: `verify-core / verify`, needs: [`preflight`, `ci-base`], at: 151, took: 61 },
    { name: `verify-machine`, needs: [`preflight`, `ci-base`], at: 151, took: 244 },
    { name: `desktop-check`, needs: [`changes`, `preflight`, `ci-base`, `ci-desktop`], at: 216, took: 207 },
    { name: `ic-check`, needs: [`changes`, `preflight`, `ci-base`, `ci-desktop`], at: 216, took: 312 },
    { name: `netd-check`, needs: [`changes`, `preflight`, `ci-base`, `ci-desktop`], at: 216, took: 148 },
    { name: `desktop-verify`, needs: [`changes`, `preflight`, `ci-base`, `ci-desktop`], at: 216, took: 263 },
    { name: `desktop-windows-build`, needs: [`changes`, `preflight`, `ci-base`, `ci-desktop`], at: 216, took: 702 },
    {
        name: `images-platform`,
        needs: [`changes`, `preflight`, `migrations`, `verify-platform / verify`, `e2e-billing`, `e2e-signin`, `e2e-compat`, `netd-check`],
        at: 708,
        took: 286,
    },
    {
        name: `release / plan`,
        needs: [`preflight`, `verify-core / verify`, `verify-providers`, `verify-machine`, `netd-check`, `ci-base`, `ci-desktop`],
        at: 400,
        took: 22,
    },
    { name: `release / ic-build`, needs: [`release / plan`], at: 423, took: 318 },
    { name: `release / sandbox-arm64`, needs: [`release / plan`], at: 423, took: 402 },
    { name: `release / images-amd64`, needs: [`release / plan`], at: 423, took: 377 },
    { name: `release / linux-build`, needs: [`release / plan`, `release / ic-build`], at: 742, took: 498 },
    { name: `release / windows-build`, needs: [`release / plan`, `release / ic-build`], at: 742, took: 611 },
    { name: `release / windows-verify / smoke`, needs: [`release / plan`, `release / windows-build`], at: 1354, took: 284 },
    {
        name: `release / publish`,
        needs: [`release / plan`, `release / windows-verify / smoke`, `release / sandbox-arm64`, `release / images-amd64`, `release / linux-build`],
        at: 1640,
        took: 74,
    },
    { name: `release / device-android / build`, needs: [`release / plan`, `release / publish`], at: 1715, took: 356 },
    { name: `release / device-android / release`, needs: [`release / device-android / build`], at: 2072, took: 41 },
    { name: `desktop-verify-windows / smoke`, needs: [`desktop-windows-build`, `release / device-android / release`], at: 2114, took: 263 },
    { name: `images`, needs: [`changes`, `preflight`, `verify-core / verify`, `verify-machine`, `netd-check`, `release / device-android / release`], at: 2114, took: 412 },
    { name: `images-arm64`, needs: [`changes`, `preflight`, `verify-core / verify`, `verify-machine`, `netd-check`, `release / device-android / release`], at: 2114, took: 455 },
    { name: `images-dry`, needs: [`changes`, `preflight`, `verify-core / verify`, `verify-machine`, `netd-check`, `release / device-android / release`], at: 2114, took: 301 },
    { name: `images-merge`, needs: [`images`, `images-arm64`], at: 2570, took: 38 },
];
const RELEASE_SECONDS = Math.max(...RELEASE_JOBS.map((spec) => spec.at + spec.took));
// A called workflow's job is `caller.job` in its workflow file, which is what GitHub orders its drawing by.
const releaseJobs = (base: number, runId: number): PipelineJob[] =>
    withJobPages(
        (index) => githubJobPage(runId, index),
        RELEASE_JOBS.map((spec) => ({ ...ran(base, spec, []), needs: [...spec.needs], declaredId: spec.name.split(` / `).join(`.`) })),
    );

// Jobs mid-flight for a running run; not-yet-started jobs have no timestamps to layer by, so the graph needs `needs`
// here too. `deploy preview` is placed by what it waits on, not when it ran.
const runningJobs = (base: number, runId: number): PipelineJob[] =>
    withJobPages(
        (index) => githubJobPage(runId, index),
        [
            { name: `install`, status: `success`, needs: [], startedAt: base, finishedAt: base + 29_000, durationSeconds: 29 },
            { name: `typecheck`, status: `success`, needs: [`install`], startedAt: base + 31_000, finishedAt: base + 99_000, durationSeconds: 68 },
            { name: `lint`, status: `success`, needs: [`install`], startedAt: base + 32_000, finishedAt: base + 70_000, durationSeconds: 38 },
            { name: `unit`, status: `success`, needs: [`install`], startedAt: base + 33_000, finishedAt: base + 145_000, durationSeconds: 112 },
            {
                name: `build`,
                status: `success`,
                needs: [`typecheck`, `lint`],
                startedAt: base + 102_000,
                finishedAt: base + 210_000,
                durationSeconds: 108,
            },
            { name: `e2e (chromium)`, status: `running`, needs: [`build`], startedAt: base + 213_000 },
            { name: `e2e (firefox)`, status: `running`, needs: [`build`], startedAt: base + 214_000 },
            { name: `bundle-size`, status: `running`, needs: [`build`], startedAt: base + 215_000 },
            // queued, not running: a spinner here would wrongly suggest deploy started before its legs finished.
            { name: `deploy preview`, status: `queued`, needs: [`e2e (chromium)`, `e2e (firefox)`, `bundle-size`, `unit`] },
        ],
    );

export const ciJobs = (repo: string, runId: number, now: number, green = false): PipelineJob[] => {
    const rerun = reruns.find((candidate) => candidate.repo === repo && candidate.runId === runId);
    if (rerun !== undefined) {
        return rerunJobs(rerun, now);
    }
    const run = ciRun(repo, runId, now, green);
    if (run === undefined) {
        return [];
    }
    if (cancelled.has(keyOf(run))) {
        return halted(runningJobs(run.createdAt, run.runId));
    }
    if (run.status === `running`) {
        return runningJobs(run.createdAt, run.runId);
    }
    if (run.runId === 4_814) {
        return releaseJobs(run.createdAt, run.runId);
    }
    const failed = run.failedJobs ?? [];
    return run.host === `gitlab` ? gitlabJobs(run.createdAt, failed) : githubJobs(run.createdAt, failed, run.runId);
};

// Last week's release, which the list has long let go of and its forge still has: what a link to an old run opens on.
export const ciRun = (repo: string, runId: number, now: number, green = false): PipelineRun | undefined =>
    allRuns(now, green).find((run) => run.repo === repo && run.runId === runId) ??
    (repo === `web` && runId === 4_702
        ? {
              repo,
              host: `github`,
              project: `acme/shop-web`,
              runId,
              title: `Release v2.3.0`,
              workflow: `Release`,
              trigger: `manual`,
              branch: `main`,
              sha: `7be20d4`,
              status: `failed`,
              url: `https://github.com/acme/shop-web/actions/runs/4702`,
              createdAt: now - minutes(8 * 24 * 60),
              durationSeconds: 8_940,
              failedJobs: [`unit`],
          }
        : undefined);

// The feature branch's failure is the newest run on its branch, so the rail badge stays lit truthfully. `failures` as a
// current daemon always sends it, empty or not; only the whole recording's main is failing, and a green board has none.
export const ciRunsResponse = (
    now: number,
    { mainFailing = false, green = false }: { mainFailing?: boolean; green?: boolean } = {},
): CiRunsResponse => ({
    repos: CI_REPOS,
    runs: [...reruns.map((run) => rerunAt(run, now)), ...(mainFailing ? [...branchRuns(now, green), ...mainFailureRuns(now)] : branchRuns(now, green))]
        .map((run) => withCancel(run, now))
        .toSorted((left, right) => right.createdAt - left.createdAt),
    failures: mainFailing ? trackedFailures(now) : [],
    ownerSteps: mainFailing ? ownerSteps(now) : [],
});

// What `api`'s fix agent ended on: no commit fixes an expired key, so its last word is a step outside the repository, as
// long and as full of code as agents write them (the daemon keeps up to 600 characters, owner-steps.ts).
const ownerSteps = (now: number): CiOwnerStep[] => [
    {
        conversationId: API_MAIN_FIXER_ID,
        at: now - minutes(19),
        step: `\`test:integration\` gets \`401 api_key_expired\` from Stripe: the test-mode key was rolled on Nov 18. In GitLab, open Settings › CI/CD › Variables for \`acme/shop-api\` and replace \`STRIPE_TEST_KEY\` with the new \`sk_test_…\` key from the Stripe dashboard (Developers › API keys, test mode). Keep it masked and protected, then re-run pipeline 90314.`,
    },
];

const forgotten = new Set<string>();
const failureKey = ({ repo, branch, workflow }: CiForgetParam): string => JSON.stringify([repo, branch, workflow]);

const trackedFailures = (now: number): CiMainFailure[] => mainFailures(now).flatMap((failure) => {
    if (forgotten.has(failureKey(failure))) {
        return [];
    }
    const workflows = failure.workflows?.filter((workflow) => !forgotten.has(failureKey({ ...failure, workflow: workflow.name })));
    if (workflows === undefined) {
        return [failure];
    }
    return workflows.length === 0 ? [] : [{ ...failure, workflows, jobs: [...new Set(workflows.flatMap((workflow) => workflow.jobs))] }];
});

/** Stops tracking a workflow or the whole branch, while retaining its historical runs. */
export const forgetCi = (target: CiForgetParam): void => {
    forgotten.add(failureKey(target));
};

// What the board's run buttons do here. A rerun keeps its commit; a dispatch uses its branch's newest recorded commit.
// Both play at ten pipeline seconds per real one (the whole graph in about forty seconds), and pass: its failures are flaky
// or fixed. A cancel stops a running run where it stands.

const PIPELINE_SPEED = 10;
const reruns: PipelineRun[] = [];
const cancelled = new Map<string, number>();
const keyOf = (run: Pick<PipelineRun, `repo` | `runId`>): string => `${run.repo}#${run.runId}`;

// A finished job graph seen at a moment: what has not started is queued, what has not ended is still running.
const asOf = (jobs: PipelineJob[], at: number): PipelineJob[] =>
    jobs.map((job) => {
        if (job.status === `skipped` || job.startedAt === undefined || job.startedAt > at) {
            const { startedAt: _start, finishedAt: _end, durationSeconds: _took, ...waiting } = job;
            return { ...waiting, status: job.status === `skipped` ? `skipped` : `queued` };
        }
        if (job.finishedAt !== undefined && job.finishedAt > at) {
            const { finishedAt: _end, durationSeconds: _took, ...going } = job;
            return { ...going, status: `running` };
        }
        return job;
    });

// Whatever was still going when the run was cancelled stops with it.
const halted = (jobs: PipelineJob[]): PipelineJob[] =>
    jobs.map((job) => (job.status === `running` || job.status === `queued` ? { ...job, status: `canceled` } : job));

const pipelineClock = (run: PipelineRun, now: number): number => run.createdAt + (Math.min(now, cancelled.get(keyOf(run)) ?? now) - run.createdAt) * PIPELINE_SPEED;

const rerunJobs = (run: PipelineRun, now: number): PipelineJob[] => {
    const graph = run.host === `gitlab` ? gitlabJobs(run.createdAt, []) : githubJobs(run.createdAt, [], run.runId);
    const seen = asOf(graph, pipelineClock(run, now));
    return cancelled.has(keyOf(run)) ? halted(seen) : seen;
};

const rerunAt = (run: PipelineRun, now: number): PipelineRun => {
    const jobs = rerunJobs(run, now);
    if (cancelled.has(keyOf(run)) || jobs.some((job) => job.status === `running` || job.status === `queued`)) {
        return run;
    }
    const ended = Math.max(...jobs.map((job) => job.finishedAt ?? run.createdAt));
    return { ...run, status: `success`, durationSeconds: Math.round((ended - run.createdAt) / 1000) };
};

const withCancel = (run: PipelineRun, now: number): PipelineRun => {
    const at = cancelled.get(keyOf(run));
    return at === undefined || (run.status !== `running` && run.status !== `queued`)
        ? run
        : { ...run, status: `canceled`, durationSeconds: Math.round((Math.min(now, at) - run.createdAt) / 1000) };
};

const startCi = (repo: string, runId: number, now: number, fresh: boolean): PipelineRun | undefined => {
    const recorded = allRuns(now);
    const known = [...reruns, ...recorded];
    const base = known.find((run) => run.repo === repo && run.runId === runId);
    if (base === undefined) {
        return undefined;
    }
    const head = fresh
        ? recorded.filter((run) => run.repo === repo && run.branch === base.branch).reduce((latest, run) => run.createdAt > latest.createdAt ? run : latest)
        : base;
    const next = Math.max(...known.filter((run) => run.repo === repo).map((run) => run.runId)) + 1;
    const { failedJobs: _failed, durationSeconds: _took, ...rest } = base;
    const run: PipelineRun = {
        ...rest,
        sha: head.sha,
        runId: next,
        status: `running`,
        createdAt: now,
        trigger: fresh ? (base.host === `github` ? `workflow_dispatch` : `web`) : `retry`,
        url: base.url.replace(String(runId), String(next)),
    };
    reruns.unshift(run);
    return run;
};

/** Starts the run again on the same commit, as a new run with the forge's next id. */
export const rerunCi = (repo: string, runId: number, now: number): PipelineRun | undefined => startCi(repo, runId, now, false);

/** Starts its workflow on the newest recorded commit of the same branch. */
export const dispatchCi = (repo: string, runId: number, now: number): PipelineRun | undefined => startCi(repo, runId, now, true);

/** Cancels a run still going; one that has ended answers as it was. */
export const cancelCi = (repo: string, runId: number, now: number): boolean => {
    const run = ciRunsResponse(now, { mainFailing: true }).runs.find((candidate) => candidate.repo === repo && candidate.runId === runId);
    if (run === undefined) {
        return false;
    }
    if (run.status === `running` || run.status === `queued`) {
        cancelled.set(keyOf(run), now);
    }
    return true;
};
