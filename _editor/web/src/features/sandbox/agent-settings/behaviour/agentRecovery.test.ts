// Pins the turn breaks group: the large-context count writes its own key within the bounds the save accepts, and the
// Simple and Advanced views split the rows as the section says.
import "@intentic/testing/dom";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { storedValue, storeJson } from "@intentic/ui/storage";

const settings = ref<SandboxSettings>(SandboxSettingsSchema.parse({}));
const patch = jest.fn((fields: Partial<SandboxSettings>) => {
    settings.value = { ...settings.value, ...fields };
});

jest.doMock(`../../../../models/sandbox/useSandboxSettings`, () => ({
    useSandboxSettings: () => ({ settings, patch, refusal: ref(undefined), dropped: ref(undefined), error: ref(undefined), isLoading: ref(false) }),
}));

// The counts are Advanced's; the section's choice is read once, as its module loads, so it is set before the import.
storeJson(`intentic:agent-tools-detail`, { "turn-breaks": `advanced` });
const { default: AgentRecovery } = await import("./AgentRecovery.vue");

let app: App | undefined;

const mount = (): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(AgentRecovery) });
    app.use(PrimeVue);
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
    patch.mockClear();
});

const change = async (box: HTMLInputElement, value: string): Promise<void> => {
    box.value = value;
    box.dispatchEvent(new Event(`change`));
    await nextTick();
};

// A turn that stopped on a large context with work open: off (0) by default, written as its own key within its bounds.
// An Advanced row, so the test opens with Advanced as stored above.
test("the large-context row opens at 0 and writes how many fresh sessions in a row, kept to its ceiling", async () => {
    const host = mount();
    const box = host.querySelector<HTMLInputElement>(`input[aria-label="Fresh sessions in a row"]`)!;
    expect(box.value).toBe(`0`);

    await change(box, `3`);
    expect(patch).toHaveBeenLastCalledWith({ contextContinues: 3 });

    await change(box, `99`);
    expect(patch).toHaveBeenLastCalledWith({ contextContinues: 10 });
    expect(box.value).toBe(`10`);
});

// Simple keeps the one answer per ending and the restart switch; Advanced adds the hand-off, the memory-kill answer and
// the two counts; the low-memory hold has no row at all, and the choice is kept for this section alone.
test("Simple keeps each ending's answer, and Advanced adds the hand-off, the memory-kill answer and the counts", async () => {
    const host = mount();
    const pick = (label: string): void =>
        [...host.querySelectorAll<HTMLElement>(`button`)].find((button) => button.textContent?.trim() === label)?.click();
    const marked = (id: string): boolean => host.querySelector(`[data-setting="${id}"]`) !== null;
    const advancedRows = [`agent-turn-handoff`, `agent-memory-kill`, `agent-context-continues`, `agent-failing-automation`];

    pick(`Simple`);
    await nextTick();
    expect(advancedRows.filter(marked)).toEqual([]);
    expect(host.textContent).toContain(`Resume turns after a restart`);
    expect(host.textContent).not.toContain(`Sandbox memory low`);

    pick(`Advanced`);
    await nextTick();
    expect(advancedRows.filter((id) => !marked(id))).toEqual([]);
    expect(storedValue(`intentic:agent-tools-detail`)).toBe(JSON.stringify({ "turn-breaks": `advanced` }));
});

// A usage limit, an outage and a stop follow how the sandbox runs: the first pill is the mode's answer, named, and any
// other is the owner's own for that ending alone, kept in `turnBreaks`; picking the mode's pill again lets it follow.
test("each ending follows the mode until answered apart, and following again drops only that answer", async () => {
    settings.value = { ...SandboxSettingsSchema.parse({}), mode: `hands-off`, turnBreaks: { outage: `wait` } };
    const host = mount();
    await nextTick();
    const pill = (label: string): HTMLElement | undefined =>
        [...host.querySelectorAll<HTMLElement>(`button`)].find((button) => button.textContent?.trim() === label);

    expect(pill(`By mode: Send again`)).toBeDefined();
    expect(pill(`By mode: Keep trying`)).toBeDefined();

    pill(`Wait for me`)?.click();
    await nextTick();
    expect(patch).toHaveBeenLastCalledWith({ turnBreaks: { outage: `wait`, limit: `wait` } });

    [...host.querySelectorAll<HTMLElement>(`button`)].filter((button) => button.textContent?.trim() === `By mode: Keep trying`)[0]?.click();
    await nextTick();
    expect(patch).toHaveBeenLastCalledWith({ turnBreaks: { limit: `wait` } });
});
