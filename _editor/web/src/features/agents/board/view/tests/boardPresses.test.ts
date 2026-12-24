import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { type EffectScope, effectScope, nextTick, ref, shallowRef } from "vue";
import type { RouteLocationRaw, Router } from "vue-router";
import type { Strip } from "../../../../../models/conversations/tabs/tabFacts";
import { forgetOperations } from "../../../../../workbench/operations/operations";
import { useBoardPresses } from "../boardPresses";
import { linkOf, page } from "../../../../../lib/routes/links";
import { activeSandboxId } from "../../../../../app/storage/activeSandbox";

const run = (runId: string, state: WorkflowRun[`state`]): WorkflowRun =>
    ({ runId, workflow: { id: `wf`, name: `Review`, steps: [], maxParallel: 1 }, state, startedAt: 1, steps: [] }) as unknown as WorkflowRun;

const running: EffectScope[] = [];
afterEach(() => {
    for (const effects of running.splice(0)) {
        effects.stop();
    }
    forgetOperations();
});

const pressesOf = (runs = shallowRef<readonly WorkflowRun[]>([run(`r1`, `running`)])) => {
    // The sandbox open, which the workflows page opens in: no route of the shell is on screen.
    activeSandboxId.value = `a1b2c3d4e5f6`;
    const write = () => ({ mutateAsync: jest.fn(async (_runId: string): Promise<unknown> => undefined) });
    const workflows = { runs, stop: write(), archive: write(), unarchive: write() };
    const push = jest.fn(async (_to: RouteLocationRaw) => undefined);
    const agents = {
        releaseHeld: jest.fn(async (_id: string, _verb: `approve` | `reject`) => undefined),
        refresh: jest.fn(async () => undefined),
        notice: ref<string>(),
    };
    // A docked chat on a desktop, showing one chat of its own.
    const chat = {
        strip: ref<Strip>({ active: `own`, panes: [`own`], tabs: [] }),
        diagram: ref(false),
        mobile: ref(false),
        follow: jest.fn((_run: WorkflowRun) => undefined),
        point: jest.fn(() => undefined),
    };
    const effects = effectScope();
    running.push(effects);
    // The Workflows extension installed, as most of these presses assume; the ones without it say so.
    const workflowsPage = ref(true);
    const presses = effects.run(() => useBoardPresses({ workflows, agents, router: unstubbed<Router>(`router`, { push }), workflowsPage, chat }))!;
    return { runs, workflows, agents, push, presses, chat, effects, workflowsPage };
};

// A run with two steps whose sessions are `wf-<state>-a` and `wf-<state>-b`, each in the run's own state.
const stepped = (runId: string, state: WorkflowRun[`state`]): WorkflowRun => {
    const design = [`a`, `b`].map((id) => ({ id, title: id, needs: [] }));
    const step = state === `running` ? `running` : `done`;
    return {
        ...run(runId, state),
        workflow: { id: `wf`, name: `Review`, steps: design, maxParallel: 2 },
        steps: design.map((one) => ({ stepId: one.id, state: step, conversationId: `wf-${runId}-${one.id}` })),
    } as unknown as WorkflowRun;
};

describe(`a workflow run's row`, () => {
    // The daemon has no `stopping`: a run reads `running` until it winds down, so a board that forgot its own ask
    // offered Stop again to whoever left and came back.
    it(`stays stopping on a board opened again, and takes no second press, until the ledger says the run stopped`, async () => {
        const first = pressesOf();
        await first.presses.stopRun(run(`r1`, `running`));
        first.effects.stop();

        const back = pressesOf(first.runs);
        expect([...first.presses.stoppingRuns.value, ...back.presses.stoppingRuns.value]).toEqual([`r1`, `r1`]);
        await back.presses.stopRun(run(`r1`, `running`));
        expect(back.workflows.stop.mutateAsync).not.toHaveBeenCalled();

        first.runs.value = [run(`r1`, `stopped`)];
        await nextTick();
        expect([...back.presses.stoppingRuns.value]).toEqual([]);
    });

    it(`lets a stop the daemon refused go at once, rather than leave the row stuck, and says why on the strip`, async () => {
        const { workflows, agents, presses } = pressesOf();
        workflows.stop.mutateAsync.mockImplementation(async () => {
            throw new Error(`The ledger is locked by another write.`);
        });
        await presses.stopRun(run(`r1`, `running`));
        expect([...presses.stoppingRuns.value]).toEqual([]);
        expect(agents.notice.value).toBe(`The ledger is locked by another write.`);
    });

    it(`says why a filing or a restore was refused, rather than throwing at the row`, async () => {
        const { workflows, agents, presses } = pressesOf();
        workflows.archive.mutateAsync.mockRejectedValue(new Error(`refused`));
        workflows.unarchive.mutateAsync.mockRejectedValue(new Error(`gone`));
        await presses.archiveRun(run(`r1`, `done`));
        expect(agents.notice.value).toBe(`refused`);
        await presses.restoreRun(run(`r1`, `done`));
        expect(agents.notice.value).toBe(`gone`);
    });
});

// The row's own press never answers with nothing: twenty presses on one card got nothing from a chat already showing it.
// A sandbox without the Workflows extension still answers the press, in the chat, never with a 404.
it.each([
    { what: `a running run follows it in the chat`, state: `running`, answers: `follow` },
    { what: `one the chat already shows points at the chat too`, state: `running`, shown: true, answers: `follow point` },
    { what: `an ended run a docked chat has nothing of opens its diagram's page`, state: `done`, answers: `page` },
    { what: `an ended run beside a chat wide enough draws it there`, state: `done`, wide: true, answers: `follow` },
    { what: `an ended run with no workflows page is followed`, state: `done`, pageless: true, answers: `follow` },
    { what: `any run on a phone, with no chat beside the board, opens the page`, state: `running`, mobile: true, answers: `page` },
] as const)(`a press on a run's row: $what`, ({ state, answers, ...at }) => {
    const { chat, push, presses, workflowsPage } = pressesOf();
    chat.diagram.value = `wide` in at;
    chat.mobile.value = `mobile` in at;
    workflowsPage.value = !(`pageless` in at);
    if (`shown` in at) {
        chat.strip.value = { active: `wf-r1-b`, panes: [`wf-r1-a`, `wf-r1-b`], tabs: [], run: { runId: `r1`, mode: `live` } };
    }
    presses.openRun(stepped(`r1`, state));
    const pages = push.mock.calls.map(([to]) => linkOf(String(to)));
    expect([...chat.follow.mock.calls.map(() => `follow`), ...chat.point.mock.calls.map(() => `point`), ...pages.map(() => `page`)].join(` `)).toBe(answers);
    if (answers === `page`) {
        expect(pages).toEqual([page.extension(`workflows`, undefined, { query: { run: `r1` } })]);
    }
});

// Usually the countdown or another device beat the press to it.
it(`re-reads the board when the daemon refuses a held wake's release`, async () => {
    const { agents, presses } = pressesOf();
    await presses.releaseWake(`w1`, `approve`);
    expect(agents.refresh).not.toHaveBeenCalled();
    agents.releaseHeld.mockRejectedValue(new Error(`already released`));
    await presses.releaseWake(`w2`, `reject`);
    expect(agents.refresh).toHaveBeenCalledTimes(1);
});
