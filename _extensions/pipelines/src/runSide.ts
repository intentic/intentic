import type { SideViewInput, SideViewLabel } from "@intentic/extension-api";
import { formatTimestamp } from "@intentic/extension-ui/format";
import { legacyPathOf, page as appPage } from "@intentic/sandbox-contract/app-routes";
import type { CiRepo, CiRunsResponse, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { runDuration, STATUS_TONE } from "./statusVisual";
import { t } from "./i18n.js";

// One CI run in the editor's side panel: which run a tab or a link names, what its tab says, and where its page is.
// Pure, so the tab, the claim and the body all read one rule.

// The side view's id, as the manifest declares it.
export const RUN_SIDE_VIEW = `run`;

export interface RunRef {
    readonly repo: string;
    readonly runId: number;
}

// A tab's input read back, since a stored tab is only as good as the payload it came back from.
export const runRefOf = (input: SideViewInput): RunRef | undefined => {
    const repo = String(input[`repo`] ?? ``);
    const runId = Number(input[`runId`]);
    return repo === `` || !Number.isInteger(runId) || runId <= 0 ? undefined : { repo, runId };
};

export const runInput = (run: RunRef): SideViewInput => ({ repo: run.repo, runId: run.runId });

export const runOf = (response: CiRunsResponse, ref: RunRef): PipelineRun | undefined =>
    response.runs.find((run) => run.repo === ref.repo && run.runId === ref.runId);

// A run's page on its forge, in the shape each forge gives one after the project's path.
const RUN_PAGES = [/^https?:\/\/[^/]+\/(.+?)\/actions\/runs\/(\d+)(?:[/?#]|$)/u, /^https?:\/\/[^/]+\/(.+?)\/-\/pipelines\/(\d+)(?:[/?#]|$)/u];

// Whether `url` is the run's own page or somewhere under it (one of its jobs, an attempt).
const under = (url: string, page: string): boolean => url === page || [`/`, `?`, `#`].some((next) => url.startsWith(`${page}${next}`));

// A link the chat renders to one of the workspace's CI runs: the run it names, read off what the extension already holds
// (a known run's own page, else a project it watches and a run number in its path). Anything else is not this view's.
export const claimRunUrl = (url: string, response: CiRunsResponse): SideViewInput | undefined => {
    const known = response.runs.find((run) => under(url, run.url));
    if (known !== undefined) {
        return runInput(known);
    }
    for (const page of RUN_PAGES) {
        const match = page.exec(url);
        const project = match?.[1]?.toLowerCase();
        const runId = Number(match?.[2]);
        const repo = response.repos.find((entry) => entry.project.toLowerCase() === project)?.repo;
        if (repo !== undefined && Number.isInteger(runId)) {
            return runInput({ repo, runId });
        }
    }
    return undefined;
};

// THE TAB IS THE RUN'S ONE HEADING, so it says what a bar over the graph would: how the run went, as the board's glyph in
// its tone; what it is called, as the board's row calls it; and on hover the rest. The forge's own number, eleven digits on
// GitHub, only while nothing else is known.
export const describeRun = (input: SideViewInput, run: PipelineRun | undefined): SideViewLabel => {
    const ref = runRefOf(input);
    const numbered = t(`runSide.run`, { number: `#${ref?.runId ?? ``}` });
    if (run === undefined) {
        return { title: numbered, icon: `pipelines`, tooltip: ref?.repo };
    }
    const { icon, label, variant } = STATUS_TONE[run.status];
    const title = run.title ?? run.workflow ?? numbered;
    const facts = [
        { label: t(`tip.status`), value: [label, runDuration(run.durationSeconds)].filter((part) => part !== undefined).join(` · `) },
        { label: t(`tip.repo`), value: run.repo },
        // GitHub calls a run nobody pushed for by its workflow's name.
        ...(run.workflow === undefined || run.workflow === title ? [] : [{ label: t(`tip.workflow`), value: run.workflow }]),
        { label: t(`tip.branch`), value: `${run.branch} · ${run.sha.slice(0, 7)}` },
        { label: t(`tip.started`), value: formatTimestamp(run.createdAt) },
    ];
    return { title, icon, tone: variant === `neutral` || variant === `primary` ? undefined : variant, tooltip: title, facts };
};

// The board, narrowed to the run's repository: what "Open in Pipelines" shows, and where a phone goes instead. A side
// view's home is still a path the host reads as one from before frames (`SideViewRegistration.home`), so it is that
// form of the link, opened in the reader's frame and sandbox; the table builds it, so this module stays pure.
export const runHome = (input: SideViewInput): string | undefined => {
    const ref = runRefOf(input);
    return ref === undefined ? undefined : legacyPathOf(appPage.extension(`pipelines`, undefined, { query: { repo: ref.repo } }));
};

// Where the run lives on its forge: its own page while it is on the list, else built from the repository's page the
// way each forge lays one out.
export const forgeRunUrl = (runId: number, run: PipelineRun | undefined, repo: Pick<CiRepo, "host" | "url"> | undefined): string | undefined => {
    if (run !== undefined) {
        return run.url;
    }
    if (repo === undefined) {
        return undefined;
    }
    return repo.host === `gitlab` ? `${repo.url}/-/pipelines/${runId}` : `${repo.url}/actions/runs/${runId}`;
};
