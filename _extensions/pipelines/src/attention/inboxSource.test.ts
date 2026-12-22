import { ciFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { ciAttention } from "./attention";
import { messages } from "../i18n";
import { breakageId, findingOf } from "./inboxSource";
import { manifest } from "../manifest";
import { agentCard, pipelineRun } from "../testing";

await registerExtensionMessages(extensionIdOf(manifest), messages);

/* CI's breakages as the Inbox's findings: the tile's rule for whose move it is, each breakage whole (the agent on it and
   the failed run a Fix acts on), and the board's Fix only where nobody is on it. */

const findings = (runs: Parameters<typeof ciAttention>[0], agents: Parameters<typeof ciAttention>[2] = []) =>
    ciAttention(runs, undefined, agents, undefined).breakages.map(findingOf);

describe(`CI's findings`, () => {
    it(`files a failure nobody is on as the reader's move, in danger, with Fix on its newest failed run`, () => {
        const [finding] = findings([pipelineRun({ runId: 1, workflow: `test`, title: `Bump vite` }), pipelineRun({ runId: 2, workflow: `test`, sha: `def5678` })]);
        expect(finding).toMatchObject({
            id: breakageId({ repo: `web`, branch: `main` }),
            facet: `ci`,
            title: `test fails on main`,
            where: `web`,
            move: `you`,
            owes: `failed, nobody is on it`,
            severity: `danger`,
            since: 1,
            fix: { label: `Fix with agent`, role: `pipeline-fix`, loud: true },
        });
    });

    // The press on a failing main line the backend tracks continues main's one fix agent, whose turns are the repair
    // job's (2026-12-21), so the Inbox's button shows that job's model; with repairs off the failure is only reported.
    it(`offers Fix on a failing main line as the Main CI repair job, where nobody was sent`, () => {
        const failed = pipelineRun({ runId: 2, workflow: `test` });
        const failure = { repo: `web`, branch: `main`, since: 1, runId: 2, jobs: [`unit`], decision: { kind: `reported` as const, at: 2 } };
        const [finding] = ciAttention([failed], [failure], [], undefined).breakages.map(findingOf);
        expect(finding).toMatchObject({ move: `you`, severity: `danger`, fix: { label: `Fix with agent`, role: `pipeline-repair`, loud: true } });
    });

    // 2026-12-22: main's Mobile run found no macOS runner twice, and the row offered an agent the press would have refused.
    it(`leaves a run the CI runners failed to its next re-run, and to the reader without a Fix once none is left`, () => {
        const failed = pipelineRun({ runId: 1, workflow: `Mobile` });
        const at = (retryAt?: number) =>
            ciAttention([failed], undefined, [], undefined, 2_000, undefined, [{ repo: `web`, runId: 1, says: `no runner took it`, retryAt }]).breakages.map(findingOf);
        const [waiting] = at(Date.now() + 60_000);
        expect(waiting).toMatchObject({ title: `Mobile fails on main`, move: `others`, severity: `warning` });
        expect(waiting?.owes).toMatch(/^the CI runners failed it, runs again at /);
        expect(waiting?.fix).toBeUndefined();
        expect(at()).toMatchObject([{ move: `you`, owes: `the CI runners failed it, not the code`, severity: `warning`, fix: undefined }]);
    });

    it(`still offers Fix where the code failed beside a run the runners did`, () => {
        const runs = [pipelineRun({ runId: 1, workflow: `test` }), pipelineRun({ runId: 2, workflow: `Mobile` })];
        const [breakage] = ciAttention(runs, undefined, [], undefined, 2_000, undefined, [{ repo: `web`, runId: 2, says: `no runner took it` }]).breakages;
        expect(breakage).toMatchObject({ kind: `unowned`, run: { runId: 1 } });
    });

    // 2026-12-22: every runner of the repository was down for sixteen hours and the board said "queued".
    it(`files a repository's runs no runner has taken for hours as one row`, () => {
        const HOUR = 60 * 60_000;
        const now = 100 * HOUR;
        const queued = (runId: number, hours: number, over = {}) => pipelineRun({ runId, status: `queued`, createdAt: now - hours * HOUR, workflow: `CI`, ...over });
        const runs = [queued(1, 14), queued(2, 5), queued(3, 4, { branch: `engines/bump` }), queued(4, 1), queued(5, 200)];
        const rows = ciAttention(runs, undefined, [], undefined, now).breakages.map(findingOf);
        expect(rows).toMatchObject([
            { id: `web\nno-runner`, title: `3 CI runs are stuck in the queue`, where: `web`, move: `you`, owes: `no runner is taking its jobs`, severity: `warning`, since: now - 14 * HOUR },
        ]);
        expect(rows[0]?.fix).toBeUndefined();
    });

    it(`files one a fix agent works as the agent's move, with its stance and no second press`, () => {
        const failed = pipelineRun({ runId: 1 });
        const [finding] = findings([failed], [agentCard(ciFixConversationId(failed.repo, failed.runId), { status: `running` })]);
        expect(finding).toMatchObject({ title: `main fails`, move: `agent`, severity: `warning`, agent: { stance: `working` } });
        expect(finding?.owes).toBeUndefined();
        expect(finding?.fix).toBeUndefined();
    });

    // (2026-12-22) A branch's fix agent pushes its fix itself, which leaves its own branch, and so its card, with nothing.
    it(`leaves a fix its agent pushed to the run that measures it, and hands it back once a day passed without one`, () => {
        const failed = pipelineRun({ runId: 1, branch: `bump/kit` });
        const agent = agentCard(ciFixConversationId(failed.repo, failed.runId), { status: `idle` });
        const pushes = [{ conversationId: agent.id, sha: `0123abcd`, at: 1_000 }];
        const HOUR = 60 * 60_000;
        const at = (now: number, runs = [failed]) => ciAttention(runs, undefined, [agent], undefined, now, pushes).breakages.map(findingOf);
        expect(at(2 * HOUR)).toMatchObject([{ move: `agent`, severity: `warning`, agent: { stance: `landed`, label: `Fix pushed` } }]);
        expect(at(2 * HOUR)[0]?.fix).toBeUndefined();
        expect(at(25 * HOUR)).toMatchObject([{ move: `you`, owes: `fix pushed, nothing is checking it` }]);
        // The pushed commit failed too: a failure of its own, which nobody is on yet.
        const again = pipelineRun({ runId: 2, branch: `bump/kit`, sha: `0123abcd` });
        expect(at(2 * HOUR, [failed, again])).toMatchObject([{ move: `you`, owes: `failed, nobody is on it` }]);
        // Without the push its empty branch is a turn that changed nothing.
        expect(ciAttention([failed], undefined, [agent], undefined, 2 * HOUR).breakages.map(findingOf)).toMatchObject([{ move: `you`, agent: { label: `Nothing changed` } }]);
    });

    it(`says a landed fix is the reader's push, and a release's names the release`, () => {
        const failed = pipelineRun({ runId: 1 });
        const [landed] = findings([failed], [agentCard(ciFixConversationId(failed.repo, failed.runId), { status: `landed` })]);
        expect(landed).toMatchObject({ move: `you`, owes: `fix landed: commit and push it`, severity: `info` });
        expect(landed?.fix).toBeUndefined();
        const [release] = findings([pipelineRun({ runId: 3, branch: `v1.2.3` })]);
        expect(release).toMatchObject({ title: `Release v1.2.3 failed`, move: `you`, severity: `danger` });
    });
});
