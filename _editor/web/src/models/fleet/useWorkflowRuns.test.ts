import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { mocked, waitFor } from "@intentic/testing/bun";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { createApp, effectScope, ref } from "vue";
import { rpcKey } from "../../lib/queryKeys";
import type { ProcedureOutput } from "../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import type { FleetAgent } from "./useAgents-fleet";
import { insideRun, laneOfRun, runIdsInLedger, runMatches, useWorkflowRuns } from "./useWorkflowRuns";

// Importing these functions pulls in the fleet store, which reads `window.env` at import time; mocked here even
// though this file never touches it.
jest.doMock("../../app/analytics", () => ({ track: jest.fn(), replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));
// The two filing verbs this file presses; any other call names itself.
const archiveRun = jest.fn();
const unarchiveRun = jest.fn();
jest.doMock("../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ workflows: { archiveRun, unarchiveRun } }) }));
jest.doMock("../../client/sandbox/useSandboxQuery", () => ({ useSandboxQuery: jest.fn() }));

// The grouping rule alone: the pure half of a run row shared by the board's lanes, the board's archive, and the
// floating rail.

const run = (runId: string, over: Partial<WorkflowRun> = {}): WorkflowRun =>
    ({
        runId,
        workflow: { id: `wf`, name: `Two models, one task`, steps: [], maxParallel: 2 },
        repos: [{ repo: `root`, base: `1111111111111111111111111111111111111111` }],
        state: `done`,
        startedAt: 1,
        resumed: 0,
        steps: [],
        ...over,
    }) as WorkflowRun;

const agent = (id: string, runId?: string): FleetAgent =>
    ({
        id,
        title: `Greeting message`,
        ...(runId === undefined ? {} : { workflow: { runId, name: `Two models, one task`, step: `Claude's attempt`, index: 1, total: 3 } }),
    }) as FleetAgent;

// Asks the ledger, not the surface; a run rolled off it has no row anywhere, so its steps must be shown.
it("hides the steps of every run the ledger holds, archived or not, and no other conversation", () => {
    const ledger = runIdsInLedger([run(`r1`), run(`r2`, { archivedAt: 9_000 })]);
    expect([`r1`, `r2`, `gone`, undefined].map((runId) => insideRun(agent(`a`, runId), ledger))).toEqual([true, true, false, false]);
});

// A hit in a step's transcript still surfaces as its run, and only that run's.
it("answers a search by the run's name, its request, or one of its own steps", () => {
    const always = (): boolean => true;
    const never = (): boolean => false;
    expect(runMatches(run(`r1`), `two models`, [], never)).toBe(true);
    expect(runMatches(run(`r1`, { request: `Write the greeting` }), `greeting`, [], never)).toBe(true);
    expect(runMatches(run(`r1`), `nothing`, [agent(`a1`, `r1`)], always)).toBe(true);
    expect(runMatches(run(`r1`), `nothing`, [agent(`a2`, `other`)], always)).toBe(false);
});

// An overspent or errored run needs a person's action, as does a step holding a question, whose own card is not drawn.
it.each([
    [`overspent`, false, `attention`],
    [`error`, false, `attention`],
    [`failed`, false, `attention`],
    [`running`, true, `attention`],
    [`running`, false, `active`],
    [`done`, false, `finished`],
] as const)("files a run that is %s, a step waiting %p, under %s", (state, needsYou, lane) => {
    expect(laneOfRun(run(`r1`, { state }), needsYou)).toBe(lane);
});

// Filing a run away is lossless and undone from the archive itself, so the row moves on the press and the daemon's
// answer only ever confirms it. A refusal puts back that one run's filing, and nothing else the ledger holds.
describe("filing a run on the press", () => {
    // The composable under vue-query's injection, with no component: a mutation needs the client and a scope, nothing
    // that draws.
    const standUp = (): { client: QueryClient; runs: ReturnType<typeof useWorkflowRuns> } => {
        const client = new QueryClient();
        const app = createApp({});
        app.use(VueQueryPlugin, { queryClient: client });
        mocked(useSandboxQuery).mockReturnValue({ query: { data: ref(undefined) } } as never);
        const runs = effectScope().run(() => app.runWithContext(() => useWorkflowRuns()))!;
        return { client, runs };
    };
    // The ledger as the query holds it: the daemon's whole answer, filed under its route name.
    const filedAt = (client: QueryClient, runId: string): number | undefined =>
        client.getQueryData<ProcedureOutput<`workflows.runs`>>(rpcKey(`workflows.runs`))?.runs.find((entry) => entry.runId === runId)?.archivedAt;
    it.each([
        [`archive`, undefined, expect.any(Number)],
        [`unarchive`, 9_000, undefined],
    ] as const)("moves the run on the %s press, and back where it stood, filing date and all, when refused", async (verb, before, during) => {
        const { client, runs } = standUp();
        client.setQueryData(rpcKey(`workflows.runs`), { runs: [run(`r1`, { archivedAt: before }), run(`r2`)] });
        const answer = Promise.withResolvers<never>();
        (verb === `archive` ? archiveRun : unarchiveRun).mockReturnValue(answer.promise);

        const press = runs[verb].mutateAsync(`r1`);

        await waitFor(() => expect(filedAt(client, `r1`)).toEqual(during));
        expect(filedAt(client, `r2`)).toBeUndefined();
        answer.reject(new Error(`the run is still going`));
        await expect(press).rejects.toThrow(`the run is still going`);
        expect(filedAt(client, `r1`)).toBe(before);
    });
});
