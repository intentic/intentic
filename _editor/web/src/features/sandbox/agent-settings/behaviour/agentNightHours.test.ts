// Pins the night hours group: on by default with its hours and its choice, one switch once the owner turns it off,
// writes the whole night object back with only the changed field moved, refuses a time that is not one, and says under
// the choice what that choice does.
import "@intentic/testing/dom";
import { NightHoursSchema } from "@intentic/sandbox-contract/schemas/night-hours";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { GUARDRAILS_MODEL } from "../../../../models/sandbox/guardrails/useGuardrails";
import { guardrailsFake } from "../../../../testing/guardrailsFake";
import { IconStub } from "@intentic/ui/testing";

const settings = ref<SandboxSettings>(SandboxSettingsSchema.parse({}));
const patch = jest.fn((fields: Partial<SandboxSettings>) => {
    settings.value = { ...settings.value, ...fields };
});

jest.doMock(`../../../../models/sandbox/useSandboxSettings`, () => ({
    useSandboxSettings: () => ({ settings, patch, refusal: ref(undefined), dropped: ref(undefined), error: ref(undefined), isLoading: ref(false) }),
}));

// The guardrails, handed through their seam: a sandbox from before them (`served` false) unless a test serves them.
const guardrails = guardrailsFake();
guardrails.served.value = false;

const { default: AgentNightHours } = await import("./AgentNightHours.vue");

let app: App | undefined;

const mount = (): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(AgentNightHours) });
    app.use(PrimeVue);
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }));
    app.provide(GUARDRAILS_MODEL, guardrails.model());
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(host);
    return host;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    settings.value = SandboxSettingsSchema.parse({});
    guardrails.served.value = false;
    guardrails.document.value = { ...guardrails.document.value, posture: `comfort` };
    patch.mockClear();
});

const NIGHT_ON = { ...NightHoursSchema.parse({}), daily: true };
const fromBox = (host: HTMLElement): HTMLInputElement | null => host.querySelector<HTMLInputElement>(`input[aria-label="Night starts at"]`);
const toBox = (host: HTMLElement): HTMLInputElement => host.querySelector<HTMLInputElement>(`input[aria-label="Night ends at"]`)!;

const change = async (box: HTMLInputElement, value: string): Promise<void> => {
    box.value = value;
    box.dispatchEvent(new Event(`change`));
    await nextTick();
};

test("on by default: the switch is on and the hours and the choice are there to read", async () => {
    const host = mount();
    await nextTick();

    expect(host.textContent).toContain(`Keep night hours`);
    expect(fromBox(host)?.value).toBe(`23:00`);
    expect(toBox(host).value).toBe(`07:00`);
    expect(host.textContent).toContain(`Go with its pick`);
});

test("switched off: one switch, and no hours to read", async () => {
    settings.value = { ...settings.value, nightHours: { ...NightHoursSchema.parse({}), daily: false } };
    const host = mount();
    await nextTick();

    expect(host.textContent).toContain(`Keep night hours`);
    expect(fromBox(host)).toBeNull();
});

test("a night begun from the board is its own row, switch off or on, and ending it writes back only the stamp", async () => {
    const begun = { ...NightHoursSchema.parse({}), daily: false, asleepSince: Date.now() - 1000 };
    settings.value = { ...settings.value, nightHours: begun };
    const host = mount();
    await nextTick();

    const row = host.querySelector<HTMLElement>(`[data-night-by-hand]`);
    expect(row?.textContent).toContain(`Night until`);
    expect(fromBox(host)).toBeNull();
    [...row!.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`End night`))?.click();
    await nextTick();

    expect(patch).toHaveBeenCalledWith({ nightHours: { ...NightHoursSchema.parse({}), daily: false } });
    expect(host.querySelector(`[data-night-by-hand]`)).toBeNull();
});

test("on, it shows the night and its length, read on the sandbox's own clock", async () => {
    settings.value = { ...settings.value, nightHours: NIGHT_ON };
    const host = mount();
    await nextTick();

    expect(fromBox(host)?.value).toBe(`23:00`);
    expect(toBox(host).value).toBe(`07:00`);
    expect(host.textContent).toContain(`8 h a night`);
});

test("a changed time writes the whole night back with only that time moved", async () => {
    settings.value = { ...settings.value, nightHours: NIGHT_ON };
    const host = mount();
    await change(toBox(host), `06:30`);

    expect(patch).toHaveBeenCalledWith({ nightHours: { ...NIGHT_ON, to: `06:30` } });
    expect(host.textContent).toContain(`7 h 30 min a night`);
});

test("a cleared time writes nothing and shows the kept one again", async () => {
    settings.value = { ...settings.value, nightHours: NIGHT_ON };
    const host = mount();
    const box = toBox(host);
    await change(box, ``);

    expect(patch).not.toHaveBeenCalled();
    expect(box.value).toBe(`07:00`);
});

test("what a question gets is said under the choice, with what never gets answered for the owner", async () => {
    settings.value = { ...settings.value, nightHours: { ...NIGHT_ON, questions: `defer` } };
    const host = mount();
    await nextTick();

    expect(host.textContent).toContain(`then ends with the question`);
    expect(host.textContent).toContain(`Permissions, held commands and plans you asked to review still wait for you.`);
});

// Since the guardrails answer it, the row says what is in force and where it is changed, and offers no choice of its own.
test("a sandbox whose guardrails answer it says their answer, Secure saving the question for morning", async () => {
    settings.value = { ...settings.value, nightHours: NIGHT_ON };
    guardrails.served.value = true;
    guardrails.document.value = { ...guardrails.document.value, posture: `secure` };
    const host = mount();
    await nextTick();

    const row = host.querySelector<HTMLElement>(`[data-night-questions="guardrails"]`);
    expect(row?.textContent).toContain(`Save for morning`);
    expect(row?.textContent).toContain(`Change in Guardrails`);
    expect(host.textContent).not.toContain(`Go with its pick`);
});

// The value this group once kept still holds a question for morning where it says so, whatever the guardrails allow.
test("a stored 'save for morning' still holds where the guardrails would go with the pick", async () => {
    settings.value = { ...settings.value, nightHours: { ...NIGHT_ON, questions: `defer` } };
    guardrails.served.value = true;
    const host = mount();
    await nextTick();

    expect(host.querySelector(`[data-night-questions="guardrails"]`)?.textContent).toContain(`Save for morning`);
});
