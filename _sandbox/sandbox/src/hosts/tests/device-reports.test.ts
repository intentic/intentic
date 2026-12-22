import { type HostSummary, HOST_NATIVE_ENVIRONMENT, hostConnectionKey } from "@intentic/sandbox-contract/schemas/hosts";
import {
    type DeviceFlowLine,
    type DeviceReport,
    type DeviceSandbox,
    type DeviceSandboxFlow,
    hostRunningSandbox,
    reportQuiet,
} from "@intentic/sandbox-contract/schemas/devices";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { ORPCError } from "@orpc/server";
import { advanceTimersByTimeAsync, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../composition.js";
import { enrolledFleet, type SyncEnrollmentRow } from "../../peers/desktop-sync.js";
import { devices, manageDeviceSandbox, mergeDevices, type PullResult, runDeviceAgentFlow, stalePull, warmPull } from "../device-reports.js";
import { keepLastAnswer, listedOf, sandboxesFromTool, unreadFromTool } from "../device-listing.js";
import { HOST_CARD_RULE } from "../host-peer.js";
import { recordingLogger } from "../../harness/route-fakes.testing.js";

// The push half, recorded rather than fed to a live /events feed: subscribing for real would start the runtime
// sampler (tmux, procfs) for a fact this file states in one line.
const { published } = { published: [] as string[] };
jest.doMock("../../seams/runtime-feed.js", () => ({ publishRuntimeChange: (...domains: string[]) => published.push(...domains) }));

const report = (hostname: string, overrides: Partial<DeviceReport> = {}): DeviceReport => ({
    hostname,
    os: "linux",
    pairings: [],
    ports: [],
    agent: { running: true, installed: "0.1.0" },
    capturedAt: 1_700_000_000_000,
    ...overrides,
});

// platform is always set on a host capability; connected-machine facts appear only once it has answered. Every card
// has at least its native environment, whose state IS the machine's — the same shape `hostSummaries` builds.
const host = (id: string, overrides: Partial<HostSummary> = {}): HostSummary => {
    const summary = { id, platform: "linux", online: true, ...overrides };
    return {
        ...summary,
        environments: overrides.environments ?? [
            {
                key: HOST_NATIVE_ENVIRONMENT,
                online: summary.online,
                ...(summary.facts === undefined ? {} : { facts: summary.facts }),
            },
        ],
    };
};

// One desktop-sync enrollment fixture: a machine name and which sync mode it holds.
const enrolled = (machine: string, mode: "sync" | "mirror" = "sync"): SyncEnrollmentRow => ({ machine, mode });

test("reads the fleet the machine's own tool answered", () => {
    const fleet = [{ slug: "work", container: "intentic-sandbox-work", running: true, image: "img" }];
    expect(sandboxesFromTool(JSON.stringify(fleet, undefined, 2), false)).toEqual(fleet);
});

test("a container's resources ride through the fleet reading untouched", () => {
    const fleet = [
        {
            slug: "work",
            container: "intentic-sandbox-work",
            running: true,
            image: "img",
            resources: { memoryBytes: 12 * 1024 ** 3, cpus: 4, privileged: true, gpu: false, hostRuntime: ["--privileged"], overlayRuntime: [] },
        },
    ];
    expect(sandboxesFromTool(JSON.stringify(fleet), false)).toEqual(fleet);
});

test("an agent without the tool, or an answer that is not the fleet, is no reading rather than an empty fleet", () => {
    expect(sandboxesFromTool(`This device has no tool called "list_sandboxes".`, true)).toBeUndefined();
    expect(sandboxesFromTool("not json", false)).toBeUndefined();
    expect(sandboxesFromTool(`{"slug":"work"}`, false)).toBeUndefined();
    expect(sandboxesFromTool("[]", false)).toEqual([]);
});

// (2026-12-09) Asked with `movedAway: true`, a current agent answers its containers beside the stopped copies of the
// sandboxes that moved away; an older one ignores the argument and answers the bare list as before.
test("reads the moved-away copies beside the fleet, from either shape a machine answers", () => {
    const fleet = [
        {
            slug: "work",
            container: "intentic-sandbox-work",
            running: true,
            image: "img",
            usage: { memoryBytes: 2_000_000_000, diskBytes: 12_400_000_000, measuredAt: 1_700_000_000_000 },
        },
    ];
    const away = { slug: "translations", name: "translations", to: "z440", movedAt: 1_700_000_000_000, keepUntil: 1_700_604_800_000, diskBytes: 9 };
    expect(listedOf({ text: JSON.stringify(fleet), refused: false })).toEqual({ sandboxes: fleet });
    expect(listedOf({ text: JSON.stringify({ sandboxes: fleet, movedAway: [away] }), refused: false })).toEqual({ sandboxes: fleet, movedAway: [away] });
    // One entry this build cannot read costs that entry, never the listing.
    expect(listedOf({ text: JSON.stringify({ sandboxes: fleet, movedAway: [{ slug: "broken" }, away] }), refused: false })).toEqual({ sandboxes: fleet, movedAway: [away] });
    expect(listedOf({ text: JSON.stringify({ sandboxes: fleet }), refused: false })).toEqual({ sandboxes: fleet });
});

test("a late listing keeps serving the moved-away copies it last heard beside the containers", () => {
    const fleet = [{ slug: "work", container: "intentic-sandbox-work", running: true, image: "img" }];
    const away = [{ slug: "translations", movedAt: 1, keepUntil: 2 }];
    const memory = {};
    keepLastAnswer(memory, { result: { report: report("rog"), sandboxes: fleet, movedAway: away }, late: {} }, 1_000);
    expect(keepLastAnswer(memory, { result: { report: report("rog") }, late: { sandboxes: "no answer within 8 s" } }, 2_000)).toEqual({
        report: report("rog"),
        sandboxes: fleet,
        movedAway: away,
    });
});

test("puts the moved-away copies, a sandbox's usage and the engine's disk and GPUs on the device row", () => {
    const facts = {
        os: "Arch Linux",
        arch: "x64",
        shell: "/bin/bash",
        home: "/home/ada",
        roots: ["/home/ada"],
        disk: { path: "/var/lib/docker", freeBytes: 400_000_000_000, totalBytes: 1_000_000_000_000 },
        gpus: [{ name: "NVIDIA GeForce RTX 4090", memoryBytes: 24_000_000_000 }],
    };
    const box = { slug: "work", container: "intentic-sandbox-work", running: true, image: "img", usage: { memoryBytes: 1, diskBytes: 2, measuredAt: 3 } };
    const away = [{ slug: "translations", to: "rog", movedAt: 1, keepUntil: 2, diskBytes: 9 }];
    const [row] = mergeDevices([], [], [{ host: host("z440", { facts }), result: { report: report("z440"), sandboxes: [box], movedAway: away } }]);
    expect(row).toMatchObject({ hostId: "z440", facts: { disk: facts.disk, gpus: facts.gpus }, sandboxes: [box], movedAway: away });
});

// A connected machine that did not list is not one that is missing: its own first line says why, for the card that
// would otherwise tell the owner to connect a computer that is connected (2026-10-07).
test("keeps the machine's own reason for not listing, and only when it gave one", () => {
    const failed = `ic could not list this device's sandboxes: error: unexpected argument '--json' found\n\nUsage: ic.exe sandbox list\n\nFor more information, try '--help'.`;
    expect(unreadFromTool(failed, true)).toBe(`ic could not list this device's sandboxes: error: unexpected argument '--json' found`);
    expect(unreadFromTool(`\n  Refused: "Manage sandboxes on this device" is switched off.  \n`, true)).toBe(
        `Refused: "Manage sandboxes on this device" is switched off.`,
    );
    expect(unreadFromTool(``, true)).toBeUndefined();
    expect(unreadFromTool(`[]`, false)).toBeUndefined();
    expect(unreadFromTool(`x`.repeat(1000), true)).toHaveLength(300);
});

test("keeps an enrolled machine that has never reported, and says why it is empty", () => {
    const merged = mergeDevices([enrolled("laptop")], [], []);
    expect(merged).toEqual([{ key: "laptop", label: "laptop", sync: enrolled("laptop"), gap: "unreported" }]);
});

test("says what a connected device is even when it reported nothing", () => {
    const facts = { os: "Windows 11 Pro (build 10.0.26100)", arch: "x64", shell: "PowerShell 7", home: "C:\\Users\\ada", roots: ["C:\\Users\\ada"] };
    const merged = mergeDevices(
        [],
        [],
        [{ host: host("my-pc", { platform: "windows", facts, version: "0.5.1", lastSeen: 1_700_000_000_000 }), result: { gap: "unreported" } }],
    );
    expect(merged[0]).toEqual({
        key: "my-pc",
        label: "my-pc",
        hostId: "my-pc",
        card: "my-pc",
        online: true,
        platform: "windows",
        facts,
        agentVersion: "0.5.1",
        lastSeen: 1_700_000_000_000,
        gap: "unreported",
    });
});

// The report's os field is `os.platform()`'s spelling (win32/darwin), mapped here to platform names.
test("reads a sync-only machine's platform off its report", () => {
    const merged = mergeDevices(
        [enrolled("laptop"), enrolled("mac")],
        [
            { machine: "laptop", report: report("laptop-box", { os: "win32" }) },
            { machine: "mac", report: report("mac-box", { os: "darwin" }) },
        ],
        [],
    );
    expect(merged.map((row) => row.platform)).toEqual(["windows", "macos"]);
});

// ROWS JOIN ON THE MACHINE, never on a name (setup's own card, further down, is the one exception). A sync enrollment and
// a host connection are one row when both name the same computer and the same OS install on it; the enrollment name,
// the card id and the hostname can each differ, and a hostname is shared by a PC and every WSL distro on it.
const ROG = "m-rog-0123456789";
const OMEN = "m-omen-012345678";
const stamped = (machine: string, machineId: string, environment = HOST_NATIVE_ENVIRONMENT): SyncEnrollmentRow => ({
    ...enrolled(machine),
    machineId,
    environment,
});
const saidBy = (machineId: string, environment?: string): Pick<HostSummary, "facts"> => ({
    facts: {
        os: "Windows",
        arch: "x64",
        shell: "pwsh",
        home: "C:\\",
        roots: [],
        machineId,
        ...(environment === undefined ? {} : { wsl: { distro: environment } }),
    },
});

test("folds a sync enrollment and a host connection into one row when both name the same machine and install", () => {
    const pulled: PullResult = {
        report: report("blackbox"),
        sandboxes: [{ slug: "work", container: "intentic-sandbox-work", running: true, image: "img" }],
    };
    const merged = mergeDevices(
        [stamped("laptop", ROG)],
        [{ machine: "laptop", report: report("whitebox") }],
        [{ host: host("my-pc", saidBy(ROG)), result: pulled }],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
        key: "whitebox",
        label: "laptop",
        sync: stamped("laptop", ROG),
        hostId: "my-pc",
        machineId: ROG,
        online: true,
    });
    // The containers arrive through the host door and land on the row, never inside the volunteered report.
    expect(merged[0]?.sandboxes).toHaveLength(1);
});

// A side asleep since this daemon booted has no facts; its enrollment still says which computer it was last on.
test("joins an offline device to the machine it is already syncing, by the machine its enrollment recorded", () => {
    const asleep = host("rog", {
        online: false,
        platform: "windows",
        environments: [{ key: HOST_NATIVE_ENVIRONMENT, online: false, machineId: ROG }],
    });
    const merged = mergeDevices(
        [stamped("radarsu-rog", ROG)],
        [{ machine: "radarsu-rog", report: report("radarsu-rog") }],
        [{ host: asleep, result: { gap: "offline" } }],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ label: "radarsu-rog", hostId: "rog", machineId: ROG, online: false, platform: "windows" });
    expect(merged[0]?.gap).toBeUndefined();
});

// An enrollment made by an agent too old to say is stamped by its first report; until then the report itself speaks.
test("reads the machine off a sync report its enrollment has not been stamped with yet", () => {
    const merged = mergeDevices(
        [enrolled("radarsu-rog")],
        [{ machine: "radarsu-rog", report: report("radarsu-rog", { machineId: ROG }) }],
        [{ host: host("rog", saidBy(ROG)), result: { gap: "scope-off" } }],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ hostId: "rog", sync: enrolled("radarsu-rog") });
});

// WSL hands a distro the Windows machine's own hostname, and the distro is usually named after the machine too. Folding
// them would put one install's buttons on the other's row; the machine is shared, the install is not.
test("keeps a WSL distro apart from the Windows install on the same machine", () => {
    const merged = mergeDevices(
        [stamped("radarsu-rog", ROG, "wsl:Arch")],
        [{ machine: "radarsu-rog", report: report("radarsu-rog", { wsl: { distro: "Arch" }, machineId: ROG }) }],
        [{ host: host("rog", { platform: "windows", ...saidBy(ROG) }), result: { report: report("radarsu-rog", { os: "win32" }) } }],
    );
    expect(merged).toHaveLength(2);
    expect(merged.map((row) => row.hostId)).toEqual([undefined, "rog"]);
});

test("folds one distro seen through both doors, by its connection's own environment", () => {
    const distro = host(hostConnectionKey("rog", "wsl:Arch"), {
        environments: [{ key: "wsl:Arch", online: true, machineId: ROG }],
    });
    const merged = mergeDevices([stamped("radarsu-rog", ROG, "wsl:Arch")], [], [{ host: distro, result: { gap: "scope-off" } }]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ hostId: "rog::wsl:Arch", sync: stamped("radarsu-rog", ROG, "wsl:Arch") });
});

// An agent too old to carry a machine id leaves its rows apart. The hostname it would once have been joined on is the
// thing that joined a PC to a distro inside it, so no name stands in for an id nobody said.
test("keeps rows apart while either door has not said which machine it is, however their names agree", () => {
    const merged = mergeDevices(
        [enrolled("radarsu-rog")],
        [{ machine: "radarsu-rog", report: report("radarsu-rog") }],
        [{ host: host("radarsu-rog"), result: { report: report("radarsu-rog") } }],
    );
    expect(merged).toHaveLength(2);
    expect(merged.map((row) => row.hostId)).toEqual([undefined, "radarsu-rog"]);
});

// SETUP'S CARD IS THE ONE EXCEPTION. The installer syncs the PC it runs on and connects it as a device under a card
// named after it. A device half that never said which machine it is (its connect step failed, or its agent predates
// machine ids and the PC lost the link) used to leave that PC as two devices for good: one syncing, one offline.
const setupOrphan = (card = "radarsu-rog", environment = HOST_NATIVE_ENVIRONMENT): HostSummary =>
    host(hostConnectionKey(card, environment), { card, online: false, platform: "windows", environments: [{ key: environment, online: false }] });
const syncingRog = { machine: "radarsu-rog", report: report("radarsu-rog", { os: "win32", machineId: ROG }) };

test("folds setup's never-identified card into the PC it synced, as one row whose device door is offline", () => {
    const merged = mergeDevices([stamped("radarsu-rog", ROG)], [syncingRog], [{ host: setupOrphan(), result: { gap: "offline" } }], "radarsu-rog");
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
        label: "radarsu-rog",
        sync: stamped("radarsu-rog", ROG),
        hostId: "radarsu-rog",
        card: "radarsu-rog",
        online: false,
    });
    // The sync report still describes the machine, so the row says its device door is shut rather than calling it offline.
    expect(merged[0]?.gap).toBeUndefined();
});

test("places setup's card by the name setup gave it, the way hostIdFrom spells a Windows computer name", () => {
    const merged = mergeDevices([stamped("RADARSU-ROG.lan", ROG)], [], [{ host: setupOrphan(), result: { gap: "offline" } }], "radarsu-rog");
    expect(merged).toHaveLength(1);
});

test("keeps any other card that never said which machine it is apart, however its name agrees", () => {
    const merged = mergeDevices([stamped("radarsu-rog", ROG)], [syncingRog], [{ host: setupOrphan(), result: { gap: "offline" } }]);
    expect(merged.map((row) => row.hostId)).toEqual([undefined, "radarsu-rog"]);
});

test("keeps setup's card apart from a WSL distro that shares the PC's name", () => {
    const merged = mergeDevices(
        [stamped("radarsu-rog", ROG, "wsl:archlinux")],
        [],
        [{ host: setupOrphan(), result: { gap: "offline" } }],
        "radarsu-rog",
    );
    expect(merged.map((row) => row.hostId)).toEqual([undefined, "radarsu-rog"]);
});

test("keeps setup's card apart when two synced machines carry its name", () => {
    const merged = mergeDevices(
        [stamped("radarsu-rog", ROG), stamped("radarsu-rog", OMEN)],
        [],
        [{ host: setupOrphan(), result: { gap: "offline" } }],
        "radarsu-rog",
    );
    expect(merged.map((row) => row.hostId)).toEqual([undefined, undefined, "radarsu-rog"]);
});

test("once setup's card says which machine it is, that machine decides and the name no longer does", () => {
    const elsewhere = host("radarsu-rog", { card: "radarsu-rog", platform: "windows", ...saidBy(OMEN) });
    const merged = mergeDevices([stamped("radarsu-rog", ROG)], [syncingRog], [{ host: elsewhere, result: { gap: "scope-off" } }], "radarsu-rog");
    expect(merged.map((row) => row.hostId)).toEqual([undefined, "radarsu-rog"]);
});

test("a connection that said which machine it is claims the synced row before setup's card is placed by name", () => {
    const identified = host("rog", { card: "rog", platform: "windows", ...saidBy(ROG) });
    const merged = mergeDevices(
        [stamped("radarsu-rog", ROG)],
        [syncingRog],
        // Listed first, so a claim made in list order would hand the orphan the row.
        [
            { host: setupOrphan(), result: { gap: "offline" } },
            { host: identified, result: { gap: "scope-off" } },
        ],
        "radarsu-rog",
    );
    expect(merged.map((row) => row.hostId)).toEqual(["rog", "radarsu-rog"]);
});

test("keeps two devices apart when they report one hostname", () => {
    const merged = mergeDevices(
        [],
        [],
        [
            { host: host("win"), result: { report: report("radarsu-rog") } },
            { host: host("wsl"), result: { report: report("radarsu-rog") } },
        ],
    );
    expect(merged.map((row) => row.hostId)).toEqual(["win", "wsl"]);
    expect(new Set(merged.map((row) => row.key)).size).toBe(2);
});

test("keeps two machines apart when they name different machines", () => {
    const merged = mergeDevices(
        [stamped("ada-laptop", ROG)],
        [{ machine: "ada-laptop", report: report("ada-box") }],
        [{ host: host("grace-pc", saidBy(OMEN)), result: { report: report("grace-box") } }],
    );
    expect(merged.map((row) => row.key)).toEqual(["ada-box", "grace-box"]);
    expect(merged.map((row) => row.sync?.mode)).toEqual(["sync", undefined]);
});

// Gap reasons (offline, scope-off, unreported) must reach the UI distinct, not flattened.
test("carries the reason a reachable device produced nothing", () => {
    const merged = mergeDevices(
        [],
        [],
        [
            { host: host("asleep", { online: false }), result: { gap: "offline" } },
            { host: host("locked-down"), result: { gap: "scope-off" } },
            { host: host("silent"), result: { gap: "unreported" } },
        ],
    );
    expect(merged.map((row) => row.gap)).toEqual(["offline", "scope-off", "unreported"]);
    expect(merged.every((row) => row.sync === undefined)).toBe(true);
});

// Cache/dedupe tests: the pull cache is module-level, so each test uses its own machine id, not a shared one.

// A nonexistent path: sync contributes nothing, and no test here needs a real temp directory for history.
const NO_HISTORY = "/nonexistent/machine-reports-history";

// `tool` is the MCP tool's name, or "report" for the typed call on the device connection.
interface FakeCall {
    readonly id: string;
    readonly tool: string;
    readonly signal: AbortSignal | undefined;
}

const answer = (text: string, isError = false): unknown => ({ result: { content: [{ text }], isError } });

// What the readings said about themselves, across tests: the gate is the module's, so a test reads its own device's lines.
const readLog = recordingLogger();

// Both doors of one machine, every call recorded: `report` on its connection, `list_sandboxes` on its MCP door.
// `card` is the rest of the machine's card config, past its platform: the switches the owner set on it. `describe` is
// the machine re-describing itself when asked (the hub's `refresh`); absent, the ask fails and the facts from hello stand.
const fakeServices = (
    id: string,
    respond: (call: FakeCall) => Promise<unknown>,
    card: Record<string, string> = {},
    describe?: () => Promise<void>,
): { services: Services; calls: FakeCall[] } => {
    const calls: FakeCall[] = [];
    const ask = async (call: FakeCall): Promise<unknown> => {
        calls.push(call);
        return await respond(call);
    };
    const services = {
        config: { historyRoot: NO_HISTORY, sandbox: { name: "intentic-sandbox-work" } },
        logger: readLog.logger,
        // The real reader over a history root that holds nothing, which is the empty fleet these cases assume.
        syncFleet: () => enrolledFleet(NO_HISTORY),
        perf: { track: async <T>(_op: string, _fields: unknown, run: () => Promise<T>): Promise<T> => await run() },
        capabilities: { list: async () => [{ kind: "device", id, config: { platform: "linux", ...card } }] },
        // One enrollment per card here, named after it: these machines have a single OS install.
        hosts: { list: async () => [{ id, ...HOST_CARD_RULE.pairing(id) }] },
        hostHub: {
            state: () => ({ online: true, version: "0.1.0" }),
            // One connection per card here, named after it: these machines have a single OS install.
            known: () => ["ada-laptop", "guest"],
            client: (asked: string) => ({
                report: async (_input: undefined, options?: { signal?: AbortSignal }) =>
                    await ask({ id: asked, tool: "report", signal: options?.signal }),
            }),
            mcp: async (asked: string, payload: unknown, options?: { signal?: AbortSignal }) =>
                await ask({ id: asked, tool: (payload as { params?: { name?: string } }).params?.name ?? "", signal: options?.signal }),
            ...(describe === undefined ? {} : { refresh: describe }),
        },
    } as unknown as Services;
    return { services, calls };
};

afterEach(() => {
    jest.useRealTimers();
    published.length = 0;
});

test("waits for the first reading of a machine, then serves it while refreshing behind the answer", async () => {
    jest.useFakeTimers();
    let hostname = "first";
    const { services, calls } = fakeServices("cached-pc", async (call) => (call.tool === "report" ? report(hostname) : answer("[]")));

    expect((await devices(services))[0]?.report?.hostname).toBe("first");
    expect(calls).toHaveLength(2);

    hostname = "second";
    expect((await devices(services))[0]?.report?.hostname).toBe("first");
    expect(calls).toHaveLength(2);

    jest.setSystemTime(Date.now() + 31_000);
    expect((await devices(services))[0]?.report?.hostname).toBe("first");
    await waitFor(() => expect(calls).toHaveLength(4));
    expect((await devices(services))[0]?.report?.hostname).toBe("second");
});

// Handing over a reading the view would already call quiet is what made a healthy machine look dead the moment its
// page opened: the answer was contradicted a second later by the refresh behind it.
test("waits for the answer rather than serving a reading old enough to read as quiet", async () => {
    jest.useFakeTimers();
    let hostname = "before";
    const { services } = fakeServices("quiet-pc", async (call) =>
        call.tool === "report" ? report(hostname, { capturedAt: Date.now() }) : answer("[]"),
    );

    expect((await devices(services))[0]?.report?.hostname).toBe("before");

    hostname = "after";
    jest.setSystemTime(Date.now() + 61_000);
    expect((await devices(services))[0]?.report?.hostname).toBe("after");
});

// The settle window is for a refresh that can land inside it. A machine whose last reading took longer (a laptop that
// takes seconds to list its containers) never did, and every reader paid the full window for the copy it was then
// handed anyway: GET /system/devices sat at a flat 2.0 s (2026-10-21). Its landing is announced instead.
test("serves a quiet reading at once from a machine whose last reading took longer than the settle window", async () => {
    jest.useFakeTimers();
    let hostname = "before";
    // The first reading costs the machine three seconds; the second hangs until the test lets it answer.
    let held: Promise<void> = Promise.resolve();
    let release = (): void => undefined;
    const { services } = fakeServices("slow-pc", async (call) => {
        if (call.tool === "report") {
            jest.setSystemTime(Date.now() + 3_000);
        }
        await held;
        return call.tool === "report" ? report(hostname, { capturedAt: Date.now() }) : answer("[]");
    });

    expect((await devices(services))[0]?.report?.hostname).toBe("before");
    published.length = 0;

    hostname = "after";
    held = new Promise((resolve) => (release = resolve));
    jest.setSystemTime(Date.now() + 61_000);
    // Fake timers: a reader that waited on the settle would never return here.
    expect((await devices(services))[0]?.report?.hostname).toBe("before");
    release();
    await waitFor(() => expect(published).toEqual(["devices"]));
    expect((await devices(services))[0]?.report?.hostname).toBe("after");
});

// The same held copy, now with the silence it carries. Its report is past the quiet age when it is handed over, but the
// machine answered every ask it was sent: rog's reading takes 5-8 s, so the web called it "gone quiet" every minute or two
// on the copy's age alone (2026-12-16). Silence is an ask left unanswered, and this one went out a moment ago.
test("hands over an old copy from a machine that answers every ask as no silence at all", async () => {
    jest.useFakeTimers();
    let held: Promise<void> = Promise.resolve();
    let release = (): void => undefined;
    const { services } = fakeServices("prompt-pc", async (call) => {
        if (call.tool === "report") {
            jest.setSystemTime(Date.now() + 3_000);
        }
        await held;
        return call.tool === "report" ? report("prompt", { capturedAt: Date.now() }) : answer("[]");
    });
    expect((await devices(services))[0]?.silentFor).toBe(0);

    held = new Promise((resolve) => (release = resolve));
    jest.setSystemTime(Date.now() + 61_000);
    const [row] = await devices(services);
    if (row?.report === undefined) {
        throw new Error("the held copy carries the machine's report");
    }
    expect(reportQuiet(row.report, Date.now())).toBe(true);
    // Only as old as the ask that just went out to renew it: the three seconds this machine takes to answer.
    expect(row.silentFor).toBe(3_000);
    release();
});

// A machine that stops describing itself is counted from the first ask it left unanswered, however many asks follow and
// however its late reading is kept meanwhile; its answer ends the silence and is announced, since the view said quiet.
test("counts a machine's silence from the first ask it left unanswered, and announces the answer that ends it", async () => {
    jest.useFakeTimers();
    let held: Promise<void> = Promise.resolve();
    let release = (): void => undefined;
    const { services } = fakeServices("mute-report-pc", async (call) => {
        if (call.tool === "report") {
            await held;
        }
        return call.tool === "report" ? report("mute", { capturedAt: Date.now() }) : answer("[]");
    });
    await devices(services);

    held = new Promise((resolve) => (release = resolve));
    jest.setSystemTime(Date.now() + 31_000);
    const asked = Date.now();
    expect((await devices(services))[0]?.silentFor).toBe(0);
    // The reading stops waiting at its deadline and keeps the last report; the ask is still unanswered.
    await advanceTimersByTimeAsync(8_000);
    expect((await devices(services))[0]?.silentFor).toBe(Date.now() - asked);

    jest.setSystemTime(asked + 61_000);
    const [quiet] = await devices(services);
    expect(quiet?.silentFor).toBe(61_000);
    expect(quiet?.gap).toBeUndefined();

    published.length = 0;
    release();
    await waitFor(() => expect(published).toContain("devices"));
    expect((await devices(services))[0]?.silentFor).toBeLessThan(60_000);
});

// A pull that failed or ran out its deadline is an attempt like any other: the reading it established (offline) is
// served as a fresh one is, at once and with no new pull, until the TTL since it landed passes. Only a machine with no
// attempt inside the TTL is asked again, and one whose last reading is old enough to read as quiet is waited for.
test("serves a machine whose last pull failed what that pull established, at once and without asking, inside the TTL", async () => {
    jest.useFakeTimers();
    let up = false;
    const { services, calls } = fakeServices("timed-out-pc", async (call) => {
        if (!up) {
            throw new DOMException("no answer", "TimeoutError");
        }
        return call.tool === "report" ? report("back", { capturedAt: Date.now() }) : answer("[]");
    });
    expect((await devices(services))[0]?.gap).toBe("offline");
    const asked = calls.length;

    up = true;
    jest.setSystemTime(Date.now() + 29_000);
    // Fake timers: a reader that waited on the settle would never return here.
    expect((await devices(services))[0]?.gap).toBe("offline");
    expect(calls).toHaveLength(asked);

    jest.setSystemTime(Date.now() + 2_000);
    expect((await devices(services))[0]?.gap).toBe("offline");
    await waitFor(() => expect(calls).toHaveLength(asked * 2));
    expect((await devices(services))[0]?.report?.hostname).toBe("back");
});

// A loaded host lists its containers in 4-8 s against an 8 s deadline. One late listing used to wipe the containers it
// last listed for a whole TTL, which took "Rebuild from checkout" back to its copyable command (device-listing.ts).
test("a listing that misses the deadline keeps the containers the machine last listed", async () => {
    jest.useFakeTimers();
    let late = false;
    const fleet = JSON.stringify([{ slug: "work", container: "intentic-sandbox-work", running: true, image: "img" }]);
    const { services, calls } = fakeServices("late-pc", async (call) => {
        if (call.tool === "report") {
            return report("late", { capturedAt: Date.now() });
        }
        if (late) {
            throw new DOMException("no answer", "TimeoutError");
        }
        return answer(fleet);
    });
    expect((await devices(services))[0]?.sandboxes?.map((box) => box.slug)).toEqual(["work"]);

    late = true;
    jest.setSystemTime(Date.now() + 31_000);
    await devices(services);
    await waitFor(() => expect(calls).toHaveLength(4));
    const [row] = await devices(services);
    expect(row?.sandboxes?.map((box) => box.slug)).toEqual(["work"]);
    expect(row?.gap).toBeUndefined();
    expect(readLog.lines.some((line) => line["device"] === "late-pc" && String(line["message"]).includes("answered late"))).toBe(true);
});

// A host under load can take longer to list than the reading waits (rog's distro took 9.5 s against 8 s, 2026-11-07).
// Cutting the call off at the deadline meant it never listed at all, and once the last listing aged out "Rebuild from
// checkout" went back to its copyable command. The reading still stops waiting; the answer lands when it comes.
test("a listing slower than the reading's deadline lands when it answers, and is announced", async () => {
    jest.useFakeTimers();
    let release = (): void => undefined;
    const answered = new Promise<void>((resolve) => (release = resolve));
    const fleet = JSON.stringify([{ slug: "work", container: "intentic-sandbox-work", running: true, image: "img" }]);
    const { services, calls } = fakeServices("slow-list-pc", async (call) => {
        if (call.tool === "report") {
            return report("slow", { capturedAt: Date.now() });
        }
        await answered;
        return answer(fleet);
    });
    const first = devices(services);
    await waitFor(() => expect(calls).toHaveLength(2));
    await advanceTimersByTimeAsync(8_000);
    expect((await first)[0]?.sandboxes).toBeUndefined();
    // Still on the wire past the reading: the call was not cut off at its deadline.
    expect(calls.find((call) => call.tool === "list_sandboxes")?.signal?.aborted).toBe(false);

    published.length = 0;
    release();
    await waitFor(() => expect(published).toEqual(["devices"]));
    const [row] = await devices(services);
    expect(row?.sandboxes?.map((box) => box.slug)).toEqual(["work"]);
    expect(calls).toHaveLength(2);
});

// The browser maps `devices` to its Devices read and to nothing else, so a machine that answers after the reader stopped
// waiting is on screen in a second instead of at the next poll. Silent on a routine refresh: news it already has.
test("announces only a landing that changes what the view says", async () => {
    jest.useFakeTimers();
    let ports: DeviceReport["ports"] = [];
    let memoryBytes = 1_000;
    const box = (): DeviceSandbox => ({ slug: "sandbox-a", container: "intentic-sandbox-a", running: true, image: "img", usage: { memoryBytes, measuredAt: Date.now() } });
    const { services, calls } = fakeServices("push-pc", async (call) =>
        call.tool === "report" ? report("push", { capturedAt: Date.now(), ports, agent: { running: true, lastTickAt: Date.now() } }) : answer(JSON.stringify([box()])),
    );

    // The machine's first reading: nothing was known about it before, so watchers are told.
    await devices(services);
    expect(published).toEqual(["devices"]);
    published.length = 0;

    // A refresh of a reading still young enough to serve: same answer, no frame.
    jest.setSystemTime(Date.now() + 31_000);
    await devices(services);
    await waitFor(() => expect(calls).toHaveLength(4));
    expect(published).toEqual([]);

    // A reader that looks every minute replaces a reading that had gone quiet each time. Only its clocks and what the
    // container used have moved, so no window is told to read the list again.
    for (const pulls of [3, 4, 5]) {
        memoryBytes += 1_000;
        jest.setSystemTime(Date.now() + 61_000);
        await devices(services);
        await waitFor(() => expect(calls).toHaveLength(pulls * 2));
    }
    expect(published).toEqual([]);

    // The same look finding something else said: every window reads it now, though none of them was the one looking.
    ports = [{ port: 5173, host: "127.0.0.1", sandboxId: "sandbox-a", state: "mirrored" }];
    jest.setSystemTime(Date.now() + 61_000);
    await devices(services);
    expect(published).toEqual(["devices"]);
    published.length = 0;

    // The machine changed under the reading: the next one is announced whatever it says, since a view waits on it.
    stalePull("push-pc");
    await devices(services);
    expect(published).toEqual(["devices"]);
});

// A machine slower than the settle window: its reader is served the old copy, memory figures included, and no other look
// may come. The landing tells it, even where the figures are all that moved.
test("a reader served an old copy is told when the new reading lands, its figures alone being news", async () => {
    jest.useFakeTimers();
    let memoryBytes = 1_000;
    let slowMs = 0;
    const box = (): DeviceSandbox => ({ slug: "sandbox-a", container: "intentic-sandbox-a", running: true, image: "img", usage: { memoryBytes, measuredAt: Date.now() } });
    const { services } = fakeServices("late-figures-pc", async (call) => {
        if (slowMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, slowMs));
        }
        return call.tool === "report" ? report("late-figures", { capturedAt: Date.now() }) : answer(JSON.stringify([box()]));
    });
    await devices(services);
    published.length = 0;

    jest.setSystemTime(Date.now() + 3_600_000);
    memoryBytes = 9_000;
    slowMs = 4_000;
    const reading = devices(services);
    await advanceTimersByTimeAsync(2_500);
    expect((await reading)[0]?.sandboxes?.[0]?.usage?.memoryBytes).toBe(1_000);
    expect(published).toEqual([]);

    await advanceTimersByTimeAsync(2_000);
    expect(published).toEqual(["devices"]);
    expect((await devices(services))[0]?.sandboxes?.[0]?.usage?.memoryBytes).toBe(9_000);
});

// The Deployments watch reads the list every minute, all day, for which computers are connected and what their agents
// can do. A pull each time is a process on every connected computer for an answer nobody reads.
test("a held read answers from the reading in hand and asks no machine, however old it is", async () => {
    jest.useFakeTimers();
    const { services, calls } = fakeServices("held-pc", async (call) => (call.tool === "report" ? report("held") : answer("[]")));

    // Never read: connected, and a named gap rather than an empty machine.
    expect(await devices(services, { held: true })).toEqual([expect.objectContaining({ hostId: "held-pc", online: true, gap: "unreported" })]);
    expect(calls).toHaveLength(0);

    await devices(services);
    expect(calls).toHaveLength(2);

    // An hour of a look every minute: what the machine last said, and it is never asked.
    for (let minute = 0; minute < 60; minute += 1) {
        jest.setSystemTime(Date.now() + 60_000);
        expect((await devices(services, { held: true }))[0]?.report?.hostname).toBe("held");
    }
    expect(calls).toHaveLength(2);

    // The first reader who wants it live still gets it live.
    await devices(services);
    expect(calls).toHaveLength(4);
});

// The switcher's remove dialog offers a button instead of a command only when a connected machine lists the sandbox,
// and it does not poll: a container created or removed out there has to reach it as news, not wait for a reload.
test("announces a refresh that finds a container appear, stop or go", async () => {
    jest.useFakeTimers();
    let fleet = "[]";
    const { services, calls } = fakeServices("fleet-pc", async (call) => (call.tool === "report" ? report("fleet", { capturedAt: Date.now() }) : answer(fleet)));
    const box = (slug: string, running: boolean): DeviceSandbox => ({ slug, container: `intentic-sandbox-${slug}`, running, image: "img" });
    const refreshed = async (pulls: number): Promise<void> => {
        jest.setSystemTime(Date.now() + 31_000);
        await devices(services);
        await waitFor(() => expect(calls).toHaveLength(pulls * 2));
    };

    await devices(services);
    published.length = 0;

    fleet = JSON.stringify([box("sandbox-new", true)]);
    await refreshed(2);
    expect(published).toEqual(["devices"]);
    published.length = 0;

    // The same containers in the same state: a routine refresh, said nowhere.
    await refreshed(3);
    expect(published).toEqual([]);

    fleet = JSON.stringify([box("sandbox-new", false)]);
    await refreshed(4);
    expect(published).toEqual(["devices"]);
    published.length = 0;

    fleet = "[]";
    await refreshed(5);
    expect(published).toEqual(["devices"]);
});

// The link count behind "Forget them" is a fact told at hello, and a drop happens on a socket that stays up: unless a
// pull re-asks, the strip offering the drop outlives the drop until the machine next reconnects. Asked beside the
// reading, at most every two minutes: the reading does not read the facts, and a third call only delayed it.
test("re-reads a live machine's facts beside a pull every two minutes, and announces a changed link count", async () => {
    jest.useFakeTimers();
    const { services, calls } = fakeServices("drop-pc", async (call) => (call.tool === "report" ? report("drop", { capturedAt: Date.now() }) : answer("[]")));
    let facts = { links: { total: 2, unreachable: 1, unreachableSince: 1 } };
    let described = { links: { total: 2, unreachable: 1, unreachableSince: 1 } };
    let describes = 0;
    const hub = services.hostHub as unknown as { state: () => unknown; refresh: () => Promise<void> };
    hub.state = () => ({ online: true, version: "0.1.0", facts });
    hub.refresh = async () => {
        describes += 1;
        facts = described;
    };

    expect((await devices(services))[0]?.facts?.links?.unreachable).toBe(1);
    expect(describes).toBe(1);
    published.length = 0;

    described = { links: { total: 1, unreachable: 0 } } as typeof described;
    // A pull inside the two minutes asks for the reading alone.
    jest.setSystemTime(Date.now() + 31_000);
    await devices(services);
    await waitFor(() => expect(calls).toHaveLength(4));
    expect(describes).toBe(1);
    expect(published).toEqual([]);

    jest.setSystemTime(Date.now() + 2 * 60_000);
    await devices(services);
    // `hosts` alone re-reads the Devices list too (state/runtime-state.ts); the reading beside it said nothing new.
    await waitFor(() => expect(published).toEqual(["hosts"]));
    expect(describes).toBe(2);
    expect((await devices(services))[0]?.facts?.links).toEqual({ total: 1, unreachable: 0 });
});

// A machine slow to describe itself no longer holds the reading back: the facts are asked beside it, not waited on.
test("lands a reading without waiting for the machine to describe itself", async () => {
    const { services } = fakeServices(
        "mute-pc",
        async (call) => (call.tool === "report" ? report("mute") : answer("[]")),
        {},
        async () => await new Promise<void>(() => undefined),
    );
    expect((await devices(services))[0]?.report?.hostname).toBe("mute");
});

test("coalesces concurrent readers into a single round trip", async () => {
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { services, calls } = fakeServices("busy-pc", async (call) => {
        await held;
        return call.tool === "report" ? report("busy") : answer("[]");
    });

    const readers = [devices(services), devices(services), devices(services)];
    release();
    const answers = await Promise.all(readers);

    expect(answers.every((rows) => rows[0]?.report?.hostname === "busy")).toBe(true);
    expect(calls.filter((call) => call.tool === "report")).toHaveLength(1);
});

// A command or a flow just changed the machine. Its held reading used to be deleted, so the next reader waited out a
// whole pull (6-8 s on a loaded host) and the Rebuild card's log poll deleted it every 4 s. It is now aged instead: a
// slow machine's reader is served the copy at once, and the fresh reading arrives as news.
test("asks a machine that just changed again, serving a slow one's held reading meanwhile and announcing the new one", async () => {
    jest.useFakeTimers();
    let hostname = "before";
    let held: Promise<void> = Promise.resolve();
    let release = (): void => undefined;
    const { services, calls } = fakeServices("changed-pc", async (call) => {
        if (call.tool === "report") {
            jest.setSystemTime(Date.now() + 3_000);
        }
        await held;
        return call.tool === "report" ? report(hostname, { capturedAt: Date.now() }) : answer("[]");
    });
    expect((await devices(services))[0]?.report?.hostname).toBe("before");
    published.length = 0;

    hostname = "after";
    held = new Promise((resolve) => (release = resolve));
    stalePull("changed-pc");
    // Fake timers: a reader that waited on the settle would never return here.
    expect((await devices(services))[0]?.report?.hostname).toBe("before");
    expect(calls).toHaveLength(4);
    release();
    await waitFor(() => expect(published).toEqual(["devices"]));
    expect((await devices(services))[0]?.report?.hostname).toBe("after");
});

// The refresh on the wire when the machine changed may have read it before the change: its answer is not the reading.
test("lands nowhere a refresh that was on the wire when the machine changed", async () => {
    jest.useFakeTimers();
    let hostname = "one";
    let held: Promise<void> = Promise.resolve();
    let release = (): void => undefined;
    const { services, calls } = fakeServices("raced-pc", async (call) => {
        const said = hostname;
        await held;
        return call.tool === "report" ? report(said, { capturedAt: Date.now() }) : answer("[]");
    });
    expect((await devices(services))[0]?.report?.hostname).toBe("one");

    hostname = "two";
    held = new Promise((resolve) => (release = resolve));
    jest.setSystemTime(Date.now() + 31_000);
    expect((await devices(services))[0]?.report?.hostname).toBe("one");
    await waitFor(() => expect(calls).toHaveLength(4));

    stalePull("raced-pc");
    hostname = "three";
    held = Promise.resolve();
    expect((await devices(services))[0]?.report?.hostname).toBe("three");
    release();
    await waitFor(() => expect(calls).toHaveLength(6));
    expect((await devices(services))[0]?.report?.hostname).toBe("three");
});

// The one reading a reader has to wait for whole is a machine's first, with nothing held to serve meanwhile; asked as
// the machine connects, the first reader finds it on the wire or already landed.
test("asks a machine for its first reading as it connects, which the first reader joins, and never again", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { services, calls } = fakeServices("warm-pc", async (call) => {
        await held;
        return call.tool === "report" ? report("warm") : answer("[]");
    });
    warmPull(services, "warm-pc");
    await waitFor(() => expect(calls).toHaveLength(2));
    const reader = devices(services);
    release();
    expect((await reader)[0]?.report?.hostname).toBe("warm");
    warmPull(services, "warm-pc");
    expect(calls).toHaveLength(2);
});

// An agent without the call answers through its RPC layer; the fleet call must still fire beside it, not after it.
test("asks for the report and the fleet in one go, and bounds the pair with one deadline", async () => {
    const { services, calls } = fakeServices("old-pc", async (call) =>
        call.tool === "report" ? Promise.reject(new ORPCError("NOT_FOUND", { message: "no such procedure" })) : answer("[]"),
    );

    expect((await devices(services))[0]?.gap).toBe("unreported");
    expect(calls.map((call) => call.tool).toSorted()).toEqual(["list_sandboxes", "report"]);
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]?.signal).toBe(calls[1]?.signal);
});

// Between the liveness read and the call the socket can go; a machine with no connection is not asked at all.
test("a machine whose connection is gone by the time it is asked reads as offline", async () => {
    const { services, calls } = fakeServices("gone-pc", async () => answer("[]"));
    (services.hostHub as { client: (id: string) => undefined }).client = () => undefined;
    const row = (await devices(services))[0];
    expect(row?.hostId).toBe("gone-pc");
    expect(row?.gap).toBe("offline");
    expect(row?.online).toBe(true);
    expect(row?.report).toBeUndefined();
    expect(row?.sandboxes).toBeUndefined();
    expect(calls).toEqual([]);
});

// THE GAP THIS CLOSES. A PC's Windows side and the distro on it hold separate agent binaries behind separate sockets,
// and only the side named after the card was ever read or addressed — so a distro's agent had no door to be updated
// through, and drifted versions behind the machine it runs on with nothing on screen able to move it.
test("gives every environment of one machine its own door, read through its own connection", async () => {
    const distro = hostConnectionKey("pc-rog", "wsl:Arch");
    const asked: string[] = [];
    const windowsFacts = {
        os: "Microsoft Windows 11 Home",
        arch: "x64",
        shell: "PowerShell 7",
        home: "C:\\Users\\radar",
        roots: [],
        hostname: "pc-rog",
    };
    const archFacts = {
        os: "Arch Linux",
        arch: "x64",
        shell: "/usr/bin/zsh",
        home: "/home/radarsu",
        roots: [],
        hostname: "pc-rog",
        wsl: { distro: "Arch" },
    };
    const services = {
        config: { historyRoot: NO_HISTORY, sandbox: { name: "intentic-sandbox-work" } },
        syncFleet: () => enrolledFleet(NO_HISTORY),
        perf: { track: async <T>(_op: string, _fields: unknown, run: () => Promise<T>): Promise<T> => await run() },
        capabilities: { list: async () => [{ kind: "device", id: "pc-rog", config: { platform: "windows" } }] },
        hosts: {
            list: async () => [
                { id: "pc-rog", ...HOST_CARD_RULE.pairing("pc-rog") },
                { id: distro, ...HOST_CARD_RULE.pairing(distro) },
            ],
        },
        hostHub: {
            state: (key: string) => ({
                online: true,
                announced: { version: key === distro ? "1.278.0" : "1.286.0" },
                facts: key === distro ? archFacts : windowsFacts,
            }),
            known: () => ["pc-rog", distro],
            client: (id: string) => ({
                report: async () => {
                    asked.push(id);
                    return report("pc-rog", id === distro ? { wsl: { distro: "Arch" } } : {});
                },
            }),
            mcp: async () => answer("[]"),
        },
    } as unknown as Services;

    const rows = await devices(services);
    // Each side answers for itself: its own version, its own platform, its own connection key to send a verb to.
    expect(rows.map((row) => [row.hostId, row.platform, row.agentVersion])).toEqual([
        ["pc-rog", "windows", "1.286.0"],
        [distro, "linux", "1.278.0"],
    ]);
    expect(new Set(asked)).toEqual(new Set(["pc-rog", distro]));
});

test("a machine that refuses to answer at all reads as offline", async () => {
    const { services } = fakeServices("dead-pc", () => Promise.reject(new Error("socket is gone")));
    expect((await devices(services))[0]).toMatchObject({ hostId: "dead-pc", gap: "offline" });
});

// Every failed reading became `offline` and said why to nobody. One line per change of a device's gap and reason, the
// repeats only counted, and one line when it answers again.
test("logs why a device read as offline once, not on every refresh, and once when it answers again", async () => {
    jest.useFakeTimers();
    let up = false;
    const { services } = fakeServices("flaky-pc", async (call) => {
        if (!up) {
            throw new Error("socket is gone");
        }
        return call.tool === "report" ? report("flaky") : answer("[]");
    });
    const own = (): Record<string, unknown>[] => readLog.lines.filter((line) => line["device"] === "flaky-pc");
    await devices(services);
    jest.setSystemTime(Date.now() + 31_000);
    await devices(services);
    await waitFor(() => expect(own()).toHaveLength(1));
    expect(own()[0]).toMatchObject({ message: "device reads: flaky-pc read as offline (socket is gone)", gap: "offline", reason: "socket is gone" });
    up = true;
    jest.setSystemTime(Date.now() + 31_000);
    await devices(services);
    await waitFor(() => expect(own()).toHaveLength(2));
    expect(own()[1]).toMatchObject({ message: "device reads: flaky-pc answering again", repeated: 1 });
});

// The card setup writes for a new sandbox: "Manage sandboxes on this device" on, "Run commands" off. Its containers
// are what every swap button is gated on (hostRunningSandbox), and dropping them over the refused report is what
// made a fresh sandbox print a terminal command for its own first rebuild.
test("keeps the containers of a machine whose report is refused", async () => {
    const fleet = [{ slug: "work", container: "intentic-sandbox-work", running: true, image: "img" }];
    const { services } = fakeServices("locked-pc", async (call) =>
        call.tool === "report"
            ? Promise.reject(new ORPCError("FORBIDDEN", { message: `"Run commands" is switched off.` }))
            : answer(JSON.stringify(fleet)),
    );

    const row = (await devices(services))[0];
    expect(row).toMatchObject({ hostId: "locked-pc", online: true, gap: "scope-off" });
    expect(row?.sandboxes).toEqual(fleet);
    expect(hostRunningSandbox(await devices(services), "work")).toBe("locked-pc");
});

// "None there" is a reading and "nobody could look" is not; a refused fleet call must not come back as an empty
// machine, which would read as a docker with nothing in it.
test("carries no container list at all when the machine refuses to list them", async () => {
    const { services } = fakeServices("shy-pc", async (call) =>
        call.tool === "report" ? report("shy") : answer(`This device has no tool called "list_sandboxes".`, true),
    );
    const row = (await devices(services))[0];
    expect(row?.sandboxes).toBeUndefined();
    // Said, though: the card that falls back to a command names this connected machine and its reason.
    expect(row?.sandboxesUnread).toBe(`This device has no tool called "list_sandboxes".`);
});

// Listing the containers rides either switch ("Run commands" lists them too), and making one rides only "Manage
// sandboxes on this device": setup offers a press on a machine only where the row says the press is let through.
test("says whether the card lets a container be made there, beside the list either switch reads", async () => {
    const { services } = fakeServices("plain-pc", async (call) => (call.tool === "report" ? report("plain") : answer("[]")));
    expect((await devices(services))[0]).toMatchObject({ hostId: "plain-pc", sandboxes: [], manages: false });

    const managed = fakeServices("managed-pc", async (call) => (call.tool === "report" ? report("managed") : answer("[]")), { sandboxes: "on" });
    expect((await devices(managed.services))[0]).toMatchObject({ hostId: "managed-pc", manages: true });
});

// Runner lifecycle: the two ops the daemon fills in for.

// Fixture exposing both the flow sent to the machine and what this side minted, revoked or disconnected.
const runnerServices = (
    overrides: {
        publicUrl?: string;
        platformUrl?: string;
        online?: boolean;
        // The owner-approved custom section of the environment, the one input of the overlay given here.
        custom?: string;
        settings?: Record<string, unknown>;
        features?: string[];
        // Runners this sandbox already has enrolled.
        enrolled?: { id: string; host?: string }[];
    } = {},
): { services: Services; sent: DeviceSandboxFlow[]; minted: string[]; revoked: string[]; disconnected: string[] } => {
    const sent: DeviceSandboxFlow[] = [];
    const minted: string[] = [];
    const revoked: string[] = [];
    const disconnected: string[] = [];
    const services = {
        config: {
            historyRoot: NO_HISTORY,
            sandbox: {
                publicUrl: overrides.publicUrl ?? "https://sandbox-x.intentic.dev",
                vm: false,
                baseImage: "",
                image: "ghcr.io/intentic/sandbox:stable",
                baseDigest: "",
                environmentHash: "",
            },
            platform: { url: overrides.platformUrl ?? "https://host.docker.internal:6480" },
            webOrigin: "https://app.example.test",
        },
        // The owner's one passkey and a member's, which `set-egress` hands the machine as the owner keys.
        passkeys: { list: async () => [OWNER_PASSKEY, { ...OWNER_PASSKEY, id: "member-key", email: "member@example.test" }] },
        ownerEmail: async () => "owner@example.test",
        appPasskeys: { relyingParty: async () => undefined, admitted: async () => undefined },
        // Backs runner-up's best-effort reads; empty here so nothing extra appears in the assertions below.
        workspace: { root: "/nowhere" },
        files: {
            read: async (path: string) => (path.endsWith("environment.custom.Dockerfile") ? overrides.custom : undefined),
            write: async () => undefined,
            remove: async () => undefined,
        },
        // The overlay's other inputs, none contributing a fragment: what runner-up ships is the custom section's.
        capabilities: { list: async () => [] },
        environmentSources: {
            capabilityFragments: async () => [],
            workspaceExtensionFragments: async () => [],
            providerPackFragments: async () => [],
        },
        privacyShield: { policy: async () => ({ mode: "off" }) },
        runtimeInstalls: { recordComposition: async () => undefined },
        sandboxSettings: { get: async () => ({ ...overrides.settings }) },
        runners: {
            list: async () => overrides.enrolled ?? [],
            mintPairing: (id: string) => {
                minted.push(id);
                return { token: `pair-for-${id}`, expiresIn: 600 };
            },
            revoke: async (id: string) => {
                revoked.push(id);
                return true;
            },
        },
        runnerHub: { disconnect: (id: string) => disconnected.push(id) },
        hostHub: {
            state: () => ({ online: true, ...(overrides.features === undefined ? {} : { facts: { features: overrides.features } }) }),
            client:
                overrides.online === false
                    ? () => undefined
                    : () => ({
                          runSandboxFlow: async (flow: DeviceSandboxFlow) => {
                              sent.push(flow);
                              return (async function* () {
                                  yield { kind: "line", text: "working" } as const;
                                  yield { kind: "result", message: "done" } as const;
                              })();
                          },
                      }),
        },
    } as unknown as Services;
    return { services, sent, minted, revoked, disconnected };
};

const OWNER_PASSKEY = {
    id: "owner-key",
    email: "owner@example.test",
    label: "Laptop",
    rpId: "app.example.test",
    publicKey: { alg: -7 as const, jwk: { kty: "EC", crv: "P-256", x: "x", y: "y" } },
    counter: 0,
    transports: ["internal"],
    backedUp: true,
    aaguid: "",
    createdAt: 0,
};

const drain = async (flow: AsyncGenerator<DeviceFlowLine>): Promise<DeviceFlowLine[]> => {
    const lines: DeviceFlowLine[] = [];
    for await (const line of flow) {
        lines.push(line);
    }
    return lines;
};

// The daemon mints the pairing; a caller only names a machine and a runner, never carries a credential in.
test("starting a runner fills in this sandbox's address and a pairing bound to the runner's own name", async () => {
    const { services, sent, minted } = runnerServices();
    await drain(manageDeviceSandbox(services, "rog", { op: "runner-up", slug: "rig" }));
    expect(minted).toEqual(["rig"]);
    expect(sent[0]).toEqual({ op: "runner-up", slug: "rig", parentUrl: "https://sandbox-x.intentic.dev", pair: "pair-for-rig" });
});

// An id is one enrollment: minting it again would replace the working runner's, wherever it runs, and it would be refused
// at its next connect with nobody told why.
test("a runner name this sandbox already uses is refused before anything is minted or built", async () => {
    const { services, sent, minted } = runnerServices({ enrolled: [{ id: "rig", host: "omen" }] });
    await expect(drain(manageDeviceSandbox(services, "rog", { op: "runner-up", slug: "rig" }))).rejects.toThrow(
        /already has a runner called "rig" \(on omen\)/,
    );
    expect(minted).toEqual([]);
    expect(sent).toEqual([]);
});

test("a sandbox with no public address refuses rather than leaving a container with no way home", async () => {
    const { services, sent, minted } = runnerServices({ publicUrl: "" });
    await expect(drain(manageDeviceSandbox(services, "rog", { op: "runner-up", slug: "rig" }))).rejects.toThrow(/public address/i);
    expect(minted).toEqual([]);
    expect(sent).toEqual([]);
});

// An agent that predates `later` strips it and reshapes at once: the save would restart the sandbox under everyone in it.
test("saving a reshape for later is refused before it reaches an agent that does not say it can", async () => {
    const { services, sent } = runnerServices();
    await expect(drain(manageDeviceSandbox(services, "rog", { op: "reshape", slug: "work", resources: { gpu: true }, later: true }))).rejects.toThrow(
        /too old.*Nothing was changed/,
    );
    expect(sent).toEqual([]);
});

test("saving a reshape for later reaches an agent that announces it, and an immediate reshape needs no announcement", async () => {
    const { services, sent } = runnerServices({ features: ["reshape-later"] });
    await drain(manageDeviceSandbox(services, "rog", { op: "reshape", slug: "work", resources: { gpu: true }, later: true }));
    const old = runnerServices();
    await drain(manageDeviceSandbox(old.services, "rog", { op: "reshape", slug: "work", resources: { gpu: true } }));
    expect(sent).toEqual([{ op: "reshape", slug: "work", resources: { gpu: true }, later: true }]);
    expect(old.sent).toEqual([{ op: "reshape", slug: "work", resources: { gpu: true } }]);
});

// An agent that predates `set-shape` would refuse the op by name; the daemon says why, and what to do, before sending it.
test("setting or forgetting a shape is refused before it reaches an agent that does not say it can", async () => {
    const shape = { memoryGib: 20, cpus: null, privileged: false, gpu: true };
    const { services, sent } = runnerServices({ features: ["reshape-later"] });
    await expect(drain(manageDeviceSandbox(services, "rog", { op: "set-shape", slug: "work", shape, when: "nextRestart" }))).rejects.toThrow(
        /too old to set a sandbox's shape through ic\. Nothing was changed\./,
    );
    await expect(drain(manageDeviceSandbox(services, "rog", { op: "forget-shape", slug: "work" }))).rejects.toThrow(/too old/);
    expect(sent).toEqual([]);
});

test("a shape reaches an agent that announces it only whole and with when it takes effect", async () => {
    const shape = { memoryGib: null, cpus: 4, privileged: true, gpu: false };
    const { services, sent } = runnerServices({ features: ["reshape-later", "set-shape"] });
    await expect(drain(manageDeviceSandbox(services, "rog", { op: "set-shape", slug: "work", shape }))).rejects.toThrow(
        /`shape` and `when` are both required/,
    );
    await drain(manageDeviceSandbox(services, "rog", { op: "set-shape", slug: "work", shape, when: "now" }));
    await drain(manageDeviceSandbox(services, "rog", { op: "forget-shape", slug: "work" }));
    expect(sent).toEqual([
        { op: "set-shape", slug: "work", shape, when: "now" },
        { op: "forget-shape", slug: "work" },
    ]);
});

// The update card sends this by itself when it opens: an older agent would refuse it by name, so it never leaves here
// for one, and the refusal says the agent's own timer still covers it.
test("a background download reaches only an agent that says it can run one unattended", async () => {
    const old = runnerServices({ features: ["set-shape"] });
    await expect(drain(manageDeviceSandbox(old.services, "rog", { op: "prepare-background", slug: "work" }))).rejects.toThrow(
        /too old to download an update in the background\. Nothing was changed; its own timer still downloads updates every few hours\./,
    );
    expect(old.sent).toEqual([]);
    const current = runnerServices({ features: ["set-shape", "background-prepare"] });
    await drain(manageDeviceSandbox(current.services, "rog", { op: "prepare-background", slug: "work" }));
    expect(current.sent).toEqual([{ op: "prepare-background", slug: "work" }]);
});

// (2026-12-01) A move's ops reach only an agent whose ic speaks the post-quantum channel: an ic that says `sandbox-move`
// alone speaks only ICMOVE1, which a current ic refuses, so the move could never start.
test("a move's op reaches only an agent whose ic moves over the post-quantum channel", async () => {
    const move = { op: "move-in" as const, slug: "work", move: { id: "0123456789abcdef", peer: "key" } };
    const none = runnerServices({ features: ["set-shape"] });
    await expect(drain(manageDeviceSandbox(none.services, "rog", move))).rejects.toThrow(/too old to move a sandbox to another computer\. Nothing was changed\./);
    const classical = runnerServices({ features: ["sandbox-move"] });
    await expect(drain(manageDeviceSandbox(classical.services, "rog", move))).rejects.toThrow(/too old to move a sandbox over the post-quantum channel/);
    expect([...none.sent, ...classical.sent]).toEqual([]);
    const current = runnerServices({ features: ["sandbox-move", "sandbox-move-pq"] });
    await drain(manageDeviceSandbox(current.services, "rog", move));
    expect(current.sent).toEqual([move]);
});

// Pairing injection applies only to `runner-up`; every other op passes through untouched.
test("no other op grows a pairing", async () => {
    const { services, sent, minted } = runnerServices();
    await drain(manageDeviceSandbox(services, "rog", { op: "update", slug: "work" }));
    expect(sent[0]).toEqual({ op: "update", slug: "work" });
    expect(minted).toEqual([]);
});

// The approved overlay, composed now from its inputs, ships byte-exact with its sha256 (checked again on the machine);
// non-default settings ship as a definition seed.
test("starting a runner ships the approved overlay with its pinning hash and the settings as a seed", async () => {
    const { services, sent } = runnerServices({ custom: "RUN true", settings: { chatPages: false } });
    await drain(manageDeviceSandbox(services, "rog", { op: "runner-up", slug: "rig" }));
    const flow = sent[0] as DeviceSandboxFlow;
    const composed = [
        "# Composed by the intentic sandbox daemon: do not edit by hand.",
        "# Capability fragments are daemon-owned; the custom section mirrors .intentic/config/environment.custom.Dockerfile.",
        "",
        "FROM ghcr.io/intentic/sandbox:stable",
        "",
        "# ---- custom (owner-approved) ----",
        "",
        "RUN true",
        "",
    ].join("\n");
    expect(flow.overlay).toBe(composed);
    expect(flow.overlayHash).toBe(sha256Hex(composed));
    expect(flow.definition).toContain("chatPages = false");
    expect(flow.definition).not.toContain("[[capabilities]]");
    expect(flow.definition).not.toContain("secrets");
});

// A setup code exists only on the platform that minted it; a device left to its default redeems it at production.
test("a create or reconnect names this sandbox's platform, over anything the caller sent", async () => {
    const { services, sent } = runnerServices();
    await drain(manageDeviceSandbox(services, "rog", { op: "create", slug: "gate", setupCode: "code-abc" }));
    await drain(
        manageDeviceSandbox(services, "rog", { op: "reconnect", slug: "work", setupCode: "code-def", platformUrl: "https://elsewhere.example" }),
    );
    expect(sent).toEqual([
        { op: "create", slug: "gate", setupCode: "code-abc", platformUrl: "https://host.docker.internal:6480" },
        { op: "reconnect", slug: "work", setupCode: "code-def", platformUrl: "https://host.docker.internal:6480" },
    ]);
});

test("a sandbox with no platform relays no setup code at all", async () => {
    const { services, sent } = runnerServices({ platformUrl: "" });
    await expect(drain(manageDeviceSandbox(services, "rog", { op: "create", slug: "gate", setupCode: "code-abc" }))).rejects.toThrow(
        /not connected to a platform/i,
    );
    expect(sent).toEqual([]);
});

test("a removed runner loses its enrollment here, but only when the machine says it worked", async () => {
    const { services, revoked, disconnected } = runnerServices();
    await drain(manageDeviceSandbox(services, "rog", { op: "runner-remove", slug: "rig" }));
    expect(revoked).toEqual(["rig"]);
    expect(disconnected).toEqual(["rig"]);
});

// The agent's own two ops: both stop the process carrying the request, so the stream ending badly is the normal
// ending, and only an answer the device's RPC layer actually sent is a failure worth printing.
// `refreshed` hears each ask for the machine's description; `facts`, when given, is what the hub holds of it as asked.
const agentServices = (said: () => AsyncGenerator<DeviceFlowLine>, refreshed: string[] = [], facts: () => unknown = () => undefined): Services =>
    ({
        hostHub: {
            client: () => ({ runAgentFlow: async () => said() }),
            refresh: async (id: string) => void refreshed.push(id),
            state: () => ({ facts: facts() }),
        },
    }) as unknown as Services;

test("an update the device narrates all the way through keeps every frame it sent", async () => {
    const lines = await drain(
        runDeviceAgentFlow(
            agentServices(async function* () {
                yield { kind: "line", text: "Updating the agent on this device." };
                yield { kind: "result", message: "The update ran on this device." };
            }),
            "rog",
            { op: "upgrade" },
        ),
    );
    expect(lines).toEqual([
        { kind: "line", text: "Updating the agent on this device." },
        { kind: "result", message: "The update ran on this device." },
    ]);
});

// The transport dying with the process it just stopped is this flow working. The RPC layer's own abort text
// ("[AsyncIdQueue] Queue[..] was closed or aborted while waiting for pulling.") is nothing a reader can act on,
// and a `result` frame would tell the view the device answered when it never did.
test("a connection that dies with the restarted process ends with one plain line and no result", async () => {
    const lines = await drain(
        runDeviceAgentFlow(
            agentServices(async function* () {
                yield { kind: "line", text: "90% of 82 MB" };
                throw new Error("[AsyncIdQueue] Queue[14t] was closed or aborted while waiting for pulling.");
            }),
            "rog",
            { op: "upgrade" },
        ),
    );
    expect(lines).toEqual([
        { kind: "line", text: "90% of 82 MB" },
        { kind: "line", text: "Lost contact with rog — that is what restarting its agent does to this connection." },
    ]);
});

// (2026-11-22) The agent drops its own cached reading of the power settings as `power-stay-on` ends, so the facts are
// asked for again at once: the Devices view's warning and an open host-power card clear without waiting for a read.
test("a power change asks the computer to describe itself again as its flow ends, and no other agent op does", async () => {
    const refreshed: string[] = [];
    const changed = async function* (): AsyncGenerator<DeviceFlowLine> {
        yield { kind: "result", message: "The power settings were changed on this device." };
    };
    await drain(runDeviceAgentFlow(agentServices(changed, refreshed), "rog", { op: "power-stay-on" }));
    await drain(runDeviceAgentFlow(agentServices(changed, refreshed), "rog", { op: "upgrade" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(refreshed).toEqual(["rog"]);
});

// One ask twelve seconds after the drop left "Unlink them" on the page for the links it had just dropped, 12-20 s on rog
// (2026-12-16). Asked as the drop ends, and again until the count moves: a current agent answers the first time, an
// older one, counting its stamp alone, a pass later. Nothing more is asked once it has moved.
test("a drop of dead links asks for the count as it ends, and again only until the count moves", async () => {
    jest.useFakeTimers();
    const asked: string[] = [];
    // The stamp catches up on the agent's next pass: the hub holds the new count from the second ask on.
    const facts = () => ({ links: asked.length >= 2 ? { total: 2, unreachable: 0 } : { total: 7, unreachable: 5 } });
    const dropped = async function* (): AsyncGenerator<DeviceFlowLine> {
        yield { kind: "result", message: "The drop ran on this device." };
    };
    await drain(runDeviceAgentFlow(agentServices(dropped, asked, facts), "rog", { op: "forget-unreachable" }));
    await waitFor(() => expect(asked).toEqual(["rog"]));
    await advanceTimersByTimeAsync(4_000);
    expect(asked).toEqual(["rog", "rog"]);
    await advanceTimersByTimeAsync(20_000);
    expect(asked).toHaveLength(2);
});

// An agent too old to have this route answers through its RPC layer rather than dying, and that answer names
// the one thing that fixes it.
test("an answer the device's RPC layer sent comes through as the refusal it is", async () => {
    const lines = await drain(
        runDeviceAgentFlow(
            agentServices(async function* () {
                throw new ORPCError("NOT_FOUND", { message: "This device's agent has no such flow." });
                // oxlint-disable-next-line no-unreachable -- the generator needs a yield to type as one
                yield { kind: "line", text: "" };
            }),
            "rog",
            { op: "upgrade" },
        ),
    );
    expect(lines).toEqual([{ kind: "error", message: "This device's agent has no such flow. Run `intentic-machine upgrade` on that device." }]);
});

// The daemon sits inside the fence, so the owner keys a machine pins are never the caller's: whatever a page sends is
// replaced by the owner's own passkeys for the origin the request came from.
test("a network fence reaches only an agent that can set one, whole, with the daemon's own owner keys", async () => {
    const egress = { profile: "internet-only" as const, allow: [] };
    const old = runnerServices({ features: ["set-shape"] });
    await expect(drain(manageDeviceSandbox(old.services, "rog", { op: "set-egress", slug: "work", egress }))).rejects.toThrow(
        /too old to fence a sandbox's network/,
    );
    expect(old.sent).toEqual([]);
    const { services, sent } = runnerServices({ features: ["egress"] });
    await expect(drain(manageDeviceSandbox(services, "rog", { op: "set-egress", slug: "work" }))).rejects.toThrow(/`egress` \(the whole policy\) is required/);
    const forged = { rpId: "evil.test", origins: ["https://evil.test"], keys: [] };
    await drain(manageDeviceSandbox(services, "rog", { op: "set-egress", slug: "work", egress, egressOwnerKeys: forged }, { origin: "https://app.example.test" }));
    expect(sent).toEqual([
        {
            op: "set-egress",
            slug: "work",
            egress,
            egressOwnerKeys: {
                rpId: "app.example.test",
                origins: ["https://app.example.test"],
                keys: [{ id: "owner-key", alg: -7, jwk: OWNER_PASSKEY.publicKey.jwk, name: "Laptop" }],
            },
        },
    ]);
});
