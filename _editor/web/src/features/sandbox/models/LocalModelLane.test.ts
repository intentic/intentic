// The press that produced a second entry on one model: only one local model holds the machine's server slot, so the
// loser sits in the model picker as a row that answers "isn't serving yet" forever. A rung that has been taken must
// report, never offer.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { effectScope, h, nextTick, ref } from "vue";
import type { LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { LOCAL_DECISION_MODELS } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { mounting } from "../../../testing/mounting";

const mount = mounting();

const QUICK = `unsloth/Qwen3.5-2B-GGUF/Qwen3.5-2B-Q4_K_M.gguf`;
const WORK = `unsloth/Qwen3.8-27B-GGUF/Qwen3.8-27B-UD-Q4_K_M.gguf`;

const capabilities = ref<CapabilitySummary[]>([]);
const add = jest.fn(async () => undefined);
const remove = { mutateAsync: jest.fn(async (_id: string) => undefined) };
jest.doMock(`../../../models/capabilities/useCapabilities`, () => ({ useCapabilities: () => ({ capabilities, add, remove }) }));
const deleteLocalModelWeights = jest.fn(async (_model: string) => undefined);
jest.doMock("./useLocalModelFit", () => ({ deleteLocalModelWeights }));
jest.doMock(`vue-router`, () => ({ RouterLink: { template: `<a><slot /></a>` } }));

const refresh = jest.fn(async () => undefined);
const { startLocalModelWatch } = await import("./local/localModelWatch");
const { useNotifications } = await import("../../../workbench/notifications/notifications");
const { default: LocalModelLane } = await import("./LocalModelLane.vue");
const { forgetOperations } = await import("../../../workbench/operations/operations");

// The add is kept in the operations ledger, which is module state: a run left there would follow one test into the next.
let session: ReturnType<typeof effectScope>;
beforeEach(() => {
    session = effectScope();
    session.run(() => startLocalModelWatch(refresh));
});
afterEach(() => {
    session.stop();
    forgetOperations();
    for (const mock of [refresh, add, remove.mutateAsync, deleteLocalModelWeights]) {
        mock.mockClear();
    }
    useNotifications().dismissReceipt();
});

const option = (model: string, label: string, tier: `instant` | `work`) => ({
    model,
    label,
    tier,
    weightsBytes: 1_280_835_840,
    held: true,
    windows: [{ tokens: 65_536, totalBytes: 6_000_000_000, fits: true }],
});

const FIT: LocalModelFitResponse = {
    memoryBytes: 34_359_738_368,
    memoryCapped: false,
    budgetBytes: 27_487_790_694,
    serverReady: true,
    options: [option(QUICK, `Qwen3.5 2B`, `instant`), option(WORK, `Qwen3.8 27B`, `work`)],
    instant: { model: QUICK, context: `65536` },
    best: { model: WORK, context: `65536` },
    prefetch: { model: QUICK, state: `idle`, receivedBytes: 0, totalBytes: 0 },
};

const localModel = (id: string, model: string, status: CapabilitySummary[`status`]): CapabilitySummary =>
    ({ id, kind: `localmodel`, status, config: { model, context: `65536` }, secrets: [] }) as unknown as CapabilitySummary;

// The lane over this machine's fit, with what is installed; each provider it hands on to chat lands in `ready`, and
// `close` is its reader leaving.
const lane = (installed: CapabilitySummary[], fit: LocalModelFitResponse = FIT): { el: HTMLElement; ready: string[]; close: () => void } => {
    capabilities.value = installed;
    const ready: string[] = [];
    const open = ref(true);
    const el = mount(() => (open.value ? h(LocalModelLane, { fit, onReady: (provider: string) => ready.push(provider) }) : undefined), {}, { plugins: [(app) => app.use(PrimeVue)] });
    return { el, ready, close: () => (open.value = false) };
};
const start = (el: HTMLElement, key: string): HTMLButtonElement | null => el.querySelector(`[data-local-model-start="${key}"]`);
const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) {
        await nextTick();
        await Promise.resolve();
    }
};

// Matched on the weights, not the id: the entry that caused this was named `localmodel-qwen3-5-2b`, not `localmodel`.
it(`stops offering a model some entry already holds, whatever that entry is called`, () => {
    const { el } = lane([localModel(`localmodel-qwen3-5-2b`, QUICK, { state: `pending`, detail: `loading the model` })]);
    expect(start(el, `instant`)).toBeNull();
    expect(el.textContent).toContain(`loading the model`);
    // The other rung is untouched: one model taken is not the lane taken.
    expect(start(el, `best`)).not.toBeNull();
});

// A work model squeezed under the window an agent turn needs is refused a chat as surely as the quick one.
const SQUEEZED: LocalModelFitResponse = {
    ...FIT,
    fullSpeedBytes: 6_000_000_000,
    options: [
        option(QUICK, `Qwen3.5 2B`, `instant`),
        {
            ...option(WORK, `Phi-4-mini 3.8B`, `work`),
            windows: [
                { tokens: 32_768, totalBytes: 5_300_000_000, fits: true },
                { tokens: 65_536, totalBytes: 7_200_000_000, fits: true },
            ],
        },
    ],
    best: { model: WORK, context: `32768` },
};

it.each([
    [`a work model`, FIT, `best`, WORK, [`endpoint/served`]],
    [`the quick model, not`, FIT, `instant`, QUICK, []],
    [`a work model without the window an agent turn needs, not`, SQUEEZED, `best`, WORK, []],
])(`hands %s on to chat once it serves`, async (_, fit, rung, model, handed) => {
    const { el, ready } = lane([], fit);
    start(el, rung)!.click();
    await settle();
    capabilities.value = [localModel(`served`, model, { state: `active`, detail: `serving` })];
    await settle();
    expect(ready).toEqual(handed);
});

it(`refreshes the picker and reports ready once if the lane closes after the write but before the model serves`, async () => {
    const { el, close } = lane([]);
    start(el, `best`)!.click();
    capabilities.value = [localModel(`served`, WORK, { state: `pending` })];
    await settle();
    close();
    await nextTick();
    expect(refresh).not.toHaveBeenCalled();
    for (let read = 0; read < 2; read += 1) {
        capabilities.value = [localModel(`served`, WORK, { state: `active` })];
        await nextTick();
    }
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(useNotifications().receipt.value?.title).toContain(`Qwen3.8 27B · Ready`);
});

// A decision model is a rung of its own: beside a chat model, for the jobs that pick one of a few answers, never a chat.
it(`takes over from the decision model already here, and is never handed to a chat`, async () => {
    const [D1, D3] = LOCAL_DECISION_MODELS;
    const decisions = LOCAL_DECISION_MODELS.map(({ id, label, weightsBytes, licence }) => ({
        model: id,
        label,
        weightsBytes,
        licence,
        held: false,
        totalBytes: 2_100_000_000,
        fits: true,
        fullSpeed: true,
    }));
    const { el, ready } = lane([localModel(`d3`, D3!.id, { state: `active` }), localModel(`chat`, WORK, { state: `active` })], { ...FIT, decisions });
    start(el, D1!.id)!.click();
    await settle();
    // Its window is not the reader's to set, so none is sent.
    expect(add.mock.calls.map((call) => (call as unknown[])[0])).toEqual([{ id: expect.any(String), kind: `localmodel`, config: { model: D1!.id } }]);
    expect(remove.mutateAsync.mock.calls).toEqual([[`d3`]]);
    capabilities.value = [localModel(`d1`, D1!.id, { state: `active` })];
    await settle();
    expect(ready).toEqual([]);
});

// The way back: a model costs gigabytes, and the lane once had no press that gave them back.
it(`removes a taken model and deletes its weights, once confirmed`, async () => {
    const { el } = lane([localModel(`localmodel-27b`, WORK, { state: `active`, detail: `serving` })]);
    el.querySelector<HTMLButtonElement>(`[data-local-model-discard="best"]`)!.click();
    await settle();
    expect(remove.mutateAsync).not.toHaveBeenCalled();
    // The dialog is teleported to <body>, off the lane's own element.
    [...document.body.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.trim() === `Remove`)!.click();
    await settle();
    expect(remove.mutateAsync).toHaveBeenCalledWith(`localmodel-27b`);
    expect(deleteLocalModelWeights).toHaveBeenCalledWith(WORK);
});
