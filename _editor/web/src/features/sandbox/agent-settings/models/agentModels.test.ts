// The page's click-through: a job dragged or picked onto a setup, and an edit handed to the picker and back. What each
// press writes is modelSetups.test.ts.
import "@intentic/testing/dom";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import { coreModelRoleEntries, type ModelRoleEntry } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import PrimeVue from "primevue/config";
import { defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import * as uiOriginal from "@intentic/ui";
import * as providerCatalogOriginal from "../../../../models/providers/providerCatalog";
import { mounting } from "../../../../testing/mounting";

const draw = mounting();

// useDevice reads window.matchMedia at import; environment.ts reads window.env.

// A one-shot job, and a session.
const COMMIT = `commit-message` as const;
const RUN = `pipeline-fix` as const;

const entry = (provider: string, model: string, rest: Record<string, unknown> = {}): ModelPin => ({ provider, model, ...rest }) as ModelPin;

// The jobs as the daemon serves them (useModelRoles): the sandbox's own, then the pipeline fixes the Pipelines extension
// declares (`contributes.modelRoles`).
const PIPELINE_FIX: ModelRoleEntry = {
    id: RUN,
    label: `Pipeline fixes`,
    blurb: `The agent started by Fix on a failed pipeline.`,
    kind: `run`,
    icon: `wave-pulse`,
    setup: `high`,
    extension: `intentic.pipelines`,
    enabled: true,
};
const MODEL_ROLES: readonly ModelRoleEntry[] = [...coreModelRoleEntries(), PIPELINE_FIX];
jest.doMock(`../../../../models/jobs/useModelRoles`, () => ({ useModelRoles: () => ({ roles: ref(MODEL_ROLES), worn: ref([]) }) }));

const settings = ref<SandboxSettings>(SandboxSettingsSchema.parse({ roleSetups: {} }));
const patch = jest.fn((fields: Partial<SandboxSettings>) => {
    settings.value = { ...settings.value, ...fields };
});

jest.doMock(`../../../../models/sandbox/useSandboxSettings`, () => ({
    useSandboxSettings: () => ({
        settings,
        patch,
        dropped: ref(undefined),
        error: ref(undefined),
        isLoading: ref(false),
        save: { mutate: patch, isPending: ref(false), error: ref(null) },
    }),
}));

jest.doMock(`../../../../models/sandbox/guardrails/useGuardrails`, () => ({
    useGuardrails: () => ({ served: { value: true }, decide: () => ({ rule: `ask`, source: `posture` }) }),
}));

const CATALOGS: Record<string, readonly { value: string; label: string }[]> = {
    codex: [{ value: `gpt-5.6`, label: `GPT 5.6 Luna` }],
    claude: [{ value: `claude-haiku-4-5`, label: `Claude Haiku 4.5` }],
};
jest.doMock(`../../../../models/providers/access`, () => ({
    accessKnown: ref(true),
    signInsKnown: ref(true),
    providerReady: (provider: string) => provider in CATALOGS,
}));
// Which of them have answered: both, but where a test has the page open before they did.
const answered = ref<ReadonlySet<string>>(new Set(Object.keys(CATALOGS)));
const served = ref<Record<string, readonly { value: string; label: string }[]>>({});
// Empty `providerModels`: puts every model on the static effort scale, the state every fixture
// here assumes, and leaves the presets nothing to suggest from.
jest.doMock(`../../../../models/providers/providerCatalog`, () => ({
    ...providerCatalogOriginal,
    endpointProviders: ref([]),
    providerModels: served,
    answeredCatalogs: answered,
    demandCatalog: () => undefined,
    modelOptionsFor: (provider: string) => CATALOGS[provider] ?? [],
    modelLabelFor: (provider: string, model: string) => CATALOGS[provider]?.find((option) => option.value === model)?.label ?? humanizeModelId(model),
    providerDisplayLabel: (provider: string) => provider.toUpperCase(),
    // <ProviderLogo> names it; bun links an ESM import against exactly what this factory returns.
    providerGlyph: () => `cpu`,
}));

// Stubbed rather than mounted: what's under test is the wiring between a row and its list, not the real catalog. Props
// are handed over live, so a test can watch an entry change under the open panel.
let opened: { readonly pin?: unknown; readonly knobs?: boolean; readonly taken?: unknown; readonly helperJobs?: boolean } | undefined;
let configure: ((pin: unknown) => void) | undefined;
jest.doMock(`./ModelPinPicker.vue`, () => ({
    // `__esModule` so the SFC interop reads `.default` the way it would off the real component.
    __esModule: true,
    default: defineComponent({
        props: { open: Boolean, anchor: Object, header: String, pin: Object, current: Object, knobs: Boolean, taken: Array, helperJobs: Boolean, kinds: Array },
        emits: [`update:open`, `pick`, `configure`],
        setup(props, { emit }) {
            opened = props;
            configure = (pin) => emit(`configure`, pin);
            return () => h(`div`, { class: `pin-picker` });
        },
    }),
}));

// The job panel's frame measures its anchor and shuts on a zero-size one, which every element in this DOM is; what is
// under test is the panel's content and what its choices write, so the frame just draws its slot while open.
jest.doMock(`@intentic/ui`, () => ({
    ...uiOriginal,
    ResponsiveOverlay: defineComponent({
        props: { modelValue: Boolean, anchor: Object, header: String, panelClass: String, side: String },
        emits: [`update:modelValue`],
        setup(props, { slots }) {
            return () => (props.modelValue ? h(`div`, { class: `job-panel` }, slots[`default`]?.()) : null);
        },
    }),
}));

const { activeSandboxId } = await import("../../../../app/storage/activeSandbox");
const { default: AgentModels } = await import("./AgentModels.vue");

// The judge row links to the Safety tab when off, so a router is needed; only the hub's route, not the app's guards, in
// the sandbox the reader is in.
const BOX = `a1b2c3d4e5f6`;
activeSandboxId.value = BOX;
const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: `/s/:sandbox/settings/:tab?`, meta: { frame: `inside`, page: `sandboxSettings` }, component: defineComponent({ render: () => h(`div`) }) }],
});
await router.push(insidePath(BOX, page.sandboxSettings(`agent`)));
await router.isReady();

const mount = (): HTMLElement => {
    return draw(AgentModels, {}, { plugins: [(app) => app.use(PrimeVue), (app) => app.use(router)] });
};

// The picker is an async import, landing a tick after the click: the module resolves, then Vue renders it.
const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};

const mountPage = async (): Promise<HTMLElement> => {
    const host = mount();
    await flush();
    return host;
};

afterEach(() => {
    settings.value = SandboxSettingsSchema.parse({ roleSetups: {} });
    answered.value = new Set(Object.keys(CATALOGS));
    served.value = {};
    opened = undefined;
    configure = undefined;
    patch.mockClear();
});

const labelOf = (role: string): string => MODEL_ROLES.find((spec) => spec.id === role)!.label;
// Every job on the preset suggested for it: the shape most tests start from.
const SUGGESTED_PLACES = Object.fromEntries(MODEL_ROLES.map((role) => [role.id, role.setup]));
const tray = (host: HTMLElement): HTMLElement => host.querySelector<HTMLElement>(`[data-setup-drop="unassigned"]`)!;

// Each setup card, top to bottom, by its name; the jobs on one; and the page as names to jobs.
const cards = (host: HTMLElement): HTMLElement[] => [...host.querySelectorAll<HTMLElement>(`section[aria-label]:has(> header)`)];
const nameOf = (card: HTMLElement): string => card.getAttribute(`aria-label`) ?? ``;
const card = (host: HTMLElement, name: string): HTMLElement => cards(host).find((candidate) => nameOf(candidate) === name)!;
const jobsOf = (scope: HTMLElement): string[] =>
    [...scope.querySelectorAll(`li[id^="model-job-"] button > span:first-of-type`)].map((label) => label.textContent?.trim() ?? ``);
const layoutOf = (host: HTMLElement): Record<string, string[]> => Object.fromEntries(cards(host).map((each) => [nameOf(each), jobsOf(each)]));

const button = (scope: HTMLElement, label: string): HTMLButtonElement =>
    [...scope.querySelectorAll<HTMLButtonElement>(`button`)].find((candidate) => candidate.getAttribute(`aria-label`) === label)!;
const chip = (host: HTMLElement, job: string): HTMLButtonElement =>
    [...host.querySelectorAll<HTMLButtonElement>(`li[id^="model-job-"] button`)].find((candidate) => candidate.querySelector(`span`)?.textContent?.trim() === job)!;

// The open job panel's choices, by their first line, and which one is ticked.
const choices = (): string[] => [...document.querySelectorAll(`.job-panel [role="radio"] span span:first-child`)].map((line) => line.textContent?.trim() ?? ``);
const ticked = (): string | undefined => document.querySelector(`.job-panel [role="radio"][aria-checked="true"] span span:first-child`)?.textContent?.trim();
const choose = async (label: string): Promise<void> => {
    [...document.querySelectorAll<HTMLButtonElement>(`.job-panel [role="radio"]`)].find((choice) => choice.querySelector(`span span`)?.textContent?.trim() === label)!.click();
    await flush();
};
const openJob = async (host: HTMLElement, job: string): Promise<void> => {
    chip(host, job).click();
    await flush();
};

// A mouse drag from a chip to a point over a drop zone. jsdom has no layout, so the hit test is pointed at the zone.
const dragTo = async (host: HTMLElement, job: string, zone: () => Element): Promise<void> => {
    const from = chip(host, job);
    const original = document.elementFromPoint;
    from.dispatchEvent(new PointerEvent(`pointerdown`, { bubbles: true, button: 0, pointerType: `mouse`, clientX: 0, clientY: 0 }));
    document.elementFromPoint = () => zone();
    try {
        window.dispatchEvent(new PointerEvent(`pointermove`, { clientX: 40, clientY: 40 }));
        await flush();
        window.dispatchEvent(new PointerEvent(`pointermove`, { clientX: 60, clientY: 60 }));
        await flush();
        window.dispatchEvent(new PointerEvent(`pointerup`, { clientX: 60, clientY: 60 }));
        // A real drag's pointerup also clicks the chip it started from; the page must not open its panel for it.
        from.click();
        await flush();
    } finally {
        document.elementFromPoint = original;
    }
};
const zoneOf = (host: HTMLElement, name: string) => () => card(host, name).querySelector(`[data-setup-drop]`)!;

const haiku = entry(`claude`, `claude-haiku-4-5`);
const luna = entry(`codex`, `gpt-5.6`);

test("a knob moved in the picker lands on that entry alone", async () => {
    settings.value = { ...settings.value, modelSetups: [{ id: `high`, pins: [luna, haiku] }] };
    const host = await mountPage();

    button(card(host, `High`), `Change CLAUDE · Haiku 4.5`).click();
    await flush();
    expect([opened?.pin, opened?.knobs, opened?.taken]).toEqual([haiku, true, [`codex:gpt-5.6`, `claude:claude-haiku-4-5`]]);

    const tuned = { ...haiku, effort: `max`, thinking: true };
    configure?.(tuned);

    expect(patch).toHaveBeenCalledWith({ modelSetups: [{ id: `high`, pins: [luna, tuned] }] });
    await flush();
    expect(opened?.pin).toEqual(tuned);
});

test("a model that cannot run a turn is offered only to a setup that feeds nothing but one-shot jobs", async () => {
    settings.value = { ...settings.value, roleSetups: SUGGESTED_PLACES };
    const host = await mountPage();

    button(card(host, `Low`), `Add a model to Low`).click();
    await flush();
    expect(opened?.helperJobs).toBe(true);

    button(card(host, `High`), `Add a model to High`).click();
    await flush();
    expect(opened?.helperJobs).toBe(false);
});

// (2026-12-31) Loaded at its own address, the page listed the one provider whose catalog had come and looked finished; an
// edit then would have saved that part as the owner's list.
test("a suggested setup lists nothing, and takes no edit, until every connected provider's models are read", async () => {
    settings.value = { ...settings.value, roleSetups: SUGGESTED_PLACES, modelSetups: [{ id: `setup-1`, name: `Mine`, pins: [haiku] }] };
    answered.value = new Set([`claude`]);
    served.value = { claude: CATALOGS[`claude`]! };
    const host = await mountPage();
    const listed = (name: string): number => card(host, name).querySelectorAll(`ol > li`).length;

    expect([listed(`Low`), card(host, `Low`).querySelector(`[role="status"]`)?.getAttribute(`aria-label`)]).toEqual([0, `Loading models…`]);
    expect(button(card(host, `Low`), `Add a model to Low`).disabled).toBe(true);
    // A list the owner wrote waits for nobody.
    expect([listed(`Mine`), button(card(host, `Mine`), `Add a model to Mine`).disabled]).toEqual([1, false]);
    // Nor is the job on Low offered a copy of a list nobody has yet.
    await openJob(host, labelOf(COMMIT));
    expect(choices()).not.toContain(`New level`);

    served.value = CATALOGS;
    answered.value = new Set(Object.keys(CATALOGS));
    await flush();
    expect(card(host, `Low`).querySelector(`[role="status"]`)).toBeNull();
    expect(button(card(host, `Low`), `Add a model to Low`).disabled).toBe(false);
    expect(listed(`Low`)).toBeGreaterThan(0);
    expect(choices()).toContain(`New level`);
});

/* MOVING A JOB, BY DRAG OR FROM ITS PANEL */

test("dragging a job from the list onto a setup places that job alone, and opens nothing", async () => {
    const host = await mountPage();

    await dragTo(host, labelOf(COMMIT), zoneOf(host, `High`));

    expect(patch).toHaveBeenCalledWith({ roleSetups: { [COMMIT]: `high` } });
    expect(layoutOf(host)[`High`]).toEqual([labelOf(COMMIT)]);
    expect(jobsOf(tray(host))).not.toContain(labelOf(COMMIT));
    expect(document.querySelector(`.job-panel`)).toBeNull();
});

test("a touch on a chip never starts a drag: it opens the panel, which places the job the same way", async () => {
    const host = await mountPage();
    chip(host, labelOf(COMMIT)).dispatchEvent(new PointerEvent(`pointerdown`, { bubbles: true, button: 0, pointerType: `touch` }));
    window.dispatchEvent(new PointerEvent(`pointermove`, { clientX: 80, clientY: 80 }));
    await flush();
    expect(host.querySelector(`[data-setup-drop="new"]`)).toBeNull();

    await openJob(host, labelOf(COMMIT));
    expect(document.querySelector(`.job-panel`)?.textContent).toContain(MODEL_ROLES.find((role) => role.id === COMMIT)!.blurb);
    expect(choices()).toEqual([`Low (suggested)`, `Medium`, `High`, `Not assigned`, `New level`]);
    expect(ticked()).toBe(`Not assigned`);

    await choose(`Medium`);
    expect(patch).toHaveBeenCalledWith({ roleSetups: { [COMMIT]: `medium` } });
    expect(document.querySelector(`.job-panel`)).toBeNull();
});

/* ROLES, PLACED BESIDE THE JOBS (2026-12-23) */
