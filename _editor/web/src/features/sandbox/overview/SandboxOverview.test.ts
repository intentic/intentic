// Pins that the logo tile is live at rest (not behind rename mode) and rename stays compact and independent.
// jsdom: mounts the component tree and reads rendered DOM.
import "@intentic/testing/dom";
import type { HostedPlanState, SandboxSummary } from "@intentic/api-contract";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { queryClient } from "../../../lib/queryPersistence";
import { rpcKey } from "../../../lib/queryKeys";
import type { DeviceSandboxRow } from "@intentic/ui";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { createMemoryHistory, createRouter } from "vue-router";
import { type App, computed, createApp, defineComponent, h, nextTick, type PropType, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { hostedLane, hostedMachine, hostedPlanState, spentHours } from "../../../testing/hostedPlan";
import { BACKUP_MACHINES } from "./backup/backupMachines";
import { GUARDRAILS_MODEL } from "../../../models/sandbox/guardrails/useGuardrails";
import { guardrailsFake } from "../../../testing/guardrailsFake";
import { UPDATE_ACTION_ANCHOR } from "../../../models/sandbox/updateAnchor";

const guardrails = guardrailsFake({ posture: `secure` });

// Stubs the sandbox's other surfaces (version, workspace tree, availability) so only the identity block mounts.
const active = ref<SandboxSummary | undefined>(undefined);
const update = jest
    .fn<(sandboxId: string, input: { name?: string; image?: string | null; color?: string | null }) => Promise<void>>()
    .mockResolvedValue(undefined);
// Undefined by default, which leaves the facts block (image, version, URL) undrawn; a test about one of its lines sets it.
const daemonUrl = ref<string | undefined>(undefined);
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ active, update, daemonUrl, reachable: ref(true) }),
}));
// This container as its machine lists it. Undefined is a sandbox whose machine is not a connected device, which draws
// no Resources line at all; stubbed so the subject is who is offered the form, not how the row was found.
const selfRow = ref<DeviceSandboxRow | undefined>(undefined);
const pending = ref<`apply` | `save` | undefined>(undefined);
jest.doMock(`../../../models/sandbox/devices/useSelfResources`, () => ({
    useSelfResources: () => ({
        row: selfRow,
        slug: computed(() => selfRow.value?.slug),
        current: computed(() => selfRow.value?.resources),
        engine: computed(() => undefined),
        reshapable: computed(() => selfRow.value?.resources !== undefined),
        canSave: computed(() => false),
        applying: ref(false),
        pending,
        failure: ref(undefined),
        apply: () => Promise.resolve(),
        save: () => Promise.resolve(),
    }),
}));
const versionInfo = ref<{ image: string } | undefined>(undefined);
const installedVersion = ref<string | undefined>(undefined);
const latestVersion = ref<string | undefined>(undefined);
const updateAvailable = ref(false);
jest.doMock(`../../../models/sandbox/useSandboxVersion`, () => ({
    useSandboxVersion: () => ({ info: versionInfo, installed: installedVersion, latest: latestVersion, updateAvailable }),
}));
jest.doMock(`../../../models/workspace/tree/useWorkspaceTree`, () => ({ useWorkspaceTree: () => ({ hasSnapshot: ref(true) }) }));
const availability = ref<`live` | `warming` | `busy`>(`live`);
jest.doMock(`./useSandboxAvailability`, () => ({ useSandboxAvailability: () => availability }));
// Where the sandbox runs is read off the fleet and the transport; stubbed for the same reason as the rest, so this
// suite mounts the identity block alone rather than the devices query behind it.
const placement = ref<{ kind: string; icon: string; label: string; detail: string } | undefined>(undefined);
jest.doMock(`./useSandboxPlacement`, () => ({ useSandboxPlacement: () => placement }));
// The hosted plan's state is a plain ref here, not a query; the sentence read off it is hostedHours.ts's own.
const hostedPlan = ref<HostedPlanState | undefined>(undefined);
const planOffered = ref(false);
jest.doMock(`../../../models/hosted-plan/useHostedPlan`, () => ({ useHostedPlan: () => ({ state: hostedPlan, offered: planOffered }) }));
// The sections under the card, marked so a test can read the order they stand in; each says what it says in its own suite.
const section = (name: string) => ({ default: defineComponent({ render: () => h(`div`, { "data-section": name }) }) });
jest.doMock(`./version/SandboxUpdateCard.vue`, () => section(`version`));
jest.doMock(`./manifest/SandboxManifestCard.vue`, () => section(`settings-files`));
jest.doMock(`./storage/SandboxStorageCard.vue`, () => section(`disk`));
// Reads the daemon's settings; pinned in SandboxSleepRow.test.ts.
jest.doMock(`./SandboxSleepRow.vue`, () => ({ default: defineComponent({ render: () => null }) }));
jest.doMock(`./SandboxGpuRow.vue`, () => ({ default: defineComponent({ render: () => null }) }));
const fileToSvgDataUrl = jest.fn<(file: File) => Promise<string>>().mockResolvedValue(`data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E`);
jest.doMock(`../../../lib/imageDataUrl`, () => ({ fileToSvgDataUrl }));
// jsdom decodes no pictures; the cropper's own behaviour is pinned in SandboxLogoCropDialog.test.ts, so here it is a
// stand-in whose one button saves what a crop would.
const loadPicture = jest.fn<(file: Blob) => Promise<{ url: string; image: object; width: number; height: number }>>().mockResolvedValue({ url: `blob:picked`, image: {}, width: 10, height: 10 });
jest.doMock(`./logo/logoCrop`, () => ({ loadPicture }));
jest.doMock(`./logo/SandboxLogoCropDialog.vue`, () => ({
    default: defineComponent({
        props: { write: { type: Function as PropType<(image: string) => Promise<void>>, required: true } },
        emits: [`close`],
        setup: (props, { emit }) => () =>
            h(
                `button`,
                {
                    "data-crop-save": ``,
                    onClick: async () => {
                        await props.write(`data:image/webp;base64,NEW`);
                        emit(`close`);
                    },
                },
                `Save crop`,
            ),
    }),
}));

// Most of this page is its Advanced side, which these tests are about; the level is read once, as its module loads.
const { storeJson } = await import("@intentic/ui/storage");
storeJson(`intentic:agent-tools-detail`, { "page:overview": `advanced` });
const { default: SandboxOverview } = await import("./SandboxOverview.vue");
const { storedDetail } = await import("../../../parts/sandbox/detailLevel");
const { setDaemonRoutes } = await import("../../../client/sandbox/useDaemonRoutes");
// Route drift reads as no evidence until the contract lands (daemon/contract.ts); the order case below needs evidence.
const contract = await (await import("../../../client/sandbox/daemon/contract")).loadContract();

const sandboxRow = (overrides: Partial<SandboxSummary> = {}): SandboxSummary =>
    ({
        id: `s1`,
        name: `radarsu-intentic`,
        image: null,
        daemonUrl: null,
        lastSeenAt: null,
        setupCodeClaimedAt: null,
        token: `tok`,
        tier: `owner`,
        providedAddress: false,
        ...overrides,
    }) as SandboxSummary;

let app: App | undefined;
// Icon and v-tooltip are installed app-wide; stand-ins isolate this test from the rest of the UI plugin.
const mount = (sandbox: SandboxSummary, at = `/`): HTMLElement => {
    active.value = sandbox;
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxOverview) });
    app.component(`Icon`, IconStub);
    const history = createMemoryHistory();
    history.replace(at);
    app.use(createRouter({
        history,
        routes: [{ path: `/:pathMatch(.*)*`, component: defineComponent({ render: () => null }) }],
    }));
    app.directive(`tooltip`, {});
    // The Resources form is a PrimeVue dialog and reads the plugin's config while rendering.
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient: new QueryClient() });
    // The settings read the Settings list waits on (<Await>), answered with the schema's defaults so the list draws.
    queryClient.setQueryData(rpcKey(`settings.get`), SandboxSettingsSchema.parse({}));
    // The second and third answers: the guardrails through their seam, the connections as their read answered.
    app.provide(GUARDRAILS_MODEL, guardrails.model());
    queryClient.setQueryData(rpcKey(`capabilities.list`), { capabilities: [], recommendations: [] });
    // No computer of the owner's backs this sandbox up, so the backup warning stays undrawn; pinned in deviceBackups.test.ts.
    app.provide(BACKUP_MACHINES, { rows: computed(() => []), ownSlug: computed(() => undefined), readAt: computed(() => 0) });
    app.mount(el);
    return el;
};

const logoTile = (el: HTMLElement): HTMLButtonElement => el.querySelector<HTMLButtonElement>(`button[aria-label$="logo"]`)!;
const fileField = (el: HTMLElement): HTMLInputElement => el.querySelector<HTMLInputElement>(`input[type="file"]`)!;
// The title itself is the rename control (<InlineRename>, pinned in design-system/inlineRename.test.ts); the
// heading it sits in is this card's own decision.
const titleButton = (el: HTMLElement): HTMLButtonElement => el.querySelector<HTMLButtonElement>(`h2 button`)!;
const nameField = (el: HTMLElement): HTMLInputElement => el.querySelector<HTMLInputElement>(`input[aria-label="Sandbox name"]`)!;

// jsdom won't let a test assign `files` directly; this defines the property to simulate a picked file.
const pickFile = async (el: HTMLElement): Promise<void> => {
    const field = fileField(el);
    Object.defineProperty(field, `files`, { value: [new File([`x`], `logo.png`, { type: `image/png` })], configurable: true });
    field.dispatchEvent(new Event(`change`));
    const save = await waitFor(() => {
        const button = document.querySelector<HTMLButtonElement>(`[data-crop-save]`);
        expect(button).not.toBeNull();
        return button!;
    });
    save.click();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
};

beforeEach(() => {
    availability.value = `live`;
    versionInfo.value = undefined;
    installedVersion.value = undefined;
    latestVersion.value = undefined;
    updateAvailable.value = false;
    update.mockClear();
    loadPicture.mockClear();
    fileToSvgDataUrl.mockClear();
});

afterEach(() => {
    app?.unmount();
    daemonUrl.value = undefined;
    selfRow.value = undefined;
    hostedPlan.value = undefined;
    planOffered.value = false;
    pending.value = undefined;
    app = undefined;
    document.body.innerHTML = ``;
    setDaemonRoutes(undefined);
});

// THE PAGE READS BY TOPIC (2026-12-09): the disk follows the card's Resources row, the version comes after it, and a
// section stands just under the card only while it reports a problem. It went resources, builds and warnings, then
// resources again.
it(`puts the disk under the card and the version after it, until the version reports a problem`, async () => {
    const el = mount(sandboxRow());
    const order = (): (string | null)[] => [...el.querySelectorAll(`[data-section]`)].map((node) => node.getAttribute(`data-section`));
    expect(order()).toEqual([`settings-files`, `disk`, `version`]);
    setDaemonRoutes(contract.SANDBOX_ROUTE_NAMES.filter((name) => !name.startsWith(`vpn.`)));
    await nextTick();
    expect(order()).toEqual([`version`, `settings-files`, `disk`]);
});

it(`does not badge the happy path as online`, () => {
    expect(mount(sandboxRow()).textContent).not.toContain(`Online`);
});

it(`badges a sandbox that is still warming`, async () => {
    availability.value = `warming`;
    const root = mount(sandboxRow());
    await nextTick();
    expect(root.textContent).toMatch(/starting/i);
});

it(`offers the logo to an owner at rest, with no edit mode to enter first`, () => {
    const tile = logoTile(mount(sandboxRow()));
    expect(tile.disabled).toBe(false);
    expect(tile.getAttribute(`aria-label`)).toBe(`Add a logo`);
});

// The complaint this card was rebuilt for: entering the rename used to add a hint line under the title, so the
// card grew by a line the moment you pressed the pencil. Nothing under the title may appear because of a mode.
it(`grows by nothing when the rename opens`, async () => {
    const el = mount(sandboxRow());
    const lines = el.querySelectorAll(`p`).length;

    titleButton(el).click();
    await nextTick();

    expect(el.querySelectorAll(`p`).length).toBe(lines);
    expect(el.textContent).not.toContain(`Enter saves`);
});

it(`renames from the title's own field, without sending the logo`, async () => {
    const el = mount(sandboxRow());
    expect(titleButton(el).textContent).toBe(`radarsu-intentic, Rename sandbox`);
    titleButton(el).click();
    await nextTick();

    const field = nameField(el);
    expect(field.value).toBe(`radarsu-intentic`);
    field.value = `workbench`;
    field.dispatchEvent(new Event(`input`));
    field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));

    await waitFor(() => expect(update).toHaveBeenCalledWith(`s1`, { name: `workbench` }));
    expect(update.mock.calls[0]?.[1]).not.toHaveProperty(`image`);
});

// Same rule as the logo tile beside it: a member is kept out of the control, not handed a dead one.
it(`gives a member the name as text, with nothing to press`, () => {
    const el = mount(sandboxRow({ tier: `collaborator` }));
    expect(titleButton(el)).toBeNull();
    // The clipping span, not the heading: the heading also holds the invisible twin that measures the box.
    expect(el.querySelector(`h2 span.truncate`)?.textContent).toBe(`radarsu-intentic`);
});

it(`offers upload and styling before a logo exists, with removal only after one is set`, async () => {
    const el = mount(sandboxRow());
    const opened = jest.spyOn(fileField(el), `click`);
    const tile = logoTile(el);
    tile.getBoundingClientRect = () => new DOMRect(40, 120, 48, 48);
    tile.click();
    await waitFor(() => expect(document.body.textContent).toContain(`Stylize logo…`));
    expect(opened).not.toHaveBeenCalled();
    const upload = [...document.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Upload image…`))!;
    upload.click();
    expect(opened).toHaveBeenCalledTimes(1);
    expect([...document.querySelectorAll(`button`)].some((button) => button.textContent?.includes(`Remove logo`))).toBe(false);
});

it(`says the tile does two things once a logo is set, and one thing before that`, () => {
    expect(logoTile(mount(sandboxRow())).getAttribute(`aria-label`)).toBe(`Add a logo`);
    app?.unmount();
    document.body.innerHTML = ``;
    expect(logoTile(mount(sandboxRow({ image: `data:image/webp;base64,OLD` }))).getAttribute(`aria-label`)).toBe(`Change or remove the logo`);
});

// No control at all, rather than a disabled one with no reason: a member sees the logo, and nothing offers to change it.
it(`keeps a member out of the tile entirely`, () => {
    const el = mount(sandboxRow({ tier: `collaborator` }));
    expect(el.querySelector(`button[aria-haspopup="dialog"]`)).toBeNull();
    expect(logoTile(el)).toBeNull();
});

// Full access changes the name and the logo as the owner does: the platform's update admits it.
it(`hands Full access the name and the logo, as the owner has them`, () => {
    const el = mount(sandboxRow({ tier: `maintainer` }));
    expect(titleButton(el)).not.toBeNull();
    expect(logoTile(el)).not.toBeNull();
});

it(`opens a picked picture in the cropper and saves what it frames`, async () => {
    const el = mount(sandboxRow());
    await pickFile(el);
    expect(loadPicture).toHaveBeenCalledWith(expect.any(File));
    expect(update).toHaveBeenCalledWith(`s1`, { image: `data:image/webp;base64,NEW` });
    await waitFor(() => expect(document.querySelector(`[data-crop-save]`)).toBeNull());
});

it(`keeps an SVG as a vector data URL instead of rasterising it`, async () => {
    const el = mount(sandboxRow());
    const field = fileField(el);
    Object.defineProperty(field, `files`, { value: [new File([`<svg></svg>`], `logo.svg`, { type: `image/svg+xml` })], configurable: true });
    field.dispatchEvent(new Event(`change`));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(fileToSvgDataUrl).toHaveBeenCalledWith(expect.any(File));
    expect(loadPicture).not.toHaveBeenCalled();
});

it(`sends the logo without the name`, async () => {
    const el = mount(sandboxRow());
    await pickFile(el);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]?.[1]).not.toHaveProperty(`name`);
});

// Explicit `null` clears the logo; an omitted `image` field means leave it alone, all the way to the row.
it(`takes a logo back off with an explicit null`, async () => {
    const el = mount(sandboxRow({ image: `data:image/webp;base64,OLD` }));
    const removeRow = (): HTMLButtonElement | undefined =>
        [...document.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.includes(`Remove logo`));
    // Menu renders only once opened, so this checks it isn't in the DOM yet, not merely hidden.
    expect(removeRow()).toBeUndefined();
    // AnchoredOverlay closes itself if its anchor measures 0x0, which is everything in jsdom by default; this stub
    // gives it real dimensions.
    const tile = logoTile(el);
    tile.getBoundingClientRect = () => new DOMRect(40, 120, 48, 48);
    tile.click();
    const remove = await waitFor(() => {
        const button = removeRow();
        expect(button).toEqual(expect.any(Object));
        return button!;
    });
    remove.click();
    await waitFor(() => expect(update).toHaveBeenCalledWith(`s1`, { image: null }));
});

it(`reports an unreadable file without writing anything`, async () => {
    loadPicture.mockRejectedValueOnce(new Error(`nope`));
    const el = mount(sandboxRow());
    const field = fileField(el);
    Object.defineProperty(field, `files`, { value: [new File([`x`], `logo.png`, { type: `image/png` })], configurable: true });
    field.dispatchEvent(new Event(`change`));
    await waitFor(() => expect(el.textContent).toContain(`Couldn't read that file as an image.`));
    expect(update).not.toHaveBeenCalled();
});

/* THIS SANDBOX'S HOURS, not the account's: the card reads the machine it stands on out of the plan state, so a sandbox
 * whose machine spends the free hours says so, and one the reader holds no machine for says nothing. */
it(`states this sandbox's own hours on the hosted card, with Billing where a plan is sold`, async () => {
    hostedPlan.value = hostedPlanState(hostedLane([hostedMachine(`s1`, spentHours(1_680))], spentHours(1_680)));
    planOffered.value = true;
    const root = mount(sandboxRow({ tier: `owner`, hosted: { region: `arn`, warm: true } }));
    await nextTick();
    expect(root.querySelector(`[data-plan-card]`)?.textContent).toContain(`Free hours12h of 40h left this month`);
    expect(root.textContent).toContain(`Billing`);

    planOffered.value = false;
    await nextTick();
    expect(root.querySelector(`[data-plan-card]`)?.textContent).toContain(`Free hours12h of 40h left this month`);
    expect(root.textContent).not.toContain(`Billing`);
});

// Structural assertions; where the facts sit and when the image folds is a measured choice, pinned in
// nameplate/nameplateFit.test.ts and looked at in the demo, since jsdom lays nothing out.
it(`keeps long image, installed and available versions whole, the image a press that copies it`, () => {
    const image = `ghcr.io/intentic/sandbox:stable-2026.10.10-4f5dd184296f1351fa2f795d36b4d3c7081a4f9c`;
    const installed = `2026.10.03-stable-4f5dd184296f1351fa2f795d36b4d3c7081a4f9c`;
    const latest = `2026.10.10-stable-729f184f364d3c7081a4f9c2f795d36b4d3c7081a4f9c`;
    versionInfo.value = { image };
    installedVersion.value = installed;
    latestVersion.value = latest;
    updateAvailable.value = true;
    const el = mount(sandboxRow());
    const facts = el.querySelector(`[data-overview="image"]`)!;
    expect(facts.textContent).toContain(image);
    expect(facts.textContent).toContain(installed);
    expect(facts.textContent).toContain(latest);
    expect(facts.querySelector(`.truncate`)).toBeNull();
    // Unmeasured (no ResizeObserver here), the image is spelled out beside the name.
    const chip = facts.querySelector(`button`)!;
    expect(chip.hasAttribute(`data-folded`)).toBe(false);
    expect(chip.querySelector(`.sr-only`)).toBeNull();
    // The version never shrinks for the image's sake; it wraps inside its chip only where it alone outgrows the column.
    const version = chip.nextElementSibling!;
    expect(version.classList.contains(`shrink-0`)).toBe(true);
    expect(version.firstElementChild?.classList.contains(`[overflow-wrap:anywhere]`)).toBe(true);
});

it(`bounds a long Sandbox URL's text independently of its external-link icon without changing the address`, () => {
    const url = `https://sandbox-82789f4106b4-long-descriptive-address.demo.invalid`;
    daemonUrl.value = url;
    const el = mount(sandboxRow());
    const link = el.querySelector<HTMLAnchorElement>(`dl[data-overview="details"] a`)!;
    expect(link.getAttribute(`href`)).toBe(url);
    expect(link.getAttribute(`target`)).toBe(`_blank`);
    expect(link.classList.contains(`min-w-0`)).toBe(true);
    expect(link.classList.contains(`truncate`)).toBe(false);
    const text = link.firstElementChild!;
    expect(text.textContent).toBe(url);
    expect(text.classList.contains(`min-w-0`)).toBe(true);
    expect(text.classList.contains(`[overflow-wrap:anywhere]`)).toBe(true);
    expect(link.lastElementChild?.classList.contains(`shrink-0`)).toBe(true);
});

/* THIS SANDBOX'S SHARE OF ITS MACHINE: changing it is a device op, maintainer and up at the daemon, so the form is a
 * maintainer's as much as the owner's. Writer, the tier just under that floor, gets the fact without a button the
 * daemon would refuse. */
const onConnectedMachine = (): void => {
    daemonUrl.value = `https://sandbox-abc.example.test`;
    selfRow.value = {
        slug: `sandbox-abc`,
        running: true,
        image: `ghcr.io/intentic/sandbox:2.3.1`,
        resources: { memoryBytes: 12 * 1024 ** 3, cpus: 4, privileged: false, gpu: false, hostRuntime: [], overlayRuntime: [] },
    };
};
const changeButton = (el: HTMLElement): HTMLButtonElement | undefined =>
    el.querySelector<HTMLButtonElement>(`[data-setting="overview-resources"] button`) ?? undefined;

it(`hands a maintainer the Resources form, not the owner alone`, async () => {
    onConnectedMachine();
    const el = mount(sandboxRow({ tier: `maintainer` }));
    expect(el.textContent).toContain(`12 GiB · 4 CPUs`);
    changeButton(el)?.click();
    await waitFor(() => expect(document.body.textContent).toContain(`Resources for radarsu-intentic`));
});

it(`says what a reshape in flight is doing in place of the button, rather than holding a link that looks pressable`, () => {
    onConnectedMachine();
    pending.value = `apply`;
    const el = mount(sandboxRow({ tier: `maintainer` }));
    expect(changeButton(el)).toBeUndefined();
    expect(el.querySelector(`[data-testid="overview-resize-pending"]`)?.textContent).toContain(`Restarting with the new share…`);
    pending.value = undefined;
});

it(`gives a member below maintainer the share without the button`, () => {
    onConnectedMachine();
    const el = mount(sandboxRow({ tier: `writer` }));
    expect(el.textContent).toContain(`12 GiB · 4 CPUs`);
    expect(changeButton(el)).toBeUndefined();
});

// THREE ANSWERS, THEN ADVANCED (2026-12-19): Simple is the card with how it runs, its guardrails and what it reaches, and
// the problems under it; the share, the address, the plan, the disk, the version and removing it are Advanced.
describe(`the Simple side`, () => {
    const setLevel = (level: `simple` | `advanced`): void => {
        createApp({ render: () => null }).runWithContext(() => {
            storedDetail(`page:overview`).level.value = level;
        });
    };
    afterEach(() => setLevel(`advanced`));

    it(`keeps the three answers and the problems, and leaves the rest to Advanced`, async () => {
        setLevel(`simple`);
        versionInfo.value = { image: `ghcr.io/intentic/sandbox:1` };
        daemonUrl.value = `https://box.example`;
        const el = mount(sandboxRow());
        await waitFor(() => expect(el.querySelector(`[data-overview-posture]`)?.textContent).toContain(`Secure`));
        expect(el.querySelector(`[data-setting="overview-mode"]`)).not.toBeNull();
        expect(el.querySelector(`[data-overview="details"]`)).toBeNull();
        expect(el.querySelector(`[data-setting="overview-remove"]`)).toBeNull();
        const sections = [...el.querySelectorAll(`[data-section]`)].map((node) => node.getAttribute(`data-section`));
        expect(sections).toEqual([`settings-files`]);
        expect(el.querySelector(`[data-detail-switch="page"]`)).not.toBeNull();
    });

    // Every "update ready" link names the update's own step, which only Advanced draws: it used to land on a page that
    // said nothing of the update.
    it(`opens Advanced for an address that names the update's step`, async () => {
        setLevel(`simple`);
        const el = mount(sandboxRow(), `/settings#${UPDATE_ACTION_ANCHOR}`);
        await waitFor(() => expect(el.querySelector(`[data-section="version"]`)).not.toBeNull());
    });
});
