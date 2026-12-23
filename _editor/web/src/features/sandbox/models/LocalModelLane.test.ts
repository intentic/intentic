// The press that produced a second entry on one model: only one local model holds the machine's server slot, so the
// loser sits in the model picker as a row that answers "isn't serving yet" forever. A rung that has been taken must
// report, never offer.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { createApp, effectScope, h, nextTick, ref } from "vue";
import { localModelGb } from "@intentic/capability-catalog";
import type { LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { LOCAL_DECISION_MODELS } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { IconStub } from "@intentic/ui/testing";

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
    refresh.mockClear();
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

const renderWith = (fit: LocalModelFitResponse, installed: CapabilitySummary[]): string => {
    capabilities.value = installed;
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(LocalModelLane, { fit }) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.mount(el);
    const html = el.innerHTML;
    app.unmount();
    el.remove();
    return html;
};

const render = (installed: CapabilitySummary[]): string => renderWith(FIT, installed);
// One verb for both rungs, told apart by which rung it is on.
const START = (key: `instant` | `best`): string => `data-local-model-start="${key}"`;

it(`offers both rungs while nothing is installed`, () => {
    const html = render([]);
    expect(html).toContain(START(`instant`));
    expect(html).toContain(START(`best`));
});

// Matched on the weights, not the id: the entry that caused this was named `localmodel-qwen3-5-2b`, not `localmodel`.
it(`stops offering a model some entry already holds, whatever that entry is called`, () => {
    const html = render([localModel(`localmodel-qwen3-5-2b`, QUICK, { state: `pending`, detail: `loading the model` })]);
    expect(html).not.toContain(START(`instant`));
    expect(html).toContain(`loading the model`);
    // The other rung is untouched: one model taken is not the lane taken.
    expect(html).toContain(START(`best`));
});

it(`says a served model is ready rather than repeating the daemon's row detail`, () => {
    const html = renderWith({ ...FIT, options: FIT.options.map((entry) => ({ ...entry, held: false })) }, [
        localModel(`localmodel`, WORK, { state: `active`, detail: `Qwen3.8 27B · 64k window` }),
    ]);
    expect(html).toContain(`Ready`);
    expect(html).not.toContain(START(`best`));
    expect(html).not.toContain(`Qwen3.8 27B · 64k window`);
    // Taken, its download is behind it: only the rung still on offer says what it would fetch.
    expect(html.match(new RegExp(localModelGb(1_280_835_840).replace(`.`, `\\.`), `g`))).toHaveLength(1);
});

it(`shows what a failed start said, in place of the button that would repeat it`, () => {
    const html = render([localModel(`localmodel`, QUICK, { state: `error`, detail: `llama-server not running, press Update to start it` })]);
    expect(html).toContain(`llama-server not running`);
    expect(html).not.toContain(START(`instant`));
});

// The quick-jobs model writes commit messages and titles and is refused a chat turn, so a served one is reported as what
// it is and pointed at the list that uses it, never offered as the model to chat with.
it(`says a served quick-jobs model is ready for quick jobs, and points at where it is used`, () => {
    const html = render([localModel(`localmodel`, QUICK, { state: `active`, detail: `Qwen3.5 2B · 64k window` })]);
    expect(html).toContain(`Ready`);
    expect(html).toContain(`Choose it for commit messages and titles`);
});

// A serving row's sentence repeats the rung's own name and window, so it gets no line of its own.
it(`calls a serving model ready without repeating what its row already names`, () => {
    const html = render([localModel(`localmodel`, WORK, { state: `active`, detail: `Qwen3.8 27B · 64k window` })]);
    expect(html).toContain(`Ready`);
    expect(html).not.toContain(`Qwen3.8 27B · 64k window`);
});

// Pressing a rung and waiting for it to serve is the whole errand; only a model that can run a chat ends it in one.
it(`hands a served model on to chat only when it can run one`, async () => {
    const started = async (model: string): Promise<string[]> => {
        capabilities.value = [];
        const ready: string[] = [];
        const el = document.createElement(`div`);
        document.body.append(el);
        const app = createApp({ render: () => h(LocalModelLane, { fit: FIT, onReady: (provider: string) => ready.push(provider) }) });
        app.use(PrimeVue);
        app.component(`Icon`, IconStub);
        app.mount(el);
        el.querySelector<HTMLButtonElement>(`[${START(model === QUICK ? `instant` : `best`)}]`)?.click();
        await nextTick();
        await Promise.resolve();
        capabilities.value = [localModel(`served`, model, { state: `active`, detail: `serving` })];
        await nextTick();
        app.unmount();
        el.remove();
        return ready;
    };
    expect(await started(WORK)).toEqual([`endpoint/served`]);
    expect(await started(QUICK)).toEqual([]);
});

it(`refreshes the picker and reports ready once if the lane closes after the write but before the model serves`, async () => {
    capabilities.value = [];
    const el = document.createElement(`div`);
    const app = createApp({ render: () => h(LocalModelLane, { fit: FIT }) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.mount(el);
    el.querySelector<HTMLButtonElement>(`[${START(`best`)}]`)!.click();
    capabilities.value = [localModel(`served`, WORK, { state: `pending` })];
    await nextTick();
    await nextTick();
    app.unmount();
    expect(refresh).not.toHaveBeenCalled();
    capabilities.value = [localModel(`served`, WORK, { state: `active` })];
    await nextTick();
    capabilities.value = [localModel(`served`, WORK, { state: `active` })];
    await nextTick();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(useNotifications().receipt.value?.title).toContain(`Qwen3.8 27B · Ready`);
});

it(`draws the machine as the memory held already and the room left for a model`, () => {
    const html = renderWith({ ...FIT, fullSpeedBytes: 8 * 1024 ** 3 }, []);
    expect(html).toContain(`${localModelGb(8 * 1024 ** 3)} free`);
    expect(html).toContain(`of ${localModelGb(FIT.memoryBytes)}`);
    // 32 GB with 8 free: three quarters held already.
    expect(html).toMatch(/data-local-memory-bar[^>]*>\s*<span[^>]*width: 75%/);
    // An older daemon measured no room: the total alone, and no bar claiming a split it never reported.
    const older = renderWith(FIT, []);
    expect(older).not.toContain(`data-local-memory-bar`);
    expect(older).toContain(localModelGb(FIT.memoryBytes));
    const none = renderWith({ ...FIT, instant: undefined, best: undefined, fullSpeedBytes: 1024 ** 3 }, []);
    expect(none).toContain(`Nothing on the curated list runs at full speed in the ${localModelGb(1024 ** 3)} free here.`);
});

// The costs of an offer read as cells, not a sentence about them: its memory against the room, and its download.
it(`lists what an offer costs as cells, its memory drawn against the room`, () => {
    const html = renderWith({ ...FIT, fullSpeedBytes: 12_000_000_000, options: FIT.options.map((entry) => ({ ...entry, held: false })) }, []);
    expect(html).toContain(localModelGb(1_280_835_840));
    expect(html).toContain(localModelGb(6_000_000_000));
    // Half the room, as a gauge a screen reader names.
    expect(html).toMatch(/role="meter"[^>]*aria-label="Memory while running"[^>]*aria-valuenow="50"/);
});

// What a rung can do is a tick or a cross per job, worked out from the window it was priced at: a work model squeezed
// under the window an agent turn needs is refused a chat as surely as the quick model, so it may not promise one.
describe(`what a rung can do`, () => {
    const jobs = (html: string, key: `instant` | `best`): Record<string, string> => {
        const el = document.createElement(`div`);
        el.innerHTML = html;
        const row = el.querySelector(`[data-local-model="${key}"]`)!;
        return Object.fromEntries([...row.querySelectorAll(`[data-job]`)].map((job) => [job.getAttribute(`data-job`), job.getAttribute(`data-can`)]));
    };

    it(`says the quick model does quick jobs and no chats, and a work model at a full window both`, () => {
        const html = render([]);
        expect(jobs(html, `instant`)).toEqual({ chats: `false`, quick: `true` });
        expect(jobs(html, `best`)).toEqual({ chats: `true`, quick: `true` });
        expect(html).not.toContain(`Chats need`);
    });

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

    it(`takes chats away from a work model under the chat window, and says the memory that would give them back`, () => {
        const html = renderWith(SQUEEZED, []);
        expect(jobs(html, `best`)).toEqual({ chats: `false`, quick: `true` });
        expect(html).toContain(`Chats need a 64k window: ${localModelGb(1_200_000_000)} more free memory`);
    });

    it(`never hands a squeezed work model on as the model to chat with`, async () => {
        capabilities.value = [];
        const ready: string[] = [];
        const el = document.createElement(`div`);
        document.body.append(el);
        const app = createApp({ render: () => h(LocalModelLane, { fit: SQUEEZED, onReady: (provider: string) => ready.push(provider) }) });
        app.use(PrimeVue);
        app.component(`Icon`, IconStub);
        app.mount(el);
        el.querySelector<HTMLButtonElement>(`[${START(`best`)}]`)!.click();
        await nextTick();
        await Promise.resolve();
        capabilities.value = [localModel(`served`, WORK, { state: `active`, detail: `serving` })];
        await nextTick();
        app.unmount();
        el.remove();
        expect(ready).toEqual([]);
    });
});

// A decision model is a rung of its own: beside a chat model, for the jobs that pick one of a few answers, never a chat.
describe(`a decision model`, () => {
    const [D1, D3] = LOCAL_DECISION_MODELS;
    const deciders: NonNullable<LocalModelFitResponse[`decisions`]> = LOCAL_DECISION_MODELS.map(({ id, label, weightsBytes, licence }) => ({
        model: id,
        label,
        weightsBytes,
        licence,
        held: false,
        totalBytes: 2_100_000_000,
        fits: true,
        fullSpeed: true,
    }));
    const DECIDING: LocalModelFitResponse = { ...FIT, decisions: deciders };

    const mounted = (fit: LocalModelFitResponse, installed: CapabilitySummary[], ready: string[] = []): HTMLElement => {
        capabilities.value = installed;
        const el = document.createElement(`div`);
        document.body.append(el);
        const app = createApp({ render: () => h(LocalModelLane, { fit, onReady: (provider: string) => ready.push(provider) }) });
        app.use(PrimeVue);
        app.component(`Icon`, IconStub);
        app.directive(`tooltip`, {});
        app.mount(el);
        return el;
    };
    const row = (el: HTMLElement, model: string): HTMLElement | null => el.querySelector(`[data-local-model="${model}"]`);
    const settle = async (): Promise<void> => {
        for (let i = 0; i < 5; i += 1) {
            await nextTick();
            await Promise.resolve();
        }
    };

    beforeEach(() => {
        add.mockClear();
        remove.mutateAsync.mockClear();
    });
    afterEach(() => {
        document.body.innerHTML = ``;
    });

    it(`names the jobs it does and the terms it comes under, before it is taken`, () => {
        const offered = row(mounted(DECIDING, []), D1!.id)!;
        expect([...offered.querySelectorAll(`[data-job]`)].map((job) => job.getAttribute(`data-job`))).toEqual([`loop-verdict`, `model-router`, `subagent-sizing`]);
        const terms = offered.querySelector<HTMLAnchorElement>(`a[href="${D1!.licence.url}"]`);
        expect(terms?.textContent).toContain(`$10M`);
        // Not measured until it has run here.
        expect(offered.textContent).not.toContain(`answers in`);
    });

    it(`leaves out one the machine has no room for, and keeps one already taken`, () => {
        const cramped = { ...DECIDING, decisions: deciders.map((entry) => ({ ...entry, fullSpeed: false })) };
        expect(row(mounted(cramped, []), D1!.id)).toBeNull();
        expect(row(mounted(cramped, [localModel(`d1`, D1!.id, { state: `active` })]), D1!.id)?.textContent).toContain(`Ready`);
    });

    it(`takes over from the decision model already here, and is never handed to a chat`, async () => {
        const ready: string[] = [];
        const el = mounted(DECIDING, [localModel(`d3`, D3!.id, { state: `active` }), localModel(`chat`, WORK, { state: `active` })], ready);
        el.querySelector<HTMLButtonElement>(`[${`data-local-model-start="${D1!.id}"`}]`)!.click();
        await settle();
        // Its window is not the reader's to set, so none is sent.
        expect(add.mock.calls.map((call) => (call as unknown[])[0])).toEqual([{ id: expect.any(String), kind: `localmodel`, config: { model: D1!.id } }]);
        expect(remove.mutateAsync.mock.calls).toEqual([[`d3`]]);
        capabilities.value = [localModel(`d1`, D1!.id, { state: `active` })];
        await settle();
        expect(ready).toEqual([]);
    });

    it(`says how long one answer took here, once it has run`, () => {
        const measured = { ...DECIDING, decisions: deciders.map((entry) => ({ ...entry, held: true, decisionMs: 640 })) };
        expect(row(mounted(measured, []), D1!.id)?.textContent).toContain(`answers in 0.6 s`);
    });
});

// THE WAY BACK. A model costs gigabytes, and the lane once had no press that gave them back: a taken rung only reported,
// and the prefetch fetched the quick model on a first visit with nothing to undo it once it had landed.
describe(`taking a model back`, () => {
    const mounted = (fit: LocalModelFitResponse, installed: CapabilitySummary[]): HTMLElement => {
        capabilities.value = installed;
        const el = document.createElement(`div`);
        document.body.append(el);
        const app = createApp({ render: () => h(LocalModelLane, { fit }) });
        app.use(PrimeVue);
        app.component(`Icon`, IconStub);
        app.directive(`tooltip`, {});
        app.mount(el);
        return el;
    };
    const discard = (el: HTMLElement, key: string): HTMLButtonElement | null =>
        el.querySelector<HTMLButtonElement>(`[data-local-model-discard="${key}"]`);
    // The dialog is teleported to <body>, off the lane's own element.
    const confirmNamed = (name: string): HTMLButtonElement | undefined =>
        [...document.body.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.trim() === name);
    const settle = async (): Promise<void> => {
        for (let i = 0; i < 5; i += 1) {
            await nextTick();
            await Promise.resolve();
        }
    };

    afterEach(() => {
        document.body.innerHTML = ``;
        remove.mutateAsync.mockClear();
        deleteLocalModelWeights.mockClear();
    });

    it(`offers it only where there is something to give back: an entry, or weights on disk`, () => {
        const nothingHeld = mounted({ ...FIT, options: FIT.options.map((entry) => ({ ...entry, held: false })) }, []);
        expect(discard(nothingHeld, `instant`)).toBeNull();
        expect(discard(nothingHeld, `best`)).toBeNull();
        document.body.innerHTML = ``;

        const el = mounted(FIT, [localModel(`localmodel`, WORK, { state: `active`, detail: `serving` })]);
        expect(discard(el, `best`)?.getAttribute(`aria-label`)).toBe(`Remove Qwen3.8 27B`);
        expect(discard(el, `instant`)?.getAttribute(`aria-label`)).toBe(`Delete the download`);
    });

    it(`removes a taken model and deletes its weights, once confirmed`, async () => {
        const el = mounted(FIT, [localModel(`localmodel-27b`, WORK, { state: `active`, detail: `serving` })]);
        discard(el, `best`)!.click();
        await settle();
        expect(document.body.textContent).toContain(`Remove Qwen3.8 27B?`);
        expect(remove.mutateAsync).not.toHaveBeenCalled();
        confirmNamed(`Remove`)!.click();
        await settle();
        expect(remove.mutateAsync).toHaveBeenCalledWith(`localmodel-27b`);
        expect(deleteLocalModelWeights).toHaveBeenCalledWith(WORK);
    });

    it(`deletes a download nobody took`, async () => {
        const el = mounted(FIT, []);
        discard(el, `instant`)!.click();
        await settle();
        expect(document.body.textContent).toContain(`Delete the downloaded Qwen3.5 2B?`);
        confirmNamed(`Delete`)!.click();
        await settle();
        expect(remove.mutateAsync).not.toHaveBeenCalled();
        expect(deleteLocalModelWeights).toHaveBeenCalledWith(QUICK);
    });
});
