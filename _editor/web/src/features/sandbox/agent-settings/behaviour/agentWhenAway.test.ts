// Pins the group for when the owner is away: one switch with its minutes beside it, the whole object written back with only
// the changed field moved, what a question gets in the guardrails' words, and "I'm leaving" as a row that takes it back.
import "@intentic/testing/dom";
import { type ServedSettings, ServedSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { type ServedWhenAway, ServedWhenAwaySchema } from "@intentic/sandbox-contract/schemas/when-away";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { GUARDRAILS_MODEL } from "../../../../models/sandbox/guardrails/useGuardrails";
import { SANDBOX_SETTINGS_KEY, type SandboxSettingsSeam } from "../../../../models/sandbox/useSandboxSettings";
import { guardrailsFake } from "../../../../testing/guardrailsFake";
import { IconStub } from "@intentic/ui/testing";
import AgentWhenAway from "./AgentWhenAway.vue";

const settings = ref<ServedSettings>(ServedSettingsSchema.parse({}));
const patch = jest.fn((fields: Partial<ServedSettings>) => {
    settings.value = { ...settings.value, ...fields };
});

// The sandbox's settings and its guardrails, each handed through its seam: Comfort unless a test says otherwise.
const sandbox: SandboxSettingsSeam = { settings: computed(() => settings.value), patch, refusal: computed(() => undefined) };
const guardrails = guardrailsFake();

let app: App | undefined;

const mount = (): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(AgentWhenAway) });
    app.use(PrimeVue);
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }));
    app.provide(SANDBOX_SETTINGS_KEY, sandbox);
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
    settings.value = ServedSettingsSchema.parse({});
    guardrails.document.value = { ...guardrails.document.value, posture: `comfort` };
    patch.mockClear();
});

const USUAL = ServedWhenAwaySchema.parse({});
const keep = (whenAway: Partial<ServedWhenAway>): void => {
    settings.value = { ...settings.value, whenAway: ServedWhenAwaySchema.parse(whenAway) };
};
const box = (host: HTMLElement): HTMLInputElement | null =>
    host.querySelector<HTMLInputElement>(`input[aria-label="Minutes with nobody at the editor"]`);

const change = async (input: HTMLInputElement, value: string): Promise<void> => {
    input.value = value;
    input.dispatchEvent(new Event(`change`));
    await nextTick();
};

test("on by default, after half an hour, with what a question gets then", async () => {
    const host = mount();
    await nextTick();

    expect(host.textContent).toContain(`Carry on when I'm away`);
    expect(box(host)?.value).toBe(`30`);
    expect(host.querySelector(`[data-away-questions]`)?.textContent).toContain(`Go with its pick, from Guardrails`);
    expect(host.querySelector(`[data-away-left]`)).toBeNull();
});

test("the minutes are written back with the rest of the setting as it was", async () => {
    keep({ questions: `defer` });
    const host = mount();
    await nextTick();

    await change(box(host)!, `90`);

    expect(patch).toHaveBeenCalledWith({ whenAway: { ...USUAL, questions: `defer`, afterMinutes: 90 } });
});

test("switched off: one switch, and no minutes or answer to read", async () => {
    keep({ carryOn: false });
    const host = mount();
    await nextTick();

    expect(host.textContent).toContain(`Carry on when I'm away`);
    expect(box(host)).toBeNull();
    expect(host.querySelector(`[data-away-questions]`)).toBeNull();
});

test("said to be leaving from the board, it is its own row, switch off or on, and taking it back writes only that", async () => {
    keep({ carryOn: false, leftAt: Date.now() - 1000 });
    const host = mount();
    await nextTick();

    const row = host.querySelector<HTMLElement>(`[data-away-left]`);
    expect(row?.textContent).toContain(`You said you're leaving`);
    expect(host.querySelector(`[data-away-questions]`)).not.toBeNull();
    [...row!.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`I'm still here`))?.click();
    await nextTick();

    expect(patch).toHaveBeenCalledWith({ whenAway: { ...USUAL, carryOn: false } });
    expect(host.querySelector(`[data-away-left]`)).toBeNull();
});

test("a question is saved where the guardrails queue it, whatever an older sandbox's setting says", async () => {
    guardrails.document.value = { ...guardrails.document.value, posture: `secure` };
    const secure = mount();
    await nextTick();
    expect(secure.querySelector(`[data-away-questions]`)?.textContent).toContain(`Save it for you, from Guardrails`);
    app?.unmount();

    guardrails.document.value = { ...guardrails.document.value, posture: `comfort` };
    keep({ questions: `defer` });
    const comfort = mount();
    await nextTick();
    expect(comfort.querySelector(`[data-away-questions]`)?.textContent).toContain(`Go with its pick`);
});

test("a sandbox that keeps no such setting draws no group", async () => {
    const { whenAway: _none, ...older } = ServedSettingsSchema.parse({});
    // SAFETY: what a sandbox from before whenAway answers, which the app still opens.
    settings.value = older as ServedSettings;
    const host = mount();
    await nextTick();

    expect(host.querySelector(`[data-setting]`)).toBeNull();
});
