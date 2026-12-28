import { type HostSummary, HOST_NATIVE_ENVIRONMENT, hostConnectionKey } from "@intentic/sandbox-contract/schemas/hosts";
import {
    type DeviceFlowLine,
    type DeviceReport,
    type DeviceSandbox,
    type DeviceSandboxFlow,
    hostRunningSandbox,
} from "@intentic/sandbox-contract/schemas/devices";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { ORPCError } from "@orpc/server";
import { advanceTimersByTimeAsync, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../composition.js";
import { deviceRows, devices, manageDeviceSandbox, type PullResult, runDeviceAgentFlow, stalePull, warmPull } from "../device-reports.js";
import { listedOf } from "../device-listing.js";
import type { FileInstall } from "../enrollment/file-access.js";
import { HOST_CARD_RULE, HOST_PEER } from "../host-peer.js";
import { filePeerStore } from "../../peers/peer-store.js";
import { recordingLogger } from "../../harness/route-fakes.testing.js";

// The push half, recorded rather than fed to a live /events feed: subscribing for real would start the runtime
// sampler (tmux, procfs) for a fact this file states in one line.
const published: string[] = [];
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

const BOX: DeviceSandbox = { slug: "work", container: "intentic-sandbox-work", running: true, image: "img" };

// One install syncing this sandbox's files, as its record says it: under its key's name, or beside `card` on the one record.
const enrolled = (machine: string, { card = "", report: said, ...sync }: Partial<FileInstall["sync"]> & { card?: string; report?: DeviceReport } = {}): FileInstall => ({
    id: card === "" ? `files:${machine}` : machine,
    card,
    sync: { machine, mode: "sync", ...sync },
    ...(said === undefined ? {} : { report: said }),
});

// (2026-12-09) Asked with `movedAway: true`, a current agent answers its containers beside the stopped copies of the
// sandboxes that moved away; an older one ignores the argument and answers the bare list. What cannot be read is no
// reading, never an empty fleet.
test("reads the fleet from every shape a machine answers, and what it cannot read as no reading", () => {
    const fleet = [BOX];
    const away = { slug: "translations", name: "translations", to: "z440", movedAt: 1_700_000_000_000, keepUntil: 1_700_604_800_000, diskBytes: 9 };
    const read = (answer: unknown) => listedOf({ text: JSON.stringify(answer), refused: false });
    expect(read(fleet)).toEqual({ sandboxes: fleet });
    expect(read([])).toEqual({ sandboxes: [] });
    // One entry this build cannot read costs that entry, never the listing.
    expect(read({ sandboxes: fleet, movedAway: [{ slug: "broken" }, away] })).toEqual({ sandboxes: fleet, movedAway: [away] });
    expect(read({ slug: "work" })).toEqual({});
    expect(listedOf({ text: "not json", refused: false })).toEqual({});
});

// A connected machine that did not list is not one that is missing: its own first line says why, for the card that
// would otherwise tell the owner to connect a computer that is connected (2026-10-07).
test("keeps the first line of the machine's own reason for not listing", () => {
    const why = "ic could not list this device's sandboxes: error: unexpected argument '--json' found";
    expect(listedOf({ text: `\n  ${why}  \n\nUsage: ic.exe sandbox list`, refused: true })).toEqual({ sandboxesUnread: why });
    // ic's reason, under its headline: without it the card said the listing failed and nothing about why.
    const explained = "ic could not list this device's sandboxes: error: The sandboxes on this device could not be listed.";
    expect(listedOf({ text: `${explained}\n   problem: Docker did not answer within 20s.\n   fix:     ic docker prepare --dry-run`, refused: true })).toEqual({
        sandboxesUnread: `${explained} Docker did not answer within 20s.`,
    });
    expect(listedOf({ text: "", refused: true })).toEqual({});
    expect(listedOf({ text: "x".repeat(1000), refused: true }).sandboxesUnread).toHaveLength(300);
});

// A ROW IS A RECORD, never two joined by a name (setup's own card, further down, is the one exception): an install that
// holds a card and this sandbox's files says both itself. A hostname proves nothing, being shared by a PC and every WSL
// distro on it.
const ROG = "m-rog-0123456789";
const OMEN = "m-omen-012345678";
const native = (machineId: string) => ({ machineId, environment: HOST_NATIVE_ENVIRONMENT });
const saidBy = (machineId: string): Pick<HostSummary, "facts"> => ({
    facts: { os: "Windows", arch: "x64", shell: "pwsh", home: "C:\\", roots: [], machineId },
});

test("lists an install that holds a card and the files as one row, described by what its connection answered", () => {
    const pulled: PullResult = { report: report("blackbox"), sandboxes: [BOX] };
    const install = enrolled("my-pc", { card: "my-pc", ...native(ROG), report: report("whitebox") });
    const rows = deviceRows([{ host: host("my-pc", saidBy(ROG)), result: pulled }], [install]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: "blackbox", label: "my-pc", sync: install.sync, hostId: "my-pc", machineId: ROG, online: true });
    // The containers arrive through the host door and land on the row, never inside the volunteered report.
    expect(rows[0]?.sandboxes).toHaveLength(1);
});

// A side asleep since this daemon booted has no facts; what its watcher last posted still describes the machine, so the row
// says its device door is shut rather than calling it a machine nothing is known of.
test("describes an install whose connection is down by the report its watcher posted", () => {
    const asleep = host("rog", {
        online: false,
        platform: "windows",
        environments: [{ key: HOST_NATIVE_ENVIRONMENT, online: false, machineId: ROG }],
    });
    const rows = deviceRows(
        [{ host: asleep, result: { gap: "offline" } }],
        [enrolled("rog", { card: "rog", ...native(ROG), report: report("radarsu-rog") })],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: "radarsu-rog", label: "rog", hostId: "rog", machineId: ROG, online: false, platform: "windows" });
    expect(rows[0]?.gap).toBeUndefined();
});

// A record made by an agent too old to say which computer it is on is stamped by its first report; until that is written
// the report itself speaks.
test("reads the machine off a sync report its record has not been stamped with yet", () => {
    expect(deviceRows([], [enrolled("radarsu-rog", { report: report("radarsu-rog", { machineId: ROG }) })])[0]).toMatchObject({ machineId: ROG });
});

// WSL hands a distro the Windows machine's own hostname. Folding them would put one install's buttons on the other's row;
// the machine is shared, the install is not.
test("keeps a WSL distro apart from the Windows install on the same machine", () => {
    const rows = deviceRows(
        [{ host: host("rog", { platform: "windows", ...saidBy(ROG) }), result: { report: report("radarsu-rog", { os: "win32" }) } }],
        [enrolled("radarsu-rog", { machineId: ROG, environment: "wsl:Arch", report: report("radarsu-rog", { wsl: { distro: "Arch" }, machineId: ROG }) })],
    );
    expect(rows.map((row) => row.hostId)).toEqual(["rog", undefined]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(2);
});

test("puts a distro's file access on its own connection's row, not its card's native one", () => {
    const distro = hostConnectionKey("rog", "wsl:Arch");
    const rows = deviceRows(
        [
            { host: host("rog"), result: { gap: "scope-off" } },
            { host: host(distro, { card: "rog", environments: [{ key: "wsl:Arch", online: true, machineId: ROG }] }), result: { gap: "scope-off" } },
        ],
        [enrolled(distro, { card: "rog", machineId: ROG, environment: "wsl:Arch" })],
    );
    expect(rows.map((row) => [row.hostId, row.sync?.machine])).toEqual([
        ["rog", undefined],
        [distro, distro],
    ]);
});

// SETUP'S CARD IS THE ONE EXCEPTION. Before one pairing carried both grants, the installer synced the PC it ran on and
// connected it as a device under a card named after it. A device half that never said which machine it is (its connect
// step failed, or its agent predates machine ids and the PC lost the link) left that PC as two devices for good: one
// syncing, one offline.
const setupOrphan = (card = "radarsu-rog", environment = HOST_NATIVE_ENVIRONMENT): { host: HostSummary; result: PullResult } => ({
    host: host(hostConnectionKey(card, environment), { card, online: false, platform: "windows", environments: [{ key: environment, online: false }] }),
    result: { gap: "offline" },
});
const syncingRog = enrolled("radarsu-rog", { ...native(ROG), report: report("radarsu-rog", { os: "win32", machineId: ROG }) });

test("folds setup's never-identified card into the PC it synced, as one row whose device door is offline", () => {
    const rows = deviceRows([setupOrphan()], [syncingRog], "radarsu-rog");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: "radarsu-rog", sync: syncingRog.sync, hostId: "radarsu-rog", card: "radarsu-rog", online: false });
    // Placed by the name setup gave it, the way hostIdFrom spells a Windows computer name.
    expect(deviceRows([setupOrphan()], [enrolled("RADARSU-ROG.lan", native(ROG))], "radarsu-rog")).toHaveLength(1);
    // The sync report still describes the machine, so the row says its device door is shut rather than calling it offline.
    expect(rows[0]?.gap).toBeUndefined();
});

test.each([
    ["any other card that never said which machine it is", [syncingRog], undefined],
    ["setup's card beside a WSL distro that shares the PC's name", [enrolled("radarsu-rog", { machineId: ROG, environment: "wsl:archlinux" })], "radarsu-rog"],
    ["setup's card when two synced machines carry its name", [enrolled("radarsu-rog", native(ROG)), enrolled("RADARSU-ROG", native(OMEN))], "radarsu-rog"],
])("keeps apart %s", (_, installs, setupCard) => {
    expect(deviceRows([setupOrphan()], installs, setupCard).map((row) => [row.hostId, row.sync])).toEqual([
        ["radarsu-rog", undefined],
        ...installs.map(({ sync }) => [undefined, sync]),
    ]);
});

test("once setup's card says which machine it is, that machine decides and the name no longer does", () => {
    const elsewhere = host("radarsu-rog", { card: "radarsu-rog", platform: "windows", ...saidBy(OMEN) });
    const rows = deviceRows([{ host: elsewhere, result: { gap: "scope-off" } }], [syncingRog], "radarsu-rog");
    expect(rows.map((row) => row.hostId)).toEqual(["radarsu-rog", undefined]);
});

test("keeps two devices apart when they report one hostname", () => {
    const rows = deviceRows(
        [
            { host: host("win"), result: { report: report("radarsu-rog") } },
            { host: host("wsl"), result: { report: report("radarsu-rog") } },
        ],
        [],
    );
    expect(rows.map((row) => row.hostId)).toEqual(["win", "wsl"]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(2);
});

// Cache/dedupe tests: the pull cache is module-level, so each test uses its own machine id, not a shared one.

// A nonexistent path: no test here needs a real temp directory for history.
const NO_HISTORY = "/nonexistent/machine-reports-history";
const { records: noRecords } = filePeerStore(NO_HISTORY, HOST_PEER.store);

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
        perf: { track: async <T>(_op: string, _fields: unknown, run: () => Promise<T>): Promise<T> => await run() },
        capabilities: { list: async () => [{ kind: "device", id, config: { platform: "linux", ...card } }] },
        // One enrollment per card here, named after it: these machines have a single OS install.
        // The real reader over a history root that holds nothing: none of them holds this sandbox's files.
        hosts: { list: async () => [{ id, ...HOST_CARD_RULE.pairing(id) }], records: noRecords },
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
// The same held copy, with the silence it carries: silence is an ask left unanswered, not an old reading. rog's reading
// takes 5-8 s, so the web called it "gone quiet" every minute or two on the copy's age alone (2026-12-16).
test("serves a quiet reading at once, as no silence, from a machine whose last reading took longer than the settle window", async () => {    jest.useFakeTimers();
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
    const [row] = await devices(services);
    expect(row?.report?.hostname).toBe("before");
    // Only as old as the ask that just went out to renew it: the three seconds this machine takes to answer.
    expect(row?.silentFor).toBe(3_000);
    release();
    await waitFor(() => expect(published).toEqual(["devices"]));
    expect((await devices(services))[0]?.report?.hostname).toBe("after");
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

// The card setup writes for a new sandbox: "Manage sandboxes on this device" on, "Run commands" off. Its containers
// are what every swap button is gated on (hostRunningSandbox), and dropping them over the refused report is what
// made a fresh sandbox print a terminal command for its own first rebuild.
test.each([
    ["locked-pc", "scope-off", new ORPCError("FORBIDDEN", { message: `"Run commands" is switched off.` })],
    ["old-pc", "unreported", new ORPCError("NOT_FOUND", { message: "no such procedure" })],
] as const)("keeps the containers of a machine whose report is refused: %s", async (id, gap, refusal) => {
    const { services } = fakeServices(id, async (call) => (call.tool === "report" ? Promise.reject(refusal) : answer(JSON.stringify([BOX]))));
    const rows = await devices(services);
    expect(rows).toMatchObject([{ hostId: id, online: true, gap, sandboxes: [BOX] }]);
    expect(hostRunningSandbox(rows, "work")).toBe(id);
});

// "None there" is a reading and "nobody could look" is not.
test("carries no container list at all when the machine refuses to list them, and its reason", async () => {
    const { services } = fakeServices("shy-pc", async (call) =>
        call.tool === "report" ? report("shy") : answer(`This device has no tool called "list_sandboxes".`, true),
    );
    const row = (await devices(services))[0];
    expect(row?.sandboxes).toBeUndefined();
    expect(row?.sandboxesUnread).toBe(`This device has no tool called "list_sandboxes".`);
});

// Runner lifecycle: the two ops the daemon fills in for.

// Fixture exposing both the flow sent to the machine and what this side minted, revoked or disconnected.
const runnerServices = (
    overrides: {
        publicUrl?: string;
        platformUrl?: string;
        // The owner-approved custom section of the environment, the one input of the overlay given here.
        custom?: string;
        baseImage?: string;
        settings?: Record<string, unknown>;
        features?: string[];
        // The frame the machine ends its flow with.
        ends?: DeviceFlowLine;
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
                baseImage: overrides.baseImage ?? "",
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
            client: () => ({
                runSandboxFlow: async (flow: DeviceSandboxFlow) => {
                    sent.push(flow);
                    return (async function* () {
                        yield { kind: "line", text: "working" } as const;
                        yield overrides.ends ?? ({ kind: "result", message: "done" } as const);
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
test.each([
    ["the name is one this sandbox already uses", { enrolled: [{ id: "rig", host: "omen" }] }, /already has a runner called "rig" \(on omen\)/],
    ["the sandbox has no public address for it to dial", { publicUrl: "" }, /public address/i],
])("a runner is refused before anything is minted or built when %s", async (_, setup, refusal) => {
    const { services, sent, minted } = runnerServices(setup);
    await expect(drain(manageDeviceSandbox(services, "rog", { op: "runner-up", slug: "rig" }))).rejects.toThrow(refusal);
    expect(minted).toEqual([]);
    expect(sent).toEqual([]);
});

// What an older agent would drop or carry out differently is refused here, before anything reaches the machine: one that
// predates `later` strips it and restarts the sandbox under everyone in it, and an ic that says `sandbox-move` alone
// speaks only ICMOVE1, which a current ic refuses (2026-12-01).
const SHAPE = { memoryGib: null, cpus: 4, privileged: true, gpu: false };
test.each<[DeviceSandboxFlow, string[], string[]]>([
    [{ op: "reshape", slug: "work", resources: { gpu: true }, later: true }, [], ["reshape-later"]],
    [{ op: "set-shape", slug: "work", shape: SHAPE, when: "now" }, ["reshape-later"], ["set-shape"]],
    [{ op: "forget-shape", slug: "work" }, ["reshape-later"], ["set-shape"]],
    [{ op: "prepare-background", slug: "work" }, ["set-shape"], ["background-prepare"]],
    [{ op: "move-in", slug: "work", move: { id: "0123456789abcdef", peer: "key" } }, ["sandbox-move"], ["sandbox-move", "sandbox-move-pq"]],
])("$op reaches only an agent that announces it, as it was asked", async (flow, before, now) => {
    const old = runnerServices({ features: before });
    await expect(drain(manageDeviceSandbox(old.services, "rog", flow))).rejects.toThrow(/too old.*Nothing was changed/);
    expect(old.sent).toEqual([]);
    const current = runnerServices({ features: now });
    await drain(manageDeviceSandbox(current.services, "rog", flow));
    expect(current.sent).toEqual([flow]);
    expect(current.minted).toEqual([]);
});

test("an immediate reshape needs no announcement, and a shape is refused unless it says when it takes effect", async () => {
    const { services, sent } = runnerServices({ features: ["set-shape"] });
    const reshape: DeviceSandboxFlow = { op: "reshape", slug: "work", resources: { gpu: true } };
    await drain(manageDeviceSandbox(services, "rog", reshape));
    await expect(drain(manageDeviceSandbox(services, "rog", { op: "set-shape", slug: "work", shape: SHAPE }))).rejects.toThrow(/`shape` and `when` are both required/);
    expect(sent).toEqual([reshape]);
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

// The image a checkout builds is a local tag of the computer that built it: a runner on any other could never start.
test("a sandbox built from a checkout ships its runner's overlay on the published image", async () => {
    const { services, sent } = runnerServices({ custom: "RUN true", baseImage: "intentic-sandbox:dev" });
    await drain(manageDeviceSandbox(services, "rog", { op: "runner-up", slug: "rig" }));
    const { overlay = "", overlayHash } = sent[0] ?? {};
    expect(overlay.match(/^FROM .*$/gmu)).toEqual(["FROM ghcr.io/intentic/sandbox:stable"]);
    expect(overlay).toContain("RUN true");
    expect(overlayHash).toBe(sha256Hex(overlay));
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
    const failed = runnerServices({ ends: { kind: "error", message: "docker would not remove it" } });
    await drain(manageDeviceSandbox(failed.services, "rog", { op: "runner-remove", slug: "rig" }));
    expect([failed.revoked, failed.disconnected]).toEqual([[], []]);
    const { services, revoked, disconnected } = runnerServices();
    await drain(manageDeviceSandbox(services, "rog", { op: "runner-remove", slug: "rig" }));
    expect([revoked, disconnected]).toEqual([["rig"], ["rig"]]);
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
