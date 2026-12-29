// The devices page as a whole: which command leaves for which machine, who may send it, and what is asked first. The rules
// behind a row (its agent's words, its errands, its conflicts) have their own suites beside their modules.
import "@intentic/testing/dom";
import { listedDevice } from "../../../testing/listedDevice";
import type { CardlessHost, Device } from "@intentic/sandbox-contract/schemas/devices";
import { type MemberTier, tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import type { RouteLocationRaw } from "vue-router";
import PrimeVue from "primevue/config";
import { waitFor } from "@intentic/testing/bun";
import { type App, computed, createApp, defineComponent, h, nextTick, reactive, ref } from "vue";
import * as actualUi from "@intentic/ui";
import { IconStub } from "@intentic/ui/testing";
import * as vueRouterOriginal from "vue-router";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import * as usePeerConnectOriginal from "../../../models/sandbox/devices/usePeerConnect";
import * as useDevicesOriginal from "../../../models/sandbox/devices/useDevices";
import type { DeviceBatchAsk, DeviceBatchLine } from "@intentic/sandbox-contract/schemas/device-batches";
import { AsyncIteratorClass } from "@orpc/client";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";

// One desktop-sync enrollment on a row: which half it holds, and a live `seenAt` so rows read as active by
// default.
const paired = (mode: `sync` | `mirror` = `sync`, machine = `laptop`): Device[`sync`] => ({ machine, mode, seenAt: Date.now() });

// Whether the page is on a phone, which gives its parts the screen in turn.
const phone = ref(false);
const realUi = { ...actualUi };
jest.doMock(`@intentic/ui`, () => ({ ...realUi, useDevice: () => ({ ...realUi.useDevice(), mobile: phone }) }));

const devices = ref<Device[]>([]);
// Device keys no card holds, which the daemon lists beside the rows, and the ones this page was asked to withdraw.
const cardless = ref<CardlessHost[]>([]);
const withdrawn: string[] = [];
// When the list landed here: the clock every row's freshness is judged against, set by `mount` below.
const readAt = ref(Date.now());
// The machine's own CLI, run from a button, recorded rather than performed: pins that it's offered, which way
// it points, and that it names the row's own sandbox.
const mirrorCalls: { hostId: string; command: string; sandboxId?: string | undefined }[] = [];
// What the machine answers; `ok: false` reaches the row as words rather than a throw.
let mirrorAnswer: { ok: boolean; message: string } = { ok: true, message: `Port mirroring OFF for: work-abc` };
// Which machine's enrollment was revoked; needs no device connection, unlike the commands above.
const revokeCalls: string[] = [];
// The one control that starts a turn rather than a command, recorded the same way: pins that it's offered and
// what it hands the agent.
const startedTurns: string[] = [];
jest.doMock(`../../../models/fleet/agentActions`, () => ({ startAgent: (prompt?: string) => startedTurns.push(prompt ?? ``) }));
// Container verbs, recorded the same way: which op left for which machine, and for `reshape`, what the form
// asked for.
const verbCalls: { hostId: string; slug: string; op: string; resources?: unknown; shape?: unknown; when?: string | undefined; to?: string | undefined }[] = [];
// Both of the above in one list, in the order they left: which half of a removal goes first is a rule of its own,
// and two arrays cannot say.
const flow: string[] = [];
// The agent's own flow, recorded rather than streamed: which connection was asked to update, and in what order, which
// is the whole of what a machine-wide press decides.
const agentCalls: { hostId: string; op: string }[] = [];
// What each side answers the flow with; the default is an ordinary update, and a test that wants a refusal replaces it.
const AGENT_UPDATED = { message: `Upgraded the agent: 1.183.0 → 1.186.0.`, settled: true };
let agentAnswer: (hostId: string) => Promise<{ message: string | undefined; settled: boolean }> = () => Promise.resolve(AGENT_UPDATED);
jest.doMock(`../../../models/sandbox/devices/useDevices`, () => {
    // deviceQuiet is real, so a row's freshness reads the same rule the app uses. Imported statically: a module
    // loaded inside a mock factory deadlocks bun's synchronous link of the graph that named it.
    return {
        ...useDevicesOriginal,
        useDevices: () => ({
            devices,
            cardlessHosts: cardless,
            sharedIdentities: ref([]),
            readAt,
            loaded: computed(() => ({ state: `ready`, data: devices.value, refreshing: false, refreshError: undefined })),
            refetch: () => {},
        }),
        withdrawDeviceKey: (id: string) => {
            withdrawn.push(id);
            cardless.value = cardless.value.filter((key) => key.id !== id);
            return Promise.resolve();
        },
        manageDeviceSandbox: (hostId: string, slug: string, op: string, payload?: { resources?: unknown; shape?: unknown; when?: string; to?: string }) => {
            verbCalls.push({ hostId, slug, op, resources: payload?.resources, shape: payload?.shape, when: payload?.when, to: payload?.to });
            flow.push(`${op}:${slug}`);
            return Promise.resolve(`Reshaped sandbox "${slug}".`);
        },
        runDeviceCommand: (hostId: string, command: string, ask?: { sandboxId?: string }) => {
            mirrorCalls.push({ hostId, command, sandboxId: ask?.sandboxId });
            flow.push(`${command}:${ask?.sandboxId ?? ``}`);
            return Promise.resolve(mirrorAnswer);
        },
        revokeSyncDevice: (machine: string) => {
            revokeCalls.push(machine);
            return Promise.resolve();
        },
        runDeviceAgentFlow: (hostId: string, op: string, payload?: { onLine?: (line: string) => void }) => {
            agentCalls.push({ hostId, op });
            payload?.onLine?.(`Downloading the current agent…`);
            return agentAnswer(hostId);
        },
    };
});
// Reconnecting an unreachable machine mints a credential rather than running anything, so the pairing door is
// recorded, not opened: which machine this page asked a command for is the whole of what it decides.
const pairingsAsked: string[] = [];
jest.doMock(`../../../models/sandbox/devices/usePeerConnect`, () => ({
    // The door's own descriptor is real, so the dialog is mounted on the same one the app opens.
    ...usePeerConnectOriginal,
    usePeerConnect: () => ({
        // No phone is paired here: the board's phone rows read this roster and draw nothing for it.
        peers: ref([]),
        peerFor: () => undefined,
        rosterNotice: ref(undefined),
        pairToken: ref(`pair_abc`),
        minting: ref(false),
        error: ref(undefined),
        connect: (id: string) => {
            pairingsAsked.push(id);
            return Promise.resolve();
        },
        refresh: () => Promise.resolve(),
        close: () => {},
    }),
}));
// The reader's tier, and the two flags this page could read off it, derived as the real hook derives them. Pairing a
// machine and revoking another device's access are maintainer and up at the daemon (its operating gate, `ownerDenied`),
// so a maintainer who is not the owner is the reader that tells the two flags apart.
const role = ref<MemberTier>(`owner`);
jest.doMock(`../../../client/sandbox/useTier`, () => ({
    useTier: () => ({
        canShip: computed(() => tierAtLeast(role.value, `maintainer`)),
        isOwner: computed(() => role.value === `owner`),
        isGuest: computed(() => role.value === `guest`),
    }),
}));
// sandboxKey is reached at module eval by the real useDevices, so it's mocked here too.
// Which sandbox is serving the page, by the hostname of its daemon: what marks a row as "the one you're using".
const daemon = ref<string | undefined>();
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ daemonUrl: daemon, sandboxes: ref([]), activeSandboxId, active: ref(undefined) }),
    sandboxKey: (name: string) => [name],
}));
// The release this sandbox knows about.
const latest = ref<string | undefined>(`1.183.0`);
jest.doMock(`../../../models/sandbox/useSandboxVersion`, () => ({ useSandboxVersion: () => ({ latest }) }));
// The owner's per-device switches, so a row can say "Manage sandboxes is off" before a click; mocked since the
// real hook needs vue-query's injected client.
const capabilities = ref<{ id: string; kind: string; config: Record<string, string> }[]>([]);
jest.doMock(`../../../models/capabilities/useCapabilities`, () => ({ useCapabilities: () => ({ capabilities }) }));
// ContainerHealthCard needs the active sandbox's boot report, which this file's useSandbox stub omits.
jest.doMock(`./health/ContainerHealthCard.vue`, () => ({ default: defineComponent({ render: () => null }) }));
// Adding a device and syncing a folder to one are dialogs with suites of their own (add/AddDevice.test.ts,
// sync/SyncFolderDialog.test.ts); what this view decides is when each opens, and on what.
const WINDOWS = { id: `windows`, kind: `device`, name: `Windows PC`, category: `devices`, description: ``, fields: [] };
const started: unknown[] = [];
const mayAdd = ref(true);
jest.doMock(`./add/useAddDevice`, () => ({
    useAddDevice: () => ({ mayAdd, kinds: ref([WINDOWS]), start: (kind?: { id: string }) => started.push(kind?.id ?? `any`) }),
}));
jest.doMock(`./add/AddDeviceDialog.vue`, () => ({ default: defineComponent({ render: () => null }) }));
jest.doMock(`./sync/SyncFolderDialog.vue`, () => ({
    default: defineComponent({
        props: { open: Boolean, on: { type: String, required: false } },
        render() {
            return this.open ? h(`p`, `sync dialog for ${this.on ?? `any computer`}`) : null;
        },
    }),
}));
jest.doMock(`../access/ControlTokensSection.vue`, () => ({ default: defineComponent({ render: () => null }) }));
// A machine's Sound and Camera parts load when pressed, which these never are; a watching session's page is the tab's own,
// and its models are models/sandbox/camera/, tested there.
jest.doMock(`./camera/WatchingSession.vue`, () => ({ default: defineComponent({ render: () => null }) }));
// The machine's ports count who is hearing or seeing through it now, read off the sandbox's live watches: streams this
// bare app has no daemon for, so no one is.
jest.doMock(`../../../models/sandbox/audio/listeningWatch`, () => ({ useListening: () => ref(undefined) }));
jest.doMock(`../../../models/sandbox/camera/watchingWatch`, () => ({ useWatching: () => ref(undefined) }));
// Which machine is on screen lives in the URL, so the harness carries a real (reactive) one: the tab reads
// `?device=`, and its own auto-select writes it back through `replace`.
const route = reactive<{ query: Record<string, string> }>({ query: {} });
const navigate = (to: RouteLocationRaw): void => {
    const asked = typeof to === `string` ? undefined : to.query;
    // `?device=` is the only param the tab reads, and it is always a string.
    route.query = Object.fromEntries(Object.entries(asked ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === `string`));
};
jest.doMock(`vue-router`, () => ({
    ...vueRouterOriginal,
    useRoute: () => route as never,
    useRouter: () => ({ push: navigate, replace: navigate }) as never,
    RouterLink: RouterLinkStub as never,
}));

// This sandbox's runners on a machine; mocked since the real hook is a vue-query read this bare app has no
// client for.
// How adding a runner goes on the machine, swapped by a test that has to leave one running.
let createRunnerFlow: (onLine?: (line: string) => void) => Promise<string> = () => Promise.resolve(`made`);
jest.doMock(`../../../models/sandbox/devices/useRunners`, () => ({
    useRunners: () => ({ runners: ref([]), ready: ref([]), isLoading: ref(false), refetch: () => {} }),
    createRunner: (_host: string, _name: string, onLine?: (line: string) => void) => createRunnerFlow(onLine),
    removeRunner: () => Promise.resolve(`removed`),
    forgetRunner: () => Promise.resolve(),
    // <DeviceRunners> names both; bun links an ESM import against exactly what this factory returns.
    updateRunner: () => Promise.resolve(`updated`),
    syncRunnerSettings: () => Promise.resolve(),
}));

const { boardRoute, deviceRoute } = await import("../../../models/sandbox/devices/deviceLinks");
const { manageDeviceSandbox: sendVerb } = await import("../../../models/sandbox/devices/useDevices");

// The sandbox runs a batch (deviceBatchRun.ts): this one runs each sandbox's op through the same recorder a single verb
// goes through, so `verbCalls` reads a batch as it reads a row. Each request it was sent is
// kept; on a daemon from before the batch the page runs the ops itself.
const batchesAsked: DeviceBatchAsk[] = [];
const daemonBatches = {
    start: async (ask: DeviceBatchAsk) => {
        batchesAsked.push(ask);
        async function* lines(): AsyncGenerator<DeviceBatchLine> {
            yield { kind: `begun`, batch: { batchId: `b1`, ...ask, startedAt: 0 } };
            for (const [index, slug] of ask.slugs.entries()) {
                yield { kind: `started`, slug, index, count: ask.slugs.length };
                yield { kind: `settled`, slug, message: await sendVerb(ask.id, slug, ask.op) };
            }
            yield { kind: `done`, settled: ask.slugs, refused: [] };
        }
        // As the typed client hands a stream over: one line per pull.
        const said = lines();
        return new AsyncIteratorClass<DeviceBatchLine, unknown, void>(
            async () => {
                const next = await said.next();
                return next.done === true ? { done: true, value: undefined } : { done: false, value: next.value };
            },
            async () => undefined,
        );
    },
};
// The page reaches the sandbox on screen through its plain client, whose batches are answered above.
const realSandboxRpc = { ...(await import("../../../client/sandbox/sandboxRpc")) };
// allow(editor-module-mock): a batch press runs through the plain client of the sandbox on screen; only its daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ deviceBatches: daemonBatches }) }));
const { setDaemonRoutes } = await import("../../../client/sandbox/useDaemonRoutes");
const { rpcKey } = await import("../../../lib/queryKeys");
const { devicesWorking } = await import("../../../models/sandbox/devices/work/deviceWork");
const { queryClient } = await import("../../../lib/queryPersistence");
const { forgetOperations } = await import("../../../workbench/operations/operations");
const { default: SandboxDevices } = await import("./SandboxDevices.vue");

let app: App | undefined;
// A second mount retires the first: a leaked app stays subscribed to `devices` and re-renders against DOM
// afterEach already emptied.
const mount = (rows: Device[], at: Record<string, string> = {}): HTMLElement => {
    app?.unmount();
    document.body.innerHTML = ``;
    // What the last test left the board narrowed to is kept, as a reader's is.
    localStorage.clear();
    // A mount is an arrival at the tab; `at` is the deep link it arrived on.
    route.query = { ...at };
    devices.value = rows.map(listedDevice);
    // A mount is also a reading landing, which is the clock every row is judged against.
    readAt.value = Date.now();
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxDevices) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    // The confirmation dialogs are PrimeVue Dialogs and read the plugin's config while rendering.
    app.use(PrimeVue);
    app.mount(el);
    return el;
};

// The page draws the computer once and opens one part of it at a time beside the picture: a sandbox by pressing its
// line, whether it runs here or only its files are kept here, any other part by the address the picture writes.
const openTile = async (el: HTMLElement, name: string): Promise<void> => {
    const line = el.querySelector<HTMLButtonElement>(`:is([data-map-tile], [data-map-kept])[aria-label="${name}"]`);
    expect(line).toBeInstanceOf(HTMLElement);
    line?.click();
    await nextTick();
};
const openPart = async (part: string): Promise<void> => {
    route.query = { ...route.query, part };
    await nextTick();
};
// A machine by the address its board card links to, and the board again.
const select = async (key: string): Promise<void> => {
    navigate(deviceRoute(key));
    await nextTick();
};
const showBoard = async (): Promise<void> => {
    navigate(boardRoute());
    await nextTick();
};

// Everything on screen, the teleported dialogs and menus included (both mount past `el`).
const everything = (): string => document.body.textContent ?? ``;
const words = (el: Element): string => (el.textContent ?? ``).trim();
const labels = (el: HTMLElement): string[] => [...el.querySelectorAll(`button, a`)].map(words);
const rowButton = (el: HTMLElement, label: string): HTMLButtonElement | undefined => [...el.querySelectorAll(`button`)].find((control) => words(control) === label);
// A dialog's button teleports past the page's own, so the last match is the dialog's.
const dialogButton = (label: string): HTMLButtonElement | undefined => [...document.body.querySelectorAll(`button`)].findLast((control) => words(control) === label);
// The open menu's rows by label, without the quiet line some carry under it.
const menuRows = (): { label: string; row: HTMLAnchorElement }[] =>
    [...document.body.querySelectorAll<HTMLAnchorElement>(`.p-contextmenu a`)].map((row) => ({ label: (row.querySelector(`.flex-col > span`)?.textContent ?? row.textContent ?? ``).trim(), row }));
// Opens a menu by its button's selector and answers its rows' labels, or presses the one named.
const openMenu = async (el: HTMLElement, control: string): Promise<string[]> => {
    el.querySelector<HTMLButtonElement>(control)?.click();
    await nextTick();
    return menuRows().map(({ label }) => label);
};
const pressRow = async (el: HTMLElement, control: string, label: string): Promise<void> => {
    await openMenu(el, control);
    menuRows().find((each) => each.label === label)?.row.click();
    await nextTick();
};
// The open sandbox's ⋯, and the computer's own.
const CARD = `section[aria-label] button[aria-label="More actions"]`;
const MACHINE = `button[data-machine-menu]`;
// The selection's tick boxes, not the page's switches (remote access's, drawn as checkbox inputs with the switch role).
const boxes = (el: HTMLElement): HTMLInputElement[] => [...el.querySelectorAll<HTMLInputElement>(`input[type="checkbox"]:not([role="switch"])`)];
// Select, then the box over the list that ticks every row it can.
const tickAll = async (el: HTMLElement): Promise<void> => {
    rowButton(el, `Select`)?.click();
    await nextTick();
    boxes(el)[0]?.click();
    await nextTick();
};
// A press is a chain of awaits, and a tick only flushes what is already queued: this runs the queue out.
const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn += 1) {
        await nextTick();
    }
};

afterEach(() => {
    route.query = {};
    latest.value = `1.183.0`;
    createRunnerFlow = () => Promise.resolve(`made`);
    capabilities.value = [];
    role.value = `owner`;
    daemon.value = undefined;
    for (const calls of [mirrorCalls, verbCalls, batchesAsked, flow, agentCalls, revokeCalls, withdrawn, pairingsAsked, startedTurns]) {
        calls.length = 0;
    }
    setDaemonRoutes(undefined);
    agentAnswer = () => Promise.resolve(AGENT_UPDATED);
    cardless.value = [];
    mirrorAnswer = { ok: true, message: `Port mirroring OFF for: work-abc` };
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    // Work in flight on a machine outlives the page by design, so it would outlive the test too.
    forgetOperations();
});

type Report = NonNullable<Device[`report`]>;
const report = (over: Partial<Report> = {}): Report => ({
    hostname: `rog`,
    os: `linux`,
    pairings: [],
    ports: [],
    agent: { running: true, installed: `1.183.0` },
    capturedAt: Date.now(),
    ...over,
});
const container = (slug: string, running = true) => ({ slug, container: `intentic-sandbox-${slug}`, running, image: `ghcr.io/intentic/sandbox:2.3.1` });
// A connected Linux computer running one sandbox: the shape most cases below vary.
const managed = (over: Partial<Device> = {}): Device => ({
    key: `rog`,
    label: `rog`,
    platform: `linux`,
    hostId: `host-1`,
    online: true,
    sandboxes: [container(`work`)],
    report: report(),
    ...over,
});
const synced = (sandboxId: string, over: Partial<Report[`pairings`][number]> = {}): Report[`pairings`][number] => ({
    sandboxId,
    mode: `sync`,
    localDir: `/home/ada/${sandboxId}`,
    mutagenStatus: `watching`,
    ...over,
});
// The same computer syncing that sandbox's files and mirroring one of its ports.
const mirrored = (over: Partial<Device> = {}, pairing: Partial<Report[`pairings`][number]> = {}): Device =>
    managed({
        sync: paired(),
        report: report({ pairings: [synced(`work`, { mirroring: `on`, ...pairing })], ports: [{ port: 5173, host: `127.0.0.1`, sandboxId: `work`, state: `mirrored` }] }),
        ...over,
    });
// One it runs and one it only holds the files of, because that sandbox lives somewhere else.
const holdings = (): Device => mirrored({ sandboxes: [container(`work-a`)], report: report({ pairings: [synced(`work-a`), synced(`work-b`)] }) });
const threeRows = (): Device => managed({ sandboxes: [container(`one`), container(`two`), container(`three`, false)] });
// The same machine without a device connection: only its desktop sync enrollment.
const syncOnly = (over: Partial<Device> = {}): Device => mirrored({ hostId: undefined, online: undefined, sandboxes: undefined, ...over });

const granted = (): void => {
    capabilities.value = [{ id: `host-1`, kind: `device`, config: { platform: `linux`, shell: `on`, sandboxes: `on` } }];
};

// Minting a pairing, cutting a device off and withdrawing a key are the daemon's maintainer floor: below it none is offered.
describe(`what a maintainer may do and a writer may not`, () => {
    const asleep = (): Device => managed({ hostId: `host-rog`, online: false, gap: `offline`, sandboxes: undefined, report: undefined });

    it.each([`owner`, `maintainer`] as const)(`lets the %s reconnect a machine, revoke its access and remove a leftover key`, async (tier) => {
        role.value = tier;
        const offline = mount([asleep()]);
        [...offline.querySelectorAll(`button`)].find((control) => words(control).includes(`Reconnect`))?.click();
        await nextTick();
        expect(pairingsAsked).toEqual([`host-rog`]);

        cardless.value = [{ id: `old-desk`, card: `old-desk`, environment: `native` }];
        const el = mount([mirrored()]);
        rowButton(el, `Remove`)?.click();
        await nextTick();
        expect(withdrawn).toEqual([`old-desk`]);

        await pressRow(el, MACHINE, `Revoke this device's access`);
        expect(revokeCalls).toEqual([]);
        dialogButton(`Revoke access`)?.click();
        await nextTick();
        expect(revokeCalls).toEqual([`laptop`]);
    });

    it(`offers a writer none of them`, async () => {
        role.value = `writer`;
        expect(labels(mount([asleep()]))).not.toContain(`Reconnect`);
        cardless.value = [{ id: `old-desk`, card: `old-desk`, environment: `native` }];
        const el = mount([mirrored()]);
        expect(rowButton(el, `Remove`)).toBeUndefined();
        expect(await openMenu(el, MACHINE)).not.toContain(`Revoke this device's access`);
    });

    // The revoke is this sandbox's own door, so it needs no connection to the machine.
    it(`revokes a device that has no connection to run commands on`, async () => {
        expect(await openMenu(mount([syncOnly()]), MACHINE)).toContain(`Revoke this device's access`);
    });
});

it(`names the switch a connected device is missing before anything is clicked`, () => {
    capabilities.value = [{ id: `host-1`, kind: `device`, config: { platform: `linux`, shell: `on` } }];
    expect(labels(mount([managed()]))).toContain(`Open its permissions`);
});

it(`offers each version the machine kept behind Roll back, and sends the image of the one chosen`, async () => {
    granted();
    const kept = [
        { image: `intentic-sandbox:kept-1`, version: `1.315.0` },
        { image: `intentic-sandbox:kept-2`, version: `1.314.0` },
    ];
    const el = mount([
        managed({
            facts: { os: `linux`, arch: `x64`, shell: `bash`, home: `/home/dev`, roots: [], features: [`set-shape`, `rollback-to`] },
            sandboxes: [{ ...container(`work`), version: `1.316.0`, rollbackTargets: kept }],
        }),
    ]);
    await pressRow(el, CARD, `Roll back`);
    expect(menuRows().map(({ label }) => label)).toEqual(expect.arrayContaining([`1.315.0`, `1.314.0`]));
    menuRows().find(({ label }) => label === `1.314.0`)?.row.click();
    await nextTick();
    expect(everything()).toContain(`Roll work back to 1.314.0?`);
    dialogButton(`Roll back`)?.click();
    await nextTick();
    expect(verbCalls).toEqual([{ hostId: `host-1`, slug: `work`, op: `rollback`, to: `intentic-sandbox:kept-2` }]);
});

describe(`the Resources form`, () => {
    const GIB = 1024 ** 3;
    const shape = { memoryGib: 12, cpus: 4, privileged: false, gpu: false };
    // Capped at 12 GiB and 4 cores by its owner, and privileged only because the approved environment demands it.
    const open = async (over: { features?: string[]; resources?: object } = {}): Promise<HTMLInputElement> => {
        granted();
        const resources = { memoryBytes: 12 * GIB, cpus: 4, privileged: true, gpu: false, hostRuntime: [], overlayRuntime: [`--privileged`], shape, ...over.resources };
        const el = mount([
            managed({
                facts: { os: `Ubuntu`, arch: `x64`, shell: `bash`, home: `/home/ada`, roots: [], engine: { memoryBytes: 20 * GIB, cpus: 12 }, features: over.features ?? [`reshape-later`, `set-shape`] },
                sandboxes: [{ ...container(`work`), resources }],
            }),
        ]);
        await pressRow(el, CARD, `Resources…`);
        return document.body.querySelector<HTMLInputElement>(`input[aria-label="Memory cap in GiB"]`)!;
    };
    const type = async (field: HTMLInputElement, value: string): Promise<void> => {
        field.value = value;
        field.dispatchEvent(new Event(`input`));
        await nextTick();
    };

    // Whole, and the owner's own ask: the privilege the environment demands is not written into the owner's list.
    it.each([
        [`Apply now`, `now`],
        [`Save for next restart`, `nextRestart`],
    ])(`opens on the shape the sandbox runs with, and %s sends the whole shape`, async (press, when) => {
        const memory = await open();
        expect(memory.value).toBe(`12`);
        expect(document.body.querySelector(`input[aria-label="Run privileged"]`)).toHaveProperty(`disabled`, true);
        expect(dialogButton(press)?.disabled).toBe(true);
        await type(memory, `18`);
        dialogButton(press)?.click();
        await nextTick();
        expect(verbCalls).toEqual([{ hostId: `host-1`, slug: `work`, op: `set-shape`, shape: { ...shape, memoryGib: 18 }, when }]);
    });

    // An agent older than `set-shape` can save nothing, and is sent only what differs, now.
    it(`applies through the old reshape op on an agent older than set-shape`, async () => {
        const memory = await open({ features: [`reshape-later`], resources: { shape: undefined } });
        expect(dialogButton(`Save for next restart`)).toBeUndefined();
        await type(memory, `18`);
        dialogButton(`Apply`)?.click();
        await nextTick();
        expect(verbCalls).toEqual([{ hostId: `host-1`, slug: `work`, op: `reshape`, resources: { memoryGib: 18 } }]);
    });

    it(`opens on a shape saved for the next restart and applies it as it is`, async () => {
        const desired = { ...shape, memoryGib: 16 };
        expect((await open({ resources: { desired } })).value).toBe(`16`);
        expect(dialogButton(`Save for next restart`)?.disabled).toBe(true);
        dialogButton(`Apply now`)?.click();
        await nextTick();
        expect(verbCalls).toEqual([{ hostId: `host-1`, slug: `work`, op: `set-shape`, shape: desired, when: `now` }]);
    });
});

// Choosing between two edited copies is per-file judgement, so the remedy is a turn, on a machine that can be reached.
it(`hands a conflict to a turn that can reach both copies, and only where the machine answers`, () => {
    const conflict = { conflicts: 1, conflictedPaths: [{ path: `.claude/settings.json`, local: `modified` as const, sandbox: `modified` as const }] };
    const el = mount([mirrored({}, conflict)]);
    rowButton(el, `Fix with agent`)?.click();
    expect(startedTurns).toHaveLength(1);
    expect(startedTurns[0]).toContain(`.claude/settings.json`);
    expect(startedTurns[0]).toContain(`/home/ada/work`);

    const away = mount([mirrored({ online: false, gap: `offline` }, conflict)]);
    expect(everything()).toContain(`.claude/settings.json`);
    expect(labels(away)).not.toContain(`Fix with agent`);
});

describe(`the address of the page`, () => {
    const other = (): Device => syncOnly({ key: `other`, label: `other-pc`, sync: paired(`sync`, `other`), report: report({ hostname: `other` }) });

    // A machine that has been revoked, renamed or unpaired since the link was copied.
    it(`falls back to the board when it names a machine this sandbox doesn't hold`, async () => {
        mount([managed(), other()], { device: `ghost` });
        await nextTick();
        expect(route.query).toEqual({});
        expect(everything()).toContain(`other-pc`);
    });

    // Every place that speaks of a missing copy of the files leads here, asking for the dialog that makes one.
    it(`opens the sync dialog for a link that asks for it, and lets go of the question`, async () => {
        mount([managed(), other()], { sync: `new` });
        await nextTick();
        expect(everything()).toContain(`sync dialog for any computer`);
        expect(route.query).toEqual({});
    });

    it(`adds a device from the board, and offers one who may not only the ports`, async () => {
        started.length = 0;
        const el = mount([managed(), other()]);
        await nextTick();
        rowButton(el, `Add a device`)?.click();
        expect(started).toEqual([`any`]);

        mayAdd.value = false;
        await nextTick();
        expect(labels(el)).not.toContain(`Add a device`);
        rowButton(el, `Ports on my computer`)?.click();
        await nextTick();
        expect(everything()).toContain(`sync dialog for any computer`);
        mayAdd.value = true;
    });

    it(`offers what can be added in place of a board with nothing on it`, async () => {
        started.length = 0;
        const el = mount([]);
        await nextTick();
        el.querySelector<HTMLButtonElement>(`[data-device-kind="windows"]`)?.click();
        expect(started).toEqual([`windows`]);
    });

    it(`keeps the board to the machines a search matches, by a port number too`, async () => {
        const el = mount([mirrored(), other(), managed({ key: `spare`, label: `spare`, hostId: `host-2`, sandboxes: [] })]);
        const field = el.querySelector(`input`)!;
        field.value = `5173`;
        field.dispatchEvent(new Event(`input`));
        await nextTick();
        expect(words(el)).toContain(`rog`);
        expect(words(el)).not.toContain(`other-pc`);
    });
});

it(`draws a computer's tile as its name, with what it is made of on the hover`, async () => {
    // Two, since a board of one opens on its computer.
    const el = mount([
        managed({ facts: { os: `Ubuntu`, arch: `x64`, shell: `bash`, home: `/home/ada`, roots: [], engine: { memoryBytes: 20 * 1024 ** 3, cpus: 12 } } }),
        managed({ key: `away`, label: `away`, hostId: `host-2`, online: false, gap: `offline`, lastSeen: Date.now() - 6 * 60 * 60_000 }),
    ]);
    await nextTick();
    const [up, away] = [...el.querySelectorAll(`[data-device-tile]`)].map(words);
    expect(up).toMatch(/^rog/u);
    expect(up).not.toMatch(/GiB|cores|Ubuntu/u);
    expect(away).toContain(`6h`);
});

describe(`on a phone`, () => {
    beforeEach(() => (phone.value = true));
    afterEach(() => (phone.value = false));

    it(`keeps the board over a fleet of one, with no filter and no second face over its tile`, async () => {
        const el = mount([managed()]);
        await nextTick();
        expect(route.query).toEqual({});
        expect(el.querySelector(`[aria-label="Add a device"]`)).not.toBeNull();
        expect(labels(el)).not.toContain(`Placement`);
        expect(el.querySelector(`input`)).toBeNull();
    });

    it(`lists a computer as its name, and what it is made of only under About`, async () => {
        const el = mount([managed({ facts: { os: `Ubuntu`, arch: `x64`, shell: `bash`, home: `/home/ada`, roots: [], engine: { memoryBytes: 20 * 1024 ** 3, cpus: 12 } } })]);
        await nextTick();
        expect([...el.querySelectorAll(`[data-machine-row]`)].map(words)).toEqual([expect.stringMatching(/^rog/u)]);
        expect(words(el)).not.toMatch(/GiB|cores/u);

        await select(`host-1`);
        expect(words(el)).not.toMatch(/GiB|cores/u);
        expect(el.querySelector(`[data-about]`)).not.toBeNull();
        await openPart(`about`);
        expect(words(el)).toMatch(/GiB/u);
    });

    it(`shelves the computers that do not answer under the ones that do`, async () => {
        const el = mount([managed({ key: `away`, label: `away`, hostId: `host-2`, online: false, gap: `offline` }), managed()]);
        await nextTick();
        expect([...el.querySelectorAll(`[data-machine-row]`)].map((row) => words(row).slice(0, 3))).toEqual([`rog`, `awa`]);
        expect(words(el)).toContain(`Offline`);
    });

    it(`gives the computer and each part of it the screen in turn`, async () => {
        const el = mount([mirrored()], { device: `host-1` });
        await nextTick();
        expect(route.query).toEqual({ device: `host-1` });
        expect([...el.querySelectorAll(`[data-map-tile]`)].map(words)).toEqual([expect.stringMatching(/work$/u)]);

        await openPart(`sandbox:work`);
        expect(el.querySelector(`[data-map-tile]`)).toBeNull();
        expect(words(el)).toContain(`work`);
        // The folder's path and the address on that computer's own localhost are for a reader sitting at it.
        expect(words(el)).toContain(`Synced`);
        expect(words(el)).not.toMatch(/localhost|\/home\//u);
    });
});

// Opening this tab paints the list restored from the last visit before the first read lands: ageing that reading against
// the clock accused a machine that was answering perfectly of having gone quiet.
it(`accuses a machine of nothing on a reading held since an earlier visit`, async () => {
    const landed = Date.now() - 3 * 24 * 60 * 60_000;
    mount([
        mirrored({
            sync: { machine: `laptop`, mode: `sync`, seenAt: landed },
            report: report({ capturedAt: landed, agent: { running: true, installed: `1.183.0`, lastTickAt: landed } }),
        }),
    ]);
    readAt.value = landed + 1_000;
    await nextTick();
    expect(everything()).not.toMatch(/Last heard from|gone quiet|Agent stalled/u);

    // The same reading handed over now is a machine that really has stopped answering, and says so.
    readAt.value = Date.now();
    await nextTick();
    expect(everything()).toContain(`Last heard from`);
});

// Building a runner on somebody's laptop takes minutes, and the reader goes back to the board meanwhile: the page they
// return to must still be reading the build, hold its buttons, and then say how it ended.
it(`keeps a runner being added, its steps and then its answer, through leaving the machine's page and coming back`, async () => {
    let finish: ((said: string) => void) | undefined;
    createRunnerFlow = (onLine) => {
        onLine?.(`intentic: [pulling-image] pulling sandbox image ghcr.io/intentic/sandbox:stable (first run can take a minute)…`);
        return new Promise((resolve) => (finish = resolve));
    };
    const el = mount([managed()]);
    await openPart(`runners`);
    rowButton(el, `Add runner`)?.click();
    await nextTick();
    const name = el.querySelector<HTMLInputElement>(`input[type="text"]`)!;
    name.value = `omen`;
    name.dispatchEvent(new Event(`input`));
    await nextTick();
    rowButton(el, `Create`)?.click();
    await settle();

    await showBoard();
    expect(words(el)).not.toContain(`pulling sandbox image`);
    await select(`host-1`);
    await openPart(`runners`);
    expect(words(el)).toContain(`pulling sandbox image`);
    expect(rowButton(el, `Add runner`)?.disabled).toBe(true);

    await showBoard();
    finish?.(`Runner "omen" is up on this device and pairing with the sandbox that asked for it.`);
    await settle();
    await select(`host-1`);
    await openPart(`runners`);
    expect(words(el)).toContain(`It joins the list above once it has paired with this sandbox.`);
    expect(rowButton(el, `Add runner`)?.disabled).toBe(false);
});

// Bare, the machine's CLI acts on every sandbox it pairs: a row's press must travel with that row's sandbox, and a
// computer's own switch with none.
describe(`the file and port switches`, () => {
    it.each([
        [`Stop mirroring`, `mirror-off`],
        [`Pause syncing`, `sync-pause`],
    ])(`%s on a sandbox's menu names that sandbox to the machine`, async (press, command) => {
        await pressRow(mount([mirrored()]), CARD, press);
        expect(mirrorCalls).toEqual([{ hostId: `host-1`, command, sandboxId: `work` }]);
    });

    it.each([
        [`Files`, `Pause all`, `sync-pause`],
        [`Ports`, `Turn all off`, `mirror-off`],
    ])(`the computer's %s switch acts on every sandbox it pairs`, async (half, press, command) => {
        const el = mount([holdings()]);
        [...el.querySelectorAll<HTMLButtonElement>(`button[aria-haspopup="menu"]`)].find((control) => words(control).startsWith(half))?.click();
        await nextTick();
        menuRows().find(({ row }) => words(row).startsWith(press))?.row.click();
        await nextTick();
        expect(mirrorCalls).toEqual([{ hostId: `host-1`, command, sandboxId: undefined }]);
    });

    // No button that would only ever refuse: no session, no folder, or no connection to send it over.
    it.each<[string, Device, string[], string[]]>([
        [`paused`, mirrored({}, { paused: true, mirroring: `off` }), [`Resume syncing`, `Start mirroring`, `Unpair`], [`Pause syncing`, `Stop mirroring`]],
        [`ports only`, mirrored({ sync: paired(`mirror`) }, { mode: `mirror`, localDir: undefined, mutagenStatus: undefined }), [`Stop mirroring`], [`Pause syncing`]],
        [`without a sync session`, mirrored({}, { mutagenStatus: undefined }), [`Unpair`], [`Pause syncing`]],
        [`on a device it cannot command`, syncOnly(), [], [`Pause syncing`, `Stop mirroring`, `Unpair`]],
    ])(`offers what a pairing %s can do`, async (_state, device, offered, withheld) => {
        const verbs = await openMenu(mount([device]), CARD);
        expect(verbs).toEqual(expect.arrayContaining(offered));
        expect(verbs.filter((verb) => withheld.includes(verb))).toEqual([]);
    });

    it(`keeps the machine's words when it declines`, async () => {
        mirrorAnswer = { ok: false, message: `Turn on "Run commands" for this device.` };
        const el = mount([mirrored()]);
        await pressRow(el, CARD, `Stop mirroring`);
        await settle();
        expect(words(el)).toContain(`Turn on "Run commands" for this device.`);
    });

    // Ends a pairing only a fresh one-liner remakes.
    it(`asks before unpairing, then tells the machine to do it`, async () => {
        await pressRow(mount([mirrored()]), CARD, `Unpair`);
        expect(mirrorCalls).toEqual([]);
        dialogButton(`Unpair`)?.click();
        await nextTick();
        expect(mirrorCalls).toEqual([{ hostId: `host-1`, command: `sync-unpair`, sandboxId: `work` }]);
    });
});

describe(`removing`, () => {
    beforeEach(granted);

    // A container removed on its own leaves an enrollment pointing at nothing, so Remove is both halves.
    it(`takes the container and the pairing together, and names each before it does`, async () => {
        await pressRow(mount([holdings()]), CARD, `Remove`);
        expect(flow).toEqual([]);
        expect(everything()).toContain(`1 sandbox is deleted on rog`);
        expect(everything()).toContain(`1 sandbox stops syncing and mirroring ports`);
        dialogButton(`Remove`)?.click();
        await settle();
        expect(flow).toEqual([`remove:work-a`, `sync-unpair:work-a`]);
    });

    it(`ends the pairing alone on a sandbox this machine does not run`, async () => {
        const el = mount([holdings()]);
        await openTile(el, `work-b`);
        await pressRow(el, CARD, `Remove`);
        await waitFor(() => expect(everything()).toContain(`Remove work-b from rog?`));
        expect(everything()).not.toContain(`deleted on rog`);
        dialogButton(`Remove`)?.click();
        await settle();
        expect(flow).toEqual([`sync-unpair:work-b`]);
    });

    // It takes down the daemon that would have carried the unpair, so the unpair goes first.
    it(`unpairs before removing the sandbox that is serving the page`, async () => {
        daemon.value = `https://work-a.example.com`;
        await pressRow(mount([holdings()]), CARD, `Remove`);
        expect(everything()).toContain(`This is the sandbox you are using right now`);
        dialogButton(`Remove`)?.click();
        await settle();
        expect(flow).toEqual([`sync-unpair:work-a`, `remove:work-a`]);
    });
});

describe(`a batch over the ticked rows`, () => {
    beforeEach(granted);

    it(`removes several sandboxes on one press, each by the halves it has`, async () => {
        const el = mount([holdings()]);
        await tickAll(el);
        expect(words(el)).toContain(`2 selected`);
        rowButton(el, `Remove`)?.click();
        await nextTick();
        expect(everything()).toContain(`1 sandbox is deleted on rog`);
        expect(everything()).toContain(`2 sandboxes stop syncing`);
        dialogButton(`Remove`)?.click();
        await settle();
        expect(flow.toSorted()).toEqual([`remove:work-a`, `sync-unpair:work-a`, `sync-unpair:work-b`]);
    });

    // Removing the sandbox serving this page takes the connection down, abandoning every row still queued behind it.
    it(`keeps the sandbox you are using out of it`, async () => {
        daemon.value = `https://work-a.example.com`;
        const el = mount([mirrored({ sandboxes: [container(`work-a`)], report: report({ pairings: [synced(`work-a`), synced(`work-b`), synced(`work-c`)] }) })]);
        await tickAll(el);
        expect(words(el)).toContain(`2 selected`);
        await openTile(el, `work-a`);
        expect(words(el)).toContain(`2 selected`);
        expect([...el.querySelectorAll(`section[aria-label]`)].map((card) => card.getAttribute(`aria-label`))).toEqual([`work-b`, `work-c`]);
    });

    // The sandbox runs it, as one request, so a closed tab does not stop the batch after the first.
    // compat(daemon<1.454.0): a daemon without the batch routes is sent each sandbox's op from the page instead.
    it.each([
        [`as one request`, undefined, [{ id: `host-1`, op: `stop`, slugs: [`one`, `two`] }]],
        [`one by one to a daemon from before the batch`, SANDBOX_ROUTE_NAMES.filter((name) => !name.startsWith(`deviceBatches.`)), []],
    ])(`stops every ticked running sandbox, sent %s`, async (_how, routes, asked) => {
        setDaemonRoutes(routes);
        const el = mount([threeRows()]);
        await tickAll(el);
        rowButton(el, `Stop 2`)?.click();
        await waitFor(() => expect(words(el)).toContain(`rog: 2 sandboxes stopped.`));
        expect(batchesAsked).toMatchObject(asked);
        expect(flow).toEqual([`stop:one`, `stop:two`]);
        expect(words(el)).not.toContain(`selected`);
    });

    // An update takes each sandbox offline while it restarts.
    it(`asks before updating several`, async () => {
        const el = mount([threeRows()]);
        await tickAll(el);
        rowButton(el, `Update`)?.click();
        await nextTick();
        expect(verbCalls).toEqual([]);
        dialogButton(`Update`)?.click();
        await waitFor(() => expect(flow.toSorted()).toEqual([`update:one`, `update:three`, `update:two`]));
    });
});

// Windows and the WSL distro on it answer as two devices, each its own agent and socket, and are one computer: one engine,
// one card, one set of disks.
describe(`the picture of a computer`, () => {
    // One group of the box, from its heading to the next: what it says of itself, and the names under it.
    const group = (el: HTMLElement, heading: string): string => {
        const [, rest = ``] = words(el).split(heading);
        return rest;
    };

    it(`keeps the runners out of the sandboxes, and says whose each one is`, async () => {
        const runner = { ...container(`runner-omen`), name: `omen`, runnerOf: { url: `https://sandbox-other.example`, name: `studio` } };
        const el = mount([managed({ sandboxes: [runner] })]);
        await nextTick();
        expect(group(el, `Sandboxes`)).toMatch(/^\s*none/u);
        expect(group(el, `Runners`)).toMatch(/^\s*1.*omen.*for studio/su);
    });

    it(`does not say a computer runs none when it never listed what it runs`, async () => {
        const el = mount([managed({ sandboxes: undefined })]);
        await nextTick();
        expect(group(el, `Sandboxes`)).toMatch(/^\s*not reported/u);
    });
});

describe(`a PC and the distro on it`, () => {
    const windowsSide = (): Device =>
        managed({
            hostId: `rog`,
            platform: `windows`,
            facts: { os: `Microsoft Windows 11 Home`, arch: `x64`, shell: `PowerShell 7`, home: `C:\\Users\\radar`, roots: [], hostname: `rog`, wslDistros: [`Arch`, `Ubuntu`, `docker-desktop`] },
            report: report({ os: `win32` }),
        });
    const distroSide = (): Device =>
        managed({
            key: `rog:wsl`,
            label: `rog::wsl:Arch`,
            hostId: `rog::wsl:Arch`,
            sync: paired(`sync`, `rog`),
            facts: { os: `Arch Linux`, arch: `x64`, shell: `/usr/bin/zsh`, home: `/home/radarsu`, roots: [], hostname: `rog`, wsl: { distro: `Arch` } },
            report: report({ wsl: { distro: `Arch` }, pairings: [synced(`work`)] }),
        });

    beforeEach(() => {
        latest.value = `1.186.0`;
        capabilities.value = [{ id: `rog`, kind: `device`, config: { platform: `windows`, shell: `on`, sandboxes: `on` } }];
    });

    it(`is one machine: the sandbox once, one update, and only the distro with no connection yet offered one`, async () => {
        const el = mount([distroSide(), windowsSide()]);
        await nextTick();
        expect(el.querySelectorAll(`[data-map-tile]`)).toHaveLength(1);
        expect(labels(el).filter((label) => label === `Update agent`)).toHaveLength(1);
        expect(labels(el).filter((label) => label === `Connect`)).toHaveLength(1);
        expect(words(el)).toContain(`Ubuntu`);
        // Docker Desktop's own distro is listed by `wsl -l` but is no environment of the PC.
        expect(words(el)).not.toContain(`docker-desktop`);
    });

    it(`sends a container verb through the Windows door and a folder verb through the distro's`, async () => {
        const el = mount([distroSide(), windowsSide()]);
        await nextTick();
        await openTile(el, `work`);
        rowButton(el, `Stop`)?.click();
        await nextTick();
        expect(verbCalls.map((call) => call.hostId)).toEqual([`rog`]);
        // The card's ⋯ waits out the stop, as every verb on the page does while one is under way.
        await waitFor(() => expect(el.querySelector<HTMLButtonElement>(CARD)?.disabled).toBe(false));
        await pressRow(el, CARD, `Pause syncing`);
        expect(mirrorCalls).toEqual([{ hostId: `rog::wsl:Arch`, command: `sync-pause`, sandboxId: `work` }]);
    });

    // The machine detaches the update and the call returns at once with nothing said, while the agent is still a minute
    // from coming back: the board and the page must both come back to the run, and only the machine read back ends it.
    it(`keeps an agent update going after its page is left, and holds its button when the page is back`, async () => {
        agentAnswer = () => Promise.resolve({ message: undefined, settled: false });
        const el = mount([distroSide(), windowsSide()]);
        await nextTick();
        const machine = route.query[`device`] ?? ``;
        rowButton(el, `Update agent`)?.click();
        await settle();
        expect(agentCalls).toEqual([{ hostId: `rog`, op: `upgrade` }]);
        expect(devicesWorking()).not.toBeUndefined();

        await showBoard();
        expect(words(el)).toContain(`Waiting for its agent to come back…`);
        await select(machine);
        expect(labels(el)).not.toContain(`Update agent`);
        expect(labels(el)).not.toContain(`Restart agent`);

        const back = (device: Device): Device => ({
            ...device,
            report: { ...device.report!, agent: { running: true, build: `1.186.0`, installed: `1.186.0` }, capturedAt: Date.now() + 1_000 },
        });
        queryClient.setQueryData(rpcKey(`system.devices`), { devices: [back(distroSide()), back(windowsSide())].map(listedDevice) });
        await settle();
        expect(devicesWorking()).toBeUndefined();
        expect(words(el)).toContain(`Update finished`);
    });
});

// The press has to end somewhere a reader can see: the concern's strip becomes the run, then says what was done, with the
// question it answered (its count is the reading from before the press) not asked again beside the answer.
it(`turns "Unlink them" into the run it started, and says plainly when it is done`, async () => {
    granted();
    const links = { total: 7, unreachable: 5, unreachableSince: Date.now() - 7 * 3_600_000 };
    const el = mount([managed({ facts: { os: `Ubuntu`, arch: `x64`, shell: `bash`, home: `/home/ada`, roots: [], links } })]);
    await openPart(`side:rog`);
    rowButton(el, `Unlink them`)?.click();
    await settle();
    expect(agentCalls).toEqual([{ hostId: `host-1`, op: `forget-unreachable` }]);
    expect(words(el)).toContain(`Unlinked 5 removed sandboxes`);
    expect(words(el)).not.toContain(`Still linked to`);
});
