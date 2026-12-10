import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { listedDevice } from "../../../../testing/listedDevice";
import { machineRows } from "../deviceRows";
import {
    meterShares,
    moveBackTo,
    moveTargets,
    moveVerdict,
    type Placement,
    type PlacementColumn,
    nightHint,
    placementHint,
    placementOf,
    powerHabit,
    seatOf,
    takes,
} from "./devicePlacement";

// The placement board's rules, read without mounting it: which computers are columns, what each holds, and the one
// question every column answers while a card is dragged.

const NOW = 1_700_000_000_000;
const GIB = 1024 ** 3;
const MOVES = [`sandbox-move`, `sandbox-move-pq`, `sandbox-move-warm`];

const facts = (overrides: Partial<DeviceFacts> = {}): DeviceFacts => ({
    os: `Linux`,
    arch: `x64`,
    shell: `/bin/bash`,
    home: `/home/ada`,
    roots: [`/home/ada`],
    features: MOVES,
    engine: { memoryBytes: 32 * GIB, cpus: 8 },
    disk: { path: `/var/lib/docker`, freeBytes: 500 * GIB, totalBytes: 1000 * GIB },
    gpus: [],
    power: { at: NOW, utcOffsetMinutes: 0, findings: [] },
    ...overrides,
});

const box = (slug: string, overrides: Partial<DeviceSandbox> = {}): DeviceSandbox => ({
    slug,
    name: slug,
    container: `intentic-sandbox-${slug}`,
    running: true,
    image: `ghcr.io/intentic/sandbox:latest`,
    usage: { memoryBytes: 2 * GIB, diskBytes: 20 * GIB },
    ...overrides,
});

const computer = (key: string, overrides: Partial<Device> = {}): Device =>
    listedDevice({ key, label: key, hostId: key, online: true, manages: true, facts: facts(), sandboxes: [], ...overrides });

const board = (devices: readonly Device[], ownSlug?: string): Placement => placementOf(machineRows([...devices], undefined, NOW), ownSlug, NOW);

const column = (placement: Placement, key: string): PlacementColumn => {
    const found = placement.columns.find((entry) => entry.key === key);
    if (found === undefined) {
        throw new Error(`no column ${key}`);
    }
    return found;
};

const sleepy = { at: NOW, utcOffsetMinutes: 0, findings: [{ id: `sleep-idle`, power: `ac` as const, afterSeconds: 3600, fixable: true, text: `Sleeps after an hour.` }] };

// which computers are columns

test(`makes a column of every computer that lists, manages and moves sandboxes, and folds the rest with why`, () => {
    const placement = board([
        computer(`rog`),
        computer(`studio`, { manages: false }),
        computer(`air`, { online: false, lastSeen: NOW - 60_000 }),
        computer(`old`, { facts: facts({ features: [`sandbox-move`] }) }),
        computer(`quiet`, { sandboxes: undefined, sandboxesUnread: `ic is too old to list` }),
    ]);
    expect(placement.columns.map((entry) => entry.key)).toEqual([`rog`]);
    expect(Object.fromEntries(placement.folded.map((entry) => [entry.key, entry.blocker]))).toEqual({
        studio: { kind: `manage-off` },
        air: { kind: `offline`, lastSeen: NOW - 60_000 },
        old: { kind: `agent-old` },
        quiet: { kind: `unlisted`, reason: `ic is too old to list` },
    });
});

test(`puts the computer running this page first, and the sandbox serving it first in its column`, () => {
    const placement = board([computer(`a`, { sandboxes: [box(`zeta`)] }), computer(`b`, { sandboxes: [box(`alpha`), box(`mine`), box(`off`, { running: false })] })], `mine`);
    expect(placement.columns.map((entry) => entry.key)).toEqual([`b`, `a`]);
    expect(column(placement, `b`).sandboxes.map((entry) => entry.slug)).toEqual([`mine`, `alpha`, `off`]);
    expect(column(placement, `b`).sandboxes[0]?.self).toBe(true);
});

test(`keeps runners off the cards but counts their memory`, () => {
    const runner = box(`runner-b`, { runnerOf: { url: `https://x`, name: null }, usage: { memoryBytes: 4 * GIB } });
    const placement = board([computer(`b`, { sandboxes: [box(`app`), runner] })]);
    expect(column(placement, `b`).sandboxes.map((entry) => entry.slug)).toEqual([`app`]);
    expect(column(placement, `b`).runners).toBe(1);
    expect(column(placement, `b`).memory).toEqual({ totalBytes: 32 * GIB, usedBytes: 6 * GIB });
});

test(`counts a running sandbox by its reading, else its share, and a stopped one as nothing`, () => {
    const placement = board([
        computer(`b`, {
            sandboxes: [
                box(`read`),
                box(`shared`, { usage: undefined, resources: { memoryBytes: 8 * GIB, privileged: false, gpu: false, hostRuntime: [], overlayRuntime: [] } }),
                box(`stopped`, { running: false }),
            ],
        }),
    ]);
    const cards = column(placement, `b`).sandboxes;
    expect(cards.map((entry) => [entry.slug, entry.memoryBytes, entry.memoryMeasured])).toEqual([
        [`read`, 2 * GIB, true],
        [`shared`, 8 * GIB, false],
        [`stopped`, 0, false],
    ]);
    expect(column(placement, `b`).memory?.usedBytes).toBe(10 * GIB);
});

test(`says a fact the computer never gave as missing, never as zero`, () => {
    const placement = board([computer(`b`, { facts: facts({ engine: undefined, disk: undefined, gpus: undefined, power: undefined }) })]);
    const only = column(placement, `b`);
    expect([only.memory, only.disk, only.gpus, only.power]).toEqual([undefined, undefined, undefined, undefined]);
});

test(`reads a computer that sleeps on mains power as sleeping, and one that sleeps only on battery as always on`, () => {
    expect(powerHabit(sleepy)).toBe(`sleeps`);
    expect(powerHabit({ at: NOW, utcOffsetMinutes: 0, findings: [{ ...sleepy.findings[0]!, power: `dc` }] })).toBe(`always-on`);
    expect(powerHabit(undefined)).toBeUndefined();
});

test(`keeps only the copies a computer still holds`, () => {
    const placement = board([
        computer(`b`, {
            movedAway: [
                { slug: `kept`, movedAt: NOW - 1000, keepUntil: NOW + 1000 },
                { slug: `gone`, movedAt: NOW - 9000, keepUntil: NOW - 1 },
            ],
        }),
    ]);
    expect(column(placement, `b`).movedAway.map((copy) => copy.slug)).toEqual([`kept`]);
});

// whether it fits

const pair = (target: Partial<DeviceFacts>, sandbox: Partial<DeviceSandbox> = {}, targetDevice: Partial<Device> = {}) => {
    const placement = board([computer(`from`, { sandboxes: [box(`app`, sandbox)] }), computer(`to`, { facts: facts(target), ...targetDevice })]);
    const seat = seatOf(placement, `app`);
    if (seat === undefined) {
        throw new Error(`no seat`);
    }
    return { placement, ...seat, to: column(placement, `to`) };
};

test(`fits where there is room to spare`, () => {
    const { sandbox, column: from, to } = pair({});
    const verdict = moveVerdict(sandbox, from, to);
    expect(verdict.kind).toBe(`fits`);
    expect(verdict.tone).toBe(`success`);
    expect(verdict.words).toBe(`Fits`);
    expect(takes(verdict)).toBe(true);
});

test(`calls its own computer the same computer`, () => {
    const { sandbox, column: from } = pair({});
    expect(moveVerdict(sandbox, from, from).kind).toBe(`same`);
});

test(`refuses a sandbox asking for a GPU on a computer that looked and has none`, () => {
    const gpu = { resources: { privileged: false, gpu: true, hostRuntime: [], overlayRuntime: [] } };
    const { sandbox, column: from, to } = pair({ gpus: [] }, gpu);
    const verdict = moveVerdict(sandbox, from, to);
    expect(verdict.why).toEqual({ kind: `gpu` });
    expect(verdict.words).toBe(`Can't · needs a GPU`);
    expect(takes(verdict)).toBe(false);
    // One that never said whether it has a GPU is a maybe, not a no.
    const unsaid = pair({ gpus: undefined }, gpu);
    expect(moveVerdict(unsaid.sandbox, unsaid.column, unsaid.to).why).toEqual({ kind: `unreported`, what: [`gpu`] });
});

test(`says how much memory is short`, () => {
    const { sandbox, column: from, to } = pair({ engine: { memoryBytes: 4 * GIB, cpus: 2 } }, { usage: { memoryBytes: 6 * GIB, diskBytes: GIB } });
    const verdict = moveVerdict(sandbox, from, to);
    expect(verdict.why).toEqual({ kind: `memory-short`, bytes: 2 * GIB });
    expect(verdict.words).toBe(`Can't · 2.0 GiB of memory short`);
});

test(`refuses a copy bigger than the free disk`, () => {
    const { sandbox, column: from, to } = pair({ disk: { path: `/`, freeBytes: 10 * GIB, totalBytes: 100 * GIB } }, { usage: { memoryBytes: GIB, diskBytes: 15 * GIB } });
    expect(moveVerdict(sandbox, from, to).why).toEqual({ kind: `disk-short`, bytes: 5 * GIB });
});

test(`calls a fit tight when what is left falls under a tenth of the computer`, () => {
    const { sandbox, column: from, to } = pair({ engine: { memoryBytes: 32 * GIB, cpus: 8 } }, { usage: { memoryBytes: 30 * GIB, diskBytes: GIB } });
    const verdict = moveVerdict(sandbox, from, to);
    expect(verdict.kind).toBe(`tight`);
    expect(verdict.why).toEqual({ kind: `memory-left`, bytes: 2 * GIB });
    expect(verdict.words).toBe(`Fits, tight · 2.0 GiB memory left`);
    expect(takes(verdict)).toBe(true);
});

test(`asks nothing of memory for a stopped sandbox`, () => {
    const { sandbox, column: from, to } = pair({ engine: { memoryBytes: 2 * GIB, cpus: 1 } }, { running: false, usage: { memoryBytes: 30 * GIB, diskBytes: GIB } });
    expect(moveVerdict(sandbox, from, to).kind).toBe(`fits`);
});

test(`asks no disk of a computer that still keeps the sandbox's copy`, () => {
    const { sandbox, column: from, to } = pair(
        { disk: { path: `/`, freeBytes: GIB, totalBytes: 100 * GIB } },
        {},
        { movedAway: [{ slug: `app`, movedAt: NOW - 1000, keepUntil: NOW + 1000 }] },
    );
    const verdict = moveVerdict(sandbox, from, to);
    expect(verdict.kind).toBe(`fits`);
    expect(verdict.base).toBe(true);
});

test(`answers a folded computer with why it takes no sandbox`, () => {
    const placement = board([computer(`from`, { sandboxes: [box(`app`)] }), computer(`studio`, { manages: false })]);
    const seat = seatOf(placement, `app`)!;
    const targets = moveTargets(placement, seat.sandbox, seat.column);
    expect(targets.map((target) => [target.key, target.verdict.kind, target.verdict.words])).toEqual([
        [`studio`, `cannot`, `Can't · Manage sandboxes is off`],
    ]);
});

// the meters

test(`lays a move on a meter: what leaves the source, what arrives on the target`, () => {
    expect(meterShares({ totalBytes: 100, usedBytes: 40 }, { leaving: 10 })).toEqual({ kept: 0.3, leaving: 0.1, incoming: 0, over: false });
    expect(meterShares({ totalBytes: 100, usedBytes: 40 }, { incoming: 20 })).toEqual({ kept: 0.4, leaving: 0, incoming: 0.2, over: false });
    // What does not fit is cut at the edge and said as over.
    const over = meterShares({ totalBytes: 100, usedBytes: 90 }, { incoming: 20 });
    expect(over.incoming).toBeCloseTo(0.1);
    expect(over.over).toBe(true);
});

// hints and the way back

test(`hints at a computer that stays on at night for a running sandbox on one that sleeps`, () => {
    const placement = board([
        computer(`pc`, { facts: facts({ power: sleepy }), sandboxes: [box(`app`), box(`idle`, { running: false })] }),
        computer(`server`, { facts: facts({ power: { at: NOW, utcOffsetMinutes: 0, findings: [] } }) }),
    ]);
    const pc = column(placement, `pc`);
    const [app, idle] = pc.sandboxes;
    expect(placementHint(app!, pc, placement.columns)).toEqual({ kind: `night`, to: `server` });
    expect(placementHint(idle!, pc, placement.columns)).toBeUndefined();
    // Said once, on the column: and nowhere on a computer that stays on, or one with nothing running.
    expect(nightHint(pc, placement.columns)).toEqual({ kind: `night`, to: `server` });
    expect(nightHint(column(placement, `server`), placement.columns)).toBeUndefined();
    const quiet = board([
        computer(`pc`, { facts: facts({ power: sleepy }), sandboxes: [box(`idle`, { running: false })] }),
        computer(`server`, { facts: facts({ power: { at: NOW, utcOffsetMinutes: 0, findings: [] } }) }),
    ]);
    expect(nightHint(column(quiet, `pc`), quiet.columns)).toBeUndefined();
});

test(`hints at a computer with a GPU for a sandbox asking for one where there is none`, () => {
    const gpu = { privileged: false, gpu: true, hostRuntime: [], overlayRuntime: [] };
    const placement = board([
        computer(`server`, { sandboxes: [box(`ml`, { resources: gpu })] }),
        computer(`pc`, { facts: facts({ gpus: [{ name: `RTX 4080` }] }) }),
    ]);
    const server = column(placement, `server`);
    expect(placementHint(server.sandboxes[0]!, server, placement.columns)).toEqual({ kind: `gpu`, to: `pc` });
});

test(`offers to move a sandbox back to the computer still keeping its copy`, () => {
    const placement = board([
        computer(`pc`, { sandboxes: [box(`docs`)] }),
        computer(`server`, { movedAway: [{ slug: `docs`, movedAt: NOW - 1000, keepUntil: NOW + 1000 }] }),
    ]);
    const pc = column(placement, `pc`);
    expect(moveBackTo(pc.sandboxes[0]!, pc, placement.columns)?.key).toBe(`server`);
});
