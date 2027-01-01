import { listedDevice } from "../../../testing/listedDevice";
import { AGENT_STALL_AFTER_MS, type Device } from "@intentic/sandbox-contract/schemas/devices";
import { isIconName } from "@intentic/ui/icons";
import { agentBehind, agentChip, agentHalted, deviceQuiet, deviceReconnecting, machineWarnings, manageBlock, osMark } from "./deviceFacts";

// One instant for every judgement below, so a threshold is crossed on purpose. It stands for when the reading landed
// here (readAt), which every rule about age is measured against.
const NOW = 1_700_000_000_000;

// Covers the two arrival doors, including rows with no report at all (no sync agent installed, or asleep).
const device = (overrides: Partial<Device> = {}): Device =>
    listedDevice({
        key: `my-pc`,
        label: `my-pc`,
        ...overrides,
    });

test(`recognises Intentic OS from its release or its display name before falling back to Linux`, () => {
    const linux = { os: `Linux 6.12`, arch: `x64`, shell: `bash`, home: `/home/ada`, roots: [] };
    const intenticOs = { name: `intentic-os`, edition: `desktop`, version: `1.0.0`, channel: `stable` };
    const mark = (facts: NonNullable<Device[`facts`]>) => osMark(device({ platform: `linux`, facts }));
    const lotus = mark({ ...linux, intenticOs });
    expect(lotus.icon).toBe(`intentic-os`);
    expect(isIconName(lotus.icon)).toBe(true);
    expect(mark({ ...linux, os: `Intentic OS 1.0.0 (kernel 6.12)` })).toEqual(lotus);
    expect(mark(linux).icon).toBe(`linux`);
});

// One desktop-sync enrollment: which half the device holds, and when it last checked in.
const enrolled = (mode: `sync` | `mirror` = `sync`, seenAt?: number): Device[`sync`] => ({
    machine: `my-pc`,
    mode,
    ...(seenAt === undefined ? {} : { seenAt }),
});

const reportWith = (agent: NonNullable<Device[`report`]>[`agent`]): Device[`report`] => ({
    hostname: `MY-PC`,
    os: `linux`,
    pairings: [],
    ports: [],
    agent,
    capturedAt: NOW,
});

// Staleness is judged on the installed file, not the running loop: a device serving old code with a current
// file needs a restart, not a download.
test(`only a device whose installed build is behind is offered an update`, () => {
    const behindOnDisk = device({ report: reportWith({ running: true, build: `1.240.0`, installed: `1.240.0` }) });
    expect(agentChip(behindOnDisk, `1.243.0`)).toEqual({ version: `1.240.0`, available: `1.243.0` });
    expect(agentBehind(behindOnDisk, `1.243.0`)).toBe(true);

    const currentOnDisk = device({ report: reportWith({ running: true, build: `1.233.0`, installed: `1.243.0` }) });
    expect(agentChip(currentOnDisk, `1.243.0`)).toEqual({ version: `1.233.0`, installed: `1.243.0` });
    expect(agentBehind(currentOnDisk, `1.243.0`)).toBe(false);
});

test(`a working-tree agent is never called behind`, () => {
    const dev = device({ report: reportWith({ running: true, build: `0.0.0`, installed: `0.0.0` }) });
    expect(agentChip(dev, `1.243.0`)).toEqual({ version: `0.0.0` });
    expect(agentBehind(dev, `1.243.0`)).toBe(false);
});

// The window that keeps an agent restart from reading as a machine that went away. Everything it exempts is a
// machine with no socket right now; the two guards below are the cases that look alike and are not.
test(`reads a freshly dropped socket as reconnecting, and only that`, () => {
    const dropped = { hostId: `my-pc`, online: false, gap: `offline`, lastSeen: NOW - 3_000 } as const;
    expect(deviceReconnecting(device(dropped), NOW)).toBe(true);
    // Held long enough to be a machine that is away, not one mid-restart.
    expect(deviceReconnecting(device({ ...dropped, lastSeen: NOW - 60_000 }), NOW)).toBe(false);
    // A machine holding its socket while refusing to answer is unreachable in a way that waiting never fixes.
    expect(deviceReconnecting(device({ ...dropped, online: true }), NOW)).toBe(false);
    // Never connected: `lastSeen` is the stamp of a link this sandbox actually held, and there is none.
    expect(deviceReconnecting(device({ hostId: `my-pc`, online: false, gap: `offline` }), NOW)).toBe(false);
});

// "Run commands" alone is enough to read the container list, so a machine can list its sandboxes, describe nothing
// else, and still refuse every button — silence here was a row of buttons with nothing explaining them.
test(`still names the switch on a machine that listed containers without describing itself`, () => {
    const locked = device({
        hostId: `my-pc`,
        online: true,
        platform: `linux`,
        gap: `scope-off`,
        sandboxes: [{ slug: `work`, container: `intentic-sandbox-work`, running: true, image: `img:1` }],
    });
    expect(manageBlock(locked, { platform: `linux`, shell: `on`, sandboxes: `off` })).toEqual({
        kind: `sandboxes-off`,
        connection: `my-pc`,
        card: `linux`,
    });
    // The card setup writes for a new sandbox: management granted, so every button below it works.
    expect(manageBlock(locked, { platform: `linux`, shell: `off`, sandboxes: `on` })).toBeUndefined();
});

// What is wrong with the machine ITSELF: a board card states these under its sandbox lines, which carry
// their own.
const watching = (overrides: Partial<NonNullable<Device[`report`]>> = {}): NonNullable<Device[`report`]> => ({
    hostname: `my-pc`,
    os: `linux`,
    pairings: [],
    ports: [],
    agent: { running: true },
    capturedAt: NOW,
    ...overrides,
});

test(`warns about a machine whose agent has stopped`, () => {
    expect(machineWarnings(device({ sync: enrolled(`sync`, NOW), report: watching({ agent: { running: false } }) }), NOW)).toEqual([`agent stopped`]);
});

test(`warns about an enrollment that has gone quiet, in the same words it reads when live`, () => {
    expect(machineWarnings(device({ sync: enrolled(`sync`, NOW - 3 * 60 * 60_000), report: watching() }), NOW)).toEqual([
        `syncing files and ports: stopped`,
    ]);
});

test(`counts a machine unheard-from for a minute when the reading landed as quiet, and a fresh one as current`, () => {
    expect(deviceQuiet(device({ report: watching() }), NOW)).toBe(false);
    expect(deviceQuiet(device({ report: watching({ capturedAt: NOW - 61_000 }) }), NOW)).toBe(true);
    // No report is not a quiet machine: the row already says it has never described itself.
    expect(deviceQuiet(device(), NOW)).toBe(false);
});

// The clock is the reading's arrival, so holding a list (a tab left open, a cache restored on load) can never turn a
// machine that was answering into one that has gone quiet.
test(`ages a reading by when it landed, not by how long it has been held`, () => {
    const held = device({ report: watching({ capturedAt: NOW }) });
    expect(deviceQuiet(held, NOW)).toBe(false);
    expect(deviceQuiet(held, NOW + 60 * 60_000)).toBe(true);
});

// Where the daemon measured how long the machine left its asks unanswered, that decides, not the report's age: a held
// copy renewed only when someone asks, on a machine slower than the cache, reached a minute every other poll and put
// "gone quiet" on a machine answering every ask (2026-12-16). A clock out by minutes against ours says nothing either.
test(`calls a machine quiet on the silence the daemon measured, not on how old its report is`, () => {
    const old = watching({ capturedAt: NOW - 3 * 60_000 });
    expect(deviceQuiet(device({ report: old, silentFor: 0 }), NOW)).toBe(false);
    expect(deviceQuiet(device({ report: old, silentFor: 8_000 }), NOW)).toBe(false);
    expect(deviceQuiet(device({ report: watching(), silentFor: 61_000 }), NOW)).toBe(true);
    // A silence on a machine that never described itself is its gap's to say, as it always was.
    expect(deviceQuiet(device({ silentFor: 61_000 }), NOW)).toBe(false);
});

// Both stamps come off the machine's own clock; comparing the tick against ours made every old reading, and every
// device whose clock is off, read as a dead loop.
test(`judges the agent's rounds on the machine's own clock`, () => {
    const ticking = watching({ capturedAt: NOW - 19 * 60_000, agent: { running: true, lastTickAt: NOW - 19 * 60_000 - 3_000 } });
    expect(agentHalted(device({ report: ticking }))).toBe(false);
    const halted = watching({ agent: { running: true, lastTickAt: NOW - AGENT_STALL_AFTER_MS - 1_000 } });
    expect(agentHalted(device({ report: halted }))).toBe(true);
    // A stopped loop is a different sentence (`agent stopped`), decided on `running`, not on the tick.
    expect(agentHalted(device({ report: watching({ agent: { running: false, lastTickAt: NOW - AGENT_STALL_AFTER_MS - 1_000 } }) }))).toBe(false);
});
