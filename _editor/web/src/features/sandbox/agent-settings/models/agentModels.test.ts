// Pins that the page draws every setup with the jobs on it, that a setup's edit lands on that setup alone, and that a
// job dragged or picked onto another setup moves that job alone. Mounted, since what's tested is the click-through round
// trip.
import "@intentic/testing/dom";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import { coreModelRoleEntries, type ModelRoleEntry, type PresetSetup, type WornRole } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import PrimeVue from "primevue/config";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { IconStub } from "@intentic/ui/testing";
import * as uiOriginal from "@intentic/ui";
import * as providerCatalogOriginal from "../../../../models/providers/providerCatalog";
import { rolesBeforeContributions } from "../../../../models/jobs/modelRoles";

// useDevice reads window.matchMedia at import; environment.ts reads window.env.

// Representative jobs: an ordinary one-shot (`commit-message`), one with an external switch (`safety-judge`), the one
// with a second setting (`model-router`), and a session (`pipeline-fix`).
const COMMIT = `commit-message` as const;
const JUDGE = `safety-judge` as const;
const ROUTER = `model-router` as const;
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
const served = ref<readonly ModelRoleEntry[] | undefined>(MODEL_ROLES);
// The roles as the daemon serves them beside the jobs (2026-12-23): none unless a test says so.
const worn = ref<readonly WornRole[] | undefined>([]);
jest.doMock(`../../../../models/jobs/useModelRoles`, () => ({ useModelRoles: () => ({ roles: served, worn }) }));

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

// What the guardrails answer for a flagged sandbox command: allow is the judge off (Comfort's default), ask is it on.
const commands = ref<`allow` | `ask`>(`allow`);
jest.doMock(`../../../../models/sandbox/guardrails/useGuardrails`, () => ({
    useGuardrails: () => ({ served: { value: true }, decide: () => ({ rule: commands.value, source: `posture` }) }),
}));

// Two connected accounts, one not, since which one a click spends is exactly what these rows test.
const CATALOGS: Record<string, readonly { value: string; label: string }[]> = {
    codex: [{ value: `gpt-5.6`, label: `GPT 5.6 Luna` }],
    claude: [{ value: `claude-haiku-4-5`, label: `Claude Haiku 4.5` }],
    gemini: [{ value: `gemini-3-flash-lite`, label: `Gemini 3 Flash Lite` }],
};
const connected = ref<readonly string[]>([`codex`, `claude`]);
const accessKnown = ref(true);

jest.doMock(`../../../../models/providers/access`, () => ({ accessKnown, providerReady: (provider: string) => connected.value.includes(provider) }));
// Empty `providerModels` unless a test fills it: puts every model on the static effort scale, the state every fixture
// here assumes, and leaves the presets nothing to suggest from.
const providerModels = ref<Record<string, readonly { value: string; label: string; helperOnly?: string }[]>>({});
const endpointProviders = ref<readonly { id: string; label: string; kind: `endpoint` | `localmodel`; produces?: readonly string[] }[]>([]);
jest.doMock(`../../../../models/providers/providerCatalog`, () => ({
    ...providerCatalogOriginal,
    endpointProviders,
    providerModels,
    demandCatalog: () => undefined,
    modelOptionsFor: (provider: string) => CATALOGS[provider] ?? [],
    modelLabelFor: (provider: string, model: string) => CATALOGS[provider]?.find((option) => option.value === model)?.label ?? humanizeModelId(model),
    providerDisplayLabel: (provider: string) => provider.toUpperCase(),
    // <ProviderLogo> names it; bun links an ESM import against exactly what this factory returns.
    providerGlyph: () => `cpu`,
}));

// Stubbed rather than mounted: what's under test is the wiring between a row and its list, not the real catalog. Props
// are handed over live, so a test can watch an entry change under the open panel.
let opened:
    | {
          readonly open?: boolean;
          readonly header?: string;
          readonly pin?: unknown;
          readonly current?: unknown;
          readonly knobs?: boolean;
          readonly taken?: unknown;
          readonly helperJobs?: boolean;
          readonly decisions?: boolean;
      }
    | undefined;
let answer: { pick: (pin: unknown) => void; configure: (pin: unknown) => void } | undefined;
jest.doMock(`./ModelPinPicker.vue`, () => ({
    // `__esModule` so the SFC interop reads `.default` the way it would off the real component.
    __esModule: true,
    default: defineComponent({
        props: { open: Boolean, anchor: Object, header: String, pin: Object, current: Object, knobs: Boolean, taken: Array, helperJobs: Boolean, decisions: Boolean },
        emits: [`update:open`, `pick`, `configure`],
        setup(props, { emit }) {
            opened = props;
            answer = { pick: (pin) => emit(`pick`, pin), configure: (pin) => emit(`configure`, pin) };
            return () => h(`div`, { class: `pin-picker` });
        },
    }),
}));

// The guidance editor, stubbed the same way and for the same reason as the picker: what is under test is what this page
// hands it and what it does with a save, not the document surface, which is `@intentic/ui`'s own.
let doc: { readonly modelValue?: string; readonly stored?: string; readonly maxChars?: number } | undefined;
let saveDoc: ((text: string) => void) | undefined;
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
    MarkdownDocument: defineComponent({
        props: { modelValue: String, stored: String, maxChars: Number, placeholder: String, label: String, editable: Boolean, saving: Boolean },
        emits: [`update:modelValue`, `save`],
        setup(props, { emit }) {
            doc = props;
            saveDoc = (text: string) => emit(`save`, text);
            return () => h(`div`, { class: `guidance-doc` }, props.placeholder ?? ``);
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

let app: App | undefined;

// What each hover would say, kept on its element so a test reads the card a press shows before it is pressed.
const keepTip = (el: HTMLElement, binding: { readonly value: unknown }): void => {
    el.dataset[`tip`] = JSON.stringify(binding.value ?? null);
};
const tipKept = { mounted: keepTip, updated: keepTip };
const tipOn = (el: HTMLElement): { title: string; rows?: { label: string; value: string }[]; note?: string } => JSON.parse(el.dataset[`tip`] ?? `null`);

const mount = (): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(AgentModels) });
    app.use(PrimeVue);
    app.use(router);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, tipKept);
    app.mount(host);
    return host;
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
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    settings.value = SandboxSettingsSchema.parse({ roleSetups: {} });
    commands.value = `allow`;
    served.value = MODEL_ROLES;
    worn.value = [];
    connected.value = [`codex`, `claude`];
    accessKnown.value = true;
    providerModels.value = {};
    endpointProviders.value = [];
    providerCatalogOriginal.otherModels.value = {};
    opened = undefined;
    answer = undefined;
    doc = undefined;
    saveDoc = undefined;
    patch.mockClear();
});

const labelOf = (role: string): string => MODEL_ROLES.find((spec) => spec.id === role)!.label;
const setupHolding = (role: string): string => ({ low: `Low`, medium: `Medium`, high: `High` })[MODEL_ROLES.find((spec) => spec.id === role)!.setup];
const suggestedOn = (setup: string): string[] => MODEL_ROLES.filter((role) => role.setup === setup).map((role) => role.label);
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

// Reading order off screen: one entry per model, in list order.
const orderOn = (scope: HTMLElement): string[] =>
    [...scope.querySelectorAll(`ol li`)].map((row) => row.querySelector(`span.flex-1`)?.textContent?.trim() ?? ``).filter((text) => text !== ``);

const button = (scope: HTMLElement, label: string): HTMLButtonElement =>
    [...scope.querySelectorAll<HTMLButtonElement>(`button`)].find((candidate) => candidate.getAttribute(`aria-label`) === label)!;
const pressed = (scope: HTMLElement, text: string): HTMLButtonElement =>
    [...scope.querySelectorAll<HTMLButtonElement>(`button`)].find((candidate) => candidate.textContent?.trim() === text)!;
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

/* THE SETUPS ON THE PAGE */

test("a fresh sandbox places every job on its suggested setup without a settings write", async () => {
    settings.value = SandboxSettingsSchema.parse({});
    const host = await mountPage();
    expect(layoutOf(host)).toEqual({ Low: suggestedOn(`low`), Medium: suggestedOn(`medium`), High: suggestedOn(`high`) });
    expect(host.querySelector(`[data-setup-drop="unassigned"]`)).toBeNull();
    expect(host.textContent).not.toContain(`Place on suggested rungs`);
    expect(patch).not.toHaveBeenCalled();
});

test("an explicitly empty assignment map lists every job as not assigned", async () => {
    const host = await mountPage();

    expect(jobsOf(tray(host))).toEqual(MODEL_ROLES.map((role) => role.label));
    expect(layoutOf(host)).toEqual({ Low: [], Medium: [], High: [] });
    // Nothing connected offers a model yet, so each says how it fills.
    expect(card(host, `Low`).textContent).toContain(`Connect an account and this fills itself in.`);
});

test("one press puts every job on the setup suggested for it, and the list of jobs goes away", async () => {
    const host = await mountPage();

    pressed(host, `Place on suggested rungs`).click();
    await flush();

    expect(patch).toHaveBeenCalledWith({ roleSetups: SUGGESTED_PLACES });
    expect(layoutOf(host)).toEqual({ Low: suggestedOn(`low`), Medium: suggestedOn(`medium`), High: suggestedOn(`high`) });
    expect(host.querySelector(`[data-setup-drop="unassigned"]`)).toBeNull();
});

test("a preset is worked out from the connected accounts' catalogs, and says so", async () => {
    providerModels.value = {
        claude: [
            { value: `claude-haiku-4-5`, label: `Claude Haiku 4.5` },
            { value: `claude-opus-5`, label: `Claude Opus 5` },
        ],
        codex: [{ value: `gpt-5.6-luna`, label: `GPT 5.6 Luna` }],
        // Not connected: offers nothing.
        gemini: [{ value: `gemini-3-flash-lite`, label: `Gemini 3 Flash Lite` }],
    };
    const host = await mountPage();

    // Codex before Claude on the cheap rung, and each entry on the latest of its line.
    expect(orderOn(card(host, `Low`))).toEqual([`CODEX · GPT LunaLatest: GPT 5.6 Luna`, `CLAUDE · HaikuLatest: Haiku 4.5`]);
    expect(orderOn(card(host, `High`))).toEqual([`CLAUDE · OpusLatest: Opus 5`]);
    expect(card(host, `Low`).textContent).toContain(`Suggested`);
});

test("a setup of the owner's comes after the presets, with the jobs put on it", async () => {
    settings.value = { ...settings.value, modelSetups: [{ id: `setup-1`, name: `Reviews`, pins: [luna] }], roleSetups: { [COMMIT]: `setup-1` } };
    const host = await mountPage();

    expect(Object.keys(layoutOf(host))).toEqual([`Low`, `Medium`, `High`, `Reviews`]);
    expect(layoutOf(host)[`Reviews`]).toEqual([labelOf(COMMIT)]);
    expect(jobsOf(tray(host))).not.toContain(labelOf(COMMIT));
});

/* JOBS EXTENSIONS DECLARE (2026-11-26) */

test("a job an extension declares is drawn beside the sandbox's own, on its declared setup until it is placed", async () => {
    settings.value = SandboxSettingsSchema.parse({});
    const host = await mountPage();

    expect(layoutOf(host)[`High`]).toContain(`Pipeline fixes`);
    await openJob(host, `Pipeline fixes`);
    expect(document.querySelector(`.job-panel`)?.textContent).toContain(PIPELINE_FIX.blurb);
    expect(ticked()).toBe(`High (suggested)`);
});

test("an extension switched off hides its job, keeps the owner's choice for it through other moves, and shows it again", async () => {
    settings.value = SandboxSettingsSchema.parse({ roleSetups: { ...SUGGESTED_PLACES, [RUN]: `medium` } });
    served.value = [...coreModelRoleEntries(), { ...PIPELINE_FIX, enabled: false }];
    const host = await mountPage();

    expect(Object.values(layoutOf(host)).flat()).not.toContain(`Pipeline fixes`);
    await openJob(host, labelOf(COMMIT));
    await choose(`High`);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: { ...SUGGESTED_PLACES, [RUN]: `medium`, [COMMIT]: `high` } });

    app?.unmount();
    served.value = MODEL_ROLES;
    const again = await mountPage();
    expect(layoutOf(again)[`Medium`]).toContain(`Pipeline fixes`);
});

test("placing a job in a sandbox that never placed any writes every job where it ran, a switched-off extension's too", async () => {
    settings.value = SandboxSettingsSchema.parse({});
    const audit: ModelRoleEntry = { ...PIPELINE_FIX, id: `nightly-audit`, label: `Nightly audits`, setup: `medium`, extension: `acme.audit`, enabled: false };
    served.value = [...MODEL_ROLES, audit];
    const host = await mountPage();

    await openJob(host, labelOf(COMMIT));
    await choose(`High`);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: { ...SUGGESTED_PLACES, "nightly-audit": `medium`, [COMMIT]: `high` } });
});

test("against a daemon that serves no job list, the page places the jobs that daemon knew", async () => {
    served.value = rolesBeforeContributions();
    const host = await mountPage();

    const listed = jobsOf(tray(host));
    expect(listed).toEqual(expect.arrayContaining([`Pipeline fixes`, `Deployment fixes`, `Maintenance chores`, `Refactors`, `Documentation runs`, `Acceptance runs`]));
    expect(listed.indexOf(`Pipeline fixes`)).toBeLessThan(listed.indexOf(`Approvals queue`));
});

/* EDITING A SETUP EDITS IT FOR EVERY JOB ON IT */

test("adding to a suggested preset writes it whole, from then on its own list", async () => {
    providerModels.value = { claude: [{ value: `claude-haiku-4-5`, label: `Claude Haiku 4.5` }] };
    const host = await mountPage();

    button(card(host, `Low`), `Add a model to Low`).click();
    await flush();
    const suggested = { provider: `claude`, model: `claude-haiku-4-5`, latest: true };
    expect([opened?.header, opened?.current]).toEqual([`Add a fallback model`, suggested]);
    answer?.pick(luna);

    // The suggested entries stay on the latest of their line, so an edited preset still follows releases.
    expect(patch).toHaveBeenCalledWith({ modelSetups: [{ id: `low`, pins: [suggested, luna] }] });
});

test("an entry on the latest of its line is named by the line, with the release it is at today beside it", async () => {
    providerModels.value = {
        claude: [
            { value: `claude-opus-5-5`, label: `Claude Opus 5.5` },
            { value: `claude-opus-5-6`, label: `Claude Opus 5.6` },
        ],
    };
    // Written when 5.5 was the newest: the page draws what a run takes now, and one kept on a release stays there.
    settings.value = {
        ...settings.value,
        modelSetups: [{ id: `high`, pins: [{ ...entry(`claude`, `claude-opus-5-5`), latest: true }, entry(`claude`, `claude-opus-5-5`)] }],
    };
    const host = await mountPage();

    const [following, fixed] = orderOn(card(host, `High`));
    expect(following).toBe(`CLAUDE · OpusLatest: Opus 5.6`);
    expect(fixed).toBe(`CLAUDE · Opus 5.5`);
});

test("reordering a setup writes that setup's list and touches no job", async () => {
    settings.value = { ...settings.value, modelSetups: [{ id: `high`, pins: [luna, haiku] }] };
    const host = await mountPage();

    const high = card(host, `High`);
    expect(button(high, `Move CODEX · GPT 5.6 Luna earlier`).disabled).toBe(true);
    button(high, `Move CLAUDE · Haiku 4.5 earlier`).click();

    expect(patch).toHaveBeenCalledWith({ modelSetups: [{ id: `high`, pins: [haiku, luna] }] });
});

test("keeps a pin whose account went away on screen, and greys it", async () => {
    settings.value = { ...settings.value, modelSetups: [{ id: `low`, pins: [entry(`gemini`, `gemini-3-flash-lite`), haiku] }] };
    accessKnown.value = false;
    const host = await mountPage();
    const low = card(host, `Low`);

    expect(low.querySelector(`ol li`)?.classList.contains(`text-content`)).toBe(true);
    accessKnown.value = true;
    await nextTick();
    expect(orderOn(low)).toEqual([`GEMINI · Gemini 3 Flash Lite`, `CLAUDE · Haiku 4.5`]);
    expect(low.querySelector(`ol li`)?.classList.contains(`text-subtle`)).toBe(true);
});

test("an entry names the tier it will run at, and one left at the provider's default names nothing", async () => {
    settings.value = {
        ...settings.value,
        modelSetups: [{ id: `high`, pins: [{ provider: `claude`, model: `claude-haiku-4-5`, effort: `max`, thinking: false }, luna] }],
    };
    const host = await mountPage();

    const lines = [...card(host, `High`).querySelectorAll(`ol li`)].map((row) => row.textContent?.replace(/\s+/g, ` `).trim() ?? ``);
    // Claude refuses `max` with thinking off, so the row shows what will actually run, not the stored pick.
    expect(lines[0]).toContain(`X-High`);
    expect(lines[1]).not.toMatch(/High|Low|thinking/);
});

test("a knob moved in the picker lands on that entry alone", async () => {
    settings.value = { ...settings.value, modelSetups: [{ id: `high`, pins: [luna, haiku] }] };
    const host = await mountPage();

    button(card(host, `High`), `Change CLAUDE · Haiku 4.5`).click();
    await flush();
    expect([opened?.pin, opened?.knobs, opened?.taken]).toEqual([haiku, true, [`codex:gpt-5.6`, `claude:claude-haiku-4-5`]]);

    const tuned = { ...haiku, effort: `max`, thinking: true };
    answer?.configure(tuned);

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

// An installed decision model is asked first by the jobs that take one and by no other, wherever they are placed. No setup
// lists it, so the job's own chip is where that is said.
test("a job that takes decisions names the installed decision model it asks first", async () => {
    const D1 = `endpoint/d1`;
    settings.value = { ...settings.value, roleSetups: SUGGESTED_PLACES };
    connected.value = [...connected.value, D1];
    endpointProviders.value = [{ id: D1, label: `d1`, kind: `localmodel`, produces: [`decisions`] }];
    providerCatalogOriginal.otherModels.value = { [D1]: [{ label: `d1 2B`, value: `d1-2B`, produces: [`decisions`] }] };
    const host = await mountPage();

    expect(chip(host, labelOf(`subagent-sizing`)).textContent).toContain(`D1 2B first`);
    expect(chip(host, labelOf(COMMIT)).textContent).not.toContain(`first`);

    // Only a setup that feeds such a job is offered one to pin.
    button(card(host, setupHolding(`subagent-sizing`)), `Add a model to ${setupHolding(`subagent-sizing`)}`).click();
    await flush();
    expect(opened?.decisions).toBe(true);
});

test("a job placed while the page is open changes what its setup may be given", async () => {
    settings.value = { ...settings.value, roleSetups: { [COMMIT]: `low` } };
    const host = await mountPage();
    button(card(host, `Low`), `Add a model to Low`).click();
    await flush();
    expect([opened?.helperJobs, opened?.decisions]).toEqual([true, false]);

    // Loop verdicts takes a decision model; a session is a whole turn, which a helper-only model cannot run.
    settings.value = { ...settings.value, roleSetups: { [COMMIT]: `low`, "loop-verdict": `low`, "loop-iteration": `low` } };
    await flush();
    expect([opened?.helperJobs, opened?.decisions]).toEqual([false, true]);
});

test("a second press on the trigger that opened the picker closes it", async () => {
    const host = await mountPage();
    const add = button(card(host, `Low`), `Add a model to Low`);

    add.click();
    await flush();
    expect(opened?.open).toBe(true);
    add.click();
    await flush();
    expect(opened?.open).toBe(false);
});

/* MAKING, NAMING AND DELETING SETUPS */

test("New setup makes an empty one, named in order, with its name ready to type", async () => {
    const host = await mountPage();

    pressed(host, `New rung`).click();
    await flush();

    expect(patch).toHaveBeenCalledWith({ modelSetups: [{ id: `setup-1`, name: `Rung 1`, pins: [] }] });
    expect(document.activeElement?.getAttribute(`aria-label`)).toBe(`Rung name`);
    expect(cards(host).at(-1)?.textContent).toContain(`Add models, then drag jobs here.`);
});

test("renaming writes the name; a preset keeps saying what it was", async () => {
    const host = await mountPage();

    const high = card(host, `High`);
    // The name is its own rename (<InlineRename>), the same press as the sandbox's name.
    high.querySelector<HTMLButtonElement>(`h3 button`)!.click();
    await flush();
    const field = high.querySelector<HTMLInputElement>(`input`)!;
    field.value = `Heavy`;
    field.dispatchEvent(new Event(`input`));
    field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter` }));
    await flush();

    expect(patch).toHaveBeenCalledWith({ modelSetups: [{ id: `high`, name: `Heavy` }] });
    expect(card(host, `Heavy`).textContent).toContain(`was High`);
});

test("deleting a setup of the owner's lists its jobs as not assigned again", async () => {
    settings.value = { ...settings.value, modelSetups: [{ id: `setup-1`, name: `Reviews`, pins: [luna] }], roleSetups: { ...SUGGESTED_PLACES, [COMMIT]: `setup-1` } };
    const host = await mountPage();

    button(card(host, `Reviews`), `Delete rung`).click();
    await flush();

    const { [COMMIT]: _gone, ...rest } = SUGGESTED_PLACES;
    expect(patch).toHaveBeenCalledWith({ modelSetups: [], roleSetups: rest });
    expect(jobsOf(tray(host))).toEqual([labelOf(COMMIT)]);
});

test("the page's way to the models every setup picks among is its own header link", async () => {
    const host = await mountPage();
    const link = [...host.querySelectorAll<HTMLAnchorElement>(`a[href]`)].find((anchor) => anchor.textContent?.trim() === `Models`);
    expect(link?.getAttribute(`href`)).toMatch(/\/settings\/models$/);
});

test("placing the jobs says on its hover where each one goes", async () => {
    const host = await mountPage();
    const tip = tipOn(pressed(host, `Place on suggested rungs`));
    const PRESET = { low: `Low`, medium: `Medium`, high: `High` } satisfies Record<PresetSetup, string>;
    expect(tip.rows).toEqual(MODEL_ROLES.map((role) => ({ label: role.label, value: PRESET[role.setup] })));
});

test("going back to suggested models says on its hover every change it makes to the list", async () => {
    // Claude offers Haiku, so Low suggests it alone; Codex offers nothing to suggest.
    providerModels.value = { claude: [{ value: `claude-haiku-4-5`, label: `Claude Haiku 4.5` }] };
    settings.value = { ...settings.value, modelSetups: [{ id: `low`, pins: [luna] }] };
    const host = await mountPage();

    const tip = tipOn(button(card(host, `Low`), `Use suggested models`));
    expect(tip.title).toBe(`Use suggested models`);
    expect(tip.rows?.map((row) => row.label)).toEqual([`Runs first`, `Drops`, `Adds`]);
    expect(tip.rows?.[0]?.value).toMatch(/→ Haiku 4\.5$/);
    expect(tip.rows?.[2]?.value).toContain(`Haiku 4.5`);
    expect(tip.note).toBe(`Then follows your accounts`);
});

test("a preset cannot be deleted, and an edited one can go back to suggested models", async () => {
    settings.value = { ...settings.value, modelSetups: [{ id: `low`, pins: [luna] }] };
    const host = await mountPage();

    expect(button(card(host, `Low`), `Delete rung`)).toBeUndefined();
    button(card(host, `Low`), `Use suggested models`).click();

    expect(patch).toHaveBeenCalledWith({ modelSetups: [] });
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

test("dragging between setups moves the job, and a drop where it already is writes nothing", async () => {
    settings.value = { ...settings.value, roleSetups: SUGGESTED_PLACES };
    const host = await mountPage();

    await dragTo(host, labelOf(COMMIT), zoneOf(host, `Low`));
    expect(patch).not.toHaveBeenCalled();

    await dragTo(host, labelOf(COMMIT), zoneOf(host, `Medium`));
    expect(patch).toHaveBeenCalledWith({ roleSetups: { ...SUGGESTED_PLACES, [COMMIT]: `medium` } });
});

test("while a job is in flight, the list and a new setup are places to drop it", async () => {
    providerModels.value = { claude: [{ value: `claude-opus-5`, label: `Claude Opus 5` }] };
    settings.value = { ...settings.value, roleSetups: SUGGESTED_PLACES };
    const host = await mountPage();
    expect(host.querySelector(`[data-setup-drop="unassigned"]`)).toBeNull();

    await dragTo(host, labelOf(JUDGE), () => tray(host));
    const { [JUDGE]: _off, ...withoutJudge } = SUGGESTED_PLACES;
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: withoutJudge });
    expect(jobsOf(tray(host))).toEqual([labelOf(JUDGE)]);

    await dragTo(host, labelOf(RUN), () => host.querySelector(`[data-setup-drop="new"]`)!);
    // A copy of what it ran, so the move changes nothing until the new setup is edited.
    expect(patch).toHaveBeenLastCalledWith({
        modelSetups: [{ id: `setup-1`, name: `Rung 1`, pins: [{ provider: `claude`, model: `claude-opus-5`, latest: true }] }],
        roleSetups: { ...withoutJudge, [RUN]: `setup-1` },
    });
});

test("a touch on a chip never starts a drag: it opens the panel, which places the job the same way", async () => {
    const host = await mountPage();
    chip(host, labelOf(COMMIT)).dispatchEvent(new PointerEvent(`pointerdown`, { bubbles: true, button: 0, pointerType: `touch` }));
    window.dispatchEvent(new PointerEvent(`pointermove`, { clientX: 80, clientY: 80 }));
    await flush();
    expect(host.querySelector(`[data-setup-drop="new"]`)).toBeNull();

    await openJob(host, labelOf(COMMIT));
    expect(document.querySelector(`.job-panel`)?.textContent).toContain(MODEL_ROLES.find((role) => role.id === COMMIT)!.blurb);
    expect(choices()).toEqual([`Low (suggested)`, `Medium`, `High`, `Not assigned`, `New rung`]);
    expect(ticked()).toBe(`Not assigned`);

    await choose(`Medium`);
    expect(patch).toHaveBeenCalledWith({ roleSetups: { [COMMIT]: `medium` } });
    expect(document.querySelector(`.job-panel`)).toBeNull();
});

test("not assigned is said in the words the job's kind needs", async () => {
    const host = await mountPage();

    await openJob(host, labelOf(COMMIT));
    expect(document.querySelector(`.job-panel`)?.textContent).toContain(`Doesn't run`);
    await openJob(host, labelOf(COMMIT));
    await openJob(host, labelOf(RUN));
    expect(document.querySelector(`.job-panel`)?.textContent).toContain(`Opens on your chat's model`);
});

/* ROLES, PLACED BESIDE THE JOBS (2026-12-23) */

const MAYA: WornRole = { id: `role-maya`, role: `maya`, label: `Maya`, brief: `Answers customers.` };
const OPS: WornRole = { id: `role-ops`, role: `ops`, label: `Ops` };
const following = (host: HTMLElement): HTMLElement | null => host.querySelector<HTMLElement>(`ul[aria-label="Roles on the chat's model"]`);

test("a role is a chip on the setup it is on, and one on none is listed apart from the jobs waiting to be placed", async () => {
    worn.value = [MAYA, OPS];
    settings.value = { ...settings.value, roleSetups: { ...SUGGESTED_PLACES, "role-maya": `high` } };
    const host = await mountPage();

    expect(layoutOf(host)[`High`]).toEqual([...suggestedOn(`high`), `Maya`]);
    expect(jobsOf(following(host)!)).toEqual([`Ops`]);
    // Nothing waits to be placed: a role on none is not a job that is off.
    expect(host.querySelector(`[data-setup-drop="unassigned"]`)).toBeNull();
    expect(host.textContent).not.toContain(`Place on suggested rungs`);
});

test("a role's panel leads with the chat's model, suggests no setup, and places the role alone", async () => {
    worn.value = [MAYA];
    settings.value = { ...settings.value, roleSetups: SUGGESTED_PLACES };
    const host = await mountPage();

    await openJob(host, `Maya`);
    expect(document.querySelector(`.job-panel`)?.textContent).toContain(`Answers customers.`);
    expect(choices()).toEqual([`The chat's model`, `Low`, `Medium`, `High`, `New rung`]);
    expect(ticked()).toBe(`The chat's model`);

    await choose(`Medium`);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: { ...SUGGESTED_PLACES, "role-maya": `medium` } });
    expect(following(host)).toBeNull();

    await openJob(host, `Maya`);
    await choose(`The chat's model`);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: SUGGESTED_PLACES });
});

test("placing a role in a sandbox that never placed any job keeps every job where it ran", async () => {
    worn.value = [MAYA, OPS];
    settings.value = SandboxSettingsSchema.parse({});
    const host = await mountPage();
    expect(jobsOf(following(host)!)).toEqual([`Maya`, `Ops`]);

    await openJob(host, `Maya`);
    await choose(`High`);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: { ...SUGGESTED_PLACES, "role-maya": `high` } });
});

test("a role in flight is let go on the chat's model, and a job in flight among the jobs", async () => {
    worn.value = [MAYA, OPS];
    settings.value = { ...settings.value, roleSetups: { [COMMIT]: `low`, "role-maya": `high` } };
    const host = await mountPage();
    const zones: string[][] = [];
    const zonesSeen = (): Element => {
        zones.push([...host.querySelectorAll(`[data-setup-drop="unassigned"] ul`)].map((list) => list.getAttribute(`aria-label`) ?? ``));
        return host.querySelector(`[data-setup-drop="unassigned"]`)!;
    };

    await dragTo(host, `Maya`, zonesSeen);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: { [COMMIT]: `low` } });
    expect(zones.at(-1)).toEqual([`Roles on the chat's model`]);

    await dragTo(host, labelOf(COMMIT), zonesSeen);
    expect(patch).toHaveBeenLastCalledWith({ roleSetups: {} });
    expect(zones.at(-1)).toEqual([`Not assigned`]);
});

test("a link naming a role's job opens it, on the setup it is on", async () => {
    Element.prototype.scrollTo = () => undefined;
    worn.value = [MAYA];
    settings.value = { ...settings.value, roleSetups: { "role-maya": `high` } };
    await router.push(insidePath(BOX, page.sandboxSettings(`agent`, { query: { job: `role-maya` } })));
    mount();
    await flush();
    await flush();
    expect(ticked()).toBe(`High`);
});

/* WHAT ONE JOB CARRIES BESIDE ITS SETUP */

test("with the judge off its chip says it is not in use, and its panel says where the switch is", async () => {
    commands.value = `allow`;
    const host = await mountPage();

    expect(chip(host, labelOf(JUDGE)).textContent).toContain(`not in use`);
    await openJob(host, labelOf(JUDGE));
    const link = [...document.querySelectorAll<HTMLAnchorElement>(`.job-panel a[href]`)].find((anchor) => anchor.textContent?.includes(`Turn the judge on`));
    expect(link?.getAttribute(`href`)).toBe(insidePath(BOX, page.sandboxSettings(`guardrails`)));
});

// The guardrails decide it: settings.json has no switch for it any more.
test("with the judge asking its chip is like any other", async () => {
    commands.value = `ask`;
    const host = await mountPage();

    expect(chip(host, labelOf(JUDGE)).textContent).not.toContain(`not in use`);
});

test("the router's guidance is opened from its panel and handed over as it was saved", async () => {
    settings.value = { ...settings.value, autoModelGuidance: `Cheap work goes to Haiku.` };
    const host = await mountPage();
    expect(chip(host, labelOf(ROUTER)).textContent).toContain(`guided`);
    expect(chip(host, labelOf(COMMIT)).textContent).not.toContain(`guided`);

    await openJob(host, labelOf(ROUTER));
    pressed(document.querySelector<HTMLElement>(`.job-panel`)!, `Guidance`).click();
    await flush();

    expect(doc?.stored).toBe(`Cheap work goes to Haiku.`);
    // Not transcribed: the cap the page draws is the cap the schema would refuse past.
    const cap = doc?.maxChars ?? 0;
    expect(SandboxSettingsSchema.safeParse({ autoModelGuidance: `x`.repeat(cap) }).success).toBe(true);
    expect(SandboxSettingsSchema.safeParse({ autoModelGuidance: `x`.repeat(cap + 1) }).success).toBe(false);

    saveDoc?.(`  Leave the work account alone.\n`);
    expect(patch).toHaveBeenLastCalledWith({ autoModelGuidance: `Leave the work account alone.` });
});

// "Change in Models" on Safety names the judge's job: the page lands on its chip, with its panel open.
test("a link naming a job opens that job's panel and drops the name from the address", async () => {
    // The pane alone is scrolled to it (settingAnchor.ts `centreInPane`); the test DOM lays nothing out, so where to is not
    // this test's to measure.
    let scrolls = 0;
    Element.prototype.scrollTo = () => {
        scrolls += 1;
    };
    await router.push(insidePath(BOX, page.sandboxSettings(`agent`, { query: { job: JUDGE } })));
    mount();
    await flush();
    await flush();

    expect(scrolls).toBe(1);
    expect(document.querySelector(`.job-panel`)?.textContent).toContain(labelOf(JUDGE));
    expect(router.currentRoute.value.query).toEqual({});
});
