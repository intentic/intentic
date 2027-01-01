import { ciFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { agentCard, pipelineRun } from "../../testing.js";
import { earlierReleaseAgent, releasesOwed, sameFailure, withReleaseRuns, withSameFailure } from "./release-failures.js";

/* A release workflow's failures across its releases (2027-01-01): what is kept of them once the board's list has let go of
   the runs, which one an agent may start on, and which an earlier release's agent speaks for. */

const TRIES = 3;
const release = (runId: number, over: Partial<PipelineRun> = {}): PipelineRun =>
    pipelineRun({ runId, branch: `v1.${runId}.0`, sha: `rel${runId}`, workflow: `npm publish`, ...over });
const id = (runId: number): string => ciFixConversationId(`web`, runId);
const keptOf = (...runs: PipelineRun[]) => withReleaseRuns({}, runs);
const runsKept = (releases: ReturnType<typeof keptOf>) => Object.values(releases).flat().map(({ runId }) => runId);

test("a workflow's failed releases are kept until one of it passes, each workflow on its own", () => {
    const failed = keptOf(release(1), release(2), release(3, { workflow: `webstore publish` }), pipelineRun({ runId: 4, branch: `main` }), release(5, { fork: true }));
    expect(Object.keys(failed)).toEqual([`web\nnpm publish`, `web\nwebstore publish`]);
    expect(runsKept(failed)).toEqual([2, 1, 3]);
    // Heard again, nothing is written.
    expect(withReleaseRuns(failed, [release(2), release(1)])).toBe(failed);
    expect(runsKept(withReleaseRuns(failed, [release(6, { status: `success` })]))).toEqual([3]);
    // The failed run itself, re-run to a pass; an older release's pass says nothing of a newer failure.
    expect(runsKept(withReleaseRuns(failed, [release(2, { status: `success` })]))).toEqual([3]);
    expect(runsKept(withReleaseRuns(failed, [release(1, { status: `success` })]))).toEqual([2, 3]);
});

test("the release a long row of later ones failed the same as is kept however many follow it", () => {
    let releases = keptOf(release(1));
    for (let runId = 2; runId <= 40; runId += 1) {
        releases = withSameFailure(withReleaseRuns(releases, [release(runId)]), release(runId), 1);
    }
    expect(runsKept(releases)).toHaveLength(21);
    expect(runsKept(releases).at(-1)).toBe(1);
});

test("two releases failed alike when both name the same errors, whatever version each says", () => {
    const failed = (runId: number, ...named: string[]) => ({ branch: `v1.${runId}.0`, evidence: { named } });
    expect(sameFailure(failed(1, `publish: 1.1.0 was refused`), failed(2, `publish: 1.2.0 was refused`))).toBe(true);
    expect(sameFailure(failed(1, `publish: refused`), failed(2, `publish: refused`, `publish: no token`))).toBe(false);
    // A log that could not be read says nothing, which is not the same thing.
    expect(sameFailure(failed(1), failed(2))).toBe(false);
});

const agents = (statuses: Record<number, AgentSummary["status"]>): AgentSummary[] => Object.entries(statuses).map(([runId, status]) => agentCard(id(Number(runId)), { status }));

it.each<[string, PipelineRun[], Record<number, AgentSummary["status"]>, number[]]>([
    [`the newest failed release of a workflow is owed one`, [release(1), release(2)], {}, [2]],
    [`one an agent was put on is not`, [release(1), release(2)], { 2: `error` }, []],
    [`a fix still going on an earlier release holds the later ones`, [release(1), release(2)], { 1: `running` }, []],
    [`so does one waiting for review`, [release(1), release(2)], { 1: `ready` }, []],
    [`one that landed and did not help frees the next`, [release(1), release(2)], { 1: `landed` }, [2]],
    [`three releases in a row with an agent on each are the reader's`, [1, 2, 3, 4].map((runId) => release(runId)), { 1: `landed`, 2: `landed`, 3: `error` }, []],
    [`a newer release still running holds it back`, [release(1), release(2, { status: `running` })], {}, []],
    [`another workflow's does not`, [release(1), release(2, { status: `running`, workflow: `webstore publish` })], {}, [1]],
    [`a fork's waits for a press`, [release(1, { fork: true })], {}, []],
])(`%s`, (_, runs, statuses, expected) => {
    const picture = { releases: keptOf(...runs), roster: agents(statuses), archivedIds: [], runs, steps: [] };
    expect(releasesOwed(picture, TRIES).map(({ run }) => run.runId)).toEqual(expected);
});

test("the earlier release's agent speaks for one that failed the same until that run goes again, or the agent is filed away", () => {
    const releases = withSameFailure(keptOf(release(1), release(2)), release(2), 1);
    const roster = agents({ 1: `idle` });
    const speaker = (over: object = {}) => earlierReleaseAgent({ releases, roster, archivedIds: [], ...over }, release(2))?.base;
    expect(speaker()).toBe(id(1));
    expect(speaker({ releases: withReleaseRuns(releases, [release(2, { status: `running` })]) })).toBeUndefined();
    expect(speaker({ roster: [], archivedIds: [id(1)] })).toBeUndefined();
    // Put on this release itself, its own agent is the one.
    expect(speaker({ roster: agents({ 1: `idle`, 2: `idle` }) })).toBeUndefined();
});
