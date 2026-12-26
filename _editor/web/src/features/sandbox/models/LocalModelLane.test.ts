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
const OTHER = `unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf`;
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
    held: false,
    windows: [{ tokens: 65_536, totalBytes: 6_000_000_000, fits: true }],
});

const [D1, D3] = LOCAL_DECISION_MODELS;
const FIT: LocalModelFitResponse = {
    memoryBytes: 34_359_738_368,
    memoryCapped: false,
    budgetBytes: 27_487_790_694,
    serverReady: true,
    options: [option(QUICK, `Qwen3.5 2B`, `instant`), option(OTHER, `Qwen3.5 9B`, `work`), option(WORK, `Qwen3.8 27B`, `work`)],
    best: { model: WORK, context: `65536` },
    decisions: LOCAL_DECISION_MODELS.map(({ id, label, weightsBytes, licence }) => ({
        model: id,
        label,
        weightsBytes,
        licence,
        held: false,
        totalBytes: 2_100_000_000,
        fits: true,
        fullSpeed: true,
    })),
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

const models = (el: HTMLElement): string[] => [...el.querySelectorAll(`[data-local-model]`)].map((row) => row.textContent ?? ``);

it(`offers one model for coding and one for decisions, whatever else the machine could run`, () => {
    const { el } = lane([]);
    expect(models(el)).toEqual([expect.stringMatching(/Qwen3\.8 27B.*Recommended for coding/s), expect.stringMatching(/d1 2B.*Recommended for decisions/s)]);
});

// Matched on the weights, not the id: the entry that caused this was named `localmodel-qwen3-5-2b`, not `localmodel`.
it(`shows the models already taken in place of a recommendation, whatever their entries are called`, () => {
    const { el } = lane([localModel(`localmodel-mine`, OTHER, { state: `pending`, detail: `loading the model` }), localModel(`judge`, D3!.id, { state: `active` })]);
    expect(models(el)).toEqual([expect.stringMatching(/Qwen3\.5 9B.*loading the model/s), expect.stringContaining(`d3 nano`)]);
    expect(el.querySelector(`[data-local-model-start]`)).toBeNull();
});

// An older daemon offers a model squeezed under the window an agent turn needs, which refuses every turn.
it(`recommends no coding model that cannot hold an agent turn, and still offers the one for decisions`, () => {
    const { el } = lane([], { ...FIT, best: { model: WORK, context: `32768` } });
    expect(el.querySelector(`[data-local-no-coding]`)).not.toBeNull();
    expect(models(el)).toEqual([expect.stringContaining(`d1 2B`)]);
});

it.each([
    [`the coding model`, `coding`, WORK, { model: WORK, context: `65536` }, [`endpoint/served`]],
    // Its window is not the reader's to set, so none is sent.
    [`the decision model, not`, `decisions`, D1!.id, { model: D1!.id }, []],
])(`hands %s on to chat once it serves`, async (_, rung, model, config, handed) => {
    const { el, ready } = lane([]);
    start(el, rung)!.click();
    await settle();
    expect(add.mock.calls.map((call) => (call as unknown[])[0])).toEqual([{ id: expect.any(String), kind: `localmodel`, config }]);
    capabilities.value = [localModel(`served`, model, { state: `active`, detail: `serving` })];
    await settle();
    expect(ready).toEqual(handed);
});

it(`refreshes the picker and reports ready once if the lane closes after the write but before the model serves`, async () => {
    const { el, close } = lane([]);
    start(el, `coding`)!.click();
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

// The way back: a model costs gigabytes, and the lane once had no press that gave them back.
it(`removes a taken model and deletes its weights, once confirmed`, async () => {
    const { el } = lane([localModel(`localmodel-27b`, WORK, { state: `active`, detail: `serving` })]);
    el.querySelector<HTMLButtonElement>(`[data-local-model-discard="coding"]`)!.click();
    await settle();
    expect(remove.mutateAsync).not.toHaveBeenCalled();
    // The dialog is teleported to <body>, off the lane's own element.
    [...document.body.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.trim() === `Remove`)!.click();
    await settle();
    expect(remove.mutateAsync).toHaveBeenCalledWith(`localmodel-27b`);
    expect(deleteLocalModelWeights).toHaveBeenCalledWith(WORK);
});

it(`gives back a download no longer offered, without offering to start it`, async () => {
    const { el } = lane([], { ...FIT, options: FIT.options.map((row) => ({ ...row, held: row.model === QUICK })) });
    const line = el.querySelector(`[data-local-leftover="${QUICK}"]`)!;
    expect(line.querySelectorAll(`button`)).toHaveLength(1);
    line.querySelector(`button`)!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.trim() === `Delete`)!.click();
    await settle();
    expect(remove.mutateAsync).not.toHaveBeenCalled();
    expect(deleteLocalModelWeights).toHaveBeenCalledWith(QUICK);
});
