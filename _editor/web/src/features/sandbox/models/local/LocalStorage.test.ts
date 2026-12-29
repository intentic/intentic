// A download nothing runs on costs gigabytes and is offered by no row of the lane, so this is the only place that says it is
// here and gives it back.
import "@intentic/testing/dom";
import { LOCAL_DECISION_MODELS } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import type { LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import PrimeVue from "primevue/config";
import { nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";

const mount = mounting();

const capabilities = ref<CapabilitySummary[]>([]);
const remove = { mutateAsync: jest.fn(async (_id: string) => undefined) };
jest.doMock(`../../../../models/capabilities/useCapabilities`, () => ({ useCapabilities: () => ({ capabilities, remove }) }));
const deleteLocalModelWeights = jest.fn(async (_model: string) => undefined);
jest.doMock(`../useLocalModelFit`, () => ({ deleteLocalModelWeights }));
jest.doMock(`../speech/SpeechModelRows.vue`, () => ({ default: { template: `<div />` } }));

const { default: LocalStorage } = await import("./LocalStorage.vue");
const { forgetOperations } = await import("../../../../workbench/operations/operations");

// Memory is told in the units a computer is sold in.
const GB = 1_024 ** 3;
const OLD = `unsloth/Qwen3.5-2B-GGUF/Qwen3.5-2B-Q4_K_M.gguf`;
const WORK = `unsloth/Qwen3.8-27B-GGUF/Qwen3.8-27B-UD-Q4_K_M.gguf`;
const D1 = LOCAL_DECISION_MODELS[0]!;

const FIT: LocalModelFitResponse = {
    memoryBytes: 32 * GB,
    memoryCapped: false,
    budgetBytes: 26 * GB,
    fullSpeedBytes: 24 * GB,
    serverReady: true,
    options: [
        { model: OLD, label: `Qwen3.5 2B`, tier: `instant`, weightsBytes: 1.2 * GB, held: true, windows: [{ tokens: 65_536, totalBytes: 6 * GB, fits: true }] },
        { model: WORK, label: `Qwen3.8 27B`, tier: `work`, weightsBytes: 15 * GB, held: true, windows: [{ tokens: 65_536, totalBytes: 20 * GB, fits: true }] },
    ],
    best: { model: WORK, context: `65536` },
    decisions: [{ model: D1.id, label: D1.label, weightsBytes: D1.weightsBytes, licence: D1.licence, held: false, totalBytes: 2 * GB, fits: true, fullSpeed: true }],
    prefetch: { model: OLD, state: `idle`, receivedBytes: 0, totalBytes: 0 },
};
const running = (id: string, model: string): CapabilitySummary =>
    ({ id, kind: `localmodel`, status: { state: `active` }, config: { model, context: `65536` }, secrets: [] }) as unknown as CapabilitySummary;

const storage = (installed: CapabilitySummary[]): HTMLElement => {
    capabilities.value = installed;
    return mount(LocalStorage, { fit: FIT }, { plugins: [(app) => app.use(PrimeVue)] });
};
const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) {
        await nextTick();
        await Promise.resolve();
    }
};

afterEach(() => {
    forgetOperations();
    remove.mutateAsync.mockClear();
    deleteLocalModelWeights.mockClear();
});

it(`gives back a download nothing runs on, once confirmed, and leaves the models in use alone`, async () => {
    const el = storage([running(`localmodel-27b`, WORK)]);
    const rows = [...el.querySelectorAll<HTMLElement>(`[data-local-leftover]`)];
    expect(rows.map((row) => row.dataset[`localLeftover`])).toEqual([OLD]);

    rows[0]!.querySelector(`button`)!.click();
    await settle();
    document.body.querySelector<HTMLElement>(`[role="menuitem"]`)!.querySelector<HTMLElement>(`a, div`)!.click();
    await settle();
    expect(deleteLocalModelWeights).not.toHaveBeenCalled();
    [...document.body.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.trim() === `Delete`)!.click();
    await settle();
    expect(deleteLocalModelWeights).toHaveBeenCalledWith(OLD);
    expect(remove.mutateAsync).not.toHaveBeenCalled();
});

it(`counts a running model against the free memory, and one only offered not`, () => {
    const line = (el: HTMLElement): string => el.querySelector(`[data-local-memory] [data-account-standing]`)?.textContent ?? ``;
    expect(line(storage([]))).toContain(`24 GB free`);
    expect(line(storage([running(`localmodel-27b`, WORK)]))).toContain(`4 GB free`);
});
