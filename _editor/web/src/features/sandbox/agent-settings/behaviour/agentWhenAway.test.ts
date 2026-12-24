import "@intentic/testing/dom";
import { type ServedSettings, ServedSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { type ServedWhenAway, ServedWhenAwaySchema } from "@intentic/sandbox-contract/schemas/when-away";
import PrimeVue from "primevue/config";
import { computed, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { GUARDRAILS_MODEL } from "../../../../models/sandbox/guardrails/useGuardrails";
import { SANDBOX_SETTINGS_KEY, type SandboxSettingsSeam } from "../../../../models/sandbox/useSandboxSettings";
import { guardrailsFake } from "../../../../testing/guardrailsFake";
import AgentWhenAway from "./AgentWhenAway.vue";
import { mounting } from "../../../../testing/mounting";
import { provided } from "../../../../testing/inSetup";

const draw = mounting();

const settings = ref<ServedSettings>(ServedSettingsSchema.parse({}));
const patch = jest.fn((fields: Partial<ServedSettings>) => {
    settings.value = { ...settings.value, ...fields };
});

// The sandbox's settings and its guardrails, each handed through its seam.
const sandbox: SandboxSettingsSeam = { settings: computed(() => settings.value), patch, refusal: computed(() => undefined) };

const mount = (): HTMLElement => {
    return draw(AgentWhenAway, {}, { plugins: [(app) => app.use(PrimeVue), (app) => app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }))], provides: [provided(SANDBOX_SETTINGS_KEY, sandbox), provided(GUARDRAILS_MODEL, guardrailsFake().model())] });
};

afterEach(() => {
    settings.value = ServedSettingsSchema.parse({});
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

test("the minutes are written back with the rest of the setting as it was", async () => {
    keep({ questions: `defer` });
    const host = mount();
    await nextTick();

    await change(box(host)!, `90`);

    expect(patch).toHaveBeenCalledWith({ whenAway: { ...USUAL, questions: `defer`, afterMinutes: 90 } });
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

test("a sandbox that keeps no such setting draws no group", async () => {
    const { whenAway: _none, ...older } = ServedSettingsSchema.parse({});
    // SAFETY: what a sandbox from before whenAway answers, which the app still opens.
    settings.value = older as ServedSettings;
    const host = mount();
    await nextTick();

    expect(host.querySelector(`[data-setting]`)).toBeNull();
});
