import type { PipelineJob, PipelineStatus } from "@intentic/sandbox-contract/schemas/ci";
import { pipelineDag, pipelineStages, stageOfNode } from "./pipelineDag";

const job = (name: string, needs: string[], over: Partial<PipelineJob> = {}): PipelineJob => ({
    name,
    status: `success`,
    needs,
    declaredId: name.split(` / `).join(`.`),
    ...over,
});
const names = (stages: ReturnType<typeof pipelineStages>): string[][] => stages.map((stage) => stage.jobs.map((each) => each.name));

// Columns of cards, each card its job names in row order, top to bottom.
const columnsOf = (jobs: readonly PipelineJob[]): string[][][] => {
    const cards = pipelineDag(pipelineStages(jobs)).nodes.toSorted(
        (one, other) => stageOfNode(one.id) - stageOfNode(other.id) || (one.order ?? -1) - (other.order ?? -1),
    );
    return [...Map.groupBy(cards, (card) => stageOfNode(card.id)).values()].map((column) =>
        column.map((card) => card.data.jobs.map((member) => member.job.name)),
    );
};
const arrows = (jobs: readonly PipelineJob[], focus?: string): string[] => {
    const dag = pipelineDag(pipelineStages(jobs), focus);
    const named = new Map(dag.nodes.map((node) => [node.id, node.data.jobs[0]?.job.name]));
    return dag.edges.map((edge) => `${named.get(edge.from)} > ${named.get(edge.to)}`).toSorted();
};

describe(`a declared run, drawn as GitHub does`, () => {
    // The real run of intentic's CI that GitHub drew one way and this graph another (run 37802381002), as the sandbox
    // serves it: every job the workflow declares, the ones the run never reported included. What each waits on:
    const BASE = `changes, preflight, ci-base, ci-desktop`;
    const IMAGES = `changes, preflight, verify-machine, netd-check, verify-core / verify, release / device-android / build, release / device-android / release`;
    const intenticRun = Object.entries({
        changes: ``,
        preflight: ``,
        quick: `changes, preflight`,
        migrations: `changes, preflight`,
        "ci-base": `changes`,
        "ci-desktop": `changes, ci-base`,
        "verify-core / verify": `preflight, ci-base`,
        "verify-platform / verify": `preflight`,
        "verify-providers": `preflight`,
        "verify-clocks": `preflight, ci-base`,
        "verify-machine": `preflight, ci-base`,
        "perf-instr": `changes, preflight`,
        "perf-browser": `changes, preflight`,
        "local-face": `changes, preflight`,
        "desktop-check": BASE,
        "ic-check": BASE,
        "netd-check": BASE,
        "desktop-verify": BASE,
        "desktop-windows-build": BASE,
        "e2e-billing": `changes, preflight`,
        "e2e-signin": `changes, preflight`,
        "e2e-hermetic": `preflight`,
        images: IMAGES,
        "images-dry": IMAGES,
        "images-arm64": IMAGES,
        "images-merge": `images, images-arm64`,
        "images-platform": `changes, preflight, migrations, e2e-billing, e2e-signin, netd-check, verify-platform / verify`,
        "desktop-verify-windows / smoke": `desktop-windows-build, release / device-android / build, release / device-android / release`,
        "release / device-android / build": `release / plan, release / publish`,
        "release / device-android / release": `release / plan, release / publish`,
        "release / images-amd64": `release / plan`,
        "release / linux-build": `release / plan`,
        "release / plan": `preflight, verify-providers, verify-machine, netd-check, ci-base, ci-desktop, verify-core / verify`,
        "release / publish": `release / plan, release / sandbox-arm64, release / images-amd64, release / linux-build, release / windows-verify / smoke`,
        "release / sandbox-arm64": `release / plan`,
        "release / windows-build": `release / plan`,
        "release / windows-verify / smoke": `release / plan, release / windows-build`,
    }).map(([name, needs]) => job(name, needs === `` ? [] : needs.split(`, `)));

    it(`places every card of a real run in GitHub's column, at GitHub's place, with GitHub's rows`, () => {
        // Read off GitHub's own page for the run.
        expect(columnsOf(intenticRun)).toEqual([
            [[`preflight`], [`changes`]],
            [
                [`verify-platform / verify`],
                [`verify-providers`],
                [`e2e-hermetic`],
                [`ci-base`],
                [`migrations`, `e2e-billing`, `e2e-signin`],
                [`quick`, `perf-instr`, `perf-browser`, `local-face`],
            ],
            [[`ci-desktop`], [`verify-core / verify`, `verify-machine`], [`verify-clocks`]],
            [[`netd-check`], [`desktop-windows-build`], [`desktop-check`, `ic-check`, `desktop-verify`]],
            [[`release / plan`], [`images-platform`]],
            [[`release / images-amd64`, `release / linux-build`, `release / sandbox-arm64`], [`release / windows-build`]],
            [[`release / windows-verify / smoke`]],
            [[`release / publish`]],
            [[`release / device-android / build`, `release / device-android / release`]],
            [[`images`, `images-arm64`], [`images-dry`], [`desktop-verify-windows / smoke`]],
            [[`images-merge`]],
        ]);
    });

    it(`keeps a matrix's legs in a card of their own, apart from plain jobs wired the same way`, () => {
        const leg = (name: string): PipelineJob => job(name, [`build`], { declaredId: `e2e`, matrix: `e2e` });
        expect(columnsOf([job(`build`, []), job(`lint`, [`build`]), leg(`e2e (chromium)`), leg(`e2e (firefox)`), job(`docs`, [`build`])])).toEqual([
            [[`build`]],
            [
                [`lint`, `docs`],
                [`e2e (chromium)`, `e2e (firefox)`],
            ],
        ]);
    });
});

it(`reads the stages off \`needs\`, else the forge's stages by first start, else overlapping runtimes with the queue last`, () => {
    const ran = (name: string, startedAt: number | undefined, over: Partial<PipelineJob> = {}): PipelineJob => ({
        name,
        status: `success`,
        startedAt,
        finishedAt: startedAt === undefined ? undefined : startedAt + 100,
        ...over,
    });
    expect(names(pipelineStages([ran(`a`, 0, { needs: [] }), ran(`b`, 200, { needs: [] }), ran(`c`, 400, { needs: [`a`] })]))).toEqual([
        [`a`, `b`],
        [`c`],
    ]);
    expect(
        names(pipelineStages([ran(`ship`, undefined, { stage: `deploy` }), ran(`unit`, 200, { stage: `test` }), ran(`lint`, 0, { stage: `build` })])),
    ).toEqual([[`lint`], [`unit`], [`ship`]]);
    expect(names(pipelineStages([ran(`e2e`, undefined), ran(`c`, 200), ran(`b`, 10), ran(`a`, 0)]))).toEqual([[`a`, `b`], [`c`], [`e2e`]]);
});

it.each<[PipelineStatus, PipelineStatus[]]>([
    [`running`, [`running`, `queued`]],
    [`queued`, [`queued`, `success`]],
    [`failed`, [`running`, `failed`, `success`]],
])(`a stage reads %s over %j`, (worst, statuses) => {
    expect(pipelineStages(statuses.map((status, index) => ({ name: `job ${index}`, status, stage: `test` })))[0]?.status).toBe(worst);
});

it(`draws no arrow another path already draws, nor one to a job that is not there`, () => {
    expect(arrows([job(`a`, []), job(`b`, [`a`, `never-ran`]), job(`c`, [`a`, `b`])])).toEqual([`a > b`, `b > c`]);
});

it(`draws a workflow that declares a cycle rather than hanging on it`, () => {
    expect(arrows([job(`a`, [`b`]), job(`b`, [`a`]), job(`c`, [`a`, `b`])], `0:0`)).toContain(`a > b`);
});

it(`lights the line through a focused job, counted in jobs, and moves nothing`, () => {
    // build → [unit, lint] → ship → done, and `docs` beside it: focused on `ship`.
    const run = [
        job(`build`, []),
        job(`docs`, []),
        job(`unit`, [`build`]),
        job(`lint`, [`build`]),
        job(`ship`, [`unit`, `lint`]),
        job(`done`, [`ship`, `docs`]),
    ];
    const dag = pipelineDag(pipelineStages(run), `2:0`);
    expect(dag.trace).toMatchObject({ before: 3, after: 1 });
    expect(dag.nodes.filter((node) => node.dimmed === true).flatMap((node) => node.data.jobs.map((member) => member.job.name))).toEqual([`docs`]);
    expect(dag.edges.filter((edge) => edge.dimmed === true)).toHaveLength(1);
    // A hover that changed an id or an endpoint would lay the graph out again under the pointer.
    const still = pipelineDag(pipelineStages(run));
    expect(dag.nodes.map((node) => node.id)).toEqual(still.nodes.map((node) => node.id));
    expect(dag.edges.map(({ from, to }) => [from, to])).toEqual(still.edges.map(({ from, to }) => [from, to]));
});
