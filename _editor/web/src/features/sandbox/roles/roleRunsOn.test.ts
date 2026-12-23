// Pins what a role's Runs on tab says and writes (2026-12-23): its chats and each automation wearing it, every one on the
// setup it will run on, moved from here by the Jobs page's own panel into the one placement that page reads. And the two
// cards that still hold a list of models: one there was no room for, and one from a daemon older than the move.
import "@intentic/testing/dom";
import { coreModelRoleEntries, type ModelRoleEntry, type WornRole } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import * as uiOriginal from "@intentic/ui";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { JOB_PLACEMENT_KEY, type JobPlacementSeam } from "../agent-settings/jobs/jobPlacement";

const automationJob = (id: string): ModelRoleEntry => ({
    id: `automation-${id}`,
    label: id,
    blurb: `What ${id} does.`,
    kind: `run`,
    icon: `clock`,
    setup: `medium`,
    extension: `intentic.automations`,
    enabled: true,
});
const JOBS = [...coreModelRoleEntries(), automationJob(`nightly`), automationJob(`inbox`), automationJob(`other`)];
const MAYA: WornRole = { id: `role-maya`, role: `maya`, label: `Maya`, brief: `Answers customers.` };
const HAIKU: ModelPin = { provider: `claude`, model: `claude-haiku-4-5` };

const worn = ref<readonly WornRole[] | undefined>([MAYA]);
const settings = ref<SandboxSettings>(SandboxSettingsSchema.parse({}));
const patch = jest.fn((fields: Partial<SandboxSettings>) => {
    settings.value = { ...settings.value, ...fields };
});
const readCatalogs = jest.fn();
const seam: JobPlacementSeam = {
    settings: computed(() => settings.value),
    patch,
    refusal: computed(() => undefined),
    roles: computed(() => JOBS),
    worn: computed(() => worn.value),
    sources: computed(() => []),
    readCatalogs,
};

// `nightly` wears Maya itself, `inbox` for one sender, `other` not at all, and `reminder` wears it but starts no agent.
const AUTOMATIONS = [
    { id: `nightly`, actsAs: `maya` },
    { id: `inbox`, senders: { rules: [{ ids: [`u1`], actsAs: `maya` }], others: `ignore` } },
    { id: `other`, actsAs: `ops` },
    { id: `reminder`, actsAs: `maya`, target: { kind: `notify` } },
];

// The panel's frame measures its anchor and shuts on a zero-size one, which every element in this DOM is; it just draws
// its slot while open.
jest.doMock(`@intentic/ui`, () => ({
    ...uiOriginal,
    ResponsiveOverlay: defineComponent({
        props: { modelValue: Boolean, anchor: Object, panelClass: String, side: String },
        emits: [`update:modelValue`],
        setup(props, { slots }) {
            return () => (props.modelValue ? h(`div`, { class: `job-panel` }, slots[`default`]?.()) : null);
        },
    }),
}));

const { activeSandboxId } = await import("../../../app/storage/activeSandbox");
const { queryClient } = await import("../../../lib/queryPersistence");
const { rpcKey } = await import("../../../lib/queryKeys");
const { default: RoleRunsOn } = await import("./RoleRunsOn.vue");

const BOX = `a1b2c3d4e5f6`;
activeSandboxId.value = BOX;
queryClient.setQueryData(rpcKey(`automations.list`), { automations: AUTOMATIONS });
const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: `/s/:sandbox/settings/:tab?`, meta: { frame: `inside`, page: `sandboxSettings` }, component: defineComponent({ render: () => h(`div`) }) }],
});
await router.push(insidePath(BOX, page.sandboxSettings(`roles`)));
await router.isReady();

let app: App | undefined;
const placed = jest.fn();
const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};
const mount = async (own: readonly ModelPin[] = []): Promise<HTMLElement> => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(RoleRunsOn, { roleId: `maya`, own, onPlaced: placed }) });
    app.use(PrimeVue);
    app.use(router);
    app.provide(JOB_PLACEMENT_KEY, seam);
    app.component(`Icon`, IconStub);
    installI18n(app);
    app.mount(host);
    await flush();
    return host;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    worn.value = [MAYA];
    settings.value = SandboxSettingsSchema.parse({});
    patch.mockClear();
    placed.mockClear();
    readCatalogs.mockClear();
});

const row = (host: HTMLElement, name: string): HTMLButtonElement =>
    [...host.querySelectorAll<HTMLButtonElement>(`li button`)].find((button) => button.getAttribute(`aria-label`)?.startsWith(`${name}: `) === true)!;
const said = (host: HTMLElement): string[] => [...host.querySelectorAll(`li button`)].map((button) => button.getAttribute(`aria-label`) ?? ``);
const choices = (): string[] => [...document.querySelectorAll(`.job-panel [role="radio"] span span:first-child`)].map((line) => line.textContent?.trim() ?? ``);
const choose = async (label: string): Promise<void> => {
    [...document.querySelectorAll<HTMLButtonElement>(`.job-panel [role="radio"]`)].find((choice) => choice.querySelector(`span span`)?.textContent?.trim() === label)!.click();
    await flush();
};

test("lists its chats, then each automation that starts agents wearing it, on the setup each runs on", async () => {
    settings.value = SandboxSettingsSchema.parse({ modelSetups: [{ id: `medium`, pins: [HAIKU] }], roleSetups: { "automation-nightly": `medium` } });
    const host = await mount();
    expect(said(host)).toEqual([`Its chats: The chat's model`, `nightly: Medium`, `inbox: Not assigned`]);
    expect(row(host, `nightly`).textContent).toContain(`Haiku 4.5`);
    expect(readCatalogs).toHaveBeenCalledTimes(1);
});

test("puts its chats on a setup, and back on the chat's model, writing the placement the Jobs page reads", async () => {
    settings.value = SandboxSettingsSchema.parse({ roleSetups: { "commit-message": `low` } });
    const host = await mount();
    row(host, `Its chats`).click();
    await flush();
    expect(choices()).toEqual([`The chat's model`, `Low`, `Medium`, `High`, `New rung`]);
    await choose(`High`);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: { "commit-message": `low`, "role-maya": `high` } });
    expect(said(host)[0]).toBe(`Its chats: High`);
    expect(document.querySelector(`.job-panel`)).toBeNull();

    row(host, `Its chats`).click();
    await flush();
    await choose(`The chat's model`);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: { "commit-message": `low` } });
    // Nothing on the card changed, so nothing is asked of it.
    expect(placed).not.toHaveBeenCalled();
});

test("moves an automation wearing it by that automation's own job, leaving the role where it is", async () => {
    settings.value = SandboxSettingsSchema.parse({ roleSetups: { "role-maya": `high`, "automation-nightly": `medium` } });
    const host = await mount();
    row(host, `nightly`).click();
    await flush();
    await choose(`Low`);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: { "role-maya": `high`, "automation-nightly": `low` } });
    expect(said(host).slice(0, 2)).toEqual([`Its chats: High`, `nightly: Low`]);
});

test("a list the card still holds is said as its own, over any setup, and is spent once a setup is picked", async () => {
    settings.value = SandboxSettingsSchema.parse({ roleSetups: { "role-maya": `high` } });
    const host = await mount([HAIKU]);
    expect(said(host)[0]).toBe(`Its chats: Its own models`);
    expect(row(host, `Its chats`).textContent).toContain(`Haiku 4.5`);
    row(host, `Its chats`).click();
    await flush();
    await choose(`Medium`);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: { "role-maya": `medium` } });
    expect(placed).toHaveBeenCalledTimes(1);
});

test("a sandbox older than the move is read, not pressed: the card's own models, and how to update", async () => {
    worn.value = undefined;
    const host = await mount([HAIKU]);
    expect(said(host)[0]).toBe(`Its chats: Its own models`);
    expect(row(host, `Its chats`).disabled).toBe(true);
    expect(host.querySelector(`[data-outdated]`)?.textContent).toContain(`rung of the model ladder`);
});
