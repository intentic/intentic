// Pins who sees the sleep switch, what it says either way, that an automation keeping the sandbox awake is named on it, and
// that flipping it writes `sleepWhenUnused` alone.
// jsdom: mounts the row and reads rendered DOM.
import "@intentic/testing/dom";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxId } from "../../../app/storage/activeSandbox";

// A sandbox row: `hosted` present means Intentic runs the machine, whose idle stop is the plan's and not this switch's.
const active = ref<{ hosted: { region: string } | null } | undefined>({ hosted: null });
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ active }) }));
const canShip = ref(true);
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip }) }));
// The schema's defaults with the one field this row reads; undefined is a daemon whose settings predate it.
const defaults = SandboxSettingsSchema.parse({});
const sleepWhenUnused = ref<boolean | undefined>(true);
const patch = jest.fn<(fields: Partial<SandboxSettings>) => void>();
jest.doMock(`../../../models/sandbox/useSandboxSettings`, () => ({
    useSandboxSettings: () => ({
        settings: computed(() => ({ ...defaults, sleepWhenUnused: sleepWhenUnused.value })),
        patch,
        refusal: ref(undefined),
        save: { isPending: ref(false) },
    }),
}));
const automations = ref<Pick<Automation, "id" | "enabled" | "expiresAt" | "trigger">[]>([]);
jest.doMock(`../../../client/sandbox/useSandboxQuery`, () => ({ useSandboxQuery: () => ({ query: { data: computed(() => ({ automations: automations.value })) } }) }));
const mail = { id: `translate-mail`, enabled: true, trigger: { kind: `listener`, provider: `google` } } as const;

const { default: SandboxSleepRow } = await import("./SandboxSleepRow.vue");

let app: App | undefined;
const mount = async (): Promise<HTMLElement> => {
    const el = document.createElement(`dl`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxSleepRow) });
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }));
    app.mount(el);
    await nextTick();
    return el;
};
const toggle = (el: HTMLElement): HTMLInputElement | null => el.querySelector<HTMLInputElement>(`input[type="checkbox"]`);

// The links are addresses inside the sandbox that is open.
beforeEach(() => {
    activeSandboxId.value = `sbx-1`;
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    active.value = { hosted: null };
    canShip.value = true;
    sleepWhenUnused.value = true;
    automations.value = [];
    patch.mockClear();
});

test("a sandbox on its owner's machine says it sleeps, and flipping the switch keeps it running", async () => {
    const el = await mount();
    expect(el.textContent).toContain(`When unused`);
    expect(toggle(el)?.checked).toBe(true);
    toggle(el)?.click();
    expect(patch).toHaveBeenCalledWith({ sleepWhenUnused: false });
});

// The answer is the row: no switch at all, rather than a disabled one that says nothing about why.
test("a member below maintainer reads it without being able to flip it", async () => {
    canShip.value = false;
    const el = await mount();
    expect(toggle(el)).toBeNull();
    expect(el.textContent).toContain(`Sleep`);
});

test("an automation that waits for a message is named as what keeps it awake, and leads to the automations", async () => {
    automations.value = [mail, { id: `nightly`, enabled: true, trigger: { kind: `schedule`, cron: `0 3 * * *` } }];
    const el = await mount();
    expect(el.textContent).not.toContain(`When unused`);
    const link = el.querySelector(`[data-overview-sleep-kept]`);
    expect(link?.textContent).toBe(`translate-mail`);
    expect(link?.getAttribute(`href`)).toContain(`automations`);
    // Several are counted.
    automations.value = [mail, { ...mail, id: `hook`, trigger: { kind: `event` } }];
    await nextTick();
    expect(link?.textContent).toBe(`2 automations`);
});

test("one switched off, expired or willing to wait keeps nothing awake, and a sandbox set never to sleep blames no automation", async () => {
    automations.value = [
        { ...mail, enabled: false },
        { ...mail, expiresAt: Date.now() - 1 },
        { ...mail, trigger: { ...mail.trigger, maxDelayMinutes: 30 } },
    ];
    const el = await mount();
    expect(el.textContent).toContain(`When unused`);
    automations.value = [mail];
    sleepWhenUnused.value = false;
    await nextTick();
    expect(el.textContent).toContain(`Never`);
    expect(el.querySelector(`[data-overview-sleep-kept]`)).toBeNull();
});
