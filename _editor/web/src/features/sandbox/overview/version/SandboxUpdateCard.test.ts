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
import { type App, computed, createApp, defineComponent, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";

const LATEST = `1.54.0`;
const RUNNING: Info[`running`] = { build: { base: `` }, bootedAt: 1 };
const info = ref<Info>({ version: `1.53.0`, latest: LATEST, updateAvailable: true, running: RUNNING, channel: `stable` });
const localImage = ref<Environment[`localImage`]>(undefined);
const stagedPlan = ref<StagedUpdate[`plan`]>(undefined);
const breakingNotes = ref<string[]>([]);
const updateNotes = ref<string[]>([]);
const moreUpdateNotes = ref(0);
const preparing = ref<PreparingUpdate | undefined>(undefined);
const skipServed = ref(true);
const slug = ref<string | undefined>(`demo`);
const composeManaged = ref(false);
const skipVersion = jest.fn(async (_version: string | null): Promise<void> => undefined);
jest.doMock(`../../../../models/sandbox/useSandboxVersion`, () => ({
    useSandboxVersion: () => ({
        info,
        installed: computed(() => info.value.version),
        latest: computed(() => info.value.latest),
        updateAvailable: computed(() => info.value.updateAvailable === true),
        updateNotes,
        moreUpdateNotes,
        breakingNotes,
        updateStaged: computed(() => stagedPlan.value !== undefined),
        stagedBehind: ref(undefined),
        stagedPlan,
        preparing,
        slug,
        composeManaged,
        skipServed,
        skipVersion,
        localImage,
    }),
}));
// The session's ask to the machine, stood in for: which sandbox's ask the card follows is read back through `followed`,
// and whether it is still out is set through `starting`. The ask itself (when, which machine, which agent, how often) is
// its own suite's.
const starting = ref(false);
let slugByCard: () => string | undefined = () => undefined;
const followed = (): string | undefined => slugByCard();
jest.doMock(`./download/backgroundDownload`, () => ({
    useBackgroundDownload: (asked: () => string | undefined) => {
        slugByCard = asked;
        return { starting };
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
const recipeHash = ref<string | undefined>(undefined);
const adds = ref<EnvironmentItem[]>([]);
const asking = ref(false);
const waiting = ref<{ variant: `warning`; label: string } | undefined>(undefined);
// allow(editor-module-mock): what waits is read off /environment, /info and the platform, and which swap brings both is the contract's own suite (one-swap.test.ts); this one is about what the offer draws from it.
jest.doMock(`./updateBrings`, () => ({
    useUpdateBrings: () => ({
        recipe,
        hash: recipeHash,
        names: computed(() => (recipe.value === undefined ? undefined : adds.value.map((item) => item.name).join(`, `))),
        adds,
        asking,
        waiting,
        credentialsFile: ref(undefined),
    }),
}));
// allow(editor-module-mock): the platform's build has its own suite (HostedRebuild.test.ts); here only that the offer draws it, and with what.
jest.doMock(`../../environment/rebuild/HostedRebuild.vue`, () => ({
    default: defineComponent({
        props: { hash: { type: String, default: `` }, update: { type: Boolean, default: false }, gilded: { type: Boolean, default: false } },
        render(): ReturnType<typeof h> {
            return h(`div`, { "data-executor": `hosted`, "data-hash": this.hash, "data-update": String(this.update), "data-gilded": String(this.gilded) });
        },
    }),
}));
// allow(editor-module-mock): the Compose file has its own suite; here only that the offer draws it in place of the bare command.
jest.doMock(`../../environment/rebuild/ComposeRebuild.vue`, () => ({
    default: defineComponent({ props: { hash: { type: String, default: `` } }, render(): ReturnType<typeof h> { return h(`div`, { "data-executor": `compose`, "data-hash": this.hash }); } }),
}));
jest.doMock(`../../environment/rebuild/DevRebuild.vue`, () => ({ default: defineComponent({ render: () => h(`div`, { "data-executor": `checkout` }) }) }));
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

// allow(editor-module-mock): the drift report reads the machines list and the sandbox's environment off the network, and what it says is VersionDrift.test.ts's subject; this suite is about where the card draws it and what the card stops saying beside it.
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
const { forgetOperations } = await import("../../../../workbench/operations/operations");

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
    breakingNotes.value = [];
    updateNotes.value = [];
    moreUpdateNotes.value = 0;
    preparing.value = undefined;
    starting.value = false;
    skipServed.value = true;
    slug.value = `demo`;
    composeManaged.value = false;
    recipe.value = undefined;
    recipeHash.value = undefined;
    adds.value = [];
    asking.value = false;
    waiting.value = undefined;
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

it(`offers the published update on a sandbox that follows the registry, in gold, with nothing beside it to download first`, () => {
    const el = mount();
    expect(recreates(el)).toEqual([`Update`]);
    expect(el.querySelector(`[data-recreate="Update"]`)?.getAttribute(`data-gilded`)).toBe(`true`);
    expect(el.querySelector(`[data-recreate="Update"]`)?.getAttribute(`data-ready`)).toBe(`false`);
    expect(el.querySelector(`[data-executor="checkout"]`)).toBeNull();
    // The download is the machine's to do by itself; there is no button for it.
    expect(el.textContent).not.toContain(`Download first`);
});

it(`draws a download the machine is running in place of the buttons, and turns to the restart by itself once it is in`, async () => {
    preparing.value = { channel: `stable`, startedAt: Date.now() - 60_000, at: Date.now(), phase: `download`, percent: 41.6 };
    const el = mount();
    expect(recreates(el)).toEqual([]);
    const status = el.querySelector(`[role="status"]`)!;
    expect([...status.querySelectorAll(`span, p`)].map((part) => part.textContent?.trim())).toEqual([
        `Downloading 1.54.0 in the background`,
        `42%`,
        `Your sandbox keeps working. Once it's in, updating takes about 30 seconds.`,
    ]);
    expect(el.querySelector(`header`)?.textContent).toContain(`Downloading update`);
    // In: the marker gone and the build staged, so the gold button is the half-minute restart.
    preparing.value = undefined;
    stagedPlan.value = { ok: true, steps: [] };
    await nextTick();
    expect(recreates(el)).toEqual([`Update`]);
    expect(el.querySelector(`[data-recreate="Update"]`)?.getAttribute(`data-ready`)).toBe(`true`);
    expect(el.querySelector(`header`)?.textContent).toContain(`Update ready to apply`);
    expect(el.querySelector(`[role="status"]`)).toBeNull();
});

it(`names the step a download is on, with a bar that has no end where there is nothing to measure`, () => {
    preparing.value = { channel: `stable`, startedAt: Date.now() - 60_000, at: Date.now(), phase: `build` };
    const el = mount();
    const status = el.querySelector(`[role="status"]`)!;
    expect(status.textContent).toContain(`Building your environment on 1.54.0`);
    expect(status.textContent).not.toContain(`%`);
    expect(status.querySelector(`.p-progressbar-indeterminate`)).not.toBeNull();
});

it(`draws its own request for the download as one starting, until the machine says how far it got`, () => {
    starting.value = true;
    const el = mount();
    expect(recreates(el)).toEqual([]);
    expect(el.querySelector(`[role="status"]`)?.textContent).toContain(`Starting to download 1.54.0 in the background`);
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

it(`leads with the version it takes you to and the one it replaces, then what is new, the rest a link away`, () => {
    updateNotes.value = [
        `Approve a waiting plan from the bar above the composer; those buttons no longer appear on the plan card.`,
        `Desktop sign-in completes again instead of showing an incomplete link.`,
    ];
    moreUpdateNotes.value = 5;
    const el = mount();
    expect(el.querySelector(`h2`)?.textContent).toBe(`Intentic 1.54.0 is here`);
    expect(el.textContent).toContain(`This sandbox runs 1.53.0`);
    // What is new is listed right there, so a count of it says nothing the list does not.
    expect(el.textContent).not.toContain(`improvements`);
    const heading = [...el.querySelectorAll(`h3`)].find((node) => node.textContent === `What's new`)!;
    // Each change as its own line, what it replaced a line of its own under it.
    const items = [...heading.parentElement!.nextElementSibling!.querySelectorAll(`li`)];
    expect(items.map((item) => [...item.lastElementChild!.children].map((line) => line.textContent))).toEqual([
        [`Approve a waiting plan from the bar above the composer`, `Those buttons no longer appear on the plan card.`],
        [`Desktop sign-in completes again instead of showing an incomplete link`],
    ]);
    const changelog = el.querySelector<HTMLAnchorElement>(`a[href="https://intentic.dev/changelog/"]`);
    expect(changelog?.textContent?.trim()).toBe(`5 more in the changelog`);
    // What is new sits under the button, never in the way of it.
    expect(el.querySelector(`[data-recreate="Update"]`)!.compareDocumentPosition(heading)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it(`offers an update before developer notes, and names and folds those notes rather than calling the update a danger`, () => {
    breakingNotes.value = [`A migration detail for developers.`];
    const el = mount();
    const action = el.querySelector(`[data-recreate="Update"]`)!;
    const notes = el.querySelector(`details`)!;
    expect(recreates(el)).toEqual([`Update`]);
    expect(notes.open).toBe(false);
    expect(notes.querySelector(`summary`)?.textContent?.trim()).toBe(`One change for developers and integrations`);
    expect(notes.textContent).toContain(`A migration detail for developers.`);
    expect(action.compareDocumentPosition(notes)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(el.textContent).not.toContain(`changes how things work`);
    expect(el.querySelector(`.text-danger`)).toBeNull();
    expect([...el.querySelectorAll(`button`)].map((button) => button.textContent).join(` `)).not.toContain(`I've read what changes`);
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

it(`offers a hosted sandbox its update as the platform's restart, in the same gold`, async () => {
    active.value = { id: `sb1`, tier: `owner`, hosted: { region: `ams`, warm: true } };
    const el = mount();
    const button = [...el.querySelectorAll(`button`)].find((node) => node.textContent?.trim() === `Restart and update`);
    expect(button?.classList.contains(`ui-button-gilded`)).toBe(true);
    expect(recreates(el)).toEqual([]);
    // No host keeps the version before parked for a day on the platform's machines, so that fact is not claimed.
    expect(el.textContent).toContain(`About 30 seconds of downtime`);
    expect(el.textContent).not.toContain(`Undo within 24 hours`);
});

// (2026-12-19) A hosted sandbox takes its update by itself once it is quiet, through the platform: the card says so and
// what it waits for, and the gold button is "Update now" for whoever would rather not wait.
it(`says a hosted sandbox's update installs itself at a quiet moment, and keeps the platform's restart as Update now`, async () => {
    active.value = { id: `sb1`, tier: `owner`, hosted: { region: `ams`, warm: true } };
    info.value = { ...info.value, autoUpdate: { enabled: true, phase: `waiting`, version: LATEST, holds: [{ kind: `agents`, names: [`LEDGERLY`] }] } };
    try {
        const el = mount();
        expect(el.textContent).toContain(`Installs by itself at a quiet moment`);
        expect(el.textContent).toContain(`LEDGERLY is working`);
        await press(el, `Update now`);
        expect(hostedRestarts).toEqual([`sb1`]);
    } finally {
        const { autoUpdate: _auto, ...rest } = info.value;
        info.value = rest;
    }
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

it(`offers a maintainer the update of a sandbox on somebody's own machine, which they reach through it`, () => {
    active.value = { id: `sb1`, tier: `maintainer` };
    const el = mount();
    expect(recreates(el)).toEqual([`Update`]);
    expect(el.textContent).not.toContain(`Only this sandbox's owner`);
});

it(`offers the checkout's rebuild instead of the pull on a sandbox built from one`, () => {
    localImage.value = { base: `intentic-sandbox:dev`, root: `/home/ada/intentic` };
    const el = mount();
    expect(el.querySelector(`[data-executor="checkout"]`)).not.toBeNull();
    // The two buttons that would have traded the checkout's image for a published one, gone rather than restyled.
    expect(el.querySelectorAll(`[data-recreate]`)).toHaveLength(0);
    expect(el.textContent).toContain(`Built from your checkout`);
    // The way out is still stated, as a command someone has to mean: the published build is named, so is the cost.
    expect(el.textContent).toContain(`discards the image built from your checkout`);
    expect(el.textContent).toContain(`ic sandbox update demo --force`);
});

it(`names each stored file the downloaded build converts, before anyone takes the update`, () => {
    stagedPlan.value = {
        ok: true,
        steps: [
            { document: `settings.json`, change: `drops 2 retired settings` },
            { document: `automations.json`, change: `renames model to modelRef` },
        ],
    };
    const el = mount();
    expect(el.textContent).toContain(`this update converts 2 stored files`);
    expect(el.querySelector(`details summary`)?.textContent?.trim()).toBe(`On its first boot, this update converts 2 stored files`);
    expect(el.textContent).toContain(`drops 2 retired settings`);
    expect(el.textContent).toContain(`renames model to modelRef`);
    // Said, not asked: the update is still offered, applied from the download.
    expect(recreates(el)).toEqual([`Update`]);
});

it(`holds an update back when its own pre-flight refuses this sandbox's files, and says why`, async () => {
    stagedPlan.value = {
        ok: false,
        steps: [{ document: `settings.json`, change: `drops 2 retired settings` }],
        failures: [{ document: `automations.json`, detail: `entry 3 is not an object` }],
    };
    const el = mount();
    expect(el.textContent).toContain(`would stop before touching anything`);
    expect(el.textContent).toContain(`entry 3 is not an object`);
    expect(el.textContent).not.toContain(`drops 2 retired settings`);
    expect(el.textContent).toContain(`Update held back`);
    // Nothing to press that would only be refused; skipping it is what is left to decide.
    expect(recreates(el)).toEqual([]);
    await press(el, `Skip this version`);
    expect(skipVersion).toHaveBeenCalledWith(LATEST);
});

it(`says what an update keeps beside the button, and that the version before stays ready for a day`, () => {
    const el = mount();
    expect(el.textContent).toContain(`About 30 seconds of downtime`);
    expect(el.textContent).toContain(`Files and conversations stay`);
    expect(el.textContent).toContain(`Undo within 24 hours`);
    // The sentence each fact stands for, there for a reader who never hovers.
    expect(el.textContent).toContain(`Your files and conversations stay.`);
    expect(el.textContent).toContain(`The previous version stays ready on this machine for 24 hours afterwards, so going back takes seconds.`);
    expect(el.textContent).not.toContain(`by itself`);
});

// An `ic` swap would recreate the container behind Compose's back, and nothing on the page reaches that machine anyway.
it(`hands a sandbox Docker Compose runs Compose's own update, with no button, no download and no way back promised`, () => {
    composeManaged.value = true;
    info.value = { ...info.value, previousImage: `ghcr.io/intentic/sandbox@sha256:abc` };
    const el = mount();
    expect(recreates(el)).toEqual([]);
    expect(el.textContent).toContain(`Docker Compose runs this sandbox`);
    expect(el.textContent).toContain(`docker compose pull && docker compose up -d`);
    expect(el.textContent).not.toContain(`Undo within 24 hours`);
    expect(el.textContent).not.toContain(`Having trouble?`);
    expect(followed()).toBeUndefined();
});

// Neither the setup command nor the desktop app: a Compose file from before it said so is the likeliest way it runs.
it(`offers the Compose update as the likely way on a sandbox of the owner's own that has no container name`, () => {
    slug.value = undefined;
    const el = mount();
    expect(recreates(el)).toEqual([]);
    expect(el.textContent).toContain(`wasn't started by the setup command or the desktop app`);
    expect(el.textContent).toContain(`docker compose pull && docker compose up -d`);
    expect(el.textContent).not.toContain(`Undo within 24 hours`);
});

it(`offers going back on Windows too, where the command spells it -Rollback`, async () => {
    useOsPreference().cmdOs.value = `windows`;
    info.value = { version: `1.54.0`, latest: LATEST, updateAvailable: false, running: RUNNING, channel: `stable`, previousImage: `ghcr.io/intentic/sandbox@sha256:abc123` };
    const el = mount();
    await press(el, `Having trouble?`);
    expect(recreates(el)).toEqual([`Roll back`]);
});

it(`says an update the machine gave up on, and turns Update into Try again with Skip beside it`, async () => {
    info.value = { ...info.value, lastUpdate: outcome({ result: `rolled-back`, reason: `It restarted 5 times in 10 minutes.` }) };
    const el = mount();
    expect(el.textContent).toContain(`1.54.0 kept failing, so this machine went back to 1.53.0 by itself.`);
    expect(el.textContent).toContain(`It restarted 5 times in 10 minutes.`);
    expect(el.querySelector(`[data-recreate="Update"]`)?.getAttribute(`data-label`)).toBe(`Try again`);
    await press(el, `Skip this version`);
    expect(skipVersion).toHaveBeenCalledWith(LATEST);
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
    // How long the way back lasts rides in the hover card beside its name, for a reader who never hovers too.
    expect(el.textContent).toContain(`Ready until`);
    expect(recreates(el)).toEqual([`Roll back`]);
});

it(`says a withdrawn release up front with the way back, and never calls it up to date`, async () => {
    info.value = {
        version: LATEST,
        latest: LATEST,
        updateAvailable: false,
        running: RUNNING,
        channel: `stable`,
        previousImage: `intentic-sandbox:rollback-demo`,
        withdrawn: { version: LATEST, reason: `It loses chat history on Windows.` },
    };
    const el = mount();
    expect(el.textContent).toContain(`Version 1.54.0 was withdrawn: It loses chat history on Windows.`);
    expect(el.textContent).not.toContain(`Up to date`);
    await press(el, `Roll back`);
    expect(recreates(el)).toEqual([`Roll back`]);
});

it(`says a skipped release is skipped, and offers it again`, async () => {
    info.value = { version: `1.53.0`, latest: LATEST, updateAvailable: false, running: RUNNING, channel: `stable`, skippedVersion: LATEST };
    const el = mount();
    expect(el.textContent).toContain(`You skipped 1.54.0, so it isn't offered.`);
    await press(el, `Show it again`);
    expect(skipVersion).toHaveBeenCalledWith(null);
});

it(`offers a hosted sandbox the platform's way back once it kept an image, through its own question`, async () => {
    active.value = { id: `sb1`, tier: `owner`, hosted: { region: `ams`, warm: true, canRollBack: true } };
    info.value = { version: LATEST, latest: LATEST, updateAvailable: false, running: RUNNING, channel: `stable` };
    const el = mount();
    // No host keeps a version ready for a day on the platform's machines, so that line is not said there.
    expect(el.textContent).not.toContain(`24 hours`);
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

// The machine's own word that the version before is parked is a way back by itself, even from a daemon that never
// named the image it replaced.
it(`offers going back while the version before is parked, even with no previous image named`, async () => {
    info.value = {
        version: LATEST,
        latest: LATEST,
        updateAvailable: false,
        running: RUNNING,
        channel: `stable`,
        lastUpdate: outcome({ result: `updated`, keepUntil: Date.now() + 20 * HOUR }),
    };
    const el = mount();
    await press(el, `Having trouble?`);
    expect(recreates(el)).toEqual([`Roll back`]);
    expect(el.textContent).not.toContain(`Rolls back to`);
});

// ONE CARD FOR WHETHER THE SANDBOX RUNS THE CODE IT SHOULD (2026-12-09). The drift report was a group of its own under
// this one, and the two said "up to date" and "hasn't picked up your latest changes" at once.
describe(`the sandbox disagreeing with this page`, () => {
    const vpnDisagreeing = (): Record<string, string> =>
        Object.fromEntries(Object.entries(contract.sandboxRouteFingerprints()).map(([name, print]) => [name, name.startsWith(`vpn.`) ? `different` : print]));

    it(`is the checkout card's first rows, and the card stops calling itself up to date over them`, () => {
        info.value = { version: `0.0.0`, latest: `0.0.0`, updateAvailable: false, running: RUNNING, channel: `stable`, previousImage: `intentic-sandbox:rollback-demo` };
        localImage.value = { base: `intentic-sandbox:dev`, root: `/home/ada/intentic` };
        const level = mount();
        expect(level.textContent).toContain(`Up to date`);
        expect(level.querySelector(`[data-version-drift]`)).toBeNull();
        expect(level.querySelector(`[data-drift-scope]`)).toBeNull();
        app?.unmount();

        setDaemonRoutes([...contract.SANDBOX_ROUTE_NAMES], vpnDisagreeing());
        const el = mount();
        expect(el.textContent).toContain(`Built from your checkout`);
        expect(el.textContent).not.toContain(`Up to date`);
        // Before the rebuild: the problem leads the card, its tools follow.
        const drift = el.querySelector(`[data-version-drift]`)!;
        const rebuild = el.querySelector(`[data-executor="checkout"]`)!;
        expect(drift.compareDocumentPosition(rebuild) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        // Read by the compat tier, which fails a deploy on a wholesale disagreement: on the card that says it.
        expect(el.querySelector(`[data-drift-scope]`)?.getAttribute(`data-drift-scope`)).toBe(`partial`);
    });

    it(`shows the card even with nothing else to say about the version`, () => {
        info.value = { version: `0.0.0`, latest: `0.0.0`, updateAvailable: false, running: RUNNING };
        expect(mount().textContent?.trim()).toBe(``);
        app?.unmount();
        setDaemonRoutes(contract.SANDBOX_ROUTE_NAMES.filter((name) => !name.startsWith(`vpn.`)));
        const el = mount();
        expect(el.textContent).toContain(`Sandbox image`);
        expect(el.querySelector(`[data-version-drift]`)?.getAttribute(`data-version-drift`)).toBe(`false`);
    });

    it(`stands over the offer that fixes it, on the offer's own card, without pointing at an update elsewhere`, () => {
        setDaemonRoutes(contract.SANDBOX_ROUTE_NAMES.filter((name) => !name.startsWith(`vpn.`)));
        const el = mount();
        const drift = el.querySelector(`[data-version-drift]`)!;
        expect(drift.getAttribute(`data-version-drift`)).toBe(`true`);
        expect(drift.closest(`section[aria-label="Update available"]`)).not.toBeNull();
        expect(drift.compareDocumentPosition(el.querySelector(`[data-recreate="Update"]`)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
});

// SUPPORT ENDING (2026-12-21): a raise of the daemon floor is announced before it lands, on this card, over the update
// that avoids it.
describe(`a version the planned floor leaves behind`, () => {
    it(`is said first on the offer's own card, naming the version and the one this app will need`, () => {
        setDaemonVersion(`1.440.0:1760000000000`);
        const el = mount(`1.500.0`);
        const notice = el.querySelector(`[data-support-ending]`)!;
        expect(notice.textContent).toContain(`Support for 1.440.0 ends soon`);
        expect(notice.textContent).toContain(`version 1.500.0 or later`);
        expect(notice.closest(`section[aria-label="Update available"]`)).not.toBeNull();
        expect(notice.compareDocumentPosition(el.querySelector(`[data-recreate="Update"]`)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });

    it(`shows the card with nothing on offer`, () => {
        info.value = { version: `1.440.0`, latest: `1.440.0`, updateAvailable: false, running: RUNNING };
        setDaemonVersion(`1.440.0:1760000000000`);
        expect(mount(`1.500.0`).querySelector(`[data-support-ending]`)).not.toBeNull();
    });

    // Below today's floor it is the too-old page's to say, not this card's.
    it(`is not said with no raise planned, at or past the planned floor, below today's floor, or for a checkout's build`, () => {
        setDaemonVersion(`1.440.0:1760000000000`);
        expect(mount().querySelector(`[data-support-ending]`)).toBeNull();
        app?.unmount();
        setDaemonVersion(`1.500.0:1760000000000`);
        expect(mount(`1.500.0`).querySelector(`[data-support-ending]`)).toBeNull();
        app?.unmount();
        setDaemonVersion(`1.300.0:1760000000000`);
        expect(mount(`1.500.0`).querySelector(`[data-support-ending]`)).toBeNull();
        app?.unmount();
        setDaemonVersion(`0.0.0:1760000000000`);
        expect(mount(`1.500.0`).querySelector(`[data-support-ending]`)).toBeNull();
    });
});

describe(`with an approved environment waiting for the same restart`, () => {
    beforeEach(() => {
        recipe.value = { content: `FROM x\nRUN npm i -g grok-build\n`, hash: `new` };
        adds.value = [{ id: `grok`, name: `Grok build`, origin: `capability`, tools: [], state: `after-rebuild` }];
        stagedPlan.value = { ok: true, steps: [] };
    });

    it(`names what else the update puts in, and keeps the one gold button`, () => {
        const el = mount();
        expect(el.querySelector(`[data-update-brings]`)?.textContent).toContain(`Also adds`);
        expect(el.querySelector(`[data-update-brings]`)?.textContent).toContain(`Grok build`);
        expect(recreates(el)).toEqual([`Update`]);
        const button = el.querySelector<HTMLElement>(`[data-recreate="Update"]`)!;
        expect(button.dataset[`brings`]).toBe(`Grok build`);
        expect(button.dataset[`hash`]).toBeUndefined();
        // Building it in is more than the restart alone, so the downtime's sentence does not say it is only that.
        expect(el.textContent).not.toContain(`It is already downloaded, so this is just the restart`);
    });

    it(`hands the machine the recipe where its update would leave part of it out`, () => {
        recipeHash.value = `new`;
        expect(mount().querySelector<HTMLElement>(`[data-recreate="Update"]`)?.dataset[`hash`]).toBe(`new`);
    });

    it(`has the platform build it for a hosted sandbox, since a plain restart would leave it behind`, () => {
        active.value = { id: `sb1`, tier: `owner`, hosted: { region: `ams`, warm: true } };
        const el = mount();
        expect(el.querySelector<HTMLElement>(`[data-executor="hosted"]`)?.dataset).toMatchObject({ hash: `new`, update: `true`, gilded: `true` });
        expect([...el.querySelectorAll(`button`)].map((button) => button.textContent?.trim())).not.toContain(`Restart and update`);
    });

    it(`hands Compose the file that builds it rather than the bare update command`, () => {
        composeManaged.value = true;
        const el = mount();
        expect(el.querySelector(`[data-executor="compose"]`)?.getAttribute(`data-hash`)).toBe(`new`);
        expect(el.textContent).not.toContain(`docker compose pull`);
    });
});

// The links into Environment, spelled for the sandbox on screen.
beforeEach(() => {
    activeSandboxId.value = `a1b2c3d4e5f6`;
});

it(`says a change still waiting for a yes would be left behind, with the way to decide on it first`, () => {
    asking.value = true;
    const el = mount();
    const said = el.querySelector(`[data-update-asking]`);
    expect(said?.textContent).toContain(`Approve it first and this update brings it too.`);
    expect(said?.querySelector(`a`)?.getAttribute(`href`)).toContain(`environment`);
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
