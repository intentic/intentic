// Pins what a role's Runs on tab says and writes (2026-12-23): its chats and each automation wearing it, every one on the
// setup it will run on, moved from here by the Jobs page's own panel into the one placement that page reads. And the two
// cards that still hold a list of models: one there was no room for, and one from a daemon older than the move.
import "@intentic/testing/dom";
import { coreModelRoleEntries, type ModelRoleEntry, type WornRole } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { type ServedSettings, ServedSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { installI18n } from "@intentic/ui/i18n";
import * as uiOriginal from "@intentic/ui";
import PrimeVue from "primevue/config";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { JOB_PLACEMENT_KEY, type JobPlacementSeam } from "../agent-settings/jobs/jobPlacement";
import { mounting } from "../../../testing/mounting";
import { provided } from "../../../testing/inSetup";

const draw = mounting();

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

const jobs = ref<readonly ModelRoleEntry[]>(JOBS);
const worn = ref<readonly WornRole[] | undefined>([MAYA]);
const settings = ref<ServedSettings>(ServedSettingsSchema.parse({}));
const patch = jest.fn((fields: Partial<ServedSettings>) => {
    settings.value = { ...settings.value, ...fields };
});
const reading = ref(false);
const seam: JobPlacementSeam = {
    settings: computed(() => settings.value),
    patch,
    refusal: computed(() => undefined),
    roles: computed(() => jobs.value),
    worn: computed(() => worn.value),
    sources: computed(() => []),
    reading: computed(() => reading.value),
    followCatalogs: () => undefined,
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
        props: { modelValue: Boolean, anchor: Object, header: String, panelClass: String, side: String, cross: String },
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

const placed = jest.fn();
const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};
const mount = async (own: readonly ModelPin[] = []): Promise<HTMLElement> => {
    const host = draw(RoleRunsOn, { roleId: `maya`, own, onPlaced: placed }, { plugins: [(app) => app.use(PrimeVue), (app) => app.use(router), installI18n], provides: [provided(JOB_PLACEMENT_KEY, seam)] });
    await flush();
    return host;
};

afterEach(() => {
    jobs.value = JOBS;
    queryClient.setQueryData(rpcKey(`automations.list`), { automations: AUTOMATIONS });
    worn.value = [MAYA];
    settings.value = ServedSettingsSchema.parse({});
    patch.mockClear();
    placed.mockClear();
    reading.value = false;
});

const row = (host: HTMLElement, name: string): HTMLButtonElement =>
    [...host.querySelectorAll<HTMLButtonElement>(`[data-role-job] button`)].find((button) => button.getAttribute(`aria-label`)?.startsWith(`${name}: `) === true)!;
const jobRow = (host: HTMLElement, name: string): HTMLElement => row(host, name).closest<HTMLElement>(`[data-role-job]`)!;
const said = (host: HTMLElement): string[] => [...host.querySelectorAll(`[data-role-job] button`)].map((button) => button.getAttribute(`aria-label`) ?? ``);
const choices = (): string[] => [...document.querySelectorAll(`.job-panel [role="radio"] span span:first-child`)].map((line) => line.textContent?.trim() ?? ``);
const choose = async (label: string): Promise<void> => {
    [...document.querySelectorAll<HTMLButtonElement>(`.job-panel [role="radio"]`)].find((choice) => choice.querySelector(`span span`)?.textContent?.trim() === label)!.click();
    await flush();
};

test("puts its chats on a setup, and back on the chat's model, writing the placement the Jobs page reads", async () => {
    settings.value = ServedSettingsSchema.parse({ roleSetups: { "commit-message": `low` } });
    const host = await mount();
    row(host, `Its chats`).click();
    await flush();
    expect(choices()).toEqual([`The chat's model`, `Low`, `Medium`, `High`, `New level`]);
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
    settings.value = ServedSettingsSchema.parse({ roleSetups: { "role-maya": `high`, "automation-nightly": `medium` } });
    const host = await mount();
    row(host, `nightly`).click();
    await flush();
    await choose(`Low`);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: { "role-maya": `high`, "automation-nightly": `low` } });
    expect(said(host).slice(0, 2)).toEqual([`Its chats: High`, `nightly: Low`]);
});

test("a list the card still holds is said as its own, over any setup, and is spent once a setup is picked", async () => {
    settings.value = ServedSettingsSchema.parse({ roleSetups: { "role-maya": `high` } });
    const host = await mount([HAIKU]);
    expect(said(host)[0]).toBe(`Its chats: Its own models`);
    expect(jobRow(host, `Its chats`).textContent).toContain(`Haiku 4.5`);
    row(host, `Its chats`).click();
    await flush();
    await choose(`Medium`);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: { "role-maya": `medium` } });
    expect(placed).toHaveBeenCalledTimes(1);
});

test("a list the card still holds gives way to the chat's model too, which stands unpicked beside it", async () => {
    const host = await mount([HAIKU]);
    row(host, `Its chats`).click();
    await flush();
    expect(document.querySelector(`.job-panel [role="radio"][aria-checked="true"]`)).toBeNull();
    await choose(`The chat's model`);
    expect(placed).toHaveBeenCalledTimes(1);
});

test("a new rung made from a list the card holds starts as a copy of that list", async () => {
    const host = await mount([HAIKU]);
    row(host, `Its chats`).click();
    await flush();
    await choose(`New level`);
    const written = patch.mock.calls.at(-1)![0];
    const id = written.roleSetups?.[`role-maya`];
    expect(written.modelSetups?.find((setup) => setup.id === id)?.pins).toEqual([HAIKU]);
    expect(placed).toHaveBeenCalledTimes(1);
});

test("lists its automations last, each on its own rung, and folds a long list behind a press", async () => {
    const short = await mount();
    expect(said(short).map((line) => line.split(`:`)[0])).toEqual([`Its chats`, `nightly`, `inbox`]);

    const many = Array.from({ length: 9 }, (_, at) => automationJob(`job-${at}`));
    jobs.value = [...JOBS, ...many];
    queryClient.setQueryData(rpcKey(`automations.list`), { automations: many.map((job) => ({ id: job.label, actsAs: `maya` })) });
    const long = await mount();
    expect(said(long)).toHaveLength(6);
    const more = [...long.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Show 4 more`));
    more!.click();
    await flush();
    expect(said(long)).toHaveLength(10);
});

test("a sandbox older than the move is read, not pressed: the card's own models, and how to update", async () => {
    worn.value = undefined;
    const host = await mount([HAIKU]);
    expect(said(host)[0]).toBe(`Its chats: Its own models`);
    expect(row(host, `Its chats`).disabled).toBe(true);
    expect(host.querySelector(`[data-outdated]`)?.textContent).toContain(`model level`);
});

test("a rung whose models are still being read says so, not that it has none", async () => {
    settings.value = ServedSettingsSchema.parse({ roleSetups: { "role-maya": `high` } });
    reading.value = true;
    const host = await mount();
    expect(jobRow(host, `Its chats`).textContent).toContain(`Loading models…`);
});
