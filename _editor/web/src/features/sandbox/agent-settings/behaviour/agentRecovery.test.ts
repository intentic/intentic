import "@intentic/testing/dom";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import PrimeVue from "primevue/config";
import { nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";

const draw = mounting();

const settings = ref<SandboxSettings>(SandboxSettingsSchema.parse({}));
const patch = jest.fn((fields: Partial<SandboxSettings>) => {
    settings.value = { ...settings.value, ...fields };
});

jest.doMock(`../../../../models/sandbox/useSandboxSettings`, () => ({
    useSandboxSettings: () => ({ settings, patch, refusal: ref(undefined), dropped: ref(undefined), error: ref(undefined), isLoading: ref(false) }),
}));

const { default: AgentRecovery } = await import("./AgentRecovery.vue");

const mount = (): HTMLElement => {
    return draw(AgentRecovery, {}, { plugins: [(app) => app.use(PrimeVue)] });
};

afterEach(() => {
    settings.value = SandboxSettingsSchema.parse({});
    patch.mockClear();
});

// A usage limit, an outage and a stop follow how the sandbox runs: the first pill is the mode's answer, named, and any
// other is the owner's own for that ending alone, kept in `turnBreaks`; picking the mode's pill again lets it follow.
test("each ending follows the mode until answered apart, and following again drops only that answer", async () => {
    settings.value = { ...SandboxSettingsSchema.parse({}), mode: `hands-off`, turnBreaks: { outage: `wait` } };
    const host = mount();
    await nextTick();
    const pill = (label: string): HTMLElement | undefined =>
        [...host.querySelectorAll<HTMLElement>(`button`)].find((button) => button.textContent?.trim() === label);

    expect(pill(`By mode: Send again`)).not.toBeUndefined();
    expect(pill(`By mode: Keep trying`)).not.toBeUndefined();

    pill(`Wait for me`)?.click();
    await nextTick();
    expect(patch).toHaveBeenLastCalledWith({ turnBreaks: { outage: `wait`, limit: `wait` } });

    pill(`By mode: Keep trying`)?.click();
    await nextTick();
    expect(patch).toHaveBeenLastCalledWith({ turnBreaks: { limit: `wait` } });
});
