import { ciFixConversationId, fixAttemptId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { CiMainFailure, CiMainFailureWorkflow, CiOwnerStep, MainFailureDecision, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { supersededBy } from "../ciStreaks";
import { agentCard, pipelineRun } from "../testing";
import {
    blockerOf,
    coveredRuns,
    failingWorkflowsOf,
    jobsAtAGlance,
    leadsRows,
    mainFailuresOf,
    type MainFailureStory,
    offersFix,
    restingPillOf,
    storyOf,
    type WorkflowBlocker,
} from "./mainFailures";

// A failing main line as the board says it above a repository's runs: read whole, off the daemon's failure, the fleet's
// roster and the board's runs.

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FIXER = ciFixConversationId(`web`, 41);
const STEP = `Fill the field in the store's dashboard.`;

const failing = (over: Partial<CiMainFailure> = {}): CiMainFailure => ({
    repo: `web`,
    branch: `main`,
    since: NOW - 30 * MINUTE,
    runId: 43,
    jobs: [`unit`],
    ...over,
});
const decided = (kind: MainFailureDecision["kind"], over: Partial<MainFailureDecision> = {}): MainFailureDecision => ({
    kind,
    at: NOW - 10 * MINUTE,
    ...over,
});
const runAt = (runId: number, status: PipelineRun["status"], minutesAgo: number, over: Partial<PipelineRun> = {}): PipelineRun =>
    pipelineRun({ runId, status, createdAt: NOW - minutesAgo * MINUTE, ...over });

// The one failure's view and its story, as the banner draws them.
const read = (failure: CiMainFailure, agents: AgentSummary[] = [], runs: PipelineRun[] = [], steps: CiOwnerStep[] = []) => {
    const [view] = mainFailuresOf([failure], agents, runs, steps);
    if (view === undefined) {
        throw new Error(`no view`);
    }
    return { view, story: storyOf(view, coveredRuns(failure, runs, supersededBy(runs)), runs, NOW) };
};

describe(`the fixer`, () => {
    // A later failed run's derived id names whoever was pressed onto that run, not main's agent.
    it(`is joined by the id the failure names, in its newest attempt, not by the newest failed run's`, () => {
        const second = agentCard(fixAttemptId(FIXER, 2));
        const pressed = agentCard(ciFixConversationId(`web`, 43), { status: `idle` });
        expect(read(failing({ fixer: FIXER }), [pressed, agentCard(FIXER, { status: `stopped` }), second]).view.fixer).toBe(second);
    });

    it(`still has the failure when the fleet no longer carries its conversation`, () => {
        expect(read(failing({ fixer: FIXER, decision: decided(`fix-up`) }))).toMatchObject({
            view: { state: `fixing`, fixer: undefined },
            story: `working`,
        });
    });
});

it(`orders failures by the longest-failing workflow each holds now, where the daemon times them apart`, () => {
    // One failure stood open for weeks over other breakages, and said "since Oct 5" over a CI breakage of that morning.
    const web = failing({ since: NOW - 40 * DAY, workflows: [{ name: `CI`, runId: 43, jobs: [`unit`], since: NOW - 2 * MINUTE }] });
    const api = failing({ repo: `api`, since: NOW - 10 * MINUTE });
    expect(mainFailuresOf([web, api], [], []).map((view) => view.failure.repo)).toEqual([`api`, `web`]);
    expect(mainFailuresOf(undefined, [], [])).toEqual([]);
});

// Two "Fix with agent" buttons on one breakage: the banner showed its agent working while the row under it offered another.
it.each<[string, CiMainFailure, PipelineRun[], { offersFix: boolean; leadsRows: boolean }]>([
    [`an agent on it`, failing({ fixer: FIXER }), [runAt(43, `failed`, 9)], { offersFix: false, leadsRows: true }],
    [
        `a person's stop`,
        failing({ fixer: FIXER, decision: decided(`spent`, { reason: `stopped` }) }),
        [runAt(43, `failed`, 9)],
        { offersFix: true, leadsRows: true },
    ],
    [`repairs off`, failing({ decision: decided(`reported`) }), [runAt(43, `failed`, 9)], { offersFix: true, leadsRows: true }],
    [`nobody on a run the board no longer lists`, failing(), [runAt(43, `failed`, 9, { repo: `api` })], { offersFix: false, leadsRows: false }],
])(`holds the branch's one fix press over %s`, (_, failure, runs, expected) => {
    const { view } = read(failure, [], runs);
    expect({ offersFix: offersFix(view), leadsRows: leadsRows(view) }).toEqual(expected);
});

// WHERE THE FIX STANDS. Since 2026-12-04 main's agent owns its failure until main passes, so between its turns the banner
// says what it does next by itself, never its card's "Agent failed" or "Nothing changed" as the reader's to act on.
describe(`the story`, () => {
    const pushed = { sha: `9f8e7d6c5b4a`, at: NOW - 5 * MINUTE };
    const nightly: CiMainFailureWorkflow = { name: `Nightly`, runId: 30, jobs: [`smoke`], trigger: `schedule` };
    const ci: CiMainFailureWorkflow = { name: `CI`, runId: 43, jobs: [`unit`] };
    const CI = { workflow: `CI` };
    const passed = (minutesAgo: number, workflow: string) => runAt(61, `success`, minutesAgo, { workflow });

    it.each<[MainFailureStory, string, AgentSummary["status"], Partial<CiMainFailure>, PipelineRun[]]>([
        [`working`, `a live turn, whatever it did before`, `running`, { pushed, retryAt: NOW }, []],
        [`needsYou`, `a question`, `awaiting`, { retryAt: NOW }, []],
        [`ready`, `work held on its branch, newer than any push`, `ready`, { pushed }, []],
        [`retrying`, `a turn that failed and goes again by itself`, `error`, { retryAt: NOW + MINUTE, pushed }, []],
        [`ended`, `a turn that changed nothing`, `idle`, {}, []],
        [`landed`, `a landed fix no run has started since`, `landed`, {}, [runAt(42, `running`, 6)]],
        [`proving`, `a landed fix with a run started since`, `landed`, {}, [runAt(44, `running`, 4)]],
        [`stalled`, `a landed fix a run passed after, from a daemon that tells no workflows apart`, `landed`, {}, [runAt(44, `success`, 4)]],
        [`landed`, `a landed fix only another branch ran after`, `landed`, {}, [runAt(44, `success`, 4, { branch: `feat/x` })]],
        // Scorecard passed after the push while CI itself had been cancelled: the banner said "newer runs on main pass".
        [
            `stalled`,
            `a landed fix with its CI cancelled and its nightly on a schedule`,
            `landed`,
            { workflows: [ci, nightly] },
            [passed(3, `Scorecard`), runAt(60, `canceled`, 3, CI)],
        ],
        [`landed`, `a landed fix another workflow passed after`, `landed`, { workflows: [ci, nightly] }, [passed(3, `Scorecard`)]],
        [`landed`, `a fix not pushed yet, whatever else blocks it`, `landed`, { workflows: [ci, nightly] }, [runAt(60, `canceled`, 9, CI)]],
        [`collecting`, `a run going after the land that already fails`, `landed`, {}, [runAt(43, `running`, 4)]],
        [`failed-again`, `a run that failed after the land`, `landed`, {}, [runAt(43, `failed`, 4)]],
        [`landed`, `the failure it landed for`, `landed`, {}, [runAt(43, `failed`, 6)]],
        // Never "commit and push it" over a fix the agent pushed itself.
        [`pushed`, `its own push, no run of it yet`, `idle`, { pushed }, [runAt(50, `running`, 9, { sha: `0123456789ab` })]],
        // The forge opens the pushed commit's run a little before the turn that pushed it ends, and spells it whole.
        [`proving`, `its own push, that commit's run going`, `idle`, { pushed }, [runAt(51, `running`, 6, { sha: `9F8E7D6C5B4A3f2e1d0c` })]],
        [`proving`, `its own push, a later commit's run going`, `idle`, { pushed }, [runAt(52, `queued`, 4, { sha: `fedcba987654` })]],
        [`stalled`, `its own push, passed over by its schedule`, `idle`, { pushed, workflows: [nightly] }, [passed(4, `CI`)]],
        [`ended`, `its own push, failed too and answered`, `idle`, { pushed }, [runAt(43, `failed`, 4)]],
    ])(`is %s over %s`, (story, _, status, over, runs) => {
        expect(read(failing({ fixer: FIXER, ...over }), [agentCard(FIXER, { status, updatedAt: NOW - 5 * MINUTE })], runs).story).toBe(story);
    });

    // A docs line landed beside a dashboard step is not the fix, and naming a step while committing nothing is how the
    // daemon's "no fix found" hand-back comes about: either way the step is the word, once the turn that said it is over.
    it(`tells a step outside the repository ahead of what the agent holds or was handed back for`, () => {
        const steps = [{ conversationId: FIXER, step: STEP, at: 1 }];
        const over = (status: AgentSummary["status"], decision: MainFailureDecision) =>
            read(failing({ fixer: FIXER, decision }), [agentCard(FIXER, { status })], [], steps).story;
        expect(over(`landed`, decided(`fix-up`))).toBe(`outside`);
        expect(over(`idle`, decided(`spent`, { reason: `no-change` }))).toBe(`outside`);
        expect(over(`running`, decided(`fix-up`))).toBe(`working`);
        expect(over(`idle`, decided(`reported`))).toBe(`reported`);
    });

    it(`is the reader's once a person stopped the agent, and nobody's before the daemon decided`, () => {
        const stopped = failing({ fixer: FIXER, decision: decided(`spent`, { reason: `stopped` }), pushed, retryAt: NOW });
        expect(read(stopped, [agentCard(FIXER, { status: `stopped` })]).story).toBe(`waits`);
        expect(read(failing()).story).toBe(`unassigned`);
    });

    it.each<[ReturnType<typeof restingPillOf>, AgentSummary["status"], Partial<CiMainFailure>]>([
        [`retrying`, `error`, { retryAt: NOW + MINUTE }],
        [`pushed`, `idle`, { pushed }],
        [`standingBy`, `idle`, {}],
        [undefined, `running`, { pushed }],
        [undefined, `ready`, { pushed }],
        [undefined, `stopped`, { decision: decided(`spent`, { reason: `stopped` }) }],
    ])(`puts %s in the pill of an agent whose card says %s`, (pill, status, over) => {
        const { view, story } = read(failing({ fixer: FIXER, ...over }), [agentCard(FIXER, { status })]);
        expect(restingPillOf(view, story)).toBe(pill);
    });
});

describe(`the runs drawn in the block`, () => {
    it(`are the branch's failures nothing has passed since, and its runs still going, in the board's order`, () => {
        const going = runAt(50, `running`, 1);
        const newest = runAt(49, `failed`, 2, { sha: `b` });
        const older = runAt(48, `failed`, 3, { sha: `a` });
        const history = runAt(40, `failed`, 9, { sha: `old` });
        const passed = runAt(45, `success`, 8, { sha: `ok` });
        const others = [runAt(47, `canceled`, 4), runAt(46, `failed`, 5, { branch: `feat/x` }), runAt(44, `failed`, 6, { repo: `api` })];
        const runs = [going, newest, older, ...others, passed, history];
        expect(coveredRuns(failing(), runs, new Map([[history, passed]]))).toEqual([going, newest, older]);
        // The daemon tracks a nightly apart, so a later commit whose CI passed does not file its failure away.
        const named = failing({ workflows: [{ name: `Nightly`, runId: 40, jobs: [`smoke`] }] });
        expect(coveredRuns(named, runs, new Map([[history, passed]]))).toContain(history);
    });

    // GitHub shows a workflow's newest run as its state: a cancelled one is why nothing measured the fix.
    it(`take in a failing workflow's newest run when it was cancelled after the failure, until a later one goes`, () => {
        const failed = runAt(43, `failed`, 9, { workflow: `CI` });
        const cancelled = runAt(60, `canceled`, 3, { workflow: `CI` });
        const beside = [runAt(41, `canceled`, 10, { workflow: `CI` }), runAt(61, `canceled`, 2, { workflow: `Scorecard` })];
        const named = failing({ workflows: [{ name: `CI`, runId: 43, jobs: [`unit`] }] });
        expect(coveredRuns(named, [cancelled, failed, ...beside], new Map())).toEqual([cancelled, failed]);
        const going = runAt(62, `running`, 1, { workflow: `CI` });
        expect(coveredRuns(named, [going, cancelled, failed, ...beside], new Map())).toEqual([going, failed]);
    });
});

// What stands between a failing workflow and passing, and so what the reader can press.
it.each<[WorkflowBlocker["kind"], string, Partial<CiMainFailureWorkflow>, PipelineRun[], object?]>([
    [`next`, `a push measures it`, { trigger: `push` }, []],
    [`measuring`, `a later run of it goes`, {}, [runAt(50, `queued`, 1, { workflow: `CI` })]],
    [`measuring`, `its failing run is re-run under the same id`, {}, [runAt(43, `running`, 9, { workflow: `CI` })]],
    [
        `next`,
        `only another workflow or branch runs`,
        {},
        [runAt(51, `running`, 1, { workflow: `Scorecard` }), runAt(52, `running`, 1, { workflow: `CI`, branch: `feat/x` })],
    ],
    [`cancelled`, `its newest run after the failure was cancelled`, {}, [runAt(60, `canceled`, 1, { workflow: `CI` })]],
    [`next`, `the cancelled run is older than the failure`, {}, [runAt(41, `canceled`, 20, { workflow: `CI` })]],
    [`scheduled`, `only its schedule runs it`, { trigger: `schedule` }, []],
    [`scheduled`, `the failing run says so and the daemon does not`, {}, [runAt(43, `failed`, 1, { workflow: `CI`, trigger: `schedule` })]],
    // Nightly 43471063277: a hand-started Nightly's fix was pushed, and the banner kept saying "commit and push it".
    [
        `byHand`,
        `it was started by hand and only another workflow is pushed`,
        { trigger: `workflow_dispatch` },
        [runAt(41, `success`, 20, { workflow: `Scorecard`, trigger: `push` })],
    ],
    [
        `next`,
        `it was started by hand but pushes run it too`,
        { trigger: `workflow_dispatch` },
        [runAt(40, `success`, 20, { workflow: `CI`, trigger: `push` })],
    ],
    [`next`, `it failed under three days ago`, { failedAt: NOW - 3 * DAY + MINUTE }, []],
    [`quiet`, `nothing ran it for days`, { failedAt: NOW - 4 * DAY }, [], { pushless: false }],
    [`quiet`, `nothing ran a nightly for days`, { failedAt: NOW - 4 * DAY, trigger: `schedule` }, [], { pushless: true }],
])(`a workflow is %s where %s`, (kind, _, over, runs, more = {}) => {
    expect(blockerOf(failing(), { name: `CI`, runId: 43, jobs: [`unit`], ...over }, runs, NOW)).toMatchObject({ kind, ...more });
});

it(`links each failing workflow to its run, on the board or off it, and leaves GitLab's one pipeline unnamed`, () => {
    const workflows = [
        { name: `Nightly`, runId: 30, jobs: [`smoke`] },
        { name: `CI`, runId: 52, jobs: [`unit`] },
    ];
    const listed = pipelineRun({ runId: 52 });
    const linked = failingWorkflowsOf(failing({ workflows }), [listed], { host: `github`, url: `https://github.com/acme/web` }, NOW);
    expect(linked.map(({ url, listed: onBoard, named }) => ({ url, onBoard, named }))).toEqual([
        { url: `https://github.com/acme/web/actions/runs/30`, onBoard: false, named: true },
        { url: listed.url, onBoard: true, named: true },
    ]);
    const [gitlab] = failingWorkflowsOf(failing({ workflows }), [], { host: `gitlab`, url: `https://gitlab.com/acme/api` }, NOW);
    expect(gitlab).toMatchObject({ named: false, url: `https://gitlab.com/acme/api/-/pipelines/30` });
});

it(`folds a long list of jobs, but never a single one`, () => {
    expect(jobsAtAGlance([`a`, `b`, `c`, `d`])).toEqual({ shown: [`a`, `b`, `c`, `d`], folded: [] });
    expect(jobsAtAGlance([`a`, `b`, `c`, `d`, `e`])).toEqual({ shown: [`a`, `b`, `c`], folded: [`d`, `e`] });
});
