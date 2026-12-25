// The device lane's one step, as the Environment card and an approved tool's chat card both draw it: applying leads where
// the change can go in live, with the rebuild a quiet alternative in the same row; an apply under way is one button with
// one spinner and its time, nothing else pressable; a refused one says why and lights the rebuild as the way on.
import "@intentic/testing/dom";
import type { EnvironmentRebuildWait } from "@intentic/sandbox-contract/schemas/environment";
import PrimeVue from "primevue/config";
import { defineComponent, h, nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";

const offered = ref(true);
const wait = ref<EnvironmentRebuildWait | undefined>(undefined);
const dismiss = jest.fn(async (): Promise<void> => {});
// allow(editor-module-mock): the live verdict and the sandbox's wait are read off the machines list and /environment; how the step draws each state is this suite's subject.
jest.doMock(`./useLiveApply`, () => ({
    useLiveApply: () => ({ offered, wait, asking: { busy: ref(false), failure: ref(undefined) }, rebuilding: ref(false), apply: jest.fn(), dismiss }),
}));
// A newer release waiting for the same restart: the one swap that brings both, and whether the release is still on its way.
const swap = ref<`update` | `rebuild` | undefined>(undefined);
const swapHash = ref<string | undefined>(undefined);
const downloading = ref(false);
// allow(editor-module-mock): what is on offer is read off /info; which swap brings both is the contract's own suite (one-swap.test.ts).
jest.doMock(`../../../../models/sandbox/environment/useOneSwap`, () => ({
    useOneSwap: () => ({ swap, hash: swapHash, staged: ref(true), downloading }),
}));
// allow(editor-module-mock): the rebuild itself is HostRecreate's own suite; here only how the step asks it to look.
jest.doMock(`./HostRecreate.vue`, () => ({
    default: defineComponent({
        props: {
            text: { type: Boolean, default: false },
            label: { type: String, default: undefined },
            action: { type: String, default: `` },
            hash: { type: String, default: undefined },
            brings: { type: String, default: undefined },
        },
        render(): ReturnType<typeof h> {
            const marks = { "data-executor": this.action.toLowerCase(), "data-text": String(this.text), "data-hash": this.hash, "data-brings": this.brings };
            return h(`button`, { type: `button`, ...marks }, this.label ?? `${this.action} now`);
        },
    }),
}));

const { default: DeviceApplyStep } = await import("./DeviceApplyStep.vue");

const mountHere = mounting();
const mount = (): HTMLElement => mountHere(DeviceApplyStep, { slug: `demo`, hash: `sha256:abc`, names: `Grok build` }, { plugins: [(app) => app.use(PrimeVue)] });

afterEach(() => {
    offered.value = true;
    wait.value = undefined;
    dismiss.mockClear();
    swap.value = undefined;
    swapHash.value = undefined;
    downloading.value = false;
});

it(`says why an apply was refused and lights the rebuild as the way on, beside a way to dismiss it`, async () => {
    wait.value = {
        hash: `sha256:abc`,
        host: `rog`,
        requestedAt: Date.now(),
        phase: `failed`,
        waitingOn: [],
        live: true,
        message: `the base image moved since this container was made`,
    };
    const el = mount();
    expect(el.textContent).toContain(`Couldn't apply it without a restart`);
    expect(el.textContent).toContain(`the base image moved since this container was made`);
    expect(el.querySelector(`[data-step="apply"]`)).toBeNull();
    const rebuild = el.querySelector(`[data-executor="rebuild"]`);
    expect(rebuild?.textContent).toBe(`Rebuild now`);
    expect(rebuild?.getAttribute(`data-text`)).toBe(`false`);
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Dismiss`))?.click();
    await nextTick();
    expect(dismiss).toHaveBeenCalledTimes(1);
});

it(`offers the rebuild alone, as the step, where the change cannot go in live`, () => {
    offered.value = false;
    const el = mount();
    expect(el.querySelector(`[data-step="apply"]`)).toBeNull();
    const rebuild = el.querySelector(`[data-executor="rebuild"]`);
    expect(rebuild?.textContent).toBe(`Rebuild now`);
    expect(rebuild?.getAttribute(`data-text`)).toBe(`false`);
    expect(el.textContent).not.toContain(`Nothing restarts.`);
});

it(`is the update alone while a newer release waits too, handed the recipe only where the update would leave part of it out`, async () => {
    offered.value = false;
    swap.value = `update`;
    const el = mount();
    const buttons = (): HTMLElement[] => [...el.querySelectorAll<HTMLElement>(`[data-executor="update"], [data-executor="rebuild"], [data-step]`)];
    expect(buttons().map((button) => button.textContent)).toEqual([`Update now`]);
    expect(buttons()[0]?.dataset[`hash`]).toBeUndefined();
    expect(buttons()[0]?.dataset[`brings`]).toBe(`Grok build`);
    swap.value = `rebuild`;
    swapHash.value = `sha256:abc`;
    await nextTick();
    expect(buttons().map((button) => button.textContent)).toEqual([`Update now`]);
    expect(buttons()[0]?.dataset[`hash`]).toBe(`sha256:abc`);
});

it(`has nothing to press while the release that brings it is still downloading`, () => {
    offered.value = false;
    swap.value = `update`;
    downloading.value = true;
    const el = mount();
    const waiting = el.querySelector<HTMLButtonElement>(`[data-step="downloading"]`);
    expect(waiting?.textContent).toContain(`Downloading update`);
    expect(waiting?.disabled).toBe(true);
    expect(el.querySelector(`[data-executor="update"], [data-executor="rebuild"]`)).toBeNull();
});
