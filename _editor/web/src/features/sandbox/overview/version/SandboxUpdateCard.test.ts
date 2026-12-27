// The card that offers the registry's update, and the one shape where that offer is wrong: a sandbox whose base was
// compiled from a checkout. Pulling there REPLACES what the checkout built instead of refreshing it, so the offer is
// the rebuild from that checkout, and the trade is spelled out rather than made by a click. Beside the offer, what the
// machine last did about this sandbox's version, a withdrawn release and a skipped one, each with the action that
// applies to it.
import "@intentic/testing/dom";
import type { Environment, EnvironmentItem } from "@intentic/sandbox-contract/schemas/environment";
import type { Info, PreparingUpdate, StagedUpdate } from "@intentic/sandbox-contract/schemas/system";
import type { UpdateOutcome } from "@intentic/sandbox-contract/schemas/updates";
import { useOsPreference } from "@intentic/ui";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, defineComponent, h, nextTick, ref, type PropType } from "vue";
import { IconStub } from "@intentic/ui/testing";

const LATEST = `1.54.0`;
const RUNNING: Info[`running`] = { build: { base: `` }, bootedAt: 1 };
const info = ref<Info>({ version: `1.53.0`, latest: LATEST, updateAvailable: true, running: RUNNING, channel: `stable` });
const localImage = ref<Environment[`localImage`]>(undefined);
const stagedPlan = ref<StagedUpdate[`plan`]>(undefined);
const preparing = ref<PreparingUpdate | undefined>(undefined);
const slug = ref<string | undefined>(`demo`);
const composeManaged = ref(false);
const skipVersion = jest.fn(async (_version: string | null): Promise<void> => undefined);
jest.doMock(`../../../../models/sandbox/useSandboxVersion`, () => ({
    useSandboxVersion: () => ({
        info,
        installed: computed(() => info.value.version),
        latest: computed(() => info.value.latest),
        updateAvailable: computed(() => info.value.updateAvailable === true),
        updateNotes: ref([]),
        moreUpdateNotes: ref(0),
        breakingNotes: ref([]),
        updateStaged: computed(() => stagedPlan.value !== undefined),
        stagedBehind: ref(undefined),
        stagedPlan,
        preparing,
        slug,
        composeManaged,
        skipServed: ref(true),
        skipVersion,
        localImage,
    }),
}));
// The session's ask to the machine, stood in for: which sandbox's ask the card follows is read back through `followed`,
// and whether it is still out is set through `starting`. The ask itself (when, which machine, which agent, how often) is
// its own suite's.
let slugByCard: () => string | undefined = () => undefined;
const followed = (): string | undefined => slugByCard();
jest.doMock(`./download/backgroundDownload`, () => ({
    useBackgroundDownload: (asked: () => string | undefined) => {
        slugByCard = asked;
        return { starting: ref(false) };
    },
}));
jest.doMock(`../../../../models/fleet/useAgents`, () => ({ useAgents: () => ({ fleet: ref([]) }) }));
type ActiveRow = { id: string; tier: string; hosted?: { region: string; warm: boolean; canRollBack?: boolean } };
const active = ref<ActiveRow>({ id: `sb1`, tier: `owner` });
// useEndpoint reads the active sandbox and its address as it loads (its stream carrier), so the mock carries both.
jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ active, activeSandboxId: ref(undefined), daemonUrl: ref(undefined) }) }));
// The platform's restart, held back by a test that leaves it running while the card closes and opens again.
let hostedAnswer: Promise<undefined> | undefined;
const hostedRestarts: string[] = [];
jest.doMock(`../../../../lib/useApi`, () => ({
    apiClient: {
        sandbox: {
            hostedRestart: ({ sandboxId }: { sandboxId: string }) => {
                hostedRestarts.push(sandboxId);
                return hostedAnswer ?? Promise.resolve(undefined);
            },
        },
    },
}));
// Marked, not mounted: which executor the card chose is the whole subject, and each reaches a device on its own. It
// draws what the card lays in its row (`beside`), and a press on its own fold stands in for the command it would open.
jest.doMock(`../../../capabilities/connect/hosts/HostRecreate.vue`, () => ({
    default: defineComponent({
        props: {
            action: { type: String, default: `` },
            label: { type: String, default: undefined },
            gilded: { type: Boolean, default: false },
            ready: { type: Boolean, default: false },
            open: { type: Boolean, default: false },
            hash: { type: String, default: undefined },
            brings: { type: String, default: undefined },
        },
        emits: [`update:open`],
        render(): ReturnType<typeof h> {
            const marks = { "data-label": this.label, "data-gilded": String(this.gilded), "data-ready": String(this.ready), "data-open": String(this.open), "data-hash": this.hash, "data-brings": this.brings };
            return h(`div`, { "data-recreate": this.action, ...marks }, [
                h(`button`, { type: `button`, onClick: () => this.$emit(`update:open`, !this.open) }, `${this.action} command`),
                this.$slots[`beside`]?.(),
            ]);
        },
    }),
}));
// The approved environment waiting for the same restart, and a change still waiting for a yes; neither is the ordinary state.
const recipe = ref<Environment[`approved`]>(undefined);
const adds = ref<EnvironmentItem[]>([]);
const waiting = ref<{ variant: `warning`; label: string } | undefined>(undefined);
const asking = ref(false);
// what waits is read off /environment, /info and the platform, and which swap brings both is the contract's own suite (one-swap.test.ts); this one is about what the offer draws from it.
jest.doMock(`./updateBrings`, () => ({
    useUpdateBrings: () => ({
        recipe,
        hash: ref(undefined),
        names: computed(() => (recipe.value === undefined ? undefined : adds.value.map((item) => item.name).join(`, `))),
        adds,
        asking,
        waiting,
        credentialsFile: ref(undefined),
    }),
}));
// the platform's build has its own suite (HostedRebuild.test.ts); here only that the offer draws it, and with what.
jest.doMock(`../../environment/rebuild/HostedRebuild.vue`, () => ({
    default: defineComponent({
        props: { hash: { type: String, default: `` }, update: { type: Boolean, default: false }, gilded: { type: Boolean, default: false } },
        render(): ReturnType<typeof h> {
            return h(`div`, { "data-executor": `hosted`, "data-hash": this.hash, "data-update": String(this.update), "data-gilded": String(this.gilded) });
        },
    }),
}));
// the Compose file has its own suite; here only that the offer draws it in place of the bare command.
jest.doMock(`../../environment/rebuild/ComposeRebuild.vue`, () => ({
    default: defineComponent({ props: { hash: { type: String, default: `` } }, render(): ReturnType<typeof h> { return h(`div`, { "data-executor": `compose`, "data-hash": this.hash }); } }),
}));
jest.doMock(`../../environment/rebuild/DevRebuild.vue`, () => ({
    default: defineComponent({
        props: { need: { type: Object as PropType<{ changes: string[] }>, default: undefined } },
        render(): ReturnType<typeof h> {
            return h(`div`, { "data-executor": `checkout`, "data-need": this.need?.changes.join(`,`) });
        },
    }),
}));
// The platform's question, marked by whom it would ask about; the dialog's own behaviour is its own suite's.
jest.doMock(`./HostedRollbackDialog.vue`, () => ({
    default: defineComponent({
        // SAFETY: the card hands this its own platform row or nothing, and the row's id is all the mark reads.
        props: { sandbox: { type: Object as () => ActiveRow | undefined, default: undefined } },
        render(): ReturnType<typeof h> | null {
            return this.sandbox === undefined ? null : h(`div`, { "data-hosted-rollback": this.sandbox.id });
        },
    }),
}));

// CheckoutFreshnessRow has its own suite; here only that SandboxUpdateCard swaps the Up to date badge for Restart/Rebuild needed and hands DevRebuild what needs one.
jest.doMock(`./CheckoutFreshnessRow.vue`, () => ({
    default: defineComponent({
        props: {
            // SAFETY: the card passes its own CheckoutFreshness object here, and the stub reads only `state`.
            checkout: { type: Object as () => NonNullable<Environment[`localImage`]>[`checkout`], required: true },
            driftOffersRestart: { type: Boolean, default: false },
        },
        render(): ReturnType<typeof h> {
            return h(`div`, { "data-checkout-freshness": this.checkout?.state, "data-drift-offers-restart": String(this.driftOffersRestart) }, `freshness row`);
        },
    }),
}));

// the drift report reads the machines list and the sandbox's environment off the network, and what it says is VersionDrift.test.ts's subject; this suite is about where the card draws it and what the card stops saying beside it.
jest.doMock(`./VersionDrift.vue`, () => ({
    default: defineComponent({
        props: { updateBeside: { type: Boolean, default: false } },
        render(): ReturnType<typeof h> {
            return h(`div`, { "data-version-drift": String(this.updateBeside) }, `drift rows`);
        },
    }),
}));

const { default: SandboxUpdateCard } = await import("./SandboxUpdateCard.vue");
const { setDaemonRoutes } = await import("../../../../client/sandbox/useDaemonRoutes");
const { PLANNED_DAEMON_FLOOR, setDaemonVersion } = await import("../../../../client/sandbox/daemon/useDaemonVersion");
// Route drift reads as no evidence until the contract lands (daemon/contract.ts), so the drift cases below load it first.
const contract = await (await import("../../../../client/sandbox/daemon/contract")).loadContract();
const { activeSandboxId } = await import("../../../../app/storage/activeSandbox");
const { forgetOperations, runOperation } = await import("../../../../workbench/operations/operations");
const { SWAP } = await import("../../../capabilities/connect/hosts/sandboxSwap");
const { startUpdateRun } = await import("../../../../models/sandbox/devices/work/deviceUpdateStages");

const HOUR = 60 * 60_000;
const outcome = (over: Partial<UpdateOutcome> & Pick<UpdateOutcome, `result`>): UpdateOutcome => ({
    verb: `update`,
    at: Date.now() - HOUR,
    from: `1.53.0`,
    to: LATEST,
    ...over,
});

let app: App | undefined;
// `plannedFloor` stands in for a planned raise of the daemon floor (NEXT_DAEMON_FLOOR), whichever one ships.
const mount = (plannedFloor?: string): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxUpdateCard) });
    app.provide(PLANNED_DAEMON_FLOOR, plannedFloor);
    app.component(`Icon`, IconStub);
    app.component(`RouterLink`, defineComponent({ props: { to: { type: String, default: `` } }, setup: (props, { slots }) => () => h(`a`, { href: props.to }, slots[`default`]?.()) }));
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.mount(el);
    return el;
};

const recreates = (el: HTMLElement): (string | null)[] => [...el.querySelectorAll(`[data-recreate]`)].map((node) => node.getAttribute(`data-recreate`));
const press = async (el: HTMLElement, label: string): Promise<void> => {
    const button = [...el.querySelectorAll(`button`)].find((node) => node.textContent?.trim() === label);
    if (button === undefined) {
        throw new Error(`no "${label}" button; there are: ${[...el.querySelectorAll(`button`)].map((node) => node.textContent?.trim()).join(` | `)}`);
    }
    button.click();
    await nextTick();
};

afterEach(() => {
    info.value = { version: `1.53.0`, latest: LATEST, updateAvailable: true, running: RUNNING, channel: `stable` };
    localImage.value = undefined;
    stagedPlan.value = undefined;
    preparing.value = undefined;
    slug.value = `demo`;
    composeManaged.value = false;
    recipe.value = undefined;
    adds.value = [];
    waiting.value = undefined;
    asking.value = false;
    skipVersion.mockClear();
    active.value = { id: `sb1`, tier: `owner` };
    useOsPreference().cmdOs.value = `unix`;
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    hostedAnswer = undefined;
    hostedRestarts.length = 0;
    forgetOperations();
    setDaemonRoutes(undefined);
    setDaemonVersion(undefined);
});

it(`offers the published update on a sandbox that follows the registry, whoever may press it there`, () => {
    expect(recreates(mount())).toEqual([`Update`]);
    app?.unmount();
    active.value = { id: `sb1`, tier: `maintainer` };
    expect(recreates(mount())).toEqual([`Update`]);
});

it(`draws a download the machine is running in place of the buttons, and turns to the restart by itself once it is in`, async () => {
    preparing.value = { channel: `stable`, startedAt: Date.now() - 60_000, at: Date.now(), phase: `download`, percent: 41.6 };
    const el = mount();
    expect(recreates(el)).toEqual([]);
    expect(el.querySelector(`[role="status"]`)?.textContent).toContain(`42%`);
    // In: the marker gone and the build staged, so the button is the half-minute restart.
    preparing.value = undefined;
    stagedPlan.value = { ok: true, steps: [] };
    await nextTick();
    expect(recreates(el)).toEqual([`Update`]);
    expect(el.querySelector(`[role="status"]`)).toBeNull();
});

// Under way, what was only true before the press is gone: ready to apply, and a change that could still join it.
it(`says an update is under way while it runs, with nothing left to approve into it`, async () => {
    stagedPlan.value = { ok: true, steps: [] };
    asking.value = true;
    const el = mount();
    expect(el.textContent).toContain(`Update ready to apply`);
    expect(el.textContent).toContain(`Review it`);
    const over = Promise.withResolvers<{ landed: true }>();
    void runOperation(SWAP(`demo`), { what: `Updating demo`, failed: `Failed`, progress: { run: startUpdateRun(`update`, Date.now()) }, task: () => over.promise });
    await nextTick();
    expect(el.textContent).toContain(`Update under way`);
    expect(el.textContent).not.toContain(`Update ready to apply`);
    expect(el.textContent).not.toContain(`Review it`);
    over.resolve({ landed: true });
});

it(`follows the ask for this sandbox's download only while the update is on offer through its own machine`, async () => {
    mount();
    expect(followed()).toBe(`demo`);
    // The platform restarts a hosted sandbox onto its image; there is no machine of the owner's to download on.
    active.value = { id: `sb1`, tier: `owner`, hosted: { region: `ams`, warm: true } };
    expect(followed()).toBeUndefined();
    active.value = { id: `sb1`, tier: `owner` };
    info.value = { ...info.value, updateAvailable: false };
    expect(followed()).toBeUndefined();
});

// The half minute the sandbox is down is also when the reader wanders: the card opened again then holds its button,
// so a second press can't ask the platform twice.
it(`holds the hosted restart across the card closing and opening again`, async () => {
    active.value = { id: `sb1`, tier: `owner`, hosted: { region: `ams`, warm: true } };
    let finish: () => void = () => {};
    hostedAnswer = new Promise<undefined>((resolve) => (finish = () => resolve(undefined)));
    let el = mount();
    await press(el, `Restart and update`);
    app?.unmount();
    document.body.innerHTML = ``;

    el = mount();
    await nextTick();
    const button = [...el.querySelectorAll(`button`)].find((node) => node.textContent?.trim() === `Restart and update`);
    expect(button?.getAttribute(`aria-busy`)).toBe(`true`);
    button?.click();
    expect(hostedRestarts).toEqual([`sb1`]);
    finish();
});

// The platform restarts a machine it runs for the sandbox's owner alone; a maintainer's press came back "sandbox not
// found". They read the offer and whose press it is, with no button to refuse them.
it(`tells a maintainer of a hosted sandbox that its owner restarts it onto the update, with no button`, () => {
    active.value = { id: `sb1`, tier: `maintainer`, hosted: { region: `ams`, warm: true } };
    const el = mount();
    expect([...el.querySelectorAll(`button`)].map((node) => node.textContent?.trim())).not.toContain(`Restart and update`);
    expect(el.textContent).toContain(`Only this sandbox's owner can restart it onto the new version: we run its machine on their account.`);
    expect(recreates(el)).toEqual([]);
});

it(`offers the checkout's rebuild instead of the pull on a sandbox built from one`, () => {
    localImage.value = { base: `intentic-sandbox:dev`, root: `/home/ada/intentic` };
    const el = mount();
    expect(el.querySelector(`[data-executor="checkout"]`)).not.toBeNull();
    expect(recreates(el)).toEqual([]);
    // The way out is still stated, as a command someone has to mean.
    expect(el.textContent).toContain(`ic sandbox update demo --force`);
});

it(`holds an update back when its own pre-flight refuses this sandbox's files, and says why`, async () => {
    stagedPlan.value = {
        ok: false,
        steps: [{ document: `settings.json`, change: `drops 2 retired settings` }],
        failures: [{ document: `automations.json`, detail: `entry 3 is not an object` }],
    };
    const el = mount();
    expect(el.textContent).toContain(`entry 3 is not an object`);
    // Nothing to press that would only be refused; skipping it is what is left to decide.
    expect(recreates(el)).toEqual([]);
    await press(el, `Skip this version`);
    expect(skipVersion).toHaveBeenCalledWith(LATEST);
});

// An `ic` swap would recreate the container behind Compose's back, and nothing on the page reaches that machine anyway.
it(`hands a sandbox Docker Compose runs Compose's own update, with no button, no download and no way back promised`, () => {
    composeManaged.value = true;
    info.value = { ...info.value, previousImage: `ghcr.io/intentic/sandbox@sha256:abc` };
    const el = mount();
    expect(recreates(el)).toEqual([]);
    expect(el.textContent).toContain(`docker compose pull && docker compose up -d`);
    expect(el.textContent).not.toContain(`Having trouble?`);
    expect(followed()).toBeUndefined();
});

it(`says a fresh update worked without pitching the way back, which waits behind "Having trouble?"`, async () => {
    const keepUntil = Date.now() + 20 * HOUR;
    info.value = {
        version: LATEST,
        latest: LATEST,
        updateAvailable: false,
        running: RUNNING,
        channel: `stable`,
        previousImage: `intentic-sandbox:rollback-demo`,
        lastUpdate: outcome({ result: `updated`, keepUntil }),
    };
    const el = mount();
    expect(el.textContent).toContain(`Updated from 1.53.0 to 1.54.0.`);
    // Nothing on the card names going back until the owner goes looking for it.
    expect(el.textContent).not.toMatch(/roll back|stays ready/i);
    expect(recreates(el)).toEqual([]);
    await press(el, `Having trouble?`);
    expect(recreates(el)).toEqual([`Roll back`]);
});

it(`offers a hosted sandbox the platform's way back once it kept an image, through its own question`, async () => {
    active.value = { id: `sb1`, tier: `owner`, hosted: { region: `ams`, warm: true, canRollBack: true } };
    info.value = { version: LATEST, latest: LATEST, updateAvailable: false, running: RUNNING, channel: `stable` };
    const el = mount();
    await press(el, `Having trouble?`);
    expect(el.querySelector(`[data-hosted-rollback]`)).toBeNull();
    await press(el, `Roll back`);
    expect(el.querySelector(`[data-hosted-rollback]`)?.getAttribute(`data-hosted-rollback`)).toBe(`sb1`);
    expect(recreates(el)).toEqual([]);
});

it(`keeps the platform's way back from a maintainer, whose rollback it would refuse`, () => {
    active.value = { id: `sb1`, tier: `maintainer`, hosted: { region: `ams`, warm: true, canRollBack: true } };
    info.value = { version: LATEST, latest: LATEST, updateAvailable: false, running: RUNNING, channel: `stable` };
    const el = mount();
    expect([...el.querySelectorAll(`button`)].map((node) => node.textContent?.trim())).not.toContain(`Having trouble?`);
    expect(el.querySelector(`[data-hosted-rollback]`)).toBeNull();
});

// The drift report and the version card once said "hasn't picked up your latest changes" and "up to date" at once.
it(`stops calling itself up to date while the sandbox disagrees with this page, and marks how widely`, () => {
    info.value = { version: `0.0.0`, latest: `0.0.0`, updateAvailable: false, running: RUNNING, channel: `stable`, previousImage: `intentic-sandbox:rollback-demo` };
    localImage.value = { base: `intentic-sandbox:dev`, root: `/home/ada/intentic` };
    const level = mount();
    expect(level.textContent).toContain(`Up to date`);
    expect(level.querySelector(`[data-version-drift]`)).toBeNull();
    app?.unmount();

    const prints = Object.entries(contract.sandboxRouteFingerprints()).map(([name, print]) => [name, name.startsWith(`vpn.`) ? `different` : print]);
    setDaemonRoutes([...contract.SANDBOX_ROUTE_NAMES], Object.fromEntries(prints));
    const el = mount();
    expect(el.textContent).not.toContain(`Up to date`);
    expect(el.querySelector(`[data-version-drift]`)).not.toBeNull();
    // Read by the compat tier, which fails a deploy on a wholesale disagreement.
    expect(el.querySelector(`[data-drift-scope]`)?.getAttribute(`data-drift-scope`)).toBe(`partial`);
});

// A raise of the daemon floor is announced on this card before it lands, over the update that avoids it. Below today's
// floor it is the too-old page's to say.
it.each([
    { runs: `1.440.0`, planned: `1.500.0`, said: true },
    { runs: `1.440.0`, planned: undefined, said: false },
    { runs: `1.500.0`, planned: `1.500.0`, said: false },
    { runs: `1.300.0`, planned: `1.500.0`, said: false },
    { runs: `0.0.0`, planned: `1.500.0`, said: false },
])(`says support is ending for $runs with a floor planned at $planned: $said`, ({ runs, planned, said }) => {
    setDaemonVersion(`${runs}:1760000000000`);
    expect(mount(planned).querySelector(`[data-support-ending]`) !== null).toBe(said);
});

it(`has the platform build an approved environment into a hosted sandbox's update, since a plain restart would leave it behind`, () => {
    recipe.value = { content: `FROM x\nRUN npm i -g grok-build\n`, hash: `new` };
    adds.value = [{ id: `grok`, name: `Grok build`, origin: `capability`, tools: [], state: `after-rebuild` }];
    stagedPlan.value = { ok: true, steps: [] };
    active.value = { id: `sb1`, tier: `owner`, hosted: { region: `ams`, warm: true } };
    const el = mount();
    expect(el.querySelector<HTMLElement>(`[data-executor="hosted"]`)?.dataset).toMatchObject({ hash: `new`, update: `true` });
    expect([...el.querySelectorAll(`button`)].map((button) => button.textContent?.trim())).not.toContain(`Restart and update`);
});

// The links into Environment, spelled for the sandbox on screen.
beforeEach(() => {
    activeSandboxId.value = `a1b2c3d4e5f6`;
});

it(`does not call a sandbox up to date while its approved environment still waits, in Environment's own words`, () => {
    info.value = { ...info.value, updateAvailable: false, lastUpdate: outcome({ result: `updated` }) };
    waiting.value = { variant: `warning`, label: `Ready to apply` };
    const el = mount();
    expect(el.textContent).not.toContain(`Up to date`);
    const way = el.querySelector(`[data-pending-environment]`);
    expect(way?.textContent).toContain(`Ready to apply`);
    expect(way?.getAttribute(`href`)).toContain(`#sandbox-rebuild`);
});

it(`shows Restart needed or Rebuild needed instead of Up to date when the checkout moved past the running sandbox`, () => {
    info.value = { version: `0.0.0`, latest: `0.0.0`, updateAvailable: false, running: RUNNING, channel: `stable` };
    localImage.value = {
        base: `intentic-sandbox:dev`,
        root: `/home/ada/intentic`,
        checkout: { state: `restart`, changes: [`dist`, `netd`], devMounts: true, head: `05ed31da` },
    };
    const restartEl = mount();
    expect(restartEl.textContent).toContain(`Restart needed`);
    expect(restartEl.textContent).not.toContain(`Up to date`);
    expect(restartEl.querySelector(`[data-checkout-freshness="restart"]`)).not.toBeNull();
    expect(restartEl.querySelector(`[data-executor="checkout"]`)?.getAttribute(`data-need`)).toBeNull();
    app?.unmount();

    localImage.value = {
        base: `intentic-sandbox:dev`,
        root: `/home/ada/intentic`,
        checkout: { state: `rebuild`, changes: [`dockerfile`, `dependencies`], missingDeps: [`mediaplex 1.0.0`], devMounts: true, head: `05ed31da` },
    };
    const rebuildEl = mount();
    expect(rebuildEl.textContent).toContain(`Rebuild needed`);
    expect(rebuildEl.textContent).not.toContain(`Up to date`);
    // The rebuild's own row says why (DevRebuild.vue), so nothing else on the card does.
    expect(rebuildEl.querySelector(`[data-checkout-freshness]`)).toBeNull();
    expect(rebuildEl.querySelector(`[data-executor="checkout"]`)?.getAttribute(`data-need`)).toBe(`dockerfile,dependencies`);
    app?.unmount();

    localImage.value = {
        base: `intentic-sandbox:dev`,
        root: `/home/ada/intentic`,
        checkout: { state: `current`, changes: [], devMounts: true, head: `05ed31da` },
    };
    const currentEl = mount();
    expect(currentEl.textContent).toContain(`Up to date`);
    expect(currentEl.querySelector(`[data-checkout-freshness]`)).toBeNull();
});
