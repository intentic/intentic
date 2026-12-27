// A swap run from this button is relayed by the daemon it replaces, so its stream dies at the cutover. That is the swap
// happening: the button waits for the sandbox to come back and then gets out of the way, leaving the card to say how it
// went, instead of ending every self-update in "Lost contact with that device". Only a stream that died while the
// sandbox never went quiet is lost contact, and a device that answered in words is quoted. The wait is armed at the
// press and ends on the sandbox answering on what it was swapped onto, since a relayed stream can stay open forever.
import "@intentic/testing/dom";
import type { EnvironmentRebuildWait } from "@intentic/sandbox-contract/schemas/environment";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { type App, computed, defineComponent, effectScope, nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";
import * as useDevicesOriginal from "../../../../models/sandbox/devices/useDevices";
import { DEV_SANDBOX_IMAGE } from "@intentic/sandbox-contract/policy/overlay-lint";
import type { RunningSandbox } from "@intentic/sandbox-contract/state/sandbox-build";
import type { IcEvent } from "@intentic/sandbox-run/ic-events";
import * as swapLandingOriginal from "./swapLanding";

const fleet = ref<{ id: string; title: string; status: string }[]>([]);
jest.doMock(`../../../../models/fleet/useAgents`, () => ({ useAgents: () => ({ fleet, refresh: async () => undefined }) }));
const autoResume = ref(false);
jest.doMock(`../../../../models/sandbox/useSandboxSettings`, () => ({
    useSandboxSettings: () => ({ settings: computed(() => ({ autoResumeOnRestart: autoResume.value })) }),
}));
// What the sandbox answering right now runs (/info `running`): a checkout build, whose version reads 0.0.0 before and
// after every swap, so only its build and its boot can say one landed.
const checkout = (bootedAt: number, overlay?: string): RunningSandbox => ({
    build: { base: DEV_SANDBOX_IMAGE, overlay },
    bootedAt,
});
let answering: RunningSandbox = checkout(1);
// A container swapped in: a new boot, on the overlay given.
const swappedOnto = (overlay?: string): void => {
    answering = checkout(answering.bootedAt + 1, overlay);
};
jest.doMock(`./swapLanding`, () => ({ ...swapLandingOriginal, answering: async () => answering }));
const swapServingSandbox = jest.fn(async (_hostId: string, _slug: string, _op: string, _payload?: unknown): Promise<string | undefined> => undefined);
// Imported statically and spread: a module loaded inside a mock factory deadlocks bun's link of the graph naming it.
// The machine this page can ask directly; undefined is one it cannot reach, where the command is the way.
const hostRunning = ref<string | undefined>(`host-1`);
jest.doMock(`../../../../models/sandbox/devices/useDevices`, () => ({ ...useDevicesOriginal, swapServingSandbox, useHostRunning: () => hostRunning, useHostLabel: () => ref(`rog`) }));
jest.doMock(`../../../../parts/sandbox/ConnectDeviceHint.vue`, () => ({ default: defineComponent({ render: () => null }) }));
// The rebuild the sandbox holds for idle agents, and whether it can: off, as an older sandbox answers.
const idleWait = ref<EnvironmentRebuildWait | undefined>(undefined);
const waitsForAgents = ref(false);
const askIdle = jest.fn(async (_host: string, _hash: string): Promise<void> => undefined);
const cancelIdle = jest.fn(async (): Promise<void> => undefined);
jest.doMock(`./useRebuildWhenIdle`, () => ({ useRebuildWhenIdle: () => ({ wait: idleWait, slug: ref(`work`), followWait: () => undefined, supported: waitsForAgents, ask: askIdle, cancel: cancelIdle }) }));

const { activeSandboxId } = await import("../../../../app/storage/activeSandbox");
const { signalConnection } = await import("../../../../client/sandbox/useSandbox");
const { restartExpected } = await import("../../../../models/sandbox/live/sandboxRestart");
const { operationAt, forgetOperations } = await import("../../../../workbench/operations/operations");
const { forgetReturns } = await import("../../../../workbench/operations/followReturn");
const { startIdleRebuildWatch } = await import("./idleRebuildWatch");
const { queryClient } = await import("../../../../lib/queryPersistence");
const { hostedBuildKey } = await import("../../../../models/sandbox/environment/hostedBuildKey");
const { useNotifications } = await import("../../../../workbench/notifications/notifications");
const { default: HostRecreate } = await import("./HostRecreate.vue");

const mountHere = mounting();
let card: App | undefined;
let backs = 0;

const settle = async (): Promise<void> => {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};

// Under fake timers a real timeout never fires, so those tests settle by moving the clock instead.
const settleFaked = async (): Promise<void> => {
    await advanceTimersByTimeAsync(0);
    await nextTick();
};

// The button, mounted and not yet pressed. A hash makes it a rebuild of that overlay.
const mount = (hash?: string): HTMLElement =>
    mountHere(
        HostRecreate,
        { slug: `work`, action: hash === undefined ? `Update` : `Rebuild`, hash, onBack: () => (backs += 1) },
        { plugins: [(app) => (card = app.use(PrimeVue))] },
    );
// The page left with its card: the swap runs on without it.
const leave = (): void => {
    card?.unmount();
    document.body.replaceChildren();
};

// A button by its words, the dialog's included: it teleports past the mount, so the last one of that name.
const buttonNamed = (words: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll(`button`)].findLast((candidate) => candidate.textContent?.trim() === words);

// The card's own button by its words, past a confirmation still on its way out that says the same.
const offered = (words: string): boolean =>
    [...document.body.querySelectorAll(`button`)].some((candidate) => candidate.textContent?.trim() === words && candidate.closest(`[role$="dialog"]`) === null);

// The press and its confirmation: the dialog teleports past the mount, so its button is the last one of that name.
// `flush` lets the op settle; `beforeConfirm` reads the dialog while it is open. A hash makes it a rebuild of that overlay.
const press = async (
    { flush = settle, beforeConfirm, hash }: { flush?: () => Promise<void>; beforeConfirm?: () => void | Promise<void>; hash?: string } = {},
): Promise<void> => {
    const action = hash === undefined ? `Update` : `Rebuild`;
    const el = mount(hash);
    el.querySelector(`button`)?.click();
    await nextTick();
    await beforeConfirm?.();
    buttonNamed(`${action} now`)?.click();
    await flush();
};

// A swap whose stream never ends, as the relayed one did in WebKitGTK.
const neverEnds = (): void => {
    swapServingSandbox.mockImplementationOnce(async () => await new Promise<string | undefined>(() => {}));
};

// The window's connection to the sandbox on screen, up or lost.
const reach = (up: boolean): void => signalConnection(up ? { kind: `frame`, at: Date.now() } : { kind: `disconnect` });
const cutover = async (flush: () => Promise<void> = settle): Promise<void> => {
    reach(false);
    await nextTick();
    reach(true);
    await flush();
};

const shown = (): string => document.body.textContent ?? ``;

let session: ReturnType<typeof effectScope>;
beforeEach(() => {
    // The sandbox on screen, whose runs the press files.
    activeSandboxId.value = `sb1`;
    reach(true);
    session = effectScope();
    session.run(() => startIdleRebuildWatch());
});
afterEach(() => {
    session.stop();
    activeSandboxId.value = undefined;
    jest.useRealTimers();
    backs = 0;
    hostRunning.value = `host-1`;
    reach(true);
    fleet.value = [];
    autoResume.value = false;
    answering = checkout(1);
    swapServingSandbox.mockClear();
    idleWait.value = undefined;
    waitsForAgents.value = false;
    askIdle.mockClear();
    cancelIdle.mockClear();
    forgetReturns();
    forgetOperations();
});

it(`waits out the cutover as the restart it is, and steps aside once the sandbox is back`, async () => {
    await press();
    expect(swapServingSandbox).toHaveBeenCalledWith(`host-1`, `work`, `update`, { onLine: expect.any(Function) });
    expect(shown()).toContain(`This sandbox is restarting on the new image. This page reconnects on its own.`);
    expect(shown()).not.toContain(`Lost contact`);
    // The run stands where the button did: nothing to press, and one thing moving.
    expect(offered(`Update now`)).toBe(false);
    expect(document.body.querySelectorAll(`[role="progressbar"]`)).toHaveLength(1);
    // Every other surface reads the silence by this until the sandbox answers again.
    expect(restartExpected(`sb1`)?.id).toMatch(/\/swap$/);

    swappedOnto();
    await cutover();
    expect(backs).toBe(1);
    expect(shown()).not.toContain(`This sandbox is restarting`);
    expect(shown()).not.toContain(`Lost contact`);
    expect(offered(`Update now`)).toBe(true);
});

it(`calls it lost contact only when the sandbox never went quiet after the stream died`, async () => {
    jest.useFakeTimers();
    await press({ flush: settleFaked });
    expect(shown()).toContain(`This sandbox is restarting on the new image.`);
    await advanceTimersByTimeAsync(60_000);
    await nextTick();
    expect(shown()).toContain(`Lost contact with that device before this sandbox restarted.`);
    expect(backs).toBe(0);
});

// The twelve minutes of "Rebuilding" after the rebuild had applied: the stream stayed open, and the wait was its.
it(`ends a rebuild once the sandbox answers on the approved overlay, though the swap's stream never ends`, async () => {
    neverEnds();
    await press({ hash: `approved` });
    expect(shown()).toContain(`Rebuilding this sandbox`);
    expect(shown()).toContain(`work keeps working until the restart. This runs on rog`);

    swappedOnto(`approved`);
    await cutover();
    expect(backs).toBe(1);
    expect(shown()).not.toContain(`Rebuilding this sandbox`);
    expect(shown()).toContain(`Rebuild now`);
});

// Asked, not waited for: the page's own connection need not blink for the rebuild to be seen landing.
it(`sees a rebuild land by asking, even with no drop in this page's connection`, async () => {
    jest.useFakeTimers();
    neverEnds();
    await press({ flush: settleFaked, hash: `approved` });
    swappedOnto(`approved`);
    await advanceTimersByTimeAsync(5_000);
    await nextTick();
    expect(backs).toBe(1);
});

// A blink mid-download is not the swap landing: the very daemon the press was made on answers again.
it(`keeps waiting when the sandbox the press was made on answers again`, async () => {
    neverEnds();
    await press();
    await cutover();
    expect(backs).toBe(0);
    expect(shown()).toContain(`Updating this sandbox`);
    // Back in reach mid-download, it is the download again and not the restart.
    expect(shown()).toContain(`keeps working until the restart`);
});

// A release build is told by its digest: a new boot on the digest it was pressed on is the swap come back without taking,
// said at once rather than waited out as a sandbox that never returned.
it(`says a swap came back unmoved when a new boot answers on the build it was pressed on`, async () => {
    const release = (bootedAt: number): RunningSandbox => ({
        build: { base: `ghcr.io/intentic/sandbox:stable`, baseDigest: `sha256:${`a`.repeat(64)}` },
        bootedAt,
    });
    answering = release(1);
    await press();
    answering = release(2);
    await cutover();
    expect(shown()).toContain(`The sandbox came back on the build it ran before, so the swap didn't take.`);
    expect(backs).toBe(0);
});

it(`stops waiting with words to refresh when the sandbox went quiet and never came back`, async () => {
    jest.useFakeTimers();
    neverEnds();
    await press({ flush: settleFaked, hash: `approved` });
    reach(false);
    await nextTick();
    await advanceTimersByTimeAsync(3 * 60_000);
    await nextTick();
    expect(shown()).toContain(`Stopped waiting for the sandbox to come back.`);
    expect(offered(`Rebuild now`)).toBe(true);
    expect(backs).toBe(0);
});

it(`names the agents a restart stops, and says they wait to be continued`, async () => {
    fleet.value = [
        { id: `one`, title: `Build the API`, status: `running` },
        { id: `two`, title: `Fix the tests`, status: `running` },
        { id: `three`, title: `Done already`, status: `idle` },
    ];
    let dialog = ``;
    await press({ beforeConfirm: () => void (dialog = shown()) });
    expect(dialog).toContain(`Stops 2 agents`);
    expect(dialog).toContain(`Build the API`);
    expect(dialog).toContain(`Fix the tests`);
    expect(dialog).not.toContain(`Done already`);
    expect(dialog).toContain(`Work kept · you continue them later`);
});

// E2: a turn a restart killed is recorded, not held, so nothing afterwards can run it again with one press. The owner
// says so before the restart instead, on a sandbox that can hear it, and it runs again on the boot after.
it(`asks the sandbox to pick the stopped agents up again once it is back, unless the owner unticks it`, async () => {
    waitsForAgents.value = true;
    fleet.value = [{ id: `one`, title: `Build the API`, status: `running` }];
    let dialog = ``;
    await press({ beforeConfirm: () => void (dialog = shown()) });
    expect(dialog).toContain(`Pauses 1 agent`);
    expect(dialog).toContain(`Resume it after the restart`);
    expect(swapServingSandbox).toHaveBeenCalledWith(`host-1`, `work`, `update`, { resumeTurns: true, onLine: expect.any(Function) });
    leave();
    swapServingSandbox.mockClear();
    // The first swap is still waiting for the sandbox to come back, and holds every button on it until it does.
    forgetReturns();
    forgetOperations();

    await press({
        beforeConfirm: async () => {
            document.body.querySelector<HTMLInputElement>(`input[type="checkbox"]`)?.click();
            await nextTick();
            dialog = shown();
        },
    });
    expect(dialog).toContain(`Stops 1 agent`);
    expect(swapServingSandbox).toHaveBeenCalledWith(`host-1`, `work`, `update`, { onLine: expect.any(Function) });
});

it(`hands a rebuild to the sandbox to start once its agents are idle, instead of now`, async () => {
    waitsForAgents.value = true;
    fleet.value = [
        { id: `one`, title: `Build the API`, status: `running` },
        { id: `two`, title: `Fix the tests`, status: `running` },
    ];
    mount(`approved`).querySelector(`button`)?.click();
    await nextTick();
    buttonNamed(`Rebuild when they're idle`)?.click();
    await settle();
    expect(askIdle).toHaveBeenCalledWith(`host-1`, `approved`);
    expect(swapServingSandbox).not.toHaveBeenCalled();
    expect(restartExpected(`sb1`)).toBeUndefined();
});

it(`says what a waiting rebuild waits on, and withdraws it when cancelled or replaced by Rebuild now`, async () => {
    waitsForAgents.value = true;
    idleWait.value = { host: `host-1`, hash: `approved`, requestedAt: 1, phase: `waiting`, waitingOn: [`Build the API`, `Fix the tests`], holds: [{ kind: `agents`, names: [`Build the API`, `Fix the tests`] }, { kind: `terminal`, until: 2 }] };
    mount(`approved`);
    await nextTick();
    expect(shown()).toContain(`Rebuilds by itself at a quiet moment.`);
    expect(shown()).toContain(`Build the API and Fix the tests are working`);
    expect(shown()).toContain(`A terminal was busy in the last few minutes`);
    buttonNamed(`Cancel rebuild`)?.click();
    await settle();
    expect(cancelIdle).toHaveBeenCalledTimes(1);

    buttonNamed(`Rebuild now`)?.click();
    await nextTick();
    buttonNamed(`Rebuild now`)?.click();
    await settle();
    expect(cancelIdle).toHaveBeenCalledTimes(2);
    expect(swapServingSandbox).toHaveBeenCalledWith(`host-1`, `work`, `rebuild`, { hash: `approved`, onLine: expect.any(Function) });
});

it(`watches a rebuild the sandbox started by itself land, as it does one pressed here`, async () => {
    waitsForAgents.value = true;
    idleWait.value = { host: `host-1`, hash: `approved`, requestedAt: 1, phase: `rebuilding`, waitingOn: [] };
    mount(`approved`);
    await nextTick();
    expect(shown()).toContain(`Rebuilding now, at a quiet moment.`);
    expect(restartExpected(`sb1`)?.id).toMatch(/\/swap$/);

    swappedOnto(`approved`);
    await cutover();
    expect(backs).toBe(1);
});

it(`follows an idle rebuild without a card and reports the landing after the card closes`, async () => {
    useNotifications().dismissReceipt();
    idleWait.value = { host: `host-1`, hash: `approved`, requestedAt: 1, phase: `rebuilding`, waitingOn: [] };
    await settle();
    expect(operationAt(`sandbox/work/swap`)?.state).toBe(`running`);
    mount(`approved`);
    leave();
    swappedOnto(`approved`);
    await cutover();
    expect(operationAt(`sandbox/work/swap`)?.value).toEqual({ landed: true });
    expect(useNotifications().receipt.value?.tone).toBe(`done`);
    expect(restartExpected(`sb1`)).toBeUndefined();
});

// A hosted sandbox's held rebuild is a platform build it keeps working through, for longer than a swap's patience: no
// swap follow and no restart named here, only the platform's build status asked for until it names the build.
it(`leaves a hosted sandbox's own rebuild to the platform's build status instead of following it as a swap`, async () => {
    const asked = jest.spyOn(queryClient, `invalidateQueries`);
    idleWait.value = { host: `intentic`, hash: `approved`, requestedAt: 1, phase: `rebuilding`, waitingOn: [] };
    await settle();
    expect(operationAt(`sandbox/work/swap`)).toBeUndefined();
    expect(restartExpected(`sb1`)).toBeUndefined();
    expect(asked).toHaveBeenCalledWith({ queryKey: hostedBuildKey(`sb1`) });
    asked.mockRestore();
});

// A rebuild the device refused or failed never took the sandbox down: the page stops waiting for it to come back, and
// no surface goes on naming a restart.
it(`stops watching a rebuild the sandbox started once it fails without the sandbox going quiet`, async () => {
    waitsForAgents.value = true;
    idleWait.value = { host: `host-1`, hash: `approved`, requestedAt: 1, phase: `rebuilding`, waitingOn: [] };
    mount(`approved`);
    await nextTick();
    expect(restartExpected(`sb1`)?.id).toMatch(/\/swap$/);

    idleWait.value = { host: `host-1`, hash: `approved`, requestedAt: 1, phase: `failed`, waitingOn: [], message: `Manage sandboxes is off on rog.` };
    await settle();
    expect(restartExpected(`sb1`)).toBeUndefined();
    expect(shown()).not.toContain(`Rebuilding now, at a quiet moment.`);
});

// Walking away mid-swap doesn't stop the container being replaced: the swap runs on, holding its restart, until the
// sandbox answers on what it was swapped onto.
it(`keeps the restart named when the page is left mid-swap, and ends it once the swap lands`, async () => {
    neverEnds();
    await press();
    leave();
    await settle();
    expect(restartExpected(`sb1`)?.id).toBe(`sandbox/work/swap`);

    swappedOnto();
    await cutover();
    expect(restartExpected(`sb1`)).toBeUndefined();
});

// Three cards carry this button over the one sandbox serving the page: a swap pressed on one is the swap on all of
// them, and a card opened mid-build comes back to its log rather than to a button offered again.
it(`shows a swap still running to a card opened after it was pressed, and refuses a second one`, async () => {
    neverEnds();
    await press({ hash: `approved` });
    const heard = swapServingSandbox.mock.calls[0]?.[3] as { onLine: (line: string, event?: IcEvent) => void } | undefined;
    heard?.onLine(`intentic: building the approved overlay…`, { event: `stage`, stage: `download`, said: `building the approved overlay…` });
    heard?.onLine(`#6 [2/3] RUN apt-get install -y imagemagick`);
    leave();

    mount();
    await nextTick();
    expect(shown()).toContain(`Rebuilding this sandbox`);
    expect(shown()).toContain(`Building`);
    // Its lines are a press away, not the picture.
    expect(shown()).not.toContain(`apt-get install`);
    document.body.querySelector<HTMLButtonElement>(`button[aria-label="Show the output"]`)?.click();
    await nextTick();
    expect(shown()).toContain(`#6 [2/3] RUN apt-get install -y imagemagick`);
    expect(offered(`Update now`)).toBe(false);
    expect(swapServingSandbox).toHaveBeenCalledTimes(1);
});

// The button is the way to take it again, over the step it stopped at with its lines open.
it(`gives the button back over the step a refused swap stopped at, with the device's reason and its lines`, async () => {
    swapServingSandbox.mockImplementationOnce(async (_host, _slug, _op, payload) => {
        const { onLine } = payload as { onLine: (line: string, event?: IcEvent) => void };
        onLine(`intentic: pulling the image…`, { event: `stage`, stage: `download`, said: `pulling the image…` });
        throw new Error(`no space left on device`);
    });
    await press();
    expect(offered(`Update now`)).toBe(true);
    expect(shown()).toContain(`no space left on device`);
    expect(shown()).toContain(`Where it stopped`);
    expect(shown()).toContain(`intentic: pulling the image…`);
    document.body.querySelector<HTMLButtonElement>(`button[aria-label="Dismiss"]`)?.click();
    await nextTick();
    expect(shown()).not.toContain(`no space left on device`);
});

// The reader who left before the swap gave up comes back to the words for not knowing, not to a fresh button.
it(`keeps how a swap ended for the card that comes back to it`, async () => {
    jest.useFakeTimers();
    await press({ flush: settleFaked });
    leave();
    await advanceTimersByTimeAsync(60_000);

    mount();
    await nextTick();
    expect(shown()).toContain(`Lost contact with that device before this sandbox restarted.`);
});

it(`says a rebuild that waited did not go through, until dismissed`, async () => {
    waitsForAgents.value = true;
    idleWait.value = { host: `host-1`, hash: `approved`, requestedAt: 1, phase: `failed`, waitingOn: [], message: `Manage sandboxes is off on rog.` };
    mount(`approved`);
    await nextTick();
    expect(shown()).toContain(`The rebuild that waited for a quiet moment didn't go through.`);
    expect(shown()).toContain(`Manage sandboxes is off on rog.`);
    buttonNamed(`Dismiss`)?.click();
    await settle();
    expect(cancelIdle).toHaveBeenCalledTimes(1);
});

// An update handed a recipe's hash goes in as that recipe's rebuild on the release the computer already downloaded
// (one-swap.ts), and stays the update it was pressed as in every word around it.
it(`runs an update that brings an approved environment as the recipe's rebuild, still said as the update`, async () => {
    const el = mountHere(
        HostRecreate,
        { slug: `work`, action: `Update`, hash: `sha256:abc`, ready: true, brings: `Grok build` },
        { plugins: [(app) => app.use(PrimeVue)] },
    );
    el.querySelector(`button`)?.click();
    await nextTick();
    expect(document.body.textContent).toContain(`Update this sandbox?`);
    expect(document.body.textContent).toContain(`Already downloaded`);
    expect(document.body.textContent).toContain(`Adds Grok build`);
    swapServingSandbox.mockImplementationOnce(async () => `Updated.`);
    buttonNamed(`Update now`)?.click();
    await settle();
    expect(swapServingSandbox.mock.lastCall?.slice(2)).toEqual([`rebuild`, expect.objectContaining({ hash: `sha256:abc` })]);
});
