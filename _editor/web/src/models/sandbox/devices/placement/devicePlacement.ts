import type { Device, DeviceSandbox, MovedAway } from "@intentic/sandbox-contract/schemas/devices";
import { type HostPower, POWER_FINDING } from "@intentic/sandbox-contract/schemas/host-power";
import {
    DEVICE_FEATURE_SANDBOX_MOVE,
    DEVICE_FEATURE_SANDBOX_MOVE_PQ,
    DEVICE_FEATURE_SANDBOX_MOVE_WARM,
    type DeviceFacts,
    deviceSupports,
} from "@intentic/sandbox-contract/schemas/hosts";
import type { Tone } from "@intentic/ui";
import { formatBinaryBytes } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { type MachineRow, ownMachineFirst } from "../deviceRows";

// WHICH COMPUTER RUNS WHICH SANDBOX, AND WHERE ONE WOULD FIT (2026-12-09). The Devices view's Placement board reads the
// same machines the Computers board does (deviceRows.ts), as columns: each computer that can take a sandbox, its room
// (memory against its engine, disk against the engine's data root), and the sandboxes on it. Dragging one asks every
// column the same question, `moveVerdict`, and the answer is said at the column's top and drawn in its meters before
// anything is dropped. The board, a sandbox's "Move to…" and its Overview all ask here, so they cannot disagree about
// whether a move fits. Pure throughout (devicePlacement.test.ts); the words are built when read, so they follow the language.
//
// What the board foresees is only what the readings say. The daemon's gate (`sandboxMoves.plan`) has the last word, and a
// refusal it gives is shown in its own words: a fact missing here is "not reported", never a zero that would pass.

const GIB = 1024 ** 3;

// Room below which a fit is tight: a tenth of the computer, with a floor, since 10% of an 8 GB box is no headroom at all.
// Disk keeps more, as Docker's own layers and logs grow into it after the copy lands.
const TIGHT = { memoryShare: 0.1, memoryFloor: 1 * GIB, diskShare: 0.1, diskFloor: 10 * GIB } as const;

/** Why a computer takes no sandbox from this board, each with its own fix on its page. */
export type PlacementBlocker =
    | { readonly kind: `offline`; readonly lastSeen: number | undefined }
    | { readonly kind: `not-connected` }
    | { readonly kind: `manage-off` }
    | { readonly kind: `unlisted`; readonly reason: string | undefined }
    | { readonly kind: `agent-old` };

/** One sandbox as a card: what it is, and what it takes of a computer. */
export interface PlacedSandbox {
    readonly slug: string;
    readonly name: string;
    readonly running: boolean;
    /** It asks for a GPU (its shape's `gpu`). */
    readonly gpu: boolean;
    /** Memory it takes now: its own reading while it runs, else the share it may use; 0 stopped; undefined when neither is known. */
    readonly memoryBytes: number | undefined;
    /** Whether `memoryBytes` is a reading rather than the share. */
    readonly memoryMeasured: boolean;
    /** What its volumes hold: what a move copies. */
    readonly diskBytes: number | undefined;
    /** The sandbox serving this page. */
    readonly self: boolean;
}

export interface Capacity {
    readonly totalBytes: number;
    readonly usedBytes: number;
}

/** What the computer's own power settings do to work left on it overnight; absent when it did not say. */
export type PowerHabit = `always-on` | `sleeps`;

/** A computer that can take a sandbox, as a column. */
export interface PlacementColumn {
    readonly key: string;
    readonly label: string;
    readonly machine: MachineRow;
    /** The connection a move to it names (`SandboxMoveAsk.to`): the environment that lists, manages and moves. */
    readonly hostId: string;
    /** People's sandboxes, the one serving this page first, then the running ones, then by name. */
    readonly sandboxes: readonly PlacedSandbox[];
    /** Runners on it: they take room, and are not moved from here. */
    readonly runners: number;
    readonly memory: Capacity | undefined;
    readonly disk: Capacity | undefined;
    /** The GPUs its engine can hand a container; empty is "looked, none", undefined "did not say". */
    readonly gpus: readonly string[] | undefined;
    readonly power: PowerHabit | undefined;
    /** Stopped copies it still keeps of sandboxes that moved away: what makes moving one back fast. */
    readonly movedAway: readonly MovedAway[];
    /** It moves warm: copies while the sandbox runs. */
    readonly warm: boolean;
}

/** A computer that takes no sandbox, folded under the columns with the reason. */
export interface FoldedComputer {
    readonly key: string;
    readonly label: string;
    readonly machine: MachineRow;
    readonly blocker: PlacementBlocker;
}

export interface Placement {
    readonly columns: readonly PlacementColumn[];
    readonly folded: readonly FoldedComputer[];
}

// One fact about the machine from whichever side says it: every side of a PC reads the same engine and disks.
const factOf = <K extends keyof DeviceFacts>(machine: MachineRow, key: K): DeviceFacts[K] | undefined =>
    machine.environments.map((side) => side.device.facts?.[key]).find((value) => value !== undefined);

const movesHere = (device: Device): boolean =>
    deviceSupports(device.facts, DEVICE_FEATURE_SANDBOX_MOVE) && deviceSupports(device.facts, DEVICE_FEATURE_SANDBOX_MOVE_PQ);

// The door a move goes through, or why there is none. In the order a reader fixes them: a computer has to be connected
// and on before its switch matters, and its switch before its agent's age.
const doorOf = (machine: MachineRow): { readonly door: Device } | { readonly blocker: PlacementBlocker } => {
    const connected = machine.environments.map((side) => side.device).filter((device) => device.hostId !== undefined);
    if (connected.length === 0) {
        return { blocker: { kind: `not-connected` } };
    }
    const online = connected.filter((device) => device.online === true);
    if (online.length === 0) {
        const seen = connected.map((device) => device.lastSeen).filter((at): at is number => at !== undefined);
        return { blocker: { kind: `offline`, lastSeen: seen.length === 0 ? undefined : Math.max(...seen) } };
    }
    const managing = online.filter((device) => device.manages !== false);
    if (managing.length === 0) {
        return { blocker: { kind: `manage-off` } };
    }
    const listing = managing.filter((device) => device.sandboxes !== undefined);
    if (listing.length === 0) {
        return { blocker: { kind: `unlisted`, reason: managing.find((device) => device.sandboxesUnread !== undefined)?.sandboxesUnread } };
    }
    const door = listing.find(movesHere);
    return door === undefined ? { blocker: { kind: `agent-old` } } : { door };
};

// Settings that put the computer to sleep with work on it, on mains power: a laptop on battery is expected to sleep.
const SLEEPS: ReadonlySet<string> = new Set([POWER_FINDING.sleepIdle, POWER_FINDING.hibernateIdle, POWER_FINDING.osSleep]);
export const powerHabit = (power: HostPower | undefined): PowerHabit | undefined =>
    power === undefined ? undefined : power.findings.some((finding) => SLEEPS.has(finding.id) && finding.power !== `dc`) ? `sleeps` : `always-on`;

const memoryOf = (sandbox: DeviceSandbox): number | undefined =>
    sandbox.running ? (sandbox.usage?.memoryBytes ?? sandbox.resources?.memoryBytes) : 0;

const placed = (sandbox: DeviceSandbox, ownSlug: string | undefined): PlacedSandbox => ({
    slug: sandbox.slug,
    name: sandbox.name ?? sandbox.slug,
    running: sandbox.running,
    gpu: sandbox.resources?.gpu === true,
    memoryBytes: memoryOf(sandbox),
    memoryMeasured: sandbox.running && sandbox.usage?.memoryBytes !== undefined,
    diskBytes: sandbox.usage?.diskBytes,
    self: ownSlug !== undefined && sandbox.slug === ownSlug,
});

const bySeat = (a: PlacedSandbox, b: PlacedSandbox): number =>
    Number(b.self) - Number(a.self) || Number(b.running) - Number(a.running) || a.name.localeCompare(b.name);

// Every side of a PC lists the same engine's containers; each is kept once.
const containersOf = (machine: MachineRow): DeviceSandbox[] => {
    const seen = new Map<string, DeviceSandbox>();
    for (const sandbox of machine.environments.flatMap((side) => side.device.sandboxes ?? [])) {
        if (!seen.has(sandbox.slug)) {
            seen.set(sandbox.slug, sandbox);
        }
    }
    return [...seen.values()];
};

const keptCopies = (machine: MachineRow, now: number): MovedAway[] => {
    const seen = new Map<string, MovedAway>();
    for (const copy of machine.environments.flatMap((side) => side.device.movedAway ?? [])) {
        if (copy.keepUntil > now && !seen.has(copy.slug)) {
            seen.set(copy.slug, copy);
        }
    }
    return [...seen.values()];
};

/** A computer's room, as this board measures it: memory against its engine, disk against the engine's data root. */
export interface Room {
    readonly memory: Capacity | undefined;
    readonly disk: Capacity | undefined;
    /** The GPUs its engine can hand a container; empty is "looked, none", undefined "did not say". */
    readonly gpus: readonly string[] | undefined;
}

/** The room a computer has, whether or not it can take a sandbox from this board: what its own page draws at its foot. */
export const machineRoom = (machine: MachineRow): Room => {
    const engine = factOf(machine, `engine`);
    const disk = factOf(machine, `disk`);
    return {
        memory:
            engine === undefined ? undefined : { totalBytes: engine.memoryBytes, usedBytes: containersOf(machine).reduce((sum, sandbox) => sum + (memoryOf(sandbox) ?? 0), 0) },
        disk: disk === undefined ? undefined : { totalBytes: disk.totalBytes, usedBytes: Math.max(0, disk.totalBytes - disk.freeBytes) },
        gpus: factOf(machine, `gpus`)?.map((gpu) => gpu.name),
    };
};

const columnOf = (machine: MachineRow, door: Device, ownSlug: string | undefined, now: number): PlacementColumn => {
    const containers = containersOf(machine);
    const people = containers.filter((sandbox) => sandbox.runnerOf === undefined || sandbox.runnerOf === null);
    const room = machineRoom(machine);
    return {
        key: machine.key,
        label: machine.label,
        machine,
        hostId: door.hostId ?? machine.key,
        sandboxes: people.map((sandbox) => placed(sandbox, ownSlug)).toSorted(bySeat),
        runners: containers.length - people.length,
        memory: room.memory,
        disk: room.disk,
        gpus: room.gpus,
        power: powerHabit(factOf(machine, `power`)),
        movedAway: keptCopies(machine, now),
        warm: deviceSupports(door.facts, DEVICE_FEATURE_SANDBOX_MOVE_WARM),
    };
};

/** The board: a column per computer that can take a sandbox, the one running this page first, and the rest folded. */
export const placementOf = (rows: readonly MachineRow[], ownSlug: string | undefined, now: number): Placement => {
    const columns: PlacementColumn[] = [];
    const folded: FoldedComputer[] = [];
    for (const machine of ownMachineFirst(rows, ownSlug)) {
        const found = doorOf(machine);
        if (`door` in found) {
            columns.push(columnOf(machine, found.door, ownSlug, now));
        } else {
            folded.push({ key: machine.key, label: machine.label, machine, blocker: found.blocker });
        }
    }
    return { columns, folded };
};

/** The column a sandbox stands in, and its card there. */
export const seatOf = (placement: Placement, slug: string): { readonly column: PlacementColumn; readonly sandbox: PlacedSandbox } | undefined => {
    for (const column of placement.columns) {
        const sandbox = column.sandboxes.find((held) => held.slug === slug);
        if (sandbox !== undefined) {
            return { column, sandbox };
        }
    }
    return undefined;
};

// ---- Whether it fits ----

export type VerdictKind = `fits` | `tight` | `cannot` | `same`;

export type VerdictWhy =
    | { readonly kind: `same` }
    | { readonly kind: `blocked`; readonly blocker: PlacementBlocker }
    | { readonly kind: `gpu` }
    | { readonly kind: `memory-short`; readonly bytes: number }
    | { readonly kind: `disk-short`; readonly bytes: number }
    | { readonly kind: `memory-left`; readonly bytes: number }
    | { readonly kind: `disk-left`; readonly bytes: number }
    | { readonly kind: `unreported`; readonly what: readonly (`memory` | `disk` | `gpu`)[] };

export interface MoveVerdict {
    readonly kind: VerdictKind;
    readonly tone: Tone;
    readonly why: VerdictWhy | undefined;
    /** One line, for the column's top and the picker's row: "Fits", "Fits, tight · 2 GiB memory left", "Can't · needs a GPU". */
    readonly words: string;
    /** The target still keeps this sandbox's copy from an earlier move, so only what changed since crosses. */
    readonly base: boolean;
    /** Taking it moves from a computer that sleeps to one always on, or gives it the GPU it asks for. */
    readonly movable: boolean;
}

const TONE = { fits: `success`, tight: `warning`, cannot: `danger`, same: `neutral` } as const satisfies Record<VerdictKind, Tone>;

/** The blocker as the line under the columns and the picker say it. */
export const blockerWords = (blocker: PlacementBlocker): string =>
    ({
        offline: () => t(`sandbox.placement.blocked.offline`),
        "not-connected": () => t(`sandbox.placement.blocked.notConnected`),
        "manage-off": () => t(`sandbox.placement.blocked.manageOff`),
        unlisted: () => (blocker.kind === `unlisted` && blocker.reason !== undefined ? blocker.reason : t(`sandbox.placement.blocked.unlisted`)),
        "agent-old": () => t(`sandbox.placement.blocked.agentOld`),
    })[blocker.kind]();

const UNREPORTED_WORDS = { memory: () => t(`sandbox.placement.fact.memory`), disk: () => t(`sandbox.placement.fact.disk`), gpu: () => t(`sandbox.placement.fact.gpu`) } as const;

const verdictWords = (kind: VerdictKind, why: VerdictWhy | undefined): string => {
    if (why === undefined) {
        return t(`sandbox.placement.verdict.fits`);
    }
    switch (why.kind) {
        case `same`:
            return t(`sandbox.placement.verdict.same`);
        case `blocked`:
            return t(`sandbox.placement.verdict.cannot`, { why: blockerWords(why.blocker) });
        case `gpu`:
            return t(`sandbox.placement.verdict.cannot`, { why: t(`sandbox.placement.verdict.needsGpu`) });
        case `memory-short`:
            return t(`sandbox.placement.verdict.cannot`, { why: t(`sandbox.placement.verdict.memoryShort`, { size: formatBinaryBytes(why.bytes) }) });
        case `disk-short`:
            return t(`sandbox.placement.verdict.cannot`, { why: t(`sandbox.placement.verdict.diskShort`, { size: formatBinaryBytes(why.bytes) }) });
        case `memory-left`:
            return t(`sandbox.placement.verdict.tight`, { left: t(`sandbox.placement.verdict.memoryLeft`, { size: formatBinaryBytes(why.bytes) }) });
        case `disk-left`:
            return t(`sandbox.placement.verdict.tight`, { left: t(`sandbox.placement.verdict.diskLeft`, { size: formatBinaryBytes(why.bytes) }) });
        case `unreported`:
            return kind === `fits`
                ? t(`sandbox.placement.verdict.fits`)
                : t(`sandbox.placement.verdict.unreported`, { what: why.what.map((fact) => UNREPORTED_WORDS[fact]()).join(`, `) });
    }
};

const verdictOf = (kind: VerdictKind, why: VerdictWhy | undefined, base = false, movable = false): MoveVerdict => ({
    kind,
    tone: TONE[kind],
    why,
    words: verdictWords(kind, why),
    base,
    movable,
});

/** What a move asks of the target: memory while it runs, and the copy's bytes unless the target already keeps it. */
export interface MoveNeed {
    readonly memoryBytes: number;
    /** Undefined when the sandbox never said what its volumes hold. */
    readonly diskBytes: number | undefined;
}

export const moveNeed = (sandbox: PlacedSandbox, to: PlacementColumn): MoveNeed => {
    const base = to.movedAway.some((copy) => copy.slug === sandbox.slug);
    return { memoryBytes: sandbox.running ? (sandbox.memoryBytes ?? 0) : 0, diskBytes: base ? 0 : sandbox.diskBytes };
};

const isColumn = (to: PlacementColumn | FoldedComputer): to is PlacementColumn => !(`blocker` in to);

// What the target would have left once it holds the sandbox; undefined where it did not report the room.
interface RoomAfter {
    readonly memoryLeft: number | undefined;
    readonly diskLeft: number | undefined;
}

const roomAfter = (need: MoveNeed, to: PlacementColumn): RoomAfter => ({
    memoryLeft: to.memory === undefined ? undefined : to.memory.totalBytes - to.memory.usedBytes - need.memoryBytes,
    diskLeft: to.disk === undefined || need.diskBytes === undefined ? undefined : to.disk.totalBytes - to.disk.usedBytes - need.diskBytes,
});

const shortOf = (need: MoveNeed, room: RoomAfter): VerdictWhy | undefined => {
    if (need.memoryBytes > 0 && room.memoryLeft !== undefined && room.memoryLeft < 0) {
        return { kind: `memory-short`, bytes: -room.memoryLeft };
    }
    return room.diskLeft !== undefined && room.diskLeft < 0 ? { kind: `disk-short`, bytes: -room.diskLeft } : undefined;
};

const tightOf = (need: MoveNeed, room: RoomAfter, to: PlacementColumn): VerdictWhy | undefined => {
    const memoryEdge = to.memory === undefined ? 0 : Math.max(TIGHT.memoryFloor, TIGHT.memoryShare * to.memory.totalBytes);
    if (need.memoryBytes > 0 && room.memoryLeft !== undefined && room.memoryLeft < memoryEdge) {
        return { kind: `memory-left`, bytes: room.memoryLeft };
    }
    const diskEdge = to.disk === undefined ? 0 : Math.max(TIGHT.diskFloor, TIGHT.diskShare * to.disk.totalBytes);
    return need.diskBytes !== 0 && room.diskLeft !== undefined && room.diskLeft < diskEdge ? { kind: `disk-left`, bytes: room.diskLeft } : undefined;
};

const unreportedOf = (sandbox: PlacedSandbox, need: MoveNeed, room: RoomAfter, to: PlacementColumn): VerdictWhy | undefined => {
    const what = [
        ...(need.memoryBytes > 0 && to.memory === undefined ? [`memory` as const] : []),
        ...(need.diskBytes !== 0 && room.diskLeft === undefined ? [`disk` as const] : []),
        ...(sandbox.gpu && to.gpus === undefined ? [`gpu` as const] : []),
    ];
    return what.length === 0 ? undefined : { kind: `unreported`, what };
};

// Taking it would answer one of the board's hints: the GPU it asks for, or a computer that stays on at night.
const answersHint = (sandbox: PlacedSandbox, from: PlacementColumn | undefined, to: PlacementColumn): boolean =>
    (sandbox.gpu && from?.gpus?.length === 0 && (to.gpus?.length ?? 0) > 0) || (sandbox.running && from?.power === `sleeps` && to.power === `always-on`);

/**
 * Whether `sandbox`, standing on `from`, fits on `to`. Can't before tight before fits; the first reason found speaks.
 * A fact either side did not report makes it tight ("probably fits"), never a pass that a zero would give.
 */
export const moveVerdict = (sandbox: PlacedSandbox, from: PlacementColumn | undefined, to: PlacementColumn | FoldedComputer): MoveVerdict => {
    if (!isColumn(to)) {
        return verdictOf(`cannot`, { kind: `blocked`, blocker: to.blocker });
    }
    if (from?.key === to.key) {
        return verdictOf(`same`, { kind: `same` });
    }
    const base = to.movedAway.some((copy) => copy.slug === sandbox.slug);
    if (sandbox.gpu && to.gpus?.length === 0) {
        return verdictOf(`cannot`, { kind: `gpu` }, base);
    }
    const need = moveNeed(sandbox, to);
    const room = roomAfter(need, to);
    const short = shortOf(need, room);
    if (short !== undefined) {
        return verdictOf(`cannot`, short, base);
    }
    const tight = tightOf(need, room, to) ?? unreportedOf(sandbox, need, room, to);
    return verdictOf(tight === undefined ? `fits` : `tight`, tight, base, answersHint(sandbox, from, to));
};

/** A verdict that lets the drop stage a move. */
export const takes = (answer: MoveVerdict): boolean => answer.kind === `fits` || answer.kind === `tight`;

// ---- The meters ----

/** A meter's three parts as shares of the whole, 0 to 1: what stays, what leaves (hatched), what arrives (lit). */
export interface MeterShares {
    readonly kept: number;
    readonly leaving: number;
    readonly incoming: number;
    /** What arrives does not fit in what is left. */
    readonly over: boolean;
}

const share = (part: number, whole: number): number => (whole <= 0 ? 0 : Math.min(1, Math.max(0, part / whole)));

/** A move laid on one meter: bytes arriving on the target, or leaving the source. */
export interface MeterChange {
    readonly incoming?: number;
    readonly leaving?: number;
}

/** A capacity with a move's change laid on it: `leaving` on the source, `incoming` on the target. */
export const meterShares = (capacity: Capacity, change: MeterChange = {}): MeterShares => {
    const leaving = Math.min(change.leaving ?? 0, capacity.usedBytes);
    const kept = capacity.usedBytes - leaving;
    const incoming = change.incoming ?? 0;
    const keptShare = share(kept, capacity.totalBytes);
    return {
        kept: keptShare,
        leaving: Math.min(share(leaving, capacity.totalBytes), 1 - keptShare),
        incoming: Math.min(share(incoming, capacity.totalBytes), 1 - keptShare),
        over: kept + incoming > capacity.totalBytes,
    };
};

// ---- What the board suggests, and what it offers back ----

export type PlacementHint = { readonly kind: `gpu`; readonly to: string } | { readonly kind: `night`; readonly to: string };

const roomOf = (column: PlacementColumn): number => (column.memory === undefined ? 0 : column.memory.totalBytes - column.memory.usedBytes);

// The best of the computers that take it: a plain fit before a tight one, then the roomiest.
const bestOf = (sandbox: PlacedSandbox, from: PlacementColumn, candidates: readonly PlacementColumn[]): PlacementColumn | undefined =>
    candidates
        .map((column) => ({ column, verdict: moveVerdict(sandbox, from, column) }))
        .filter((entry) => takes(entry.verdict))
        .toSorted((a, b) => Number(a.verdict.kind === `tight`) - Number(b.verdict.kind === `tight`) || roomOf(b.column) - roomOf(a.column))[0]?.column;

/**
 * A quiet line on a card, only where the readings support it: it asks for a GPU this computer lacks and another that
 * takes it has one, or it runs on a computer that sleeps at night and another that takes it is always on.
 */
export const placementHint = (sandbox: PlacedSandbox, from: PlacementColumn, columns: readonly PlacementColumn[]): PlacementHint | undefined => {
    const others = columns.filter((column) => column.key !== from.key);
    if (sandbox.gpu && from.gpus?.length === 0) {
        const to = bestOf(
            sandbox,
            from,
            others.filter((column) => (column.gpus?.length ?? 0) > 0),
        );
        if (to !== undefined) {
            return { kind: `gpu`, to: to.label };
        }
    }
    if (sandbox.running && from.power === `sleeps`) {
        const to = bestOf(
            sandbox,
            from,
            others.filter((column) => column.power === `always-on`),
        );
        if (to !== undefined) {
            return { kind: `night`, to: to.label };
        }
    }
    return undefined;
};

/**
 * A computer that sleeps at night, said once on its column rather than on every card: the always-on computer that takes
 * the most of its running sandboxes, the roomiest on a tie. Nothing where none runs, or none of the others stays on.
 */
export const nightHint = (column: PlacementColumn, columns: readonly PlacementColumn[]): PlacementHint | undefined => {
    const running = column.sandboxes.filter((sandbox) => sandbox.running);
    if (column.power !== `sleeps` || running.length === 0) {
        return undefined;
    }
    const to = columns
        .filter((other) => other.key !== column.key && other.power === `always-on`)
        .map((other) => ({ other, taken: running.filter((sandbox) => takes(moveVerdict(sandbox, column, other))).length }))
        .filter((entry) => entry.taken > 0)
        .toSorted((a, b) => b.taken - a.taken || roomOf(b.other) - roomOf(a.other))[0]?.other;
    return to === undefined ? undefined : { kind: `night`, to: to.label };
};

/** The column's own line for `nightHint`. */
export const nightWords = (hint: PlacementHint): string => t(`sandbox.placement.hint.nightColumn`, { to: hint.to });

export const hintWords = (hint: PlacementHint): string =>
    hint.kind === `gpu` ? t(`sandbox.placement.hint.gpu`, { to: hint.to }) : t(`sandbox.placement.hint.night`, { to: hint.to });

/** The computer that still keeps this sandbox's stopped copy from an earlier move, which "Move back" offers. */
export const moveBackTo = (sandbox: PlacedSandbox, from: PlacementColumn, columns: readonly PlacementColumn[]): PlacementColumn | undefined =>
    columns.find((column) => column.key !== from.key && column.movedAway.some((copy) => copy.slug === sandbox.slug));

/** One computer in a sandbox's "Move to…", with its verdict. */
export interface MoveTarget {
    readonly key: string;
    readonly label: string;
    readonly machine: MachineRow;
    /** Absent on a computer that takes no sandbox. */
    readonly column: PlacementColumn | undefined;
    readonly verdict: MoveVerdict;
}

/** Every other computer, the ones that take a sandbox in the board's order, then the folded ones with why not. */
export const moveTargets = (placement: Placement, sandbox: PlacedSandbox, from: PlacementColumn): MoveTarget[] => [
    ...placement.columns
        .filter((column) => column.key !== from.key)
        .map((column) => ({ key: column.key, label: column.label, machine: column.machine, column, verdict: moveVerdict(sandbox, from, column) })),
    ...placement.folded.map((computer) => ({
        key: computer.key,
        label: computer.label,
        machine: computer.machine,
        column: undefined,
        verdict: moveVerdict(sandbox, from, computer),
    })),
];
