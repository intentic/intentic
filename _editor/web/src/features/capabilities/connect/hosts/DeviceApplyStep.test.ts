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
// The container being replaced right now, by a swap pressed anywhere.
const swapping = ref(false);
const dismiss = jest.fn(async (): Promise<void> => {});
// the live verdict and the sandbox's wait are read off the machines list and /environment; how the step draws each state is this suite's subject.
jest.doMock(`./useLiveApply`, () => ({
    useLiveApply: () => ({ offered, wait, asking: { busy: ref(false), failure: ref(undefined) }, swapping, rebuilding: swapping, apply: jest.fn(), dismiss }),
}));
// A newer release waiting for the same restart: the one swap that brings both, and whether the release is still on its way.
const swap = ref<`update` | `rebuild` | undefined>(undefined);
const swapHash = ref<string | undefined>(undefined);
const downloading = ref(false);
const preparing = ref<{ phase: string; percent?: number } | undefined>(undefined);
// what is on offer is read off /info; which swap brings both is the contract's own suite (one-swap.test.ts).
jest.doMock(`../../../../models/sandbox/environment/useOneSwap`, () => ({
    useOneSwap: () => ({ swap, hash: swapHash, version: ref(`1.54.0`), staged: ref(true), downloading, preparing }),
}));
// the rebuild itself is HostRecreate's own suite; here only how the step asks it to look.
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
    preparing.value = undefined;
    swapping.value = false;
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

it(`has nothing to press while the release that brings it is still downloading, and says how far it is`, () => {
    offered.value = false;
    swap.value = `update`;
    downloading.value = true;
    preparing.value = { phase: `download`, percent: 43 };
    const el = mount();
    const waiting = el.querySelector(`[data-step="downloading"]`);
    expect(waiting?.textContent).toContain(`Downloading 1.54.0`);
    expect(waiting?.textContent).toContain(`43%`);
    expect(el.querySelector(`button`)).toBeNull();
});

it(`gives the step's place to an apply under way, with its time and nothing else to press`, () => {
    wait.value = { hash: `sha256:abc`, host: `rog`, requestedAt: Date.now() - 65_000, phase: `rebuilding`, waitingOn: [], live: true };
    const el = mount();
    expect(el.querySelector(`[data-step="applying"]`)?.textContent).toMatch(/Applying Grok build.*1m 5s.*Nothing restarts/s);
    expect(el.querySelector(`[data-executor="rebuild"], [data-step="apply"]`)).toBeNull();
});

// The button is what draws the run in the seat under the line, so it is hidden with the line and not taken out.
it(`gives the step's line to a swap under way, whose button draws it below`, async () => {
    offered.value = false;
    const el = mount();
    const line = (): Element | null | undefined => el.querySelector(`[data-executor="rebuild"]`)?.closest(`.flex-wrap.gap-x-6`);
    expect(line()?.classList.contains(`hidden`)).toBe(false);
    swapping.value = true;
    await nextTick();
    expect(line()?.classList.contains(`hidden`)).toBe(true);
});
