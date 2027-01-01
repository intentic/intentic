import type { IntenticApi } from "@intentic/extension-api";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { ciFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { unstubbed } from "@intentic/testing";
import { bindHost } from "../host";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { agentCard, pipelineRun } from "../testing";
import { ciAttention } from "./attention";
import { findingOf } from "./inboxSource";

await registerExtensionMessages(extensionIdOf(manifest), messages);

/* CI's breakages as the Inbox's findings: whose move each is, and the board's Fix only where nobody is on it. The tile's
   own suite (ciAttention.test.ts) covers the words of each move. */

const HOUR = 60 * 60_000;
const findings = (board: Parameters<typeof ciAttention>[0], agents: AgentSummary[] = [], now = 2_000) =>
    ciAttention(board, agents, now).map(findingOf);
const failed = pipelineRun({ runId: 1 });
const bindTier = (tier: ReturnType<IntenticApi["sandbox"]["tier"]>) =>
    bindHost(unstubbed<IntenticApi>(`host`, { sandbox: unstubbed<IntenticApi["sandbox"]>(`sandbox`, { tier: () => tier }) }));
const fixer = (status: AgentSummary["status"]) => agentCard(ciFixConversationId(failed.repo, failed.runId), { status });

it(`offers Fix on a failure nobody is on, as the job the press runs as`, () => {
    const runs = [pipelineRun({ runId: 1, workflow: `test` }), pipelineRun({ runId: 2, workflow: `test`, sha: `def5678` })];
    expect(findings({ runs })).toMatchObject([
        { title: `test fails on main`, short: { subject: `test`, detail: `fails on main in web` }, owes: undefined, move: `you`, severity: `danger`, since: 1, fix: { role: `pipeline-fix`, loud: true } },
    ]);
    // (2026-12-21) A failing main line's press continues main's one fix agent, whose turns are the repair job's.
    const failures = [{ repo: `web`, branch: `main`, since: 1, runId: 2, jobs: [`unit`], decision: { kind: `reported` as const, at: 2 } }];
    expect(findings({ runs, failures })).toMatchObject([{ move: `you`, severity: `danger`, fix: { role: `pipeline-repair`, loud: true } }]);
});

it(`calls a failed version bump routine while no agent was tried on it, and main's or a release's failure never`, () => {
    const bump = pipelineRun({ runId: 1, branch: `engines/bump` });
    expect(findings({ runs: [bump] })).toMatchObject([{ move: `you`, severity: `info`, fix: { loud: false } }]);
    expect(findings({ runs: [bump] }, [agentCard(ciFixConversationId(bump.repo, bump.runId), { status: `error` })])).toMatchObject([{ move: `you`, severity: `danger` }]);
    expect(findings({ runs: [pipelineRun({ runId: 1, branch: `feat/scrollback` })] })).toMatchObject([{ severity: `danger`, fix: { loud: true } }]);
});

// By this the host takes the row off the reader as its agent starts, or draws it once while it waits for the night's.
it(`names the conversation an agent would start as, where nobody is on it and the browser can tell`, () => {
    expect(findings({ runs: [failed] })).toMatchObject([{ startsAs: ciFixConversationId(failed.repo, failed.runId) }]);
    expect(findings({ runs: [failed] }, [fixer(`error`)])).toMatchObject([{ startsAs: undefined }]);
    const failures = [{ repo: failed.repo, branch: failed.branch, since: 1, runId: 1, jobs: [`unit`], decision: { kind: `reported` as const, at: 2 } }];
    expect(findings({ runs: [failed], failures })).toMatchObject([{ startsAs: undefined }]);
});

it(`offers no second press where an agent works, or its fix has landed`, () => {
    expect(findings({ runs: [failed] }, [fixer(`running`)])).toMatchObject([
        { move: `agent`, severity: `warning`, agent: { stance: `working` }, owes: undefined, fix: undefined },
    ]);
    expect(findings({ runs: [failed] }, [fixer(`landed`)])).toMatchObject([{ move: `you`, severity: `info`, fix: undefined }]);
});

// 2027-01-01: a release's publish waited on a field in a store's dashboard, and its row had the step to read and no press.
it(`says a step outside the repository whole under the row, with an agent to take it and Re-run for a reader who did`, () => {
    const stepped = (agent: AgentSummary, run = failed) =>
        findings({ runs: [run], ownerSteps: [{ conversationId: agent.id, step: "Rotate `DEPLOY_KEY`.", at: 1 }] }, [agent]);
    bindTier(`maintainer`);
    expect(stepped(fixer(`idle`))).toMatchObject([
        {
            move: `you`,
            outcome: { step: `Rotate DEPLOY_KEY.` },
            agent: { stance: `needs-you`, label: `Your step` },
            fix: { label: `Have agent do it`, role: `pipeline-fix` },
            done: { label: `Re-run` },
        },
    ]);
    // A release says it the same way.
    const release = pipelineRun({ runId: 1, branch: `v1.504.0`, workflow: `webstore publish` });
    expect(stepped(fixer(`idle`), release)).toMatchObject([{ title: `Release v1.504.0 failed`, short: { subject: `Release v1.504.0`, detail: `failed in web` }, fix: { label: `Have agent do it` }, done: { label: `Re-run` } }]);
    // The next release failed on the same thing: that agent's step is its own, though the run it was put on is off the board.
    const next = pipelineRun({ runId: 9, branch: `v1.505.0`, workflow: `webstore publish` });
    const carried = { runs: [next], ownerSteps: [{ conversationId: fixer(`idle`).id, step: `Renew the key.`, at: 1 }], releaseAgents: [{ repo: next.repo, runId: 9, conversationId: fixer(`idle`).id }] };
    expect(findings(carried, [fixer(`idle`)])).toMatchObject([{ title: `Release v1.505.0 failed`, outcome: { step: `Renew the key.` }, fix: { label: `Have agent do it` } }]);
    // Its agent holds a fix to review beside the step: that comes first.
    expect(stepped(fixer(`ready`))).toMatchObject([{ agent: { label: `Your step` }, fix: undefined, done: { label: `Re-run` } }]);
    // The yes to a step that may be in production is a maintainer's.
    bindTier(`collaborator`);
    expect(stepped(fixer(`idle`))).toMatchObject([{ outcome: { step: `Rotate DEPLOY_KEY.` }, fix: undefined, done: { label: `Re-run` } }]);
});

it(`has main's one fix agent take the step it left, as its own job`, () => {
    bindTier(`owner`);
    const agent = fixer(`idle`);
    const failures = [{ repo: failed.repo, branch: failed.branch, since: 1, runId: 1, jobs: [`unit`], fixer: agent.id }];
    const ownerSteps = [{ conversationId: agent.id, step: `Renew the key.`, at: 1 }];
    expect(findings({ runs: [failed], failures, ownerSteps }, [agent])).toMatchObject([{ fix: { label: `Have agent do it`, role: `pipeline-repair` }, done: { label: `Re-run` } }]);
});

// 2026-12-22: main's Mobile run found no macOS runner twice, and the row offered an agent the press would have refused.
it(`leaves a run the CI runners failed to its next re-run, and to the reader without a Fix once none is left`, () => {
    const failedByRunners = (retryAt?: number) =>
        findings({ runs: [failed], runnerFailures: [{ repo: `web`, runId: 1, says: `no runner took it`, retryAt }] });
    expect(failedByRunners(5_000)).toMatchObject([{ move: `others`, severity: `warning`, fix: undefined }]);
    expect(failedByRunners()).toMatchObject([{ move: `you`, owes: `the CI runners failed it, not the code`, severity: `warning`, fix: undefined, done: { label: `Re-run` } }]);
    // The code failed beside it: that run is the one to fix.
    const beside = ciAttention(
        { runs: [failed, pipelineRun({ runId: 2, workflow: `Mobile` })], runnerFailures: [{ repo: `web`, runId: 2, says: `no runner took it` }] },
        [],
    );
    expect(beside).toMatchObject([{ kind: `unowned`, run: { runId: 1 } }]);
});

// 2026-12-22: every runner of the repository was down for sixteen hours and the board said "queued".
it(`files a repository's runs no runner has taken for hours as one row`, () => {
    const now = 1_000 * HOUR;
    const queued = (runId: number, hours: number, branch = `main`) => pipelineRun({ runId, status: `queued`, createdAt: now - hours * HOUR, branch });
    const runs = [queued(1, 14), queued(2, 5), queued(3, 4, `engines/bump`), queued(4, 1), queued(5, 200)];
    expect(findings({ runs }, [], now)).toMatchObject([
        { id: `web\nno-runner`, title: `3 CI runs are stuck in the queue`, short: { subject: `CI queue`, detail: `3 runs stuck in web` }, move: `you`, severity: `warning`, since: now - 14 * HOUR, fix: undefined },
    ]);
});

// (2026-12-22) A branch's fix agent pushes its fix itself, which leaves its own branch, and so its card, with nothing.
it(`leaves a fix its agent pushed to the run that measures it, and hands it back once a day passed without one`, () => {
    const agents = [fixer(`idle`)];
    const pushes = [{ conversationId: fixer(`idle`).id, sha: `0123abcd`, at: 1_000 }];
    expect(findings({ runs: [failed], pushes }, agents, 2 * HOUR)).toMatchObject([
        { move: `others`, clearing: true, owes: `clears when main passes again`, severity: `info`, agent: { label: `Fix pushed` }, fix: undefined },
    ]);
    expect(findings({ runs: [failed], pushes }, agents, 25 * HOUR)).toMatchObject([{ move: `you`, owes: `fix pushed, nothing is checking it` }]);
    // The pushed commit failed too: a failure of its own, which nobody is on yet.
    const again = pipelineRun({ runId: 2, sha: `0123abcd` });
    expect(findings({ runs: [failed, again], pushes }, agents, 2 * HOUR)).toMatchObject([{ move: `you`, severity: `danger`, agent: undefined, short: { subject: `main`, detail: `fails in web` } }]);
    // Without the push its empty branch is a turn that changed nothing.
    expect(findings({ runs: [failed] }, agents, 2 * HOUR)).toMatchObject([{ move: `you`, agent: { label: `Nothing changed` } }]);
});

// 2026-12-30: "Nightly fails on main" stood under "An agent is on it" with "Fix landed" and no word of what it waited for.
it(`says a failing main's landed fix clears when its workflow passes, and that it failed again once a newer run has`, () => {
    const nightly = (runId: number, over: Partial<Parameters<typeof pipelineRun>[0]> = {}) => pipelineRun({ runId, workflow: `Nightly`, createdAt: runId * 1_000, ...over });
    const landed = agentCard(ciFixConversationId(`web`, 1), { status: `landed`, updatedAt: 1_500 });
    const board = (newest: number, ...runs: ReturnType<typeof nightly>[]) => {
        const failures = [{ repo: `web`, branch: `main`, since: 1, runId: newest, jobs: [`e2e`], fixer: landed.id, workflows: [{ name: `Nightly`, runId: newest, jobs: [`e2e`] }] }];
        return findings({ runs: [nightly(1), ...runs], failures }, [landed], 4_000);
    };
    expect(board(1, nightly(2, { status: `running` }))).toMatchObject([
        { title: `Nightly fails on main`, move: `others`, clearing: true, owes: `clears when Nightly passes again`, severity: `info`, since: 1_500, agent: { label: `Fix applied` } },
    ]);
    expect(board(2, nightly(2))).toMatchObject([
        { move: `agent`, clearing: undefined, owes: `failed again: its agent gets the new failure by itself`, agent: { stance: `waiting`, label: `Failed again` } },
    ]);
});
