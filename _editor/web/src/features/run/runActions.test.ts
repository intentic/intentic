// A sandbox app's Run in the Run view and its Start in Browsers are one press on one process. The Run view used to keep
// its start in a ref of its own: Browsers' tab of the same app saw nothing going and offered Start again, and a refusal
// that landed after the Run view closed was said to nobody.
import "@intentic/testing/dom";
import { RunTargetsFileSchema } from "@intentic/sandbox-contract/schemas/run-targets";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { appTargets } from "../../models/preview/previewModel";
import { PREVIEW_PROCESS } from "../../models/preview/previewPresses";
import { inSetup } from "../../testing/inSetup";
import { useNotifications } from "../../workbench/notifications/notifications";
import { forgetOperations, operationAt, useOperation } from "../../workbench/operations/operations";
import { useRunActions } from "./runActions";
import type { RunLane } from "./runLanes";
import { runRowsOf, SANDBOX } from "./runRows";

const only = <T>(list: readonly T[]): T => {
    const [one] = list;
    if (one === undefined || list.length !== 1) {
        throw new Error(`expected exactly one, got ${list.length}`);
    }
    return one;
};
const target = only(appTargets(`shop`, [{ app: `web`, command: `pnpm dev`, running: false, healthy: false, installed: true }]));
const declared = RunTargetsFileSchema.parse({ targets: [{ name: `web`, command: `pnpm dev` }] }).targets;
const row = only(runRowsOf(`shop`, { repo: `shop`, path: `shop/.intentic/run.json`, targets: declared }, undefined, [target]));
const item = { key: `shop/web`, repo: `shop`, row, run: undefined, terminal: undefined, state: `idle` as const };
const lanes = ref<readonly RunLane[]>([
    { place: SANDBOX, device: undefined, block: undefined, active: [], idle: [item], elsewhere: [], runnable: [], listError: undefined },
]);

// The daemon's answer to the start, held open until the test settles it.
let answer: { resolve: () => void; reject: (error: Error) => void } | undefined;
const live = {
    start: jest.fn(() => new Promise<void>((resolve, reject) => (answer = { resolve, reject }))),
    stop: jest.fn(() => Promise.resolve()),
};
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:any(.*)*`, component: { template: `<div />` } }] });

const runView = () =>
    inSetup(() => useRunActions(router, live, lanes, ref(true)), { plugins: [(app) => app.use(VueQueryPlugin, { queryClient: new QueryClient() })] });

afterEach(() => {
    forgetOperations();
    useNotifications().dismissReceipt();
    answer = undefined;
});

it(`holds Browsers' Start of the same app while a Run pressed here goes`, () => {
    const view = runView();
    void view.result.runInSandbox(item);

    // What Browsers' tab of the app reads (PreviewTab.vue).
    const tab = inSetup(() => useOperation(PREVIEW_PROCESS(target.id)));
    expect(tab.result.busy.value).toBe(true);
    expect(view.result.pressing(row)).toBe(true);
    view.stop();
    tab.stop();
});

it(`keeps a refusal that lands after the Run view closed, for Browsers and a receipt`, async () => {
    const view = runView();
    const pressed = view.result.runInSandbox(item);
    view.stop();

    answer?.reject(new Error(`port 3000 in use`));
    await pressed;

    expect(operationAt(PREVIEW_PROCESS(target.id))).toMatchObject({ state: `failed`, failure: { detail: `port 3000 in use` } });
    expect(useNotifications().receipt.value).toMatchObject({ tone: `problem`, detail: `port 3000 in use` });

    // The Run view opened again says it at its top, with the fix for a refused start.
    const again = runView();
    expect(again.result.sandboxFailure.value?.text).toContain(`port 3000 in use`);
    expect(again.result.sandboxFailure.value?.fix).toMatchObject({ repo: `shop`, reason: `port 3000 in use` });
    again.stop();
});
