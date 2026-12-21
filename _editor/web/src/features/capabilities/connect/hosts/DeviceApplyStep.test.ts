// The device lane's one step, as the Environment card and an approved tool's chat card both draw it: applying leads where
// the change can go in live, with the rebuild a quiet alternative in the same row; an apply under way is one button with
// one spinner and its time, nothing else pressable; a refused one says why and lights the rebuild as the way on.
import "@intentic/testing/dom";
import type { EnvironmentRebuildWait } from "@intentic/sandbox-contract/schemas/environment";
import type { NoticeModel } from "@intentic/ui";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";

const offered = ref(true);
const wait = ref<EnvironmentRebuildWait | undefined>(undefined);
const askBusy = ref(false);
const askFailure = ref<NoticeModel | undefined>(undefined);
const rebuilding = ref(false);
const apply = jest.fn(async (..._args: unknown[]): Promise<void> => {});
const dismiss = jest.fn(async (): Promise<void> => {});
// allow(editor-module-mock): the live verdict and the sandbox's wait are read off the machines list and /environment; how the step draws each state is this suite's subject.
jest.doMock(`./useLiveApply`, () => ({
    useLiveApply: () => ({ offered, wait, asking: { busy: askBusy, failure: askFailure }, rebuilding, apply, dismiss }),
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

let app: App | undefined;
const mount = (props: { deferred?: boolean } = {}): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(DeviceApplyStep, { slug: `demo`, hash: `sha256:abc`, ...props }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.mount(el);
    return el;
};
const buttons = (el: HTMLElement): HTMLButtonElement[] => [...el.querySelectorAll(`button`)];
const named = (el: HTMLElement, words: string): HTMLButtonElement | undefined => buttons(el).find((button) => button.textContent?.includes(words));
// The bright tier is PrimeVue's filled default; the quiet one is its text button (the kit's button.ts).
const bright = (button: Element | null | undefined): boolean => button?.classList.contains(`p-button`) === true && !button.classList.contains(`p-button-text`);
const live = (phase: EnvironmentRebuildWait[`phase`], extra: Partial<EnvironmentRebuildWait> = {}): EnvironmentRebuildWait => ({
    hash: `sha256:abc`,
    host: `rog`,
    requestedAt: Date.now() - 42_000,
    phase,
    waitingOn: [],
    live: true,
    ...extra,
});

afterEach(() => {
    offered.value = true;
    wait.value = undefined;
    askBusy.value = false;
    askFailure.value = undefined;
    rebuilding.value = false;
    apply.mockClear();
    dismiss.mockClear();
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`leads with Apply now and keeps the rebuild quiet beside it, in one row, with one line telling them apart`, async () => {
    const el = mount();
    const applyButton = el.querySelector<HTMLButtonElement>(`[data-step="apply"]`);
    const rebuild = el.querySelector(`[data-executor="rebuild"]`);
    expect(applyButton?.textContent).toContain(`Apply now`);
    expect(bright(applyButton)).toBe(true);
    expect(rebuild?.textContent).toBe(`Rebuild instead`);
    expect(rebuild?.getAttribute(`data-text`)).toBe(`true`);
    // Siblings in one row, not two blocks stacked one under the other.
    expect(applyButton?.parentElement).toBe(rebuild?.parentElement);
    expect(el.textContent).toContain(`Nothing restarts.`);

    applyButton?.click();
    await nextTick();
    expect(apply).toHaveBeenCalledWith(`sha256:abc`, expect.any(String), expect.any(String));
});

it(`draws an apply under way as its own button alone, with one spinner and how long it has run`, async () => {
    wait.value = live(`rebuilding`);
    const el = mount();
    await nextTick();
    const applyButton = el.querySelector<HTMLButtonElement>(`[data-step="apply"]`);
    expect(applyButton?.textContent).toMatch(/Applying · 4\ds/u);
    expect(applyButton?.disabled).toBe(true);
    // Nothing else to press while the device builds: the rebuild would replace the container it is applying to.
    expect(el.querySelector(`[data-executor="rebuild"]`)).toBeNull();
    expect(el.querySelectorAll(`[data-icon="spinner"], .pi-spin, [data-spin="true"]`).length).toBeLessThanOrEqual(1);
    expect(el.querySelectorAll(`[role="status"]`)).toHaveLength(0);
    expect(el.textContent).not.toContain(`Nothing restarts.`);
});

it(`says why an apply was refused and lights the rebuild as the way on, beside a way to dismiss it`, async () => {
    wait.value = live(`failed`, { message: `the base image moved since this container was made` });
    const el = mount();
    expect(el.textContent).toContain(`Couldn't apply it without a restart`);
    expect(el.textContent).toContain(`the base image moved since this container was made`);
    expect(el.querySelector(`[data-step="apply"]`)).toBeNull();
    const rebuild = el.querySelector(`[data-executor="rebuild"]`);
    expect(rebuild?.textContent).toBe(`Rebuild now`);
    expect(rebuild?.getAttribute(`data-text`)).toBe(`false`);
    named(el, `Dismiss`)?.click();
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

it(`steps both down a tier while a decision waits above them`, () => {
    const el = mount({ deferred: true });
    expect(bright(el.querySelector(`[data-step="apply"]`))).toBe(false);
    expect(el.querySelector(`[data-executor="rebuild"]`)?.getAttribute(`data-text`)).toBe(`true`);
});

it(`stands aside while a rebuild is already on its way`, () => {
    rebuilding.value = true;
    const el = mount();
    expect(el.querySelector(`[data-step="apply"]`)).toBeNull();
    expect(el.querySelector(`[data-executor="rebuild"]`)).not.toBeNull();
});
