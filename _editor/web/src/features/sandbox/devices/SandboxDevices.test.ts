// jsdom because the subject is what a row puts on screen, not the derivation behind it (see deviceFacts.test.ts).
import "@intentic/testing/dom";
import { listedDevice } from "../../../testing/listedDevice";
import type { CardlessHost, Device, SharedIdentity } from "@intentic/sandbox-contract/schemas/devices";
import { type MemberTier, tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import type { RouteLocationRaw } from "vue-router";
import PrimeVue from "primevue/config";
import { groupNeedsAttention, groupSummary, menuVerbs, primaryVerb, sandboxGroups, tipText, type TooltipValue } from "@intentic/ui";
import { waitFor, advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type App, computed, createApp, defineComponent, h, nextTick, reactive, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import * as sandboxContractOriginal from "@intentic/sandbox-contract/schemas/devices";
import * as vueRouterOriginal from "vue-router";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import * as usePeerConnectOriginal from "../../../models/sandbox/devices/usePeerConnect";
import * as useDevicesOriginal from "../../../models/sandbox/devices/useDevices";
import type { DeviceBatchAsk, DeviceBatchLine } from "@intentic/sandbox-contract/schemas/device-batches";
import { AsyncIteratorClass } from "@orpc/client";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";

// Import chain touches the app's environment and a media query at module eval; jsdom covers both (see
// daemonRestart.test.ts).

// One desktop-sync enrollment on a row: which half it holds, and a live `seenAt` so rows read as active by
// default.
const paired = (mode: `sync` | `mirror` = `sync`, machine = `laptop`): Device[`sync`] => ({ machine, mode, seenAt: Date.now() });

const devices = ref<Device[]>([]);
// Device keys no card holds, which the daemon lists beside the rows, and the ones this page was asked to withdraw.
const cardless = ref<CardlessHost[]>([]);
const withdrawn: string[] = [];
// Connections live at once under one machine identity, which the daemon lists beside the rows too.
const identities = ref<SharedIdentity[]>([]);
// When the list landed here: the clock every row's freshness is judged against, set by `mount` below.
const readAt = ref(Date.now());
// The first read, not the ten-second poll; tests below assume the list has already arrived.
const devicesLoading = ref(false);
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
const verbCalls: { hostId: string; slug: string; op: string; resources?: unknown; shape?: unknown; when?: string; to?: string }[] = [];
let holdVerb = false;
let releaseVerb: (() => void) | undefined;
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
            sharedIdentities: identities,
            readAt,
            loaded: computed(() =>
                devicesLoading.value
                    ? { state: `waiting`, since: 0, retry: undefined }
                    : { state: `ready`, data: devices.value, refreshing: false, refreshError: undefined },
            ),
            refetch: () => {},
        }),
        withdrawDeviceKey: (id: string) => {
            withdrawn.push(id);
            cardless.value = cardless.value.filter((key) => key.id !== id);
            return Promise.resolve();
        },
        manageDeviceSandbox: (hostId: string, slug: string, op: string, payload?: { resources?: unknown; shape?: unknown; when?: string; to?: string }) => {
            const call: (typeof verbCalls)[number] = {
                hostId,
                slug,
                op,
                ...(payload?.resources === undefined ? {} : { resources: payload.resources }),
                ...(payload?.shape === undefined ? {} : { shape: payload.shape }),
                ...(payload?.when === undefined ? {} : { when: payload.when }),
            };
            // The kept version a rollback goes to, when the row's choice named one.
            if (payload?.to !== undefined) {
                call.to = payload.to;
            }
            verbCalls.push(call);
            flow.push(`${op}:${slug}`);
            const answer = `Reshaped sandbox "${slug}".`;
            return holdVerb
                ? new Promise<string>((resolve) => {
                      releaseVerb = () => resolve(answer);
                  })
                : Promise.resolve(answer);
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
// The account's sandbox list: what a container's row is named from, matched by the first label of each daemon URL.
const account = ref<{ name: string; daemonUrl: string | null }[]>([]);
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ daemonUrl: daemon, sandboxes: account, activeSandboxId }),
    sandboxKey: (name: string) => [name],
}));
// The release this sandbox knows about; mocked like useDevices since the subject is what a row says, and
// staleness is part of that.
const latest = ref<string | undefined>(`1.183.0`);
jest.doMock(`../../../models/sandbox/useSandboxVersion`, () => ({ useSandboxVersion: () => ({ latest }) }));
// The owner's per-device switches, so a row can say "Manage sandboxes is off" before a click; mocked since the
// real hook needs vue-query's injected client.
const capabilities = ref<{ id: string; kind: string; config: Record<string, string> }[]>([]);
jest.doMock(`../../../models/capabilities/useCapabilities`, () => ({ useCapabilities: () => ({ capabilities }) }));
// ContainerHealthCard needs the active sandbox's boot report, which this file's useSandbox stub omits.
jest.doMock(`./health/ContainerHealthCard.vue`, () => ({ default: defineComponent({ render: () => null }) }));
jest.doMock(`./sync/DesktopSyncCard.vue`, () => ({ default: defineComponent({ render: () => null }) }));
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

// Counts how often the list re-derives, through the one function every row's derivation passes through
// (agentStalled).
let derivations = 0;
// Taken before the mock: the namespace reflects the mock once it is installed, so the wrapper would call itself.
const realAgentStalled = sandboxContractOriginal.agentStalled;
jest.doMock(`@intentic/sandbox-contract/schemas/devices`, () => ({
    ...sandboxContractOriginal,
    agentStalled: ((...args: Parameters<typeof realAgentStalled>) => {
        derivations += 1;
        return realAgentStalled(...args);
    }) as never,
}));

// This sandbox's runners on a machine; mocked since the real hook is a vue-query read this bare app has no
// client for.
const runnersList = ref<{ id: string; host?: string; online: boolean; parity?: string; facts?: { cpus: number; memoryMb: number; load: number } }[]>(
    [],
);
// How adding a runner goes on the machine, swapped by a test that has to leave one running.
let createRunnerFlow: (onLine?: (line: string) => void) => Promise<string> = () => Promise.resolve(`made`);
jest.doMock(`../../../models/sandbox/devices/useRunners`, () => ({
    useRunners: () => ({ runners: runnersList, ready: runnersList, isLoading: ref(false), refetch: () => {} }),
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
// goes through, so `verbCalls`, `holdVerb` and `releaseVerb` read a batch as they read a row. Each request it was sent is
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
    // A mount is an arrival at the tab; `at` is the deep link it arrived on.
    route.query = { ...at };
    devices.value = rows.map(listedDevice);
    // A mount is also a reading landing, which is the clock every row is judged against.
    readAt.value = Date.now();
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxDevices) });
    app.component(`Icon`, IconStub);
    // Records what each tooltip holds instead of dropping it: this page keeps the long form of a sentence on
    // hover (a shell and home directory, why a machine is silent), so what is NOT on screen is testable too.
    // A tip card is recorded as its words in reading order, headline first, the way a screen reader gets it.
    const tip = (node: HTMLElement, binding: { value: TooltipValue }): void => node.setAttribute(`data-n`, tipText(binding.value) ?? ``);
    app.directive(`tooltip`, { mounted: tip, updated: tip });
    // The confirmation dialogs are PrimeVue Dialogs and read the plugin's config while rendering.
    app.use(PrimeVue);
    app.mount(el);
    return el;
};

/** Everything the page keeps on hover, which is where its explanations live now that its lines carry errands. */
const hovers = (el: HTMLElement): string => [...el.querySelectorAll(`[data-n]`)].map((node) => node.getAttribute(`data-n`) ?? ``).join(` ¶ `);

// A card is read as it stands: nothing on it discloses, and its folder and port verbs are rows of its one ⋯.
// By its name, or failing that by anything it says (its standing: "not running here").
const cardNamed = (el: HTMLElement, name: string): HTMLElement | undefined => {
    const cards = [...el.querySelectorAll<HTMLElement>(`section[aria-label]`)];
    return cards.find((card) => card.getAttribute(`aria-label`) === name) ?? cards.find((card) => (card.textContent ?? ``).includes(name));
};
// The page draws the computer once and opens one part of it at a time beside the picture: a sandbox by pressing its
// plate (or its chip, for one whose files are only kept here), any other part by the address the picture writes.
const openTile = async (el: HTMLElement, name: string): Promise<void> => {
    const plate =
        el.querySelector<HTMLButtonElement>(`[data-map-tile][aria-label="${name}"]`) ??
        [...el.querySelectorAll<HTMLButtonElement>(`[data-map-kept]`)].find((chip) => (chip.textContent ?? ``).trim() === name);
    expect(plate).toBeInstanceOf(HTMLElement);
    plate?.click();
    await nextTick();
};
const openPart = async (part: string): Promise<void> => {
    route.query = { ...route.query, part };
    await nextTick();
};
// The labels of the open menu's rows, without the quiet line some carry under the label.
const menuLabels = (): string[] =>
    [...document.body.querySelectorAll(`.p-contextmenu a`)].map((row) => (row.querySelector(`.flex-col > span`)?.textContent ?? row.textContent ?? ``).trim());
// Opens the card's ⋯ (the open card when no name is given, else the named one's, pressed open first) and answers its
// rows' labels.
const cardVerbs = async (el: HTMLElement, name?: string): Promise<string[]> => {
    if (name !== undefined && cardNamed(el, name) === undefined) {
        await openTile(el, name);
    }
    const card = name === undefined ? el.querySelector<HTMLElement>(`section[aria-label]`) : cardNamed(el, name);
    card?.querySelector<HTMLButtonElement>(`button[aria-label="More actions"]`)?.click();
    await nextTick();
    return menuLabels();
};
// Presses one row of the card's ⋯.
const pressCardVerb = async (el: HTMLElement, label: string, name?: string): Promise<void> => {
    await cardVerbs(el, name);
    [...document.body.querySelectorAll<HTMLAnchorElement>(`.p-contextmenu a`)]
        .find((row) => (row.querySelector(`.flex-col > span`)?.textContent ?? ``).trim() === label)
        ?.click();
    await nextTick();
};

// Opens a machine the way its board card does, by the address machinesOf gives it: the card its doors hang off, and
// a row key of its own only where there is no card. A single-device fleet is already selected on arrival, so this is
// only needed where the board had something to choose between.
const select = async (key: string): Promise<void> => {
    navigate(deviceRoute(key));
    await nextTick();
};

// The computer's own ⋯, on its line: the verbs that end everything on the page at once. Its rows, or none without one.
const machineVerbs = async (el: HTMLElement): Promise<string[]> => {
    const control = el.querySelector<HTMLButtonElement>(`button[data-machine-menu]`);
    if (control === null) {
        return [];
    }
    control.click();
    await nextTick();
    return menuLabels();
};
const pressMachineVerb = async (el: HTMLElement, label: string): Promise<void> => {
    await machineVerbs(el);
    [...document.body.querySelectorAll<HTMLAnchorElement>(`.p-contextmenu a`)]
        .find((row) => (row.querySelector(`.flex-col > span`)?.textContent ?? row.textContent ?? ``).trim() === label)
        ?.click();
    await nextTick();
};

// Back to the board, the way the device page's own link does.
const showBoard = async (): Promise<void> => {
    navigate(boardRoute());
    await nextTick();
};

afterEach(() => {
    route.query = {};
    latest.value = `1.183.0`;
    runnersList.value = [];
    createRunnerFlow = () => Promise.resolve(`made`);
    devicesLoading.value = false;
    capabilities.value = [];
    role.value = `owner`;
    daemon.value = undefined;
    account.value = [];
    mirrorCalls.length = 0;
    verbCalls.length = 0;
    holdVerb = false;
    releaseVerb = undefined;
    batchesAsked.length = 0;
    setDaemonRoutes(undefined);
    flow.length = 0;
    agentCalls.length = 0;
    agentAnswer = () => Promise.resolve(AGENT_UPDATED);
    revokeCalls.length = 0;
    cardless.value = [];
    identities.value = [];
    withdrawn.length = 0;
    pairingsAsked.length = 0;
    startedTurns.length = 0;
    mirrorAnswer = { ok: true, message: `Port mirroring OFF for: work-abc` };
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    // Work in flight on a machine outlives the page by design, so it would outlive the test too.
    forgetOperations();
    // The app's clock is a module singleton; a test that faked time would hand the next one a frozen one.
    jest.useRealTimers();
});

it(`says what a device is when it has no report to show`, () => {
    const el = mount([
        {
            key: `radarsu-rog`,
            label: `radarsu-rog`,
            hostId: `radarsu-rog`,
            online: true,
            platform: `windows`,
            facts: {
                os: `Windows 11 Pro (build 10.0.26100)`,
                arch: `x64`,
                shell: `PowerShell 7`,
                home: `C:\\Users\\ada`,
                roots: [`C:\\Users\\ada`],
            },
            agentVersion: `0.5.1`,
            gap: `unreported`,
        },
    ]);
    const text = el.textContent ?? ``;
    expect(text).toContain(`Windows 11 Pro`);
    expect(text).toContain(`x64`);
    // The shell and the home directory are facts of the side open beside the picture, one label and one value each,
    // and the build number the title strips off is that side's OS fact rather than being lost.
    const side = el.querySelector(`section[aria-label="Windows 11 Pro"]`)?.textContent ?? ``;
    expect(side).toContain(`OSWindows 11 Pro (build 10.0.26100)`);
    expect(side).toContain(`ShellPowerShell 7`);
    expect(side).toContain(`HomeC:\\Users\\ada`);
    // The OS doesn't answer the gap: this machine's agent still describes nothing.
    expect(text).toContain(`hasn't reported yet`);
});

// A machine is usually addressed by its own name, so the masthead would otherwise print `radarsu-rog` as the
// title and `radarsu-rog` again as the door id directly under it.
/** The masthead's own two lines — its name and what sits under it — with the rest of the page left out. */
const headline = (el: HTMLElement): string => el.querySelector(`h2`)?.parentElement?.textContent ?? ``;

// A machine is usually addressed by its own name, so the masthead would otherwise print `rog` as the title and
// `rog` again as the door id directly under it.
it(`drops a lone machine's door id when its name already is it`, () => {
    const el = mount([
        {
            key: `rog`,
            label: `rog`,
            hostId: `rog`,
            online: true,
            platform: `linux`,
            facts: { os: `Arch Linux`, arch: `x64`, shell: `/bin/zsh`, home: `/home/ada`, roots: [] },
        },
    ]);
    // The masthead is the computer and what it is; the OS is its one side's, drawn on the picture and open beside it.
    expect(headline(el)).toBe(`rogx64`);
    expect(el.querySelector(`button[aria-label="Arch Linux"]`)).not.toBeNull();
    // Dropping the line must not drop what it carried: the shell and home are the open side's facts.
    expect(el.querySelector(`section[aria-label="Arch Linux"]`)?.textContent ?? ``).toContain(`Shell/bin/zshHome/home/ada`);
    // A door id that is NOT the name is the one thing two environments never share, so its side's row keeps it.
    const other = mount([{ key: `rog`, label: `rog`, hostId: `rog::wsl:Arch`, online: true, platform: `linux` }]);
    expect(other.textContent ?? ``).toContain(`rog::wsl:Arch`);
});

// A machine holding no connection is the one state nothing else on this page can act on: every other button
// travels over the socket it isn't holding. So the way back in is offered here, rather than on the capability
// card the reader would have to go find.
const asleep = (): Device => ({ key: `rog`, label: `rog`, hostId: `host-rog`, online: false, platform: `linux`, gap: `offline` });

it(`hands an offline machine a fresh pairing command without leaving its page`, async () => {
    const el = mount([asleep()]);
    const text = el.textContent ?? ``;
    // The badge already reads `offline`, so the sentence beside it is the errand alone; the state it was cut
    // from is one hover away. Said four times over, one asleep laptop used to read as four separate problems.
    expect(text).toContain(`It reconnects by itself when it wakes.`);
    expect(text).not.toContain(`Asleep or offline.`);
    expect(hovers(el)).toContain(`Not answering, Asleep, offline or stopped`);
    // The cheaper of the two ways back, for a machine that is awake with only its agent down.
    expect(text).toContain(`intentic-machine run`);

    [...el.querySelectorAll(`button`)].find((control) => (control.textContent ?? ``).includes(`Reconnect`))?.click();
    await nextTick();
    expect(pairingsAsked).toEqual([`host-rog`]);
    expect(everything()).toContain(`Connect host-rog`);
});

// Minting is maintainer and up at the daemon, so a maintainer is handed the same way back in as the owner.
it(`hands a maintainer the same fresh pairing command`, async () => {
    role.value = `maintainer`;
    const el = mount([asleep()]);
    [...el.querySelectorAll(`button`)].find((control) => (control.textContent ?? ``).includes(`Reconnect`))?.click();
    await nextTick();
    expect(pairingsAsked).toEqual([`host-rog`]);
    expect(everything()).toContain(`Connect host-rog`);
});

// Writer is the tier just under that floor, so a member there is never handed a button whose answer is a 403.
it(`offers a member below maintainer the sentence without the pairing`, () => {
    role.value = `writer`;
    const el = mount([asleep()]);
    expect(el.textContent ?? ``).toContain(`It reconnects by itself when it wakes.`);
    expect(labels(el)).not.toContain(`Reconnect`);
});

// Desktop sync enrolls a folder, not a device: there is no host capability to re-pair, and the Add a device
// flow owns the one-liner that would enroll one.
it(`offers no pairing for a machine reached only through desktop sync`, () => {
    const el = mount([{ key: `laptop`, label: `laptop`, sync: paired(), platform: `linux` }]);
    expect(labels(el)).not.toContain(`Reconnect`);
});

// Names chosen so alphabetical order is the exact opposite of the useful order.
it(`puts the machines worth reading first`, () => {
    const report = (capturedAt: number): Device[`report`] => ({
        hostname: `host`,
        os: `linux`,
        pairings: [],
        ports: [],
        agent: { running: true, installed: `0.1.0` },
        capturedAt,
    });
    const el = mount([
        { key: `a`, label: `a-offline`, hostId: `a`, online: false, platform: `linux`, gap: `offline` },
        { key: `b`, label: `b-quiet`, sync: paired(), platform: `linux`, report: report(Date.now() - 60 * 60_000) },
        { key: `c`, label: `c-attention`, hostId: `c`, online: true, platform: `linux`, gap: `unreported` },
        { key: `d`, label: `d-live`, sync: paired(), platform: `linux`, report: report(Date.now()) },
    ]);
    const text = el.textContent ?? ``;
    const at = (label: string): number => text.indexOf(label);
    expect(at(`d-live`)).toBeLessThan(at(`c-attention`));
    expect(at(`c-attention`)).toBeLessThan(at(`b-quiet`));
    expect(at(`b-quiet`)).toBeLessThan(at(`a-offline`));
});

it(`names the image each sandbox on the machine is running, on its name's hover`, async () => {
    const el = mount([
        {
            key: `laptop`,
            label: `laptop`,
            sync: paired(),
            platform: `linux`,
            // A container list only ever comes through a device connection, so a row carrying one holds that door.
            hostId: `host-1`,
            online: true,
            sandboxes: [{ slug: `work`, container: `intentic-sandbox-work`, running: true, image: `ghcr.io/intentic/sandbox:2.3.1` }],
            report: {
                hostname: `laptop`,
                os: `linux`,
                pairings: [],
                ports: [],
                agent: { running: true, installed: `0.1.0` },
                capturedAt: Date.now(),
            },
        },
    ]);
    // The least-read fact, so it is the hover on the card's name rather than a line of its own.
    expect(el.textContent ?? ``).not.toContain(`ghcr.io/intentic/sandbox:2.3.1`);
    expect(hovers(el)).toContain(`ghcr.io/intentic/sandbox:2.3.1`);
});

// Docker knows only the container, and a synced folder keeps the name it was given at setup: the account's own name for
// the sandbox is the one somebody recognises, so it titles the row and the slug they would type stays beside it.
it(`titles a sandbox by the name this account gave it, over its folder and its slug`, async () => {
    account.value = [
        { name: `intentic`, daemonUrl: `https://sandbox-1ea6.example.com` },
        { name: `never ran`, daemonUrl: null },
    ];
    const el = mount([
        {
            key: `laptop`,
            label: `laptop`,
            sync: paired(),
            platform: `linux`,
            hostId: `host-1`,
            online: true,
            sandboxes: [
                { slug: `sandbox-1ea6`, container: `intentic-sandbox-sandbox-1ea6`, running: true, image: `img:a` },
                { slug: `sandbox-7f00`, container: `intentic-sandbox-sandbox-7f00`, running: true, image: `img:a` },
            ],
            report: {
                hostname: `laptop`,
                os: `linux`,
                pairings: [{ sandboxId: `sandbox-1ea6`, mode: `sync`, localDir: `/home/ada/intentic/workspace-1ea6`, mutagenStatus: `watching` }],
                ports: [],
                agent: { running: true, installed: `0.1.0` },
                capturedAt: Date.now(),
            },
        },
    ]);
    const names = [...el.querySelectorAll(`[data-map-tile]`)].map((plate) => plate.getAttribute(`aria-label`));
    // Not the folder's leaf, which kept the name the sandbox had at setup; a container nothing named says it has no name,
    // and keeps its slug on the line under it.
    expect(names).toEqual([`intentic`, `Unnamed sandbox`]);
    await openTile(el, `Unnamed sandbox`);
    expect(el.querySelector(`section[aria-label="sandbox-7f00"]`)?.textContent ?? ``).toContain(`sandbox-7f00`);
    await openTile(el, `intentic`);
    // The slug somebody types into a terminal is still on the card, under the name.
    expect(el.textContent ?? ``).toContain(`sandbox-1ea6`);
});

// The container verb buttons are shared with the desktop app's own manager window (<SandboxVerbs>), so what's
// asserted here holds for both.
const managed = (running: boolean): Device => ({
    key: `laptop`,
    label: `laptop`,
    // No desktop-sync enrollment: the right fixture for container verbs and for asserting no revoke without one.
    platform: `linux`,
    hostId: `host-1`,
    online: true,
    sandboxes: [{ slug: `work`, container: `intentic-sandbox-work`, running, image: `ghcr.io/intentic/sandbox:2.3.1` }],
    report: {
        hostname: `laptop`,
        os: `linux`,
        pairings: [],
        ports: [],
        agent: { running: true, installed: `1.183.0` },
        capturedAt: Date.now(),
    },
});

// Every control by label, anchors included, since a control that goes somewhere is a link.
const labels = (el: HTMLElement): string[] => [...el.querySelectorAll(`button, a`)].map((control) => control.textContent?.trim() ?? ``);

// The open row menu's items, in order: a menu row is a link named by the verb's label, teleported past the page.
const menuRows = (): string[] =>
    [...document.body.querySelectorAll(`.p-contextmenu a`)].map((row) => (row.textContent ?? ``).trim()).filter((label) => label !== ``);

// The list's own tick boxes: the one over the list first, then one per row.
// The selection's tick boxes, not the page's switches (remote access's, drawn as checkbox inputs with the switch role).
const boxes = (el: HTMLElement): HTMLInputElement[] => [...el.querySelectorAll<HTMLInputElement>(`input[type="checkbox"]:not([role="switch"])`)];

// Every switch granted: the state the verb tests below assume; without it the row states the missing grant
// instead.
const granted = (): void => {
    capabilities.value = [{ id: `host-1`, kind: `device`, config: { platform: `linux`, shell: `on`, sandboxes: `on` } }];
};

// The open sandbox says one verb in words, the power verb its state calls for, on its head; every other verb is
// behind its one quiet ⋯.
it(`puts the power verb on the open sandbox and every other verb behind its one menu`, async () => {
    granted();
    const el = mount([managed(true)]);
    const found = labels(el);
    expect(found).toContain(`Stop`);
    for (const verb of [`Start`, `Restart`, `Update`, `Roll back`, `Resources…`, `Logs`, `Remove`]) {
        expect(found).not.toContain(verb);
    }
    // The overflow menu is a glyph, named for assistive tech rather than in words on the row.
    el.querySelector<HTMLButtonElement>(`section[aria-label] button[aria-label="More actions"]`)?.click();
    await nextTick();
    expect(menuRows().slice(0, 2)).toEqual([`Restart`, `Logs`]);
    expect(menuRows()).not.toContain(`Stop`);
    expect(menuRows().at(-1)).toBe(`Remove`);
});

it(`offers Start, and no Stop, on a sandbox that is not running`, () => {
    granted();
    const el = mount([managed(false)]);
    expect(labels(el)).toContain(`Start`);
    expect(labels(el)).not.toContain(`Stop`);
});

// The versions this machine kept, when its agent can go back to any of them: Roll back becomes one row per version, and
// the one chosen is named in the question and sent as the rollback's `to`, as the exact image ic listed. The newest is the plain rollback, sent
// without one.
it(`offers each version the machine kept as its own Roll back, and sends the one chosen`, async () => {
    granted();
    const row = managed(true);
    const box = row.sandboxes?.[0];
    if (box === undefined) {
        throw new Error(`the managed fixture lists its container`);
    }
    const kept: Device = {
        ...row,
        facts: { os: `linux`, arch: `x64`, shell: `bash`, home: `/home/dev`, roots: [`/home/dev`], features: [`set-shape`, `rollback-to`] },
        sandboxes: [{ ...box, version: `1.316.0`, rollbackTargets: [{ image: `intentic-sandbox:kept-1`, version: `1.315.0` }, { image: `intentic-sandbox:kept-2`, version: `1.314.0` }] }],
    };
    const el = mount([kept]);
    el.querySelector<HTMLButtonElement>(`button[aria-label="More actions"]`)?.click();
    await nextTick();
    // The plain verb gives way to the versions, the newest said to be the one before this.
    expect(menuRows()).not.toContain(`Roll back`);
    expect(menuRows()).toContain(`Roll back to 1.315.0the version before this one`);
    menuRow(`Roll back to 1.314.0`)?.click();
    await nextTick();
    expect(everything()).toContain(`Roll work back to 1.314.0?`);
    expect(everything()).toContain(`The sandbox restarts onto 1.314.0, an older version this machine kept. Its files are kept.`);
    dialogButton(`Roll back`)?.click();
    await nextTick();
    expect(verbCalls).toEqual([{ hostId: `host-1`, slug: `work`, op: `rollback`, to: `intentic-sandbox:kept-2` }]);
});

// Pinned as vocabulary rather than via the teleported overlay, since the model is what both apps read.
it(`keeps the menu's vocabulary the same for both apps`, () => {
    expect(primaryVerb(true)).toBe(`stop`);
    expect(primaryVerb(false)).toBe(`start`);
    expect(menuVerbs(true)).toEqual([`restart`, `logs`, `resources`, `update`, `rollback`]);
    expect(menuVerbs(false)).toEqual([`logs`, `resources`, `update`, `rollback`]);
    // Sleep only where the machine can do it, and only for a running sandbox, beside the Stop it varies.
    expect(menuVerbs(true, true)).toEqual([`sleep`, `restart`, `logs`, `resources`, `update`, `rollback`]);
    expect(menuVerbs(false, true)).toEqual([`logs`, `resources`, `update`, `rollback`]);
});

// The sandbox's share of the machine, and the Resources form that changes it (reshape carries only what changed).
const GIB = 1024 ** 3;
// A connected, permitted machine with a 12 GiB/4-core cap, privileged by the environment, and a 20 GiB/12-core
// engine the form reads its CPU rail and memory default from.
const shared = (): Device => {
    const row = managed(true);
    return {
        ...row,
        facts: {
            os: `Ubuntu 24.04`,
            arch: `x64`,
            shell: `bash`,
            home: `/home/ada`,
            roots: [`/home/ada`],
            engine: { memoryBytes: 20 * GIB, cpus: 12 },
            features: [`reshape-later`, `set-shape`],
        },
        sandboxes: [
            {
                ...row.sandboxes![0]!,
                // The shape ic reports it runs with: the owner asked for 12 GiB and 4 cores, and not for the privilege
                // the environment demands.
                resources: {
                    memoryBytes: 12 * GIB,
                    cpus: 4,
                    privileged: true,
                    gpu: false,
                    hostRuntime: [],
                    overlayRuntime: [`--privileged`],
                    shape: { memoryGib: 12, cpus: 4, privileged: false, gpu: false },
                },
            },
        ],
    };
};

// Its share of the machine is part of who a sandbox is here, so the card says it under the name without being opened.
it(`says what a sandbox gets of the machine under its name`, () => {
    granted();
    const el = mount([shared()]);
    expect(el.querySelector(`section[aria-label="work"]`)?.textContent ?? ``).toContain(`12 GiB · 4 CPUs · privileged`);
});

// Everything on screen, including the teleported dialog and menu (both mount past `el`).
const everything = (): string => document.body.textContent ?? ``;
// A menu row is a link named by the verb's label; a dialog's button teleports past the row's, so the last
// match is the modal's.
const menuRow = (label: string): HTMLAnchorElement | undefined =>
    [...document.body.querySelectorAll(`a`)].find((row) => (row.textContent ?? ``).trim() === label);
const dialogButton = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll(`button`)].findLast((control) => (control.textContent ?? ``).trim() === label);

it(`opens the Resources form on the shape the row runs with and sends the whole shape to apply now`, async () => {
    granted();
    const el = mount([shared()]);
    el.querySelector<HTMLButtonElement>(`button[aria-label="More actions"]`)?.click();
    await nextTick();
    menuRow(`Resources…`)?.click();
    await nextTick();
    expect(everything()).toContain(`Resources for work`);

    const memory = document.body.querySelector<HTMLInputElement>(`input[aria-label="Memory cap in GiB"]`);
    expect(memory).toHaveProperty(`value`, `12`);
    // A floor and no ceiling: the engine's size is said, and its 20 GiB less the 3 it keeps is what empty means.
    expect(everything()).toContain(`at least 4. Docker on this computer has 20 GiB`);
    expect(memory).toHaveProperty(`placeholder`, `default: 17`);
    // The environment's privilege isn't the owner's to withdraw, and the switch says why.
    expect(document.body.querySelector(`input[aria-label="Run privileged"]`)).toHaveProperty(`disabled`, true);
    expect(everything()).toContain(`approved environment requires this`);
    expect(dialogButton(`Apply now`)).toHaveProperty(`disabled`, true);

    // Past the derived share, into what the engine keeps for itself: the owner's to give.
    memory!.value = `18`;
    memory!.dispatchEvent(new Event(`input`));
    await nextTick();
    expect(dialogButton(`Apply now`)).toHaveProperty(`disabled`, false);
    dialogButton(`Apply now`)?.click();
    await nextTick();
    // Whole, and the owner's own ask: the privilege the environment demands stays the environment's, not written into
    // the owner's list by a form that only showed it switched on.
    expect(verbCalls).toEqual([
        { hostId: `host-1`, slug: `work`, op: `set-shape`, shape: { memoryGib: 18, cpus: 4, privileged: false, gpu: false }, when: `now` },
    ]);
});

// The form's other way out: Save has ic keep the shape for the sandbox's next restart and leaves it running.
it(`saves the Resources form for the next restart instead of applying it`, async () => {
    granted();
    const el = mount([shared()]);
    el.querySelector<HTMLButtonElement>(`button[aria-label="More actions"]`)?.click();
    await nextTick();
    menuRow(`Resources…`)?.click();
    await nextTick();
    expect(dialogButton(`Save for next restart`)).toHaveProperty(`disabled`, true);
    const memory = document.body.querySelector<HTMLInputElement>(`input[aria-label="Memory cap in GiB"]`);
    memory!.value = `18`;
    memory!.dispatchEvent(new Event(`input`));
    await nextTick();
    dialogButton(`Save for next restart`)?.click();
    await nextTick();
    expect(verbCalls).toEqual([
        { hostId: `host-1`, slug: `work`, op: `set-shape`, shape: { memoryGib: 18, cpus: 4, privileged: false, gpu: false }, when: `nextRestart` },
    ]);
});

// An agent older than `set-shape` knows only the old reshape op: it reports no shape, can save nothing, and is sent
// what differs from docker's reading of the container, now.
it(`offers no Save to an agent older than set-shape, and applies through its old reshape op`, async () => {
    granted();
    const device = shared();
    const box = device.sandboxes![0]!;
    const { shape: _shape, ...olderReading } = box.resources!;
    const el = mount([{ ...device, facts: { ...device.facts!, features: [`reshape-later`] }, sandboxes: [{ ...box, resources: olderReading }] }]);
    el.querySelector<HTMLButtonElement>(`button[aria-label="More actions"]`)?.click();
    await nextTick();
    menuRow(`Resources…`)?.click();
    await nextTick();
    expect(everything()).toContain(`Resources for work`);
    expect(dialogButton(`Save for next restart`)).toBeUndefined();
    const memory = document.body.querySelector<HTMLInputElement>(`input[aria-label="Memory cap in GiB"]`);
    memory!.value = `18`;
    memory!.dispatchEvent(new Event(`input`));
    await nextTick();
    dialogButton(`Apply`)?.click();
    await nextTick();
    expect(verbCalls).toEqual([{ hostId: `host-1`, slug: `work`, op: `reshape`, resources: { memoryGib: 18 } }]);
});

// A shape already saved: the form opens on it, says so, and Apply now with nothing typed applies it as it is.
it(`opens on a shape saved for the next restart and applies it as it is`, async () => {
    granted();
    const device = shared();
    const box = device.sandboxes![0]!;
    const desired = { memoryGib: 16, cpus: 4, privileged: false, gpu: false };
    const el = mount([{ ...device, sandboxes: [{ ...box, resources: { ...box.resources!, desired } }] }]);
    el.querySelector<HTMLButtonElement>(`button[aria-label="More actions"]`)?.click();
    await nextTick();
    menuRow(`Resources…`)?.click();
    await nextTick();
    expect(document.body.querySelector<HTMLInputElement>(`input[aria-label="Memory cap in GiB"]`)).toHaveProperty(`value`, `16`);
    expect(everything()).toContain(`Saved for the next restart: 16 GiB memory · 4 CPUs · not privileged · no GPU.`);
    // Saving the very share that is saved changes nothing; applying it is the one thing left to do.
    expect(dialogButton(`Save for next restart`)).toHaveProperty(`disabled`, true);
    expect(dialogButton(`Apply now`)).toHaveProperty(`disabled`, false);
    dialogButton(`Apply now`)?.click();
    await nextTick();
    expect(verbCalls).toEqual([{ hostId: `host-1`, slug: `work`, op: `set-shape`, shape: desired, when: `now` }]);
});

it(`says nothing about connecting a device that is already managing its sandboxes`, () => {
    granted();
    const text = mount([managed(true)]).textContent ?? ``;
    expect(text).not.toContain(`Connect it to manage`);
    expect(text).not.toContain(`Manage sandboxes on this device`);
});

// A machine paired by the desktop app alone: that door never reports containers, so this row used to show an
// empty sandbox list with no buttons.
const syncOnly = (): Device => ({
    key: `laptop`,
    label: `laptop`,
    sync: paired(),
    platform: `windows`,
    report: {
        hostname: `laptop`,
        os: `win32`,
        // Empty because the sync agent never reports containers.
        pairings: [{ sandboxId: `work-abc`, mode: `sync`, localDir: `C:\\Users\\ada\\work`, mutagenStatus: `watching` }],
        ports: [],
        agent: { running: true, installed: `1.183.0` },
        capturedAt: Date.now(),
    },
});

it(`explains why a sync-only device has no sandbox buttons, and offers the fix`, () => {
    const el = mount([syncOnly()]);
    const text = el.textContent ?? ``;
    // The errand on the page, the reason it exists on hover.
    expect(text).toContain(`Connect it to manage its sandboxes from here.`);
    expect(hovers(el)).toContain(`Sync only, No containers via sync`);
    expect(labels(el)).toContain(`Connect this device`);
    expect(labels(el)).not.toContain(`Restart`);
});

it(`names the switch a connected device is missing before anything is clicked`, () => {
    capabilities.value = [{ id: `host-1`, kind: `device`, config: { platform: `linux`, shell: `on` } }];
    const el = mount([managed(true)]);
    expect(el.textContent ?? ``).toContain(`Manage sandboxes on this device`);
    expect(labels(el)).toContain(`Open its permissions`);
});

// One switch for the whole lifecycle: granting it leaves no second gate to explain, removal included.
it(`asks for nothing more on a machine granted sandbox management`, () => {
    capabilities.value = [{ id: `host-1`, kind: `device`, config: { platform: `linux`, shell: `on`, sandboxes: `on` } }];
    const el = mount([managed(true)]);
    expect(el.textContent ?? ``).not.toContain(`Turn on "Manage sandboxes on this device"`);
    expect(labels(el)).not.toContain(`Open its permissions`);
});

// Folding only helps if the closed line still answers "is this one fine"; these pin both what disappears and
// what must not.
const busyMachine = (): Device => ({
    key: `rog`,
    label: `radarsu-rog`,
    sync: paired(),
    platform: `linux`,
    hostId: `host-1`,
    online: true,
    sandboxes: [
        { slug: `sandbox-bce57bb9fe3b`, container: `c1`, running: true, image: `img:a` },
        { slug: `sandbox-0738cd6b5027`, container: `c2`, running: true, image: `img:b` },
        { slug: `sandbox-4c64429cade7`, container: `c3`, running: false, image: `img:c` },
    ],
    report: {
        hostname: `radarsu-rog`,
        os: `linux`,
        pairings: [
            { sandboxId: `sandbox-bce57bb9fe3b`, mode: `sync`, localDir: `/home/radarsu/intentic/radarsu-web-platform-bce57bb9fe3b` },
            { sandboxId: `sandbox-0738cd6b5027`, mode: `sync`, localDir: `/home/radarsu/intentic/radarsu-local-0738cd6b5027` },
        ],
        ports: [
            { port: 8788, host: `127.0.0.1`, sandboxId: `sandbox-bce57bb9fe3b`, state: `mirrored` },
            { port: 33177, host: `127.0.0.1`, sandboxId: `sandbox-bce57bb9fe3b`, state: `mirrored` },
            { port: 5440, host: `127.0.0.1`, sandboxId: `sandbox-0738cd6b5027`, state: `busy` },
        ],
        agent: { running: true, installed: `1.183.0` },
        capturedAt: Date.now(),
    },
});

// The exact id is kept, one hover away rather than a second name on the line, and stated with a copy button once open,
// on the line of the container it names.
it(`titles a sandbox by its folder rather than by a blob of hex`, async () => {
    const el = mount([busyMachine()]);
    const text = el.textContent ?? ``;
    expect(text).toContain(`radarsu-web-platform-bce57bb9fe3b`);
    expect(text).toContain(`radarsu-local-0738cd6b5027`);
    expect(text).not.toContain(`sandbox-bce57bb9fe3bradarsu`);
    // The name's hover holds what the card no longer prints: the image the container runs.
    await openTile(el, `radarsu-web-platform-bce57bb9fe3b`);
    expect(hovers(el)).toContain(`Container, Image img:a`);
    // The exact id is the card's last fact, on the card it names, with its copy button.
    expect(el.querySelector(`section[aria-label="radarsu-web-platform-bce57bb9fe3b"]`)?.textContent ?? ``).toContain(`IDsandbox-bce57bb9fe3b`);
});

// Where a sandbox stands on the machine is a word on its card, not a glyph to decode.
const cardOf = (el: HTMLElement, name: string): string => el.querySelector(`section[aria-label="${name}"]`)?.textContent ?? ``;

it(`states each sandbox's standing in a word on its card`, async () => {
    const el = mount([busyMachine()]);
    await openTile(el, `radarsu-web-platform-bce57bb9fe3b`);
    expect(cardOf(el, `radarsu-web-platform-bce57bb9fe3b`)).toContain(`radarsu-web-platform-bce57bb9fe3brunning`);
    await openTile(el, `Unnamed sandbox`);
    expect(cardOf(el, `sandbox-4c64429cade7`)).toContain(`Unnamed sandboxstopped`);
});

// A folded card still answers the two questions it is read for, in words: where its files are, and what reached
// localhost. Only the evidence (the image, the per-port notes) waits for it to open.
it(`folds a sandbox to a card that still says where its files and ports are`, async () => {
    granted();
    const el = mount([busyMachine()]);
    await openTile(el, `radarsu-web-platform-bce57bb9fe3b`);
    const card = cardOf(el, `radarsu-web-platform-bce57bb9fe3b`);
    // Home is `~`, the way a person types it; the full path is the hover and the copy.
    expect(card).toContain(`Files~/intentic/radarsu-web-platform-bce57bb9fe3b`);
    expect(card).toContain(`Portslocalhost:8788localhost:33177`);
    expect(card).not.toContain(`img:a`);
    // Files this computer does not keep are said where its files would be.
    await openTile(el, `Unnamed sandbox`);
    expect(cardOf(el, `sandbox-4c64429cade7`)).toContain(`Filesnot synced to this computer`);
});

// THE CASE THIS RULE EXISTS FOR. A port the machine itself already uses for something else — a database on 5440 —
// is a permanent, correct outcome: one line saying so in the muted ink, with its one fix, and nothing louder.
it(`says a port this machine already uses on a line of its own, with its one fix`, () => {
    granted();
    const el = mount([busyMachine()]);
    expect(cardOf(el, `radarsu-local-0738cd6b5027`)).toContain(`Ports5440used by another program here`);
    expect(cardOf(el, `radarsu-local-0738cd6b5027`)).not.toContain(`busy here`);
});

// The one port outcome with a remedy on this very page — the sandbox holding the number has a Stop button — still
// opens its row.
it(`opens the sandbox that wants something and leaves the rest folded`, () => {
    granted();
    const machine = busyMachine();
    const ports = machine.report!.ports.map((port) =>
        port.port === 5440 ? { ...port, state: `held-by-sandbox` as const, heldBy: `sandbox-bce57bb9fe3b` } : port,
    );
    const text = mount([{ ...machine, report: { ...machine.report!, ports } }]).textContent ?? ``;
    expect(text).toContain(`~/intentic/radarsu-local-0738cd6b5027`);
    expect(text).toContain(`taken by radarsu-web-platform-bce57bb9fe3b`);
    // Being stopped on purpose is not an errand, so that row stays folded.
    expect(text).not.toContain(`img:c`);
});

// A conflict is the state a reader is least equipped to act on directly; the paths ride in the machine's own
// report (sync/mutagen.ts conflictsFrom).
const conflicted = (conflicts = 10): Device => {
    const machine = busyMachine();
    const report = machine.report!;
    return {
        ...machine,
        report: {
            ...report,
            pairings: report.pairings.map((pairing) =>
                pairing.sandboxId === `sandbox-0738cd6b5027`
                    ? {
                          ...pairing,
                          mutagenStatus: `watching`,
                          conflicts,
                          conflictedPaths: [
                              { path: `.claude/settings.json`, local: `modified`, sandbox: `modified` },
                              { path: `docs/notes.md`, local: `deleted`, sandbox: `modified` },
                          ],
                      }
                    : pairing,
            ),
        },
    };
};

it(`explains a conflict instead of counting it, and names the files it is about`, () => {
    const text = mount([conflicted()]).textContent ?? ``;
    // The badge still summarises on the closed line; the count is Mutagen's own total.
    expect(text).toContain(`10 conflicts`);
    // One line says what happened; each path says its own half of it.
    expect(text).toContain(`10 files were changed on both sides`);
    expect(text).toContain(`.claude/settings.json`);
    expect(text).toContain(`changed on both sides`);
    expect(text).toContain(`deleted here · changed in sandbox`);
    // Two of ten shown; the rest is counted rather than implied away.
    expect(text).toContain(`and 8 more`);
});

it(`says why a list is missing rather than counting rows it does not have`, () => {
    const machine = conflicted();
    const report = machine.report!;
    const text =
        mount([
            {
                ...machine,
                report: {
                    ...report,
                    pairings: report.pairings.map((pairing) => ({ ...pairing, conflictedPaths: undefined })),
                },
            },
        ]).textContent ?? ``;
    expect(text).toContain(`10 conflicts`);
    expect(text).toContain(`10 files were changed on both sides`);
    expect(text).toContain(`to see which files`);
    expect(text).not.toContain(`and 10 more`);
});

// Choosing between two edited copies is per-file judgement, so the remedy is a turn, not a one-click winner.
it(`offers a turn that can reach both copies, and hands it the paths`, () => {
    const el = mount([conflicted()]);
    expect(labels(el)).toContain(`Fix with agent`);
    [...el.querySelectorAll(`button`)].find((control) => (control.textContent ?? ``).trim() === `Fix with agent`)?.click();
    expect(startedTurns).toHaveLength(1);
    expect(startedTurns[0]).toContain(`.claude/settings.json`);
    expect(startedTurns[0]).toContain(`radarsu-rog`);
    expect(startedTurns[0]).toContain(`/home/radarsu/intentic/radarsu-local-0738cd6b5027`);
});

it(`keeps the explanation and drops the button when the machine is not reachable`, () => {
    const text = mount([{ ...conflicted(), online: false, gap: `offline` }]);
    expect(text.textContent ?? ``).toContain(`.claude/settings.json`);
    expect(labels(text)).not.toContain(`Fix with agent`);
});

// A card is the machine, never expanded: the sandboxes on it are its page's to list, and only one that wants the owner
// is named on its face, in a warning line under its own name.
it(`keeps a card to the machine, naming a sandbox only where it wants the owner`, () => {
    const board = mount([busyMachine(), { ...syncOnly(), key: `other`, label: `other-pc` }]);
    const text = board.textContent ?? ``;
    // No figures and no sandbox lines: nobody picked a machine by its running, synced and port counts.
    expect(text).not.toContain(`2/3`);
    expect(text).not.toContain(`2 ports`);
    expect(board.querySelector(`[role="img"][aria-label="stopped"]`)).toBeNull();
    // No disclosure button on a machine: a card is one link, so nothing on the board expands.
    expect(board.querySelectorAll(`button[aria-expanded]`)).toHaveLength(0);
    // A sandbox with something wrong is named, in the machine's warnings, so an amber dot always says why.
    const troubled = mount([conflicted(), { ...syncOnly(), key: `other`, label: `other-pc` }]).textContent ?? ``;
    expect(troubled).toContain(`radarsu-local-0738cd6b5027 · 10 conflicts`);
});

it(`gives every computer its own named card and keeps board controls outside the cards`, () => {
    const el = mount([busyMachine(), { ...syncOnly(), key: `other`, label: `other-pc` }]);
    const cards = [...el.querySelectorAll(`a[aria-labelledby]`)];
    expect(cards).toHaveLength(2);
    // A screen reader names the link by the computer, not by every fact and sandbox on its face.
    expect(cards.map((card) => document.getElementById(card.getAttribute(`aria-labelledby`) ?? ``)?.textContent).toSorted()).toEqual([
        `other-pc`,
        `radarsu-rog`,
    ]);
    // Each IS a surface of its own, the room-lit plate as a tile in the board's grid, rather than rows of one shared panel.
    expect(cards.map((card) => card.classList.contains(`ui-card`))).toEqual([true, true]);
    // One target per card: search, pairing and any future toolbar controls must not become nested interactions.
    expect(cards.flatMap((card) => [...card.querySelectorAll(`a, button, input`)])).toEqual([]);
    expect(el.querySelector(`input`)?.closest(`a`)).toBeNull();
    expect(el.querySelector(`button`)?.closest(`a`)).toBeNull();
    // The board's header is the view's own title above the cards, as on every other rail view.
    const headers = [...el.querySelectorAll(`h1`)].filter((heading) => heading.textContent === `Devices`);
    expect(headers.map((header) => header.closest(`a`))).toEqual([null]);
});

// The board is an index of links, so a machine is deep-linkable, ⌘-clickable and survives a reload.
it(`gives every machine its own address, and shows only the one the URL names`, async () => {
    const el = mount([busyMachine(), { ...syncOnly(), key: `other`, label: `other-pc` }]);
    expect(el.querySelectorAll(`a`)).toHaveLength(2);

    await select(`host-1`);
    const text = el.textContent ?? ``;
    expect(text).toContain(`radarsu-rog`);
    expect(text).not.toContain(`other-pc`);
    // And the way back out is on the page, not in the browser's history alone.
    expect(text).toContain(`All devices`);

    await showBoard();
    expect(el.textContent ?? ``).toContain(`other-pc`);
});

// Nothing to choose between is not a choice: a one-machine fleet opens on that machine.
it(`opens straight onto the only machine there is, and still lets the board be reached`, async () => {
    const el = mount([busyMachine()]);
    await nextTick();
    expect(el.textContent ?? ``).toContain(`All devices`);

    await showBoard();
    const board = el.textContent ?? ``;
    expect(board).toContain(`Add a device`);
    expect(board).not.toContain(`All devices`);
});

// A machine that has been revoked, renamed or unpaired since the link was copied.
it(`falls back to the board when the URL names a machine this sandbox doesn't hold`, async () => {
    const el = mount([busyMachine(), { ...syncOnly(), key: `other`, label: `other-pc` }], { device: `ghost` });
    await nextTick();
    expect(route.query).toEqual({});
    expect(el.textContent ?? ``).toContain(`other-pc`);
});

// The Workspace's "Open in local editor" shortcut lands here asking for the pairing form. A single-machine
// fleet is auto-selected, so the board's own "Add a device" button is not on screen to be mistaken for it.
it(`opens the pairing form on arrival from the local-editor shortcut`, async () => {
    const el = mount([busyMachine()], { enable: `desktop-sync` });
    await nextTick();
    expect(labels(el)).not.toContain(`Add a device`);
    expect(document.body.textContent ?? ``).toContain(`Add a device`);
});

it(`keeps the pairing form shut on an ordinary arrival`, async () => {
    mount([busyMachine()]);
    await nextTick();
    expect(document.body.textContent ?? ``).not.toContain(`Add a device`);
});

it(`finds a machine by a port number and opens what matched`, async () => {
    const el = mount([busyMachine(), { ...syncOnly(), key: `other`, label: `other-pc` }]);
    const field = el.querySelector(`input`);
    expect(field).not.toBeNull();
    field!.value = `8788`;
    field!.dispatchEvent(new Event(`input`));
    await nextTick();
    const text = el.textContent ?? ``;
    expect(text).toContain(`radarsu-rog`);
    expect(text).not.toContain(`other-pc`);
    // The matching sandbox is named on the card, so the answer is on the board rather than a click away.
    expect(text).toContain(`radarsu-web-platform-bce57bb9fe3b`);
    // The port's own address belongs to the machine's page, where its mirroring switch is.
    await select(`host-1`);
    await openTile(el, `radarsu-web-platform-bce57bb9fe3b`);
    expect(el.textContent ?? ``).toContain(`localhost:8788`);
});

it(`says when a filter matched nothing`, async () => {
    const el = mount([busyMachine(), { ...syncOnly(), key: `other`, label: `other-pc` }]);
    const field = el.querySelector(`input`);
    field!.value = `zzzz`;
    field!.dispatchEvent(new Event(`input`));
    await nextTick();
    expect(el.textContent ?? ``).toContain(`matches`);
});

// An agent five days behind a fix, with the row saying only its bare version throughout: true and useless
// without what it should be.
const behind = (): Device => ({
    key: `laptop`,
    label: `laptop`,
    sync: paired(),
    platform: `linux`,
    report: {
        hostname: `laptop`,
        os: `linux`,
        pairings: [],
        ports: [],
        agent: { running: true, installed: `0.1.0` },
        capturedAt: Date.now(),
    },
});

it(`says when a device's agent is behind, and offers the update as a button`, () => {
    const el = mount([behind()]);
    const text = el.textContent ?? ``;
    // The door and the version are separate chips now: the version belongs to the agent, not the enrollment mode.
    expect(text).toContain(`desktop sync`);
    expect(headline(el)).toContain(`Agent 0.1.0`);
    expect(text).toContain(`Agent 1.183.0 has been published; this device has 0.1.0.`);
    // No button on a sync-only row: an update runs over the device connection, which this device has never had.
    expect(labels(el)).not.toContain(`Update agent`);
});

it(`says nothing about updating a device that is already current`, () => {
    const row = behind();
    const el = mount([{ ...row, report: { ...row.report!, agent: { ...row.report!.agent, installed: `1.183.0` } } }]);
    const text = el.textContent ?? ``;
    expect(text).toContain(`desktop sync`);
    expect(text).toContain(`1.183.0`);
    expect(text).not.toContain(`has been published`);
    expect(labels(el)).not.toContain(`Update agent`);
});

// The whole point of the standing verbs: an update this sandbox has to sanction first is no update at all on a
// dev build, or on a release published since it last looked at the registry. What the button is FOR is on the
// button, which is where a reader reaching for it already is — never a line under every environment.
const settled = () => {
    const row = behind();
    return {
        ...row,
        hostId: `host-1`,
        online: true,
        report: { ...row.report!, agent: { running: true, pid: 4242, build: `1.183.0`, installed: `1.183.0` } },
    };
};

it(`offers Restart alone on a connected device whose agent is current`, () => {
    const el = mount([settled()]);
    const text = el.textContent ?? ``;
    expect(labels(el)).not.toContain(`Update agent`);
    expect(labels(el)).toContain(`Restart agent`);
    expect(text).not.toContain(`Newest agent this sandbox knows of.`);
});

// The agent is the row's own meta now — a build and a state badge beside the environment it runs on — rather
// than a section of its own with a duty strip under a second copy of the machine's name.
it(`states the agent as the environment row's own build, with no group of its own`, () => {
    const el = mount([settled()]);
    const text = el.textContent ?? ``;
    expect(text).toContain(`1.183.0`);
    expect(text).not.toContain(`Agent on this device`);
    expect(text).not.toContain(`Folders`);
    expect(text).not.toContain(`every button below`);
});

// Every verb here travels over the device's own socket, which a sync-only enrollment has never held.
it(`drops both verbs on a sync-only device and names the door it is missing`, () => {
    const row = behind();
    const el = mount([{ ...row, report: { ...row.report!, agent: { running: true, pid: 4242, build: `1.183.0`, installed: `1.183.0` } } }]);
    expect(el.textContent ?? ``).toContain(`Enrolled for syncing only.`);
    expect(labels(el)).not.toContain(`Restart agent`);
    expect(labels(el)).not.toContain(`Update agent`);
});

it(`makes no claim when this sandbox doesn't know the latest release`, () => {
    latest.value = undefined;
    const el = mount([behind()]);
    const text = el.textContent ?? ``;
    expect(text).toContain(`desktop sync`);
    expect(text).toContain(`0.1.0`);
    expect(text).not.toContain(`has been published`);
    expect(labels(el)).not.toContain(`Update agent`);
});

// The invitation is a claim about the reader; an empty `devices` means "no device paired" only once the read
// has actually finished.
it(`does not offer to pair a first device while the list is still being read`, () => {
    devicesLoading.value = true;
    expect(mount([]).textContent ?? ``).not.toContain(`No device is paired`);
});

it(`offers to pair a first device once the read lands empty`, () => {
    devicesLoading.value = false;
    expect(mount([]).textContent ?? ``).toContain(`No device is paired`);
});

// Nothing on this tab hangs off a clock: rows are derived from the reading that landed, so time passing alone must
// re-render nothing. A regression here silently re-derives the whole list every tick for data that arrives every ten.
it(`does not re-derive the whole list as time passes`, async () => {
    jest.useFakeTimers();
    jest.setSystemTime(1_700_000_000_000);
    mount([managed(true), { ...managed(false), key: `desktop`, label: `desktop` }]);
    await nextTick();

    const derivedOnce = derivations;
    expect(derivedOnce).toBeGreaterThan(0);

    await advanceTimersByTimeAsync(3_000);
    await nextTick();
    expect(derivations).toBe(derivedOnce);
});

// A runner belongs to this sandbox, not to a person's workspace; filtered by host, since the buttons are that
// machine's.
it(`lists this sandbox's runners under the device holding them, with what that machine has to offer`, async () => {
    runnersList.value = [
        { id: `rig`, host: `host-1`, online: true, facts: { cpus: 16, memoryMb: 26_048, load: 0.25 } },
        { id: `elsewhere`, host: `other-host`, online: true },
    ];
    const el = mount([managed(true)]);
    await openPart(`runners`);
    const text = el.textContent ?? ``;
    expect(text).toContain(`Runners`);
    expect(text).toContain(`rig`);
    expect(text).toContain(`16 cores`);
    expect(text).not.toContain(`elsewhere`);
});

it(`keeps an offline runner's row and names the state rather than hiding it`, async () => {
    runnersList.value = [{ id: `rig`, host: `host-1`, online: false }];
    const el = mount([managed(true)]);
    await openPart(`runners`);
    expect(el.textContent ?? ``).toContain(`Offline`);
});

it(`shows the runners section and add control on a machine that has none`, async () => {
    const el = mount([managed(true)]);
    await openPart(`runners`);
    const text = el.textContent ?? ``;
    expect(text).toContain(`Runners`);
    expect(text).toContain(`Add runner`);
});

// Scoped to the runner's own row: the agent group above carries a standing "Update agent", so a search of
// the whole page can no longer say whose update button it found.
const runnerRow = (el: HTMLElement, id: string): HTMLElement => {
    const found = [...el.querySelectorAll(`[data-runner]`)].find((line) => (line.textContent ?? ``).includes(id));
    expect(found).toBeInstanceOf(HTMLElement);
    return found as HTMLElement;
};

it(`marks a runner whose build has drifted from this sandbox, and offers the update`, async () => {
    runnersList.value = [{ id: `rig`, host: `host-1`, online: true, parity: `outdated` }];
    const el = mount([managed(true)]);
    await openPart(`runners`);
    const line = runnerRow(el, `rig`);
    expect(line.textContent ?? ``).toContain(`Outdated`);
    expect(labels(line)).toContain(`Update`);
});

// THE CASE THIS LEDGER EXISTS FOR. Building a runner on somebody's laptop takes minutes, and the reader goes back to
// the board meanwhile: the page they return to must still be reading the build, hold its buttons, and then say how it
// ended, rather than offering "Add runner" again over a container still being made.
const PULLING = `intentic: [pulling-image] pulling sandbox image ghcr.io/intentic/sandbox:stable (first run can take a minute)…`;

const addRunner = async (el: HTMLElement, runner: string): Promise<void> => {
    rowButton(el, `Add runner`)?.click();
    await nextTick();
    const name = el.querySelector(`input[type="text"]`) as HTMLInputElement;
    name.value = runner;
    name.dispatchEvent(new Event(`input`));
    await nextTick();
    rowButton(el, `Create`)?.click();
    await settle();
};

it(`keeps a runner being added, its steps and then its answer, through leaving the machine's page and coming back`, async () => {
    let finish: ((said: string) => void) | undefined;
    createRunnerFlow = (onLine) => {
        onLine?.(PULLING);
        onLine?.(`aaaaaaaaaaaa: Pulling fs layer`);
        return new Promise((resolve) => {
            finish = resolve;
        });
    };
    const el = mount([managed(true)]);
    await openPart(`runners`);
    await addRunner(el, `omen`);
    // The steps `ic` takes, the running one in ic's own words; docker's lines stay behind the output toggle.
    const first = el.textContent ?? ``;
    expect(first).toContain(`Downloading the sandbox image`);
    expect(first).toContain(`pulling sandbox image ghcr.io/intentic/sandbox:stable`);
    expect(first).not.toContain(`Pulling fs layer`);
    // Nothing to add while the first one is on its way: the card already says what is coming.
    expect(first).not.toContain(`This sandbox keeps no runner`);

    await showBoard();
    expect(el.textContent ?? ``).not.toContain(`Downloading the sandbox image`);
    await select(`host-1`);
    await openPart(`runners`);
    const back = el.textContent ?? ``;
    expect(back).toContain(`Adding runner omen`);
    expect(back).toContain(`pulling sandbox image ghcr.io/intentic/sandbox:stable`);
    expect(rowButton(el, `Add runner`)?.disabled).toBe(true);

    await showBoard();
    finish?.(`Runner "omen" is up on this device and pairing with the sandbox that asked for it.`);
    await settle();
    await select(`host-1`);
    await openPart(`runners`);
    // Up, and not yet in the list: it says so rather than leaving a finished card over an empty list.
    expect(el.textContent ?? ``).toContain(`It joins the list above once it has paired with this sandbox.`);
    expect(rowButton(el, `Add runner`)?.disabled).toBe(false);
});

it(`opens a stopped runner build's output by itself, says why under it, and tries it again on a press`, async () => {
    let calls = 0;
    createRunnerFlow = (onLine) => {
        calls += 1;
        onLine?.(PULLING);
        onLine?.(`intentic: [building-environment] building intentic-sandbox-env-runner-omen:0123456789ab from the parent's approved overlay…`);
        onLine?.(`#6 ERROR: process "/bin/sh -c apt-get install -y ffmpeg" did not complete successfully: exit code: 100`);
        return Promise.reject(new Error(`the overlay build failed — nothing was started.`));
    };
    const el = mount([managed(true)]);
    await openPart(`runners`);
    await addRunner(el, `omen`);
    const text = el.textContent ?? ``;
    // The step it stopped on is drawn, the output is open because it is the answer now, and the reason is under it.
    expect(text).toContain(`Building its environment`);
    expect(text).toContain(`#6 ERROR`);
    expect(text).toContain(`the overlay build failed`);
    expect(rowButton(el, `Try again`)?.disabled).toBe(false);

    rowButton(el, `Try again`)?.click();
    await settle();
    expect(calls).toBe(2);
});

it(`says nothing about the build of a runner that matches`, async () => {
    runnersList.value = [{ id: `rig`, host: `host-1`, online: true, parity: `current` }];
    const el = mount([managed(true)]);
    await openPart(`runners`);
    const line = runnerRow(el, `rig`);
    expect(line.textContent ?? ``).not.toContain(`Outdated`);
    expect(labels(line)).not.toContain(`Update`);
});

// A sandbox's dev server can take a port on the user's own desk; the switch lives on the machine (it must hold
// while the sandbox sleeps), so these buttons run that machine's CLI rather than set a local flag.
// `null` means no device door; `undefined` would take the default instead.
const mirrored = (state: `on` | `off`, door: { hostId: string; online: boolean } | null = { hostId: `host-1`, online: true }): Device => ({
    key: `laptop`,
    label: `laptop`,
    sync: paired(),
    platform: `linux`,
    ...door,
    sandboxes: [{ slug: `work`, container: `intentic-sandbox-work`, running: true, image: `img:a` }],
    report: {
        hostname: `laptop`,
        os: `linux`,
        pairings: [{ sandboxId: `work-abc`, mode: `sync`, localDir: `/home/ada/work`, mutagenStatus: `watching`, mirroring: state }],
        // The port is carried in both states on purpose: the one-tick reading between the switch flipping and the
        // machine tearing its forwards down.
        ports: [{ port: 5173, host: `127.0.0.1`, sandboxId: `work-abc`, state: `mirrored`, command: `node vite` }],
        agent: { running: true, installed: `1.183.0` },
        capturedAt: Date.now(),
    },
});

// With mirroring off the machine reports no ports, which used to render as no line at all — identical to a
// sandbox serving nothing.
it(`says a device was told to keep its localhost clear, and offers the way back`, async () => {
    const el = mount([mirrored(`off`)]);
    const text = el.textContent ?? ``;
    // A state in two words on the card, the sentence behind it on hover.
    expect(cardOf(el, `work`)).toContain(`Portsmirroring off`);
    expect(hovers(el)).toContain(`isn't putting this sandbox's ports on its own localhost`);
    const verbs = await cardVerbs(el);
    expect(verbs).toContain(`Start mirroring`);
    expect(verbs).not.toContain(`Stop mirroring`);
    // Suppressed rather than printed under the sentence contradicting it.
    expect(text).not.toContain(`localhost:5173`);
});

// Bare, the machine's CLI acts on every sandbox it pairs; the button must travel with this row's own sandbox id.
it(`takes this sandbox's ports off that device's localhost, and nobody else's`, async () => {
    const el = mount([mirrored(`on`)]);
    expect(el.textContent ?? ``).toContain(`localhost:5173`);
    await pressCardVerb(el, `Stop mirroring`);
    expect(mirrorCalls).toEqual([{ hostId: `host-1`, command: `mirror-off`, sandboxId: `work-abc` }]);
});

// The row says the press landed in the app's words; the CLI's own output is kept, one click away, not dumped under it.
it(`says the switch worked in one line, with the machine's own answer behind Details`, async () => {
    const el = mount([mirrored(`on`)]);
    await pressCardVerb(el, `Stop mirroring`);
    await settle();
    expect(el.textContent ?? ``).toContain(`Port mirroring is off.`);
    expect(el.textContent ?? ``).not.toContain(`Port mirroring OFF for: work-abc`);
    const details = [...el.querySelectorAll(`button`)].find((control) => (control.textContent ?? ``).trim() === `Details`);
    expect(details?.getAttribute(`aria-expanded`)).toBe(`false`);
    details?.click();
    await nextTick();
    expect(el.querySelector(`pre`)?.textContent).toBe(`Port mirroring OFF for: work-abc`);
});

// Resume used to leave its whole plain stream under the row: narration, Mutagen's session lines, every pairing's path.
it(`answers Resume with one line, and puts it away when dismissed`, async () => {
    const resumed = `intentic: resuming file sync…\nResuming session sync_k3Jx9...\nintentic: Resumed file sync for work-abc:C:\\Users\\ada\\intentic\\work.`;
    mirrorAnswer = { ok: true, message: resumed };
    const row = mirrored(`on`);
    const el = mount([{ ...row, report: { ...row.report!, pairings: [{ ...row.report!.pairings[0]!, paused: true }] } }]);
    await pressCardVerb(el, `Resume syncing`);
    await settle();
    expect(el.textContent ?? ``).toContain(`File syncing resumed.`);
    expect(el.textContent ?? ``).not.toContain(`sync_k3Jx9`);
    el.querySelector<HTMLButtonElement>(`button[aria-label="Dismiss"]`)?.click();
    await nextTick();
    expect(el.textContent ?? ``).not.toContain(`File syncing resumed.`);
});

// A refusal is an answer, not a crash: it arrives as the machine explaining itself.
it(`keeps the machine's words when it declines to do it`, async () => {
    mirrorAnswer = { ok: false, message: `Turn on "Run commands" for this device.` };
    const el = mount([mirrored(`on`)]);
    await pressCardVerb(el, `Stop mirroring`);
    await settle();
    expect(el.textContent ?? ``).toContain(`Turn on "Run commands" for this device.`);
});

// The row can still say mirroring is off, but the switch needs the device connection; a button that fails when
// pressed is worse than no button.
it(`states mirroring without offering the switch on a device it cannot run commands on`, async () => {
    const el = mount([mirrored(`off`, null)]);
    expect(cardOf(el, `work`)).toContain(`Portsmirroring off`);
    const verbs = await cardVerbs(el);
    expect(verbs).not.toContain(`Start mirroring`);
});

// Mirroring off is a fact, not a fault: it must not unfold the row or warn, since that's exactly what was
// asked for.
it(`counts mirroring off as a fact rather than something to fix`, () => {
    const groups = sandboxGroups(
        [{ sandboxId: `work-abc`, mode: `sync`, localDir: `/home/ada/work`, mutagenStatus: `watching`, mirroring: `off` }],
        [{ port: 5173, sandboxId: `work-abc`, state: `busy` }],
    );
    expect(groups.map((group) => groupSummary(group))).toEqual([{ facts: [`mirroring off`], warnings: [] }]);
    expect(groups.filter(groupNeedsAttention)).toEqual([]);
});

// The same port with mirroring on is still SAID — the fact-not-fault rule above must not swallow it — but as a fact:
// nothing failed, and nothing on this page can free a number another program on that machine holds.
it(`states a busy port as a fact rather than a warning while mirroring is on`, () => {
    const groups = sandboxGroups(
        [{ sandboxId: `work-abc`, mode: `sync`, localDir: `/home/ada/work`, mutagenStatus: `watching`, mirroring: `on` }],
        [{ port: 5173, sandboxId: `work-abc`, state: `busy` }],
    );
    expect(groups.map((group) => groupSummary(group))).toEqual([{ facts: [`1 port busy here`], warnings: [] }]);
    expect(groups.filter(groupNeedsAttention)).toEqual([]);
});

// The one that stays a warning, because it is the one with a remedy on this page: the row holding the number is
// right here, with its own Stop button.
it(`warns about a port another paired sandbox took`, () => {
    const groups = sandboxGroups(
        [{ sandboxId: `work-abc`, mode: `sync`, localDir: `/home/ada/work`, mutagenStatus: `watching`, mirroring: `on` }],
        [{ port: 5173, sandboxId: `work-abc`, state: `held-by-sandbox`, heldBy: `lab-def` }],
    );
    expect(groups.map((group) => groupSummary(group))).toEqual([{ facts: [], warnings: [`1 port taken by another sandbox`] }]);
    expect(groups.filter(groupNeedsAttention)).toHaveLength(1);
});

// A port somebody told this device to leave alone is the opposite of a fault; it is counted so the row can say what
// became of every port it serves, and it never unfolds anything.
it(`counts a port set aside as a fact of its own`, () => {
    const groups = sandboxGroups(
        [{ sandboxId: `work-abc`, mode: `sync`, localDir: `/home/ada/work`, mutagenStatus: `watching`, mirroring: `on` }],
        [{ port: 5440, sandboxId: `work-abc`, state: `ignored` }],
    );
    expect(groups.map((group) => groupSummary(group))).toEqual([{ facts: [`1 port left alone`], warnings: [] }]);
    expect(groups.filter(groupNeedsAttention)).toEqual([]);
});

// A card under this list used to hold the whole subject in the singular; now each row states its own enrollment.

// A ports-only machine: no folder, no file sync, must never be described as syncing files.
const mirrorOnly = (): Device => ({
    key: `colleague`,
    label: `colleague-pc`,
    sync: paired(`mirror`, `colleague`),
    platform: `linux`,
    report: {
        hostname: `colleague`,
        os: `linux`,
        pairings: [{ sandboxId: `work-abc`, mode: `mirror` }],
        ports: [{ port: 5173, host: `127.0.0.1`, sandboxId: `work-abc`, state: `mirrored` }],
        agent: { running: true, installed: `1.183.0` },
        capturedAt: Date.now(),
    },
});

it(`says which half of desktop sync each device holds`, async () => {
    const el = mount([mirrored(`on`), mirrorOnly()]);
    // On the board it is the door each machine is reached through, on its name's hover: a fact nobody scans a fleet
    // for, so not a line on every tile.
    expect(hovers(el)).toContain(`desktop sync`);
    expect(hovers(el)).toContain(`ports only`);

    // On the machine's own page a WORKING enrollment says nothing: the folder and the mirrored ports in its
    // Sandboxes section are the same fact in the machine's own numbers, and the sentence was printed regardless.
    await select(`host-1`);
    expect(el.textContent ?? ``).not.toContain(`syncing files and ports`);
    await openPart(`side:laptop`);
    expect(el.textContent ?? ``).toContain(`Accessdesktop sync`);
    await select(`colleague`);
    expect(el.textContent ?? ``).not.toContain(`mirroring ports`);
    await openPart(`side:colleague`);
    expect(el.textContent ?? ``).toContain(`Accessports only`);
});

// Opening this tab paints the list restored from the last visit before the first read lands. Ageing that reading
// against the clock accused a machine that was answering perfectly of having gone quiet, with a second warning about
// its loop, for as long as the read took.
it(`accuses a machine of nothing on a reading held since an earlier visit`, async () => {
    const landed = Date.now() - 3 * 24 * 60 * 60_000;
    const row = mirrored(`on`);
    const held: Device = {
        ...row,
        sync: { machine: `laptop`, mode: `sync`, seenAt: landed },
        report: { ...row.report!, capturedAt: landed, agent: { running: true, installed: `1.183.0`, lastTickAt: landed } },
    };
    const el = mount([held]);
    readAt.value = landed + 1_000;
    await nextTick();
    const text = el.textContent ?? ``;
    expect(text).not.toContain(`Last heard from`);
    expect(text).not.toContain(`gone quiet`);
    expect(text).not.toContain(`Agent stalled`);

    // The same reading handed over now is a machine that really has stopped answering, and says so.
    readAt.value = Date.now();
    await nextTick();
    expect(el.textContent ?? ``).toContain(`Last heard from`);
});

// Pause had no button before: the row's own sandbox id travels with the command, same as mirroring's.
it(`pauses this pairing's file syncing, and nobody else's`, async () => {
    const el = mount([mirrored(`on`)]);
    await pressCardVerb(el, `Pause syncing`);
    expect(mirrorCalls).toEqual([{ hostId: `host-1`, command: `sync-pause`, sandboxId: `work-abc` }]);
});

// The label points whichever way the machine currently reports, like the mirroring switch.
it(`offers Resume, and no Pause, on a pairing the machine reports as paused`, async () => {
    const row = mirrored(`on`);
    const paused = {
        ...row,
        report: { ...row.report!, pairings: [{ ...row.report!.pairings[0]!, paused: true }] },
    };
    const el = mount([paused]);
    const verbs = await cardVerbs(el);
    expect(verbs).toContain(`Resume syncing`);
    expect(verbs).not.toContain(`Pause syncing`);
});

// A mirror enrollment has no session to pause; better no button than one that always refuses.
it(`does not offer to pause a device that only mirrors ports`, async () => {
    const el = mount([{ ...mirrorOnly(), hostId: `host-1`, online: true }]);
    const verbs = await cardVerbs(el);
    expect(verbs).not.toContain(`Pause syncing`);
    // Mirroring is still switchable: that half is exactly what a mirror enrollment does.
    expect(verbs).toContain(`Stop mirroring`);
});

// A sync pairing whose sandbox was unreachable when its session was due has the mode and no session: the
// machine reports no status for it, and Pause would ask Mutagen for a name it cannot resolve.
it(`says a sync pairing is not syncing, and offers no Pause, when the machine reports no session`, async () => {
    const row = mirrored(`on`);
    const sessionless = {
        ...row,
        report: { ...row.report!, pairings: [{ ...row.report!.pairings[0]!, mutagenStatus: undefined }] },
    };
    const el = mount([sessionless]);
    expect(el.textContent ?? ``).toContain(`not syncing`);
    const verbs = await cardVerbs(el);
    expect(verbs).not.toContain(`Pause syncing`);
    // Unpairing still works: the pairing is real, it is the session that is missing.
    expect(verbs).toContain(`Unpair`);
});

// Ends a pairing only a fresh one-liner remakes, so it asks first and goes to the machine, which self-revokes.
it(`asks before unpairing, then tells the machine to do it`, async () => {
    const el = mount([mirrored(`on`)]);
    await pressCardVerb(el, `Unpair`);
    expect(mirrorCalls).toEqual([]);
    expect(document.body.textContent ?? ``).toContain(`stops syncing this sandbox's files`);

    // The last match is the dialog's own button; it teleports to the end of <body>.
    [...document.body.querySelectorAll(`button`)].findLast((control) => (control.textContent ?? ``).trim() === `Unpair`)?.click();
    await nextTick();
    expect(mirrorCalls).toEqual([{ hostId: `host-1`, command: `sync-unpair`, sandboxId: `work-abc` }]);
});

// (2026-10-15) A key no device card holds lets a computer knock and no row stands for it: the daemon's invariant named
// `radarsu-rog` on every boot, with nothing on screen that could withdraw it. Listed apart, with the button that does.
// (2026-10-18) In the owner's words: a leftover connection, removed with "Remove", not a key withdrawn.
it(`lists a leftover connection no card holds, and removes it on the owner's word`, async () => {
    cardless.value = [{ id: `old-desk`, card: `old-desk`, environment: `native` }];
    const el = mount([mirrored(`on`)]);
    const text = el.textContent ?? ``;
    expect(text).toContain(`Leftover connections`);
    expect(text).toContain(`A computer once connected as "old-desk", a device that's no longer here.`);
    [...el.querySelectorAll(`button`)].find((control) => (control.textContent ?? ``).trim() === `Remove`)?.click();
    await nextTick();
    expect(withdrawn).toEqual([`old-desk`]);
});

// The case the owner met: the card was named after the computer's hostname, then became "rog" with a fresh pairing, so
// the old one is that same computer under its old name, and the row says which machine on the board it belongs to.
it(`names the machine a leftover connection belongs to when its old name is that machine's hostname`, () => {
    cardless.value = [
        { id: `radarsu-rog`, card: `radarsu-rog`, environment: `native` },
        { id: `radarsu-rog::wsl:archlinux`, card: `radarsu-rog`, environment: `wsl:archlinux` },
    ];
    const el = mount([{ ...mirrored(`on`), key: `rog`, label: `rog`, report: { ...mirrored(`on`).report!, hostname: `radarsu-rog` } }]);
    const text = el.textContent ?? ``;
    expect(text).toContain(`An earlier connection of rog, under an old name. rog is connected again and doesn't need it.`);
    expect(text).toContain(`WSL archlinux on rog, under an old name.`);
});

// (2026-10-18) Two live connections under one machine id are kept by the daemon (hosts/host-dedupe.ts), and the board
// joins machines on that id, so it would draw them as one without a word: the page says why and how the copy gets its own.
it(`warns when two connected computers report the same identity, naming both`, () => {
    identities.value = [
        {
            machineId: `m-1`,
            connections: [
                { id: `rog`, card: `rog`, environment: `native` },
                { id: `rog-vm`, card: `rog-vm`, environment: `native` },
            ],
        },
        {
            machineId: `m-1`,
            connections: [
                { id: `rog::wsl:archlinux`, card: `rog`, environment: `wsl:archlinux` },
                { id: `rog-vm::wsl:archlinux`, card: `rog-vm`, environment: `wsl:archlinux` },
            ],
        },
    ];
    const el = mount([mirrored(`on`)]);
    const text = el.textContent ?? ``;
    expect(text).toContain(`Two computers say they are the same one`);
    expect(text).toContain(`"rog", "rog-vm" are connected at once`);
    expect(text).toContain(`WSL archlinux on "rog", WSL archlinux on "rog-vm" are connected at once`);
    expect(text).toContain(`delete .intentic/machine/machine-id`);
});

// Withdrawing is the daemon's maintainer floor; below it there is nothing to press, so nothing is drawn.
it(`does not offer a leftover connection to a member below maintainer`, () => {
    role.value = `writer`;
    cardless.value = [{ id: `radarsu-rog`, card: `radarsu-rog`, environment: `native` }];
    const el = mount([mirrored(`on`)]);
    expect(el.textContent).not.toContain(`Leftover connections`);
});

// Replaces a button that used to revoke every paired device at once. It ends everything on the page, so it is the
// computer's own ⋯, on its line.
it(`revokes one device's access, naming that machine alone`, async () => {
    const el = mount([mirrored(`on`)]);
    await pressMachineVerb(el, `Revoke this device's access`);
    expect(revokeCalls).toEqual([]);
    expect(document.body.textContent ?? ``).toContain(`every other paired device keeps syncing`);

    // The dialog's own confirm, which teleports past the row's button that opened it.
    [...document.body.querySelectorAll(`button`)].findLast((control) => (control.textContent ?? ``).includes(`Revoke access`))?.click();
    await nextTick();
    expect(revokeCalls).toEqual([`laptop`]);
});

// This is the sandbox's own door, so it's offered even on a machine this sandbox can't reach at all.
it(`offers to revoke a device that has no connection to run commands on`, async () => {
    const el = mount([mirrored(`off`, null)]);
    expect(await machineVerbs(el)).toContain(`Revoke this device's access`);
    const verbs = await cardVerbs(el);
    expect(verbs).not.toContain(`Unpair`);
});

// Maintainer and up, matching the daemon's floor: a maintainer cuts a device off exactly as the owner does.
it(`lets a maintainer revoke one device's access too`, async () => {
    role.value = `maintainer`;
    const el = mount([mirrored(`on`)]);
    await pressMachineVerb(el, `Revoke this device's access`);
    [...document.body.querySelectorAll(`button`)].findLast((control) => (control.textContent ?? ``).includes(`Revoke access`))?.click();
    await nextTick();
    expect(revokeCalls).toEqual([`laptop`]);
});

// Below that floor a member only ever drops their own mirror enrollment; writer is the tier just under it.
it(`does not offer the revoke to a member below maintainer`, async () => {
    role.value = `writer`;
    expect(await machineVerbs(mount([mirrored(`on`)]))).not.toContain(`Revoke this device's access`);
});

it(`says nothing about revoking a device that is not enrolled for sync`, async () => {
    expect(await machineVerbs(mount([managed(true)]))).not.toContain(`Revoke this device's access`);
});

// These answer "I'm working on something else on this laptop": the same two commands as the pairing switches,
// run bare.

// Two pairings, so "every sandbox this machine pairs" is a claim with something in it.
const twoPairings = (first: Partial<Record<string, unknown>> = {}, second: Partial<Record<string, unknown>> = {}): Device => ({
    key: `rog`,
    label: `radarsu-rog`,
    sync: paired(),
    platform: `linux`,
    hostId: `host-1`,
    online: true,
    report: {
        hostname: `radarsu-rog`,
        os: `linux`,
        pairings: [
            { sandboxId: `work-a`, mode: `sync`, localDir: `/home/ada/a`, mutagenStatus: `watching`, ...first },
            { sandboxId: `work-b`, mode: `sync`, localDir: `/home/ada/b`, mutagenStatus: `watching`, ...second },
        ],
        ports: [],
        agent: { running: true, installed: `1.183.0` },
        capturedAt: Date.now(),
    },
});

// The two switches are buttons in the list's header, named for their half and where it stands; the verbs are in
// their menus, each with the sentence for the side it acts on.
const openSwitch = async (el: HTMLElement, half: string): Promise<void> => {
    [...el.querySelectorAll<HTMLButtonElement>(`button[aria-haspopup="menu"]`)].find((control) => (control.textContent ?? ``).trim().startsWith(half))?.click();
    await nextTick();
};
// A switch's menu row reads its verb, then the sentence for its side.
const switchRow = (verb: string): HTMLAnchorElement | undefined =>
    [...document.body.querySelectorAll<HTMLAnchorElement>(`.p-contextmenu a`)].findLast((row) => (row.textContent ?? ``).trim().startsWith(verb));

it(`pauses file syncing for every sandbox on the device, with no sandbox named`, async () => {
    const el = mount([twoPairings()]);
    expect(labels(el)).toContain(`Filessyncing`);
    await openSwitch(el, `Files`);
    switchRow(`Pause all`)?.click();
    await nextTick();
    expect(mirrorCalls).toEqual([{ hostId: `host-1`, command: `sync-pause`, sandboxId: undefined }]);
});

it(`stops port mirroring for every sandbox on the device`, async () => {
    const el = mount([twoPairings()]);
    await openSwitch(el, `Ports`);
    switchRow(`Turn all off`)?.click();
    await nextTick();
    expect(mirrorCalls).toEqual([{ hostId: `host-1`, command: `mirror-off`, sandboxId: undefined }]);
});

// Per-pairing switches can leave a machine mixed; a single button would silently undo half of what was
// deliberately set differently.
it(`says which pairings disagree and offers both directions`, async () => {
    const el = mount([twoPairings({ mirroring: `off` }, { mirroring: `on` })]);
    expect(labels(el)).toContain(`Ports1 of 2 off`);
    await openSwitch(el, `Ports`);
    // One side: the button carries the count, so its rows are the two directions and nothing else.
    expect(switchRow(`Turn all on`)?.textContent?.trim()).toBe(`Turn all on`);
    expect(switchRow(`Turn all off`)?.textContent?.trim()).toBe(`Turn all off`);
});

// Over a single pairing these buttons would run the same command as that row's own, twenty pixels away, under
// a wider and scarier label.
it(`drops the device-scoped switches over a single pairing, and counts them above one`, async () => {
    const lone = mount([{ ...mirrorOnly(), hostId: `host-1`, online: true }]);
    expect(labels(lone).filter((label) => label.startsWith(`Ports`) || label.startsWith(`Files`))).toEqual([]);
    expect(await machineVerbs(lone)).toContain(`Revoke this device's access`);

    const el = mount([twoPairings()]);
    expect(labels(el)).toContain(`Portson`);
    await openSwitch(el, `Ports`);
    expect(switchRow(`Turn all off`)?.textContent?.trim()).toBe(`Turn all off`);
});

// letting a machine go of a sandbox, one row or several

// What a machine collects: one sandbox it runs, and one it only holds the files of because that sandbox lives
// somewhere else. The second row is the one this page used to draw with no verb at all.
const holdings = (): Device => {
    const row = twoPairings();
    return { ...row, sandboxes: [{ slug: `work-a`, container: `intentic-sandbox-work-a`, running: true, image: `img:a` }] };
};

const rowButton = (el: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((control) => (control.textContent ?? ``).trim() === label);

// Selecting is asked for: the header's Select puts a box on every row and the bar over them.
const startSelecting = async (el: HTMLElement): Promise<void> => {
    rowButton(el, `Select`)?.click();
    await nextTick();
};

// A removal is a chain of awaits per row, and a tick only flushes what is already queued: this runs the queue out.
const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn += 1) {
        // each tick is what queues the next, so they cannot overlap
        await nextTick();
    }
};

// A row whose container is somewhere else has no power state to change, so every verb the page had was about
// somebody else's row; its only exit was a button two clicks inside it.
it(`gives a sandbox this machine only syncs a verb of its own`, async () => {
    granted();
    const el = mount([holdings()]);
    // Both cards carry the same ⋯; the one whose container is elsewhere holds the one act that applies to it.
    expect(el.querySelectorAll(`section[aria-label] button[aria-label="More actions"]`)).toHaveLength(1);
    await openTile(el, `b`);
    expect(el.querySelectorAll(`section[aria-label] button[aria-label="More actions"]`)).toHaveLength(1);
    // Its file and port verbs, and Remove, which on a row with no container here IS the unpairing: no second Unpair.
    expect(await cardVerbs(el, `not running here`)).toEqual([`Pause syncing`, `Stop mirroring`, `Remove`]);
    // Its glyph says why, on hover: the container is not on this machine.
    expect(hovers(el)).toContain(`Not running here, Files or ports only`);
});

// A container removed on its own leaves an enrollment pointing at nothing, which is exactly the row this page was
// full of. So the menu's Remove is the list's own act: both halves, whichever of them the row holds.
it(`takes the container and the pairing together, and names each before it does`, async () => {
    granted();
    const el = mount([holdings()]);
    // The card open on arrival is the sandbox this machine runs.
    el.querySelector<HTMLButtonElement>(`section[aria-label] button[aria-label="More actions"]`)?.click();
    await nextTick();
    menuRow(`Remove`)?.click();
    await nextTick();
    expect(mirrorCalls).toEqual([]);
    expect(verbCalls).toEqual([]);
    expect(everything()).toContain(`1 sandbox is deleted on radarsu-rog`);
    expect(everything()).toContain(`1 sandbox stops syncing and mirroring ports`);

    dialogButton(`Remove`)?.click();
    await settle();
    expect(verbCalls).toEqual([{ hostId: `host-1`, slug: `work-a`, op: `remove` }]);
    expect(mirrorCalls).toEqual([{ hostId: `host-1`, command: `sync-unpair`, sandboxId: `work-a` }]);
});

// The row whose container lives elsewhere: one half applies, and the dialog says only that half.
it(`ends the pairing alone on a sandbox this machine does not run`, async () => {
    granted();
    const el = mount([holdings()]);
    await openTile(el, `b`);
    await pressCardVerb(el, `Remove`, `not running here`);
    // The menu and modal teleport separately; wait for the question, rather than counting render ticks.
    await waitFor(() => expect(everything()).toContain(`Remove b from radarsu-rog?`));
    expect(everything()).not.toContain(`deleted on radarsu-rog`);

    dialogButton(`Remove`)?.click();
    await settle();
    expect(verbCalls).toEqual([]);
    expect(mirrorCalls).toEqual([{ hostId: `host-1`, command: `sync-unpair`, sandboxId: `work-b` }]);
});

// The leftovers of sandboxes that run elsewhere, or no longer exist, with their syncing paused: on rog they were six of
// eleven rows. They fold behind one counted press on the picture, and each is still a card with its ⋯ once shown.
it(`folds the sandboxes that do nothing on this computer under one press`, async () => {
    granted();
    const el = mount([holdings()].map((row) => ({ ...row, report: { ...row.report!, pairings: row.report!.pairings.map((pairing) => (pairing.sandboxId === `work-b` ? { ...pairing, paused: true } : pairing)) } })));
    const fold = [...el.querySelectorAll<HTMLButtonElement>(`button[aria-expanded]`)].find((button) => (button.textContent ?? ``).includes(`idle`));
    expect(fold?.textContent?.trim()).toBe(`1 idle`);
    expect(fold?.getAttribute(`aria-expanded`)).toBe(`false`);
    expect([...el.querySelectorAll(`[data-map-kept]`)].map((chip) => chip.textContent?.trim())).toEqual([]);

    fold?.click();
    await nextTick();
    await openTile(el, `b`);
    expect(cardOf(el, `b`)).toContain(`Files~/bpaused`);
    expect(await cardVerbs(el, `not running here`)).toEqual([`Resume syncing`, `Stop mirroring`, `Remove`]);
});

// Selecting is how the list is managed: a box on every row, one over the list that ticks them all, and a bar offering
// only what the ticked rows can take.
it(`removes several sandboxes on one press, from the bar over the ticked rows`, async () => {
    granted();
    const el = mount([holdings()]);
    // No boxes until asked for: the list is read far more often than it is acted on in bulk.
    expect(boxes(el)).toHaveLength(0);
    await startSelecting(el);
    // The sandboxes are picked on the picture; beside it, the box over them all, and no verb before anything is picked.
    expect(boxes(el)).toHaveLength(1);
    expect(labels(el)).not.toContain(`Remove`);

    boxes(el)[0]?.click();
    await nextTick();
    expect(el.textContent ?? ``).toContain(`2 selected`);
    // Each picked sandbox's card, with its own box to drop it from the batch.
    expect(boxes(el)).toHaveLength(3);
    // One row runs, the other only syncs: Stop acts on the one it can, and says how many.
    expect(labels(el)).toContain(`Stop 1`);

    rowButton(el, `Remove`)?.click();
    await nextTick();
    // Both halves are named, each counted over the rows it is about.
    expect(everything()).toContain(`1 sandbox is deleted on radarsu-rog`);
    expect(everything()).toContain(`2 sandboxes stop syncing`);

    dialogButton(`Remove`)?.click();
    await settle();
    expect(verbCalls).toEqual([{ hostId: `host-1`, slug: `work-a`, op: `remove` }]);
    expect(mirrorCalls).toEqual([
        { hostId: `host-1`, command: `sync-unpair`, sandboxId: `work-a` },
        { hostId: `host-1`, command: `sync-unpair`, sandboxId: `work-b` },
    ]);
});

// Removing the sandbox serving this page takes the connection down with it, abandoning every row still queued
// behind it. Its own row still removes it, and that dialog warns.
it(`keeps the sandbox you are using out of a batch, and says why its box is dead`, async () => {
    granted();
    const row = holdings();
    // Three rows, so two are batchable with the one in use out of it: the bar is never drawn over a single row.
    const three = {
        ...row,
        report: {
            ...row.report!,
            pairings: [...row.report!.pairings, { sandboxId: `work-c`, mode: `sync` as const, localDir: `/home/ada/c`, mutagenStatus: `watching` }],
        },
    };
    daemon.value = `https://work-a.example.com`;
    const el = mount([three]);
    await startSelecting(el);
    // The plate in use stays on the picture with its mark dead, and says why on its hover.
    const inUse = el.querySelector(`[data-map-tile][aria-label="a"]`);
    expect(inUse?.getAttribute(`aria-disabled`)).toBe(`true`);
    expect(hovers(el)).toContain(`Can't batch, Use its ⋯ menu`);
    // Pressing it picks nothing.
    await openTile(el, `a`);
    expect(el.textContent ?? ``).not.toContain(`1 selected`);
    // Ticking every row ticks every row that can go, and none that can't.
    boxes(el)[0]?.click();
    await nextTick();
    expect(el.textContent ?? ``).toContain(`2 selected`);
    expect(inUse?.getAttribute(`aria-pressed`)).toBe(`false`);
    expect([...el.querySelectorAll(`section[aria-label]`)].map((card) => card.getAttribute(`aria-label`))).toEqual([`b`, `c`]);
});

// Removing the sandbox serving this page takes down the daemon that would have carried the unpair, so this one row
// reverses the two halves: unpair first, or the device keeps a pairing nothing here can ever end.
it(`unpairs before removing the sandbox that is serving the page`, async () => {
    granted();
    daemon.value = `https://work-a.example.com`;
    const el = mount([holdings()]);
    el.querySelector<HTMLButtonElement>(`section[aria-label] button[aria-label="More actions"]`)?.click();
    await nextTick();
    menuRow(`Remove`)?.click();
    await nextTick();
    expect(everything()).toContain(`This is the sandbox you are using right now`);

    dialogButton(`Remove`)?.click();
    await settle();
    expect(flow).toEqual([`sync-unpair:work-a`, `remove:work-a`]);
});

// Over one row this would be that row's own button twenty pixels away in a wider, scarier label — the same floor
// the machine-wide sync switches keep.
it(`draws no batch bar over a single removable row`, () => {
    granted();
    const row = holdings();
    const one = { ...row, report: { ...row.report!, pairings: [row.report!.pairings[0]!] } };
    const el = mount([one]);
    expect(rowButton(el, `Select`)).toBeUndefined();
    expect(boxes(el)).toHaveLength(0);
    expect(el.textContent ?? ``).not.toContain(`Select all`);
    // The row itself still has its menu, which is where a single removal belongs.
    expect(el.querySelector(`button[aria-label="More actions"]`)).not.toBeNull();
});

// Three power verbs just run, one row at a time through the one door, and the list gets one answer for all of them. The
// sandbox runs them, as one request, so a closed tab does not stop the batch after the first.
it(`stops every ticked running sandbox on one press, and says so once`, async () => {
    granted();
    const el = mount([busyMachine()]);
    await startSelecting(el);
    boxes(el)[0]?.click();
    await nextTick();
    // Two of the three run: Stop names its count, Start the one it would start, Update all three.
    expect(labels(el)).toEqual(expect.arrayContaining([`Start 1`, `Stop 2`, `Restart 2`, `Update`, `Remove`]));

    rowButton(el, `Stop 2`)?.click();
    await waitFor(() => expect(el.textContent ?? ``).toContain(`radarsu-rog: 2 sandboxes stopped.`));
    expect(batchesAsked).toEqual([{ id: `host-1`, op: `stop`, slugs: [`sandbox-bce57bb9fe3b`, `sandbox-0738cd6b5027`] }]);
    expect(verbCalls.map((call) => `${call.op}:${call.slug}`)).toEqual([`stop:sandbox-bce57bb9fe3b`, `stop:sandbox-0738cd6b5027`]);
    // The ticks went with the press, and the picking with them: the picture opens again on a press.
    expect(el.textContent ?? ``).not.toContain(`selected`);
    expect(rowButton(el, `Select`)?.textContent?.trim()).toBe(`Select`);
});

it(`shows translated progress while a batch stop is still running`, async () => {
    granted();
    const el = mount([busyMachine()]);
    await startSelecting(el);
    boxes(el)[0]?.click();
    await nextTick();
    holdVerb = true;
    rowButton(el, `Stop 2`)?.click();
    await nextTick();
    expect(el.querySelector(`[role="status"]`)?.textContent).toBe(`Stopping 1 of 2…`);

    holdVerb = false;
    releaseVerb?.();
    await waitFor(() => expect(el.textContent ?? ``).toContain(`radarsu-rog: 2 sandboxes stopped.`));
    expect([...el.querySelectorAll(`[role="status"]`)].map((status) => status.textContent)).not.toContain(`Stopping 1 of 2…`);
});

// compat(daemon<1.454.0): a daemon without the batch routes is still sent each sandbox's op, one after another.
it(`on a daemon from before the batch, sends each ticked sandbox's op from the page`, async () => {
    granted();
    setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => !name.startsWith(`deviceBatches.`)));
    const el = mount([busyMachine()]);
    await startSelecting(el);
    boxes(el)[0]?.click();
    await nextTick();
    rowButton(el, `Stop 2`)?.click();
    await waitFor(() => expect(el.textContent ?? ``).toContain(`radarsu-rog: 2 sandboxes stopped.`));
    expect(batchesAsked).toEqual([]);
    expect(verbCalls.map((call) => `${call.op}:${call.slug}`)).toEqual([`stop:sandbox-bce57bb9fe3b`, `stop:sandbox-0738cd6b5027`]);
});

// An update takes each sandbox offline while it restarts, so it asks first, naming every row.
it(`asks before updating several sandboxes, naming each`, async () => {
    granted();
    const el = mount([busyMachine()]);
    await startSelecting(el);
    boxes(el)[0]?.click();
    await nextTick();
    rowButton(el, `Update`)?.click();
    await nextTick();
    expect(verbCalls).toEqual([]);
    expect(everything()).toContain(`Update 3 sandboxes on radarsu-rog?`);
    expect(everything()).toContain(`sandbox-4c64429cade7`);

    dialogButton(`Update`)?.click();
    await waitFor(() => expect(verbCalls.map((call) => call.op)).toEqual([`update`, `update`, `update`]));
    expect(batchesAsked.map((ask) => ask.op)).toEqual([`update`]);
});

// one PC, two doors
// Windows and the WSL distro on it answer as two devices and are one computer: one engine, one screen, one set of
// disks. The board used to draw two cards with every container twice; the page now draws one machine whose
// environments are rows of their own and whose sandboxes are listed once.

const CONTAINER = { slug: `work`, container: `intentic-sandbox-work`, running: true, image: `ghcr.io/intentic/sandbox:2.3.1` };

const windowsSide = (): Device => ({
    key: `rog`,
    label: `rog`,
    hostId: `rog`,
    online: true,
    platform: `windows`,
    facts: {
        os: `Microsoft Windows 11 Home`,
        arch: `x64`,
        shell: `PowerShell 7`,
        home: `C:\\Users\\radar`,
        roots: [],
        hostname: `rog`,
        wslDistros: [`Arch`, `Ubuntu`, `docker-desktop`],
    },
    sandboxes: [CONTAINER],
    report: { hostname: `rog`, os: `win32`, pairings: [], ports: [], agent: { running: true, installed: `1.183.0` }, capturedAt: Date.now() },
});

// The distro's own connection of the PC's card (`<card>::wsl:<distro>`, hosts.ts): its own agent, its own socket, its
// own version, admitted on the card's switches.
const distroSide = (): Device => ({
    key: `rog:wsl`,
    label: `rog::wsl:Arch`,
    hostId: `rog::wsl:Arch`,
    online: true,
    platform: `linux`,
    sync: paired(`sync`, `rog`),
    facts: { os: `Arch Linux`, arch: `x64`, shell: `/usr/bin/zsh`, home: `/home/radarsu`, roots: [], hostname: `rog`, wsl: { distro: `Arch` } },
    sandboxes: [CONTAINER],
    report: {
        hostname: `rog`,
        os: `linux`,
        wsl: { distro: `Arch` },
        pairings: [{ sandboxId: `work`, mode: `sync`, localDir: `/home/radarsu/work`, mutagenStatus: `watching` }],
        ports: [],
        agent: { running: true, installed: `1.183.0` },
        capturedAt: Date.now(),
    },
});

// ONE CARD, not two: the owner connected a computer, and each OS install on it is a connection of that card. Both
// rows read their switches through it.
const bothDoors = (): void => {
    capabilities.value = [{ id: `rog`, kind: `device`, config: { platform: `windows`, shell: `on`, sandboxes: `on` } }];
};

it(`draws a Windows PC and its distro as one card, with each side's own state`, async () => {
    bothDoors();
    const loneMachine: Device = {
        key: `radarsu-omen`,
        label: `radarsu-omen`,
        platform: `windows`,
        facts: { os: `Microsoft Windows 11 Pro`, shell: `PowerShell 7`, arch: `x64`, home: `C:\\Users\\radar`, roots: [] },
        agentVersion: `1.279.0`,
        online: true,
    };
    const el = mount([distroSide(), windowsSide(), loneMachine]);
    await showBoard();
    const text = el.textContent ?? ``;
    expect(text).toContain(`Windows 11 Home`);
    expect(text).toContain(`Arch Linux on WSL`);
    // One card, not two: two machines on the board, and the PC's card leaves its container to the page.
    const cards = [...el.querySelectorAll(`a`)];
    expect(cards).toHaveLength(2);
    const pc = cards.find((card) => card.textContent?.includes(`Windows 11 Home`));
    expect(pc?.textContent).not.toContain(`work`);
    // A lone machine's one environment is the machine itself: its OS rides the tile's own line, with no chip for a
    // side. The PC carries one chip per side, each under its own OS's mark.
    const lone = cards.find((card) => card.textContent?.includes(`radarsu-omen`));
    const sides = [`Windows 11 Home`, `Arch Linux on WSL`];
    const chips = (card: Element | undefined): string[] =>
        [...(card?.querySelectorAll(`li`) ?? [])].flatMap((item) => sides.filter((side) => item.textContent?.trim() === side));
    expect(chips(lone)).toEqual([]);
    // The vendor drops out of a Windows label: the mark beside it already says whose it is.
    expect(lone?.textContent).toContain(`Windows 11 Pro`);
    expect(lone?.textContent).not.toContain(`Microsoft`);
    expect(chips(pc)).toEqual(sides);
});

it(`opens the PC as one picture: each side drawn once, the sandbox once, and the distros the Windows side lists`, async () => {
    latest.value = `1.186.0`;
    bothDoors();
    const el = mount([distroSide(), windowsSide()]);
    await nextTick();
    const text = el.textContent ?? ``;
    // The distro drawn inside the Windows side that hosts it, each pressable for its own row.
    const windows = el.querySelector(`button[aria-label="Windows 11 Home"]`);
    const distro = el.querySelector(`button[aria-label="Arch Linux on WSL"]`);
    expect(windows).not.toBeNull();
    expect(distro).not.toBeNull();
    expect(windows?.parentElement?.contains(distro ?? null)).toBe(true);
    expect(text).not.toContain(`PowerShell 7`);
    // The sandbox is the machine's, drawn once on the picture, and its card the one beside it.
    expect(el.querySelectorAll(`[data-map-tile]`)).toHaveLength(1);
    expect(el.querySelectorAll(`section[aria-label]`)).toHaveLength(1);
    // The distro already connected is drawn above; only the one with no door yet is offered, inside the side listing it.
    expect(text).not.toContain(`WSL distros on this PC`);
    expect(text).not.toContain(`connected as rog::wsl:Arch`);
    expect(text).toContain(`Ubuntu`);
    expect(labels(el)).toContain(`Connect`);
    // Docker Desktop's own distro is listed by `wsl -l` but is no environment of the PC.
    expect(text).not.toContain(`docker-desktop`);
    // One Update for the computer, on its line: an update moves every side.
    expect(labels(el).filter((label) => label === `Update agent`)).toHaveLength(1);
    // One Runners for the PC, not one per door.
    expect((text.match(/Runners/g) ?? []).length).toBe(1);
    // Each side's own panel: its door, which is what every command is addressed to, its shell and home as facts,
    // and one Restart, since a restart is one process.
    await openPart(`side:rog:wsl`);
    expect(el.textContent ?? ``).toContain(`rog::wsl:Arch`);
    expect(el.textContent ?? ``).toContain(`Shell/usr/bin/zsh`);
    expect(labels(el).filter((label) => label === `Restart agent`)).toHaveLength(1);
    await openPart(`side:${windowsSide().key}`);
    expect(el.textContent ?? ``).toContain(`ShellPowerShell 7`);
    expect(labels(el).filter((label) => label === `Restart agent`)).toHaveLength(1);
});

it(`sends a container verb through the Windows door and a folder verb through the distro's`, async () => {
    bothDoors();
    const el = mount([distroSide(), windowsSide()]);
    await nextTick();
    await openTile(el, `work`);
    rowButton(el, `Stop`)?.click();
    await nextTick();
    // Stopping the sandbox this page is not using needs no confirmation; the op leaves at once.
    expect(verbCalls.map((call) => call.hostId)).toEqual([`rog`]);
    // The card's ⋯ waits out the stop, as every verb on the page does while one is under way.
    await waitFor(() => expect(el.querySelector<HTMLButtonElement>(`section[aria-label="work"] button[aria-label="More actions"]`)?.disabled).toBe(false));
    await pressCardVerb(el, `Pause syncing`);
    await nextTick();
    expect(mirrorCalls).toEqual([{ hostId: `rog::wsl:Arch`, command: `sync-pause`, sandboxId: `work` }]);
});

// THE ROG CASE: both sides keep folders, so each half used to be two rows of its own, "Pause all" twice over. It is one
// button per half, counted over the whole PC, and its menu names the side each verb acts on.
it(`gives a PC whose sides both keep folders one button per half, its menu naming each side`, async () => {
    bothDoors();
    const windows = windowsSide();
    const distro = distroSide();
    const pairs = (prefix: string, paused: boolean) => [
        { sandboxId: `${prefix}-a`, mode: `sync` as const, localDir: `/x/${prefix}-a`, mutagenStatus: `watching`, paused },
        { sandboxId: `${prefix}-b`, mode: `sync` as const, localDir: `/x/${prefix}-b`, mutagenStatus: `watching` },
    ];
    const el = mount([
        { ...distro, report: { ...distro.report!, pairings: pairs(`wsl`, false) } },
        { ...windows, sync: paired(`sync`, `rog`), report: { ...windows.report!, pairings: pairs(`win`, true) } },
    ]);
    await nextTick();
    expect(labels(el).filter((label) => label.startsWith(`Files`) || label.startsWith(`Ports`))).toEqual([`Files1 of 4 paused`, `Portson`]);
    await openSwitch(el, `Files`);
    const rows = [...document.body.querySelectorAll(`.p-contextmenu a`)].map((row) => (row.textContent ?? ``).trim());
    expect(rows).toEqual([
        `Resume allWindows 11 Home · Paused for 1 of 2 sandboxes`,
        `Pause allWindows 11 Home · Paused for 1 of 2 sandboxes`,
        `Pause allArch Linux on WSL · On for all 2 sandboxes`,
    ]);
});

// One Update for the computer, through its Windows side, which brings its distros level first and itself last.
it(`updates the whole computer from one press, through its Windows side`, async () => {
    latest.value = `1.186.0`;
    bothDoors();
    const el = mount([distroSide(), windowsSide()]);
    await nextTick();
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Update agent`)?.click();
    await waitFor(() => expect(agentCalls).toHaveLength(1));
    expect(agentCalls).toEqual([{ hostId: `rog`, op: `upgrade` }]);
    await nextTick();
    // One answer, under the door it went through: that side narrates every other side's leg too, and the side it
    // only moved says nothing once its wait is over.
    await settle();
    expect((el.textContent ?? ``).match(/Update finished/g)).toHaveLength(1);
    expect((el.textContent ?? ``).match(/Upgraded the agent: 1\.183\.0 → 1\.186\.0\./g)).toHaveLength(1);
    // The machine's own output is evidence one press away, never the answer.
    expect(el.textContent ?? ``).not.toContain(`Downloading the current agent…`);
    rowButton(el, `Output`)?.click();
    await nextTick();
    expect((el.textContent ?? ``).match(/Downloading the current agent…/g)).toHaveLength(1);
});

// THE PAGE IS GONE LONG BEFORE THE UPDATE IS. The machine detaches the update and the call returns at once with nothing
// said, while the agent is still a minute from coming back on its new build: the board has to keep turning for it, the
// page has to come back to the run rather than to a fresh Update button, and only the machine read back ends it.
const spinners = (root: ParentNode): number => root.querySelectorAll(`svg.ui-icon circle`).length;

it(`keeps an agent update turning on the board after its page is left, and holds its button when the page is back`, async () => {
    latest.value = `1.186.0`;
    bothDoors();
    agentAnswer = () => Promise.resolve({ message: undefined, settled: false });
    const el = mount([distroSide(), windowsSide()]);
    await nextTick();
    const machine = route.query[`device`] ?? ``;
    rowButton(el, `Update agent`)?.click();
    await settle();
    expect(agentCalls).toEqual([{ hostId: `rog`, op: `upgrade` }]);
    expect(devicesWorking()).toBe(`Updating a machine's agents on rog`);

    await showBoard();
    const card = el.querySelector(`a[aria-labelledby]`);
    expect(card?.textContent ?? ``).toContain(`Waiting for its agent to come back…`);
    // The card's own line, and both sides' glyphs: an update moves every side, and each waits for its own agent.
    expect(spinners(card ?? el)).toBe(3);

    await select(machine);
    // The run, not a fresh offer: the page opens on a side it is updating, whose row says so with its spinner, both sides
    // turn on the picture, and there is no Update to press again (nor the banner about the sides' versions, which the
    // update is already answering) while it installs.
    expect((el.textContent ?? ``).match(/Updating…/g)).toHaveLength(1);
    expect(spinners(el)).toBe(3);
    expect(el.textContent ?? ``).not.toContain(`Waiting for its agent to come back…`);
    expect(rowButton(el, `Update agent`)).toBeUndefined();
    expect(labels(el)).not.toContain(`Restart agent`);

    // Read back on the new agent, every side: the wait is over wherever the reader is.
    const back = (device: Device): Device => ({
        ...device,
        report: { ...device.report!, agent: { running: true, build: `1.186.0`, installed: `1.186.0` }, capturedAt: Date.now() + 1_000 },
    });
    queryClient.setQueryData(rpcKey(`system.devices`), { devices: [back(distroSide()), back(windowsSide())].map(listedDevice) });
    await settle();
    expect(devicesWorking()).toBeUndefined();
    expect(el.textContent ?? ``).toContain(`Update finished`);
    expect(el.textContent ?? ``).not.toContain(`Waiting for its agent to come back…`);
    await showBoard();
    expect(spinners(el.querySelector(`a[aria-labelledby]`) ?? el)).toBe(0);
});

// A distro hands a machine-wide update to its Windows side itself, so a sleeping Windows door is no reason to refuse.
it(`sends the computer's update through the distro when its Windows side cannot hear it`, async () => {
    latest.value = `1.186.0`;
    bothDoors();
    const sleepingWindows = { ...windowsSide(), online: false, gap: `offline` as const };
    const el = mount([distroSide(), sleepingWindows]);
    await nextTick();
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Update agent`)?.click();
    await waitFor(() => expect(agentCalls).toHaveLength(1));
    expect(agentCalls).toEqual([{ hostId: `rog::wsl:Arch`, op: `upgrade` }]);
});

// The sides of one PC on different builds is one errand for the machine, said once over its environments.
it(`says so once when the sides of one computer run different agents`, async () => {
    bothDoors();
    const lagging = distroSide();
    const el = mount([{ ...lagging, report: { ...lagging.report!, agent: { running: true, installed: `1.182.0` } } }, windowsSide()]);
    await nextTick();
    const text = el.textContent ?? ``;
    expect(text).toContain(`Its sides run different agents:`);
    expect(text.match(/Its sides run different agents/g)).toHaveLength(1);
    expect(text).toContain(`1.182.0`);
});

// A side that cannot be asked has no Restart of its own; the computer's one Update still goes through the side that can.
it(`keeps the computer's one update while only one side can be asked`, async () => {
    latest.value = `1.186.0`;
    bothDoors();
    const sleepingDistro = { ...distroSide(), online: false, gap: `offline` as const };
    const el = mount([sleepingDistro, windowsSide()]);
    await nextTick();
    expect(labels(el).filter((label) => label === `Update agent`)).toHaveLength(1);
    // Each side's row is on screen when its Restart is counted, so a missing one is withheld rather than undrawn.
    await openPart(`side:${windowsSide().key}`);
    expect(el.textContent ?? ``).toContain(`Windows 11 Home`);
    expect(labels(el).filter((label) => label === `Restart agent`)).toHaveLength(1);
    await openPart(`side:rog:wsl`);
    expect(el.querySelector(`[aria-label="Arch Linux on WSL"]`)).not.toBeNull();
    expect(labels(el).filter((label) => label === `Restart agent`)).toHaveLength(0);
});

// one press of an agent verb, start to finish

// A machine still dialling five sandboxes that no longer exist: the concern offering "Unlink them".
const dialling = (): Device => ({
    ...managed(true),
    facts: {
        os: `Ubuntu 24.04`,
        arch: `x64`,
        shell: `bash`,
        home: `/home/ada`,
        roots: [`/home/ada`],
        links: { total: 7, unreachable: 5, unreachableSince: Date.now() - 7 * 3_600_000 },
    },
});

// THE PRESS HAS TO END SOMEWHERE A READER CAN SEE. The concern's strip becomes the run: working, then done in the page's
// own words, with the question it answered gone — its count is the reading from before the press — and the machine's
// log one press away rather than the whole answer.
it(`turns "Unlink them" into the run it started, and says plainly when it is done`, async () => {
    granted();
    agentAnswer = () =>
        Promise.resolve({
            message: `The drop ran on this device. What it removed is in the lines above; this device's link count catches up within a few seconds.`,
            settled: true,
        });
    const el = mount([dialling()]);
    // Said in the strip of what wants a hand, and pressed open on its side, where the button is.
    expect(el.textContent ?? ``).toContain(`Still linked to 5 removed sandboxes`);
    [...el.querySelectorAll<HTMLButtonElement>(`button`)].find((control) => (control.textContent ?? ``).includes(`removed sandboxes`))?.click();
    await nextTick();

    rowButton(el, `Unlink them`)?.click();
    await settle();
    expect(agentCalls).toEqual([{ hostId: `host-1`, op: `forget-unreachable` }]);
    const text = el.textContent ?? ``;
    expect(text).toContain(`Unlinked 5 removed sandboxes`);
    expect(text).toContain(`Still connected to 2 sandboxes.`);
    // The question it answered is not asked again beside its own answer.
    expect(text).not.toContain(`Still linked to`);
    expect(labels(el)).not.toContain(`Unlink them`);
    // The machine's sentence pointed at a log; the log is there on request, and the page's words stand without it.
    expect(text).not.toContain(`What it removed is in the lines above`);
    expect(text).not.toContain(`Downloading the current agent…`);
    rowButton(el, `Output`)?.click();
    await nextTick();
    expect(el.textContent ?? ``).toContain(`Downloading the current agent…`);

    // Put away, the reading speaks again: the concern returns only because this fixture still reports the dead links.
    el.querySelector<HTMLButtonElement>(`button[aria-label="Dismiss"]`)?.click();
    await nextTick();
    expect(el.textContent ?? ``).not.toContain(`Unlinked 5 removed sandboxes`);
    expect(el.textContent ?? ``).toContain(`Still linked to 5 removed sandboxes`);
});

// A refusal is the one ending a reader must act on, so it says what did not happen and offers the line to type there.
it(`says what a refused drop did not do, and offers the command that does it on the machine`, async () => {
    granted();
    agentAnswer = () => Promise.reject(new Error(`"Run commands" is off for this device.`));
    const el = mount([dialling()]);
    await openPart(`side:laptop`);
    rowButton(el, `Unlink them`)?.click();
    await settle();
    const text = el.textContent ?? ``;
    expect(text).toContain(`Couldn't unlink the removed sandboxes`);
    expect(text).toContain(`"Run commands" is off for this device.`);
    expect(text).toContain(`intentic-machine device forget-unreachable`);
});
