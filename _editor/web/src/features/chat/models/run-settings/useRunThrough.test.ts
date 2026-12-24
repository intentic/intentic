import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { LoopDesign } from "@intentic/sandbox-contract/schemas/loops";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { computed, ref, shallowRef } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { inSetup } from "../../../../testing/inSetup";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

// Each start answers when the case says so: a loop spends money every round, so what a second press does meanwhile matters.
const starts: { readonly goal: string; readonly started: () => void; readonly refused: (why: Error) => void }[] = [];
// allow(editor-module-mock): a start goes to the sandbox on screen through its plain client; only the daemon stands in.
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({
        loops: {
            start: (loop) =>
                new Promise((started, refused) =>
                    starts.push({ goal: loop.goal, started: () => started({ ...loop, state: `running`, startedAt: 0, resumed: 0, iterations: [] }), refused }),
                ),
        },
    }),
}));
const LOOP: LoopDesign = { id: `passing`, name: `Until it passes`, context: `fresh`, output: { kind: `claim` }, checks: [], maxIterations: 8, stallLimit: 2 };

const { useRunThrough } = await import("./useRunThrough");
const { Conversation } = await import("../../../../models/conversations/session/conversation");
const { rpcKey } = await import("../../../../lib/queryKeys");
const { queryClient } = await import("../../../../lib/queryPersistence");

it(`starts an armed loop once with the words as its goal, keeps them if it is refused, and never takes words typed since`, async () => {
    queryClient.setQueryData(rpcKey(`loops.designs`), { designs: [LOOP] });
    const chat = new Conversation(`c1`);
    const { draft } = chat;
    const { result: run, stop } = inSetup(
        () => useRunThrough(shallowRef(chat), { reachable: ref(true), connected: ref(true), staged: computed(() => draft.value !== ``), draft }),
        { plugins: [(app) => app.use(VueQueryPlugin, { queryClient }), (app) => app.use(createRouter({ history: createMemoryHistory(), routes: [] }))] },
    );
    run.pickLoop(LOOP);
    expect(run.claimSend()).toBe(false);

    draft.value = `fix the build`;
    expect([run.claimSend(), run.claimSend()]).toEqual([true, true]);
    await waitFor(() => expect(starts).toHaveLength(1));
    starts[0]!.refused(new Error(`no room`));
    await waitFor(() => expect(run.loopFailure.value).toBe(`no room`));
    expect([draft.value, run.state.value]).toEqual([`fix the build`, `loop`]);

    run.claimSend();
    await waitFor(() => expect(starts).toHaveLength(2));
    expect(starts[1]!.goal).toBe(`fix the build`);
    draft.value = `and then deploy`;
    starts[1]!.started();
    // Disarmed by its own start, or the next message would loop too.
    await waitFor(() => expect(run.state.value).toBe(`idle`));
    expect(draft.value).toBe(`and then deploy`);
    stop();
});
