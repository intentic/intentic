// Pins what the agent-runs power line shows under it wherever an extension's powers are put to the owner: each job it
// declares on the setup it will spend, a press on that setup opening the Jobs page's own panel, and a choice written to
// `roleSetups` under the job's id as that page writes it, so it holds once the extension runs. Mounted, since what's
// tested is the press-through round trip.
import "@intentic/testing/dom";
import type { ModelRoleContribution } from "@intentic/extension-manifest";
import { coreModelRoleEntries, type ModelRoleEntry } from "@intentic/sandbox-contract/models/model-roles";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import * as uiOriginal from "@intentic/ui";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, defineComponent, h, nextTick, ref } from "vue";
import { JOB_PLACEMENT_KEY, type JobPlacementSeam } from "./jobPlacement";

// The seam the list places jobs through: the served jobs, the settings `roleSetups` is written into, and no connected
// models, so every preset still lists, worked out to none, which is all the panel needs here.
const served = ref<readonly ModelRoleEntry[] | undefined>(coreModelRoleEntries());
const settings = ref<SandboxSettings>(SandboxSettingsSchema.parse({}));
const patch = jest.fn((fields: Partial<SandboxSettings>) => {
    settings.value = { ...settings.value, ...fields };
});
const seam: JobPlacementSeam = {
    settings: computed(() => settings.value),
    patch,
    refusal: computed(() => undefined),
    roles: computed(() => served.value),
    worn: computed(() => []),
    sources: computed(() => []),
    readCatalogs: () => undefined,
};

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

const { default: AgentRunJobs } = await import("./AgentRunJobs.vue");

const REFUNDS: ModelRoleContribution = { id: `refund-review`, label: `Refund reviews`, explanation: `Reads a refund request and drafts the reply.` };
const CLAIMS: ModelRoleContribution = { id: `carrier-claim`, label: `Carrier claims`, explanation: `Files a claim for a flagged parcel.`, setup: `low` };

let app: App | undefined;
const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};
const mount = async (props: { jobs?: readonly ModelRoleContribution[]; editable?: boolean }): Promise<HTMLElement> => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(AgentRunJobs, { extension: `acme.refund-desk`, ...props }) });
    app.use(PrimeVue);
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
    settings.value = SandboxSettingsSchema.parse({});
    served.value = coreModelRoleEntries();
    patch.mockClear();
});

const lines = (host: HTMLElement): string[] => [...host.querySelectorAll(`li`)].map((line) => (line.textContent ?? ``).replace(/\s+/gu, ` `).trim());
const setupOf = (host: HTMLElement, job: string): HTMLButtonElement =>
    [...host.querySelectorAll(`li`)].find((line) => line.textContent?.includes(job) === true)!.querySelector(`button`)!;
const choose = async (label: string): Promise<void> => {
    [...document.querySelectorAll<HTMLButtonElement>(`.job-panel [role="radio"]`)].find((choice) => choice.querySelector(`span span`)?.textContent?.trim() === label)!.click();
    await flush();
};

test("each job reads with the setup it will run on: its suggestion in a sandbox that never placed its jobs", async () => {
    const host = await mount({ jobs: [REFUNDS, CLAIMS] });
    expect(lines(host)).toEqual([`Refund reviews · on Medium`, `Carrier claims · on Low`]);
});

test("a job the owner's placed map leaves out opens on the default models", async () => {
    settings.value = SandboxSettingsSchema.parse({ roleSetups: { "commit-message": `low` } });
    const host = await mount({ jobs: [REFUNDS] });
    expect(lines(host)).toEqual([`Refund reviews · on the default models`]);
});

test("picking another setup in the Jobs page's panel writes it under the job's id, and leaves every other job where it was", async () => {
    settings.value = SandboxSettingsSchema.parse({ roleSetups: { "commit-message": `low` } });
    const host = await mount({ jobs: [REFUNDS, CLAIMS] });
    setupOf(host, `Refund reviews`).click();
    await flush();
    await choose(`High`);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0]?.[0]).toEqual({ roleSetups: { "commit-message": `low`, "refund-review": `high` } });
    expect(lines(host)).toEqual([`Refund reviews · on High`, `Carrier claims · on the default models`]);
    expect(document.querySelector(`.job-panel`)).toBeNull();
});

test("in a sandbox that never placed its jobs, the first choice writes every known job down on its suggestion", async () => {
    const host = await mount({ jobs: [REFUNDS, CLAIMS] });
    setupOf(host, `Carrier claims`).click();
    await flush();
    await choose(`High`);
    const written = patch.mock.calls[0]?.[0].roleSetups ?? {};
    expect(written[`carrier-claim`]).toBe(`high`);
    expect(written[`refund-review`]).toBe(`medium`);
    expect(written[`commit-message`]).toBe(`low`);
});

test("an extension that declares the power and no job says its runs open on the default models", async () => {
    const host = await mount({ jobs: [] });
    expect(host.textContent?.trim()).toBe(`Its runs open on the sandbox's default models.`);
});

test("a job whose id the sandbox's own jobs hold is left out, so a choice here cannot move theirs", async () => {
    const host = await mount({ jobs: [{ ...REFUNDS, id: `commit-message` }, CLAIMS] });
    expect(lines(host)).toEqual([`Carrier claims · on Low`]);
});

test("a reader who may not change it reads the setups without a press", async () => {
    const host = await mount({ jobs: [REFUNDS], editable: false });
    expect(lines(host)).toEqual([`Refund reviews · on Medium`]);
    expect(host.querySelector(`button`)).toBeNull();
});
