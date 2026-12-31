import type { CiRepo, CiRunsResponse } from "@intentic/sandbox-contract/schemas/ci";
import { formatTimestamp } from "@intentic/extension-ui/format";
import { claimRunUrl, describeRun, forgeRunUrl, runHome, runRefOf } from "./runSide";
import { pipelineRun } from "./testing";
import { t } from "./i18n.js";

const github: CiRepo = { repo: `web`, host: `github`, project: `acme/shop-web`, url: `https://github.com/acme/shop-web` };
const gitlab: CiRepo = { repo: `infra`, host: `gitlab`, project: `acme/ops/infra`, url: `https://gitlab.acme.dev/acme/ops/infra` };
const answer: CiRunsResponse = { repos: [github, gitlab], runs: [pipelineRun({ runId: 42 })] };

it.each([
    [`a listed run`, `https://github.com/acme/shop-web/actions/runs/42`, { repo: `web`, runId: 42 }],
    [`a page under it`, `https://github.com/acme/shop-web/actions/runs/42/job/9001`, { repo: `web`, runId: 42 }],
    [`a number that runs on past a listed run's`, `https://github.com/acme/shop-web/actions/runs/4200`, { repo: `web`, runId: 4200 }],
    [`a run off the list, the project spelled otherwise`, `https://github.com/Acme/Shop-Web/actions/runs/7?pr=7`, { repo: `web`, runId: 7 }],
    [`a GitLab pipeline off the list`, `https://gitlab.acme.dev/acme/ops/infra/-/pipelines/318`, { repo: `infra`, runId: 318 }],
    [`another project's run`, `https://github.com/someone/else/actions/runs/42`, undefined],
    [`another page of the project`, `https://github.com/acme/shop-web/pull/12`, undefined],
])(`a chat link to %s`, (_, url, claimed) => {
    expect(claimRunUrl(url, answer)).toEqual(claimed);
});

it(`reads a stored tab back only when it names a repository and a run`, () => {
    expect(runRefOf({ repo: `web`, runId: 42 })).toEqual({ repo: `web`, runId: 42 });
    expect(
        [
            { repo: ``, runId: 42 },
            { repo: `web`, runId: `soon` },
            { repo: `web`, runId: 0 },
        ].map(runRefOf),
    ).toEqual([undefined, undefined, undefined]);
    expect(runHome({ repo: `apps/web`, runId: 42 })).toBe(`/ext/pipelines?repo=apps%2Fweb`);
});

it(`addresses a run no list holds the way its forge lays one out`, () => {
    expect(forgeRunUrl(7, undefined, github)).toBe(`https://github.com/acme/shop-web/actions/runs/7`);
    expect(forgeRunUrl(318, undefined, gitlab)).toBe(`https://gitlab.acme.dev/acme/ops/infra/-/pipelines/318`);
});

// The tab is all the heading a run has: until 2026-12-31 a second bar under the tabs said this again.
it(`says on the tab what a run is, how it went, and on hover where and when`, () => {
    const input = { repo: `web`, runId: 42 };
    const run = pipelineRun({ runId: 42, title: `Tighten the footer`, workflow: `CI`, sha: `e3dba42ff00`, durationSeconds: 131 });
    expect(describeRun(input, run)).toEqual({
        title: `Tighten the footer`,
        icon: `exclamation-circle`,
        tone: `danger`,
        tooltip: `Tighten the footer`,
        facts: [
            { label: t(`tip.status`), value: `${t(`statusVisual.status.failed`)} · 2m 11s` },
            { label: t(`tip.repo`), value: `web` },
            { label: t(`tip.workflow`), value: `CI` },
            { label: t(`tip.branch`), value: `main · e3dba42` },
            { label: t(`tip.started`), value: formatTimestamp(42) },
        ],
    });
    // Named by its workflow, as GitHub names a run nobody pushed for, it says so once; with nothing read yet, its number.
    const release = describeRun(input, pipelineRun({ runId: 42, title: `OS release`, workflow: `OS release`, status: `queued` }));
    expect([release.title, release.tone, release.facts?.map((fact) => fact.label)]).toEqual([`OS release`, undefined, [t(`tip.status`), t(`tip.repo`), t(`tip.branch`), t(`tip.started`)]]);
    expect(describeRun(input, undefined)).toEqual({ title: t(`runSide.run`, { number: `#42` }), icon: `pipelines`, tooltip: `web` });
});
