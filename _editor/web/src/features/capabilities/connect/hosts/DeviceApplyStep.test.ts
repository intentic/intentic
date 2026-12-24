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
// allow(editor-module-mock): the rebuild itself is HostRecreate's own suite; here only how the step asks it to look.
jest.doMock(`./HostRecreate.vue`, () => ({
    default: defineComponent({
        props: { text: { type: Boolean, default: false }, label: { type: String, default: undefined } },
        render(): ReturnType<typeof h> {
            return h(`button`, { type: `button`, "data-executor": `rebuild`, "data-text": String(this.text) }, this.label ?? `Rebuild now`);
        },
    }),
}));

const { default: DeviceApplyStep } = await import("./DeviceApplyStep.vue");

const mountHere = mounting();
const mount = (): HTMLElement => mountHere(DeviceApplyStep, { slug: `demo`, hash: `sha256:abc` }, { plugins: [(app) => app.use(PrimeVue)] });

afterEach(() => {
    offered.value = true;
    wait.value = undefined;
    dismiss.mockClear();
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
