import type { DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { type DeviceSandboxGroup, groupNeedsAttention, groupStatus, idleHere, isRunnerRow } from "@intentic/ui";
import type { InjectionKey } from "vue";
import type { LocationQueryValue } from "vue-router";
import type { DeviceConcern } from "../../../../models/sandbox/devices/deviceAttention";
import { selectedKey } from "../../../../models/sandbox/devices/deviceLinks";
import type { DeviceRow } from "../../../../models/sandbox/devices/deviceRows";
import { REACH_SECTION } from "../../../../models/sandbox/devices/hostReach";

// ONE COMPUTER AS A PICTURE OF ITSELF (2026-12-15). The device page used to be nine sections stacked down three and a
// half screens: the sides, remote access, its readiness, sound, cameras, sandboxes, backups and runners, each a list,
// the sandboxes only on the third screen. It is now the computer drawn once (its sides, the engine holding its sandboxes
// sized by what they take, its senses on its edge, its room at its foot) beside one inspector that opens whichever part
// of it is pressed. This module is that picture's arithmetic, pure: which part is open, how big each tile is, and what
// wants the reader first. The part is in the URL (`?part=`), so a part is a link.

/** How a concern's "Review" reaches a section the inspector holds: the page opens its part and brings it into view. */
export const MAP_JUMP: InjectionKey<(id: string) => boolean> = Symbol(`mapJump`);

/** What the inspector beside the picture is open on. */
export type MapPart =
    | { readonly kind: `sandbox`; readonly id: string }
    | { readonly kind: `side`; readonly key: string }
    // `about` is a phone's alone: what the picture shows of the computer itself, on a screen of its own (mobile/).
    | { readonly kind: `remote` | `sound` | `camera` | `backups` | `runners` | `about` };

const WHOLES = [`remote`, `sound`, `camera`, `backups`, `runners`, `about`] as const;

/** The part a `?part=` names, or undefined where it names none this build knows. */
export const partOf = (asked: LocationQueryValue | LocationQueryValue[] | undefined): MapPart | undefined => {
    const value = selectedKey(asked);
    if (value === undefined) {
        return undefined;
    }
    const whole = WHOLES.find((kind) => kind === value);
    if (whole !== undefined) {
        return { kind: whole };
    }
    const colon = value.indexOf(`:`);
    const kind = value.slice(0, colon);
    const rest = value.slice(colon + 1);
    if (colon <= 0 || rest === ``) {
        return undefined;
    }
    return kind === `sandbox` ? { kind, id: rest } : kind === `side` ? { kind, key: rest } : undefined;
};

/** A part as the URL writes it. */
export const partValue = (part: MapPart): string =>
    part.kind === `sandbox` ? `sandbox:${part.id}` : part.kind === `side` ? `side:${part.key}` : part.kind;

export const samePart = (a: MapPart | undefined, b: MapPart | undefined): boolean =>
    a !== undefined && b !== undefined && partValue(a) === partValue(b);

const GIB = 1024 ** 3;

/** One container on the computer as its plate in the engine. */
export interface MapTile {
    readonly group: DeviceSandboxGroup;
    /** Another sandbox's execution container: drawn smaller, in a row of its own. */
    readonly runner: boolean;
    readonly running: boolean;
    /** Memory it takes now, while it runs. */
    readonly usedBytes: number | undefined;
    /** The memory ceiling it was given; undefined when it may take all the engine has. */
    readonly capBytes: number | undefined;
    /** How much room its plate takes beside the others: what it may take, else what it takes, never under a GiB. */
    readonly weight: number;
    readonly self: boolean;
    readonly attention: boolean;
}

/** The engine's plates, and what the computer keeps for sandboxes that run elsewhere. */
export interface MapLayout {
    /** People's sandboxes, the one serving this page first, then the running ones, then by name. */
    readonly here: readonly MapTile[];
    readonly runners: readonly MapTile[];
    /** Files or ports this computer keeps for a sandbox that runs somewhere else. */
    readonly elsewhere: readonly DeviceSandboxGroup[];
    /** Of those, the ones that do nothing here any more (their sync stopped, nothing mirrored): counted, not drawn. */
    readonly idle: readonly DeviceSandboxGroup[];
}

// The square root, so a 16 GiB sandbox is twice as wide as a 4 GiB one rather than four times: every plate keeps room
// for its name, and the order of sizes still reads.
const weightOf = (capBytes: number | undefined, usedBytes: number | undefined): number =>
    Math.sqrt(Math.max(capBytes ?? usedBytes ?? 2 * GIB, GIB) / GIB);

const bySeat = (a: MapTile, b: MapTile): number =>
    Number(b.self) - Number(a.self) || Number(b.running) - Number(a.running) || a.group.title.localeCompare(b.group.title);

export const mapLayout = (groups: readonly DeviceSandboxGroup[], containers: readonly DeviceSandbox[], leading: readonly string[]): MapLayout => {
    const usage = new Map(containers.map((container) => [container.slug, container]));
    const tiles = groups.flatMap((group): MapTile[] => {
        const sandbox = group.sandbox;
        if (sandbox === undefined) {
            return [];
        }
        const usedBytes = sandbox.running ? (usage.get(sandbox.slug)?.usage?.memoryBytes ?? undefined) : undefined;
        const capBytes = sandbox.resources?.memoryBytes;
        return [
            {
                group,
                runner: isRunnerRow(sandbox),
                running: sandbox.running,
                usedBytes,
                capBytes,
                weight: weightOf(capBytes, usedBytes),
                self: leading.includes(group.sandboxId),
                attention: groupNeedsAttention(group),
            },
        ];
    });
    const away = groups.filter((group) => groupStatus(group) === `elsewhere`);
    return {
        here: tiles.filter((tile) => !tile.runner).toSorted(bySeat),
        runners: tiles.filter((tile) => tile.runner).toSorted(bySeat),
        elsewhere: away.filter((group) => !idleHere(group)),
        idle: away.filter((group) => idleHere(group)),
    };
};

/** One running sandbox's share of the memory bar. */
export interface MemorySlice {
    readonly id: string;
    readonly share: number;
}

/** The memory bar cut per running sandbox, in the plates' order; what is not reported takes no slice. */
export const memorySlices = (layout: MapLayout, totalBytes: number | undefined): MemorySlice[] =>
    totalBytes === undefined || totalBytes <= 0
        ? []
        : [...layout.here, ...layout.runners].flatMap((tile) =>
              tile.usedBytes === undefined || tile.usedBytes <= 0 ? [] : [{ id: tile.group.sandboxId, share: Math.min(1, tile.usedBytes / totalBytes) }],
          );

/** One line of what the computer wants from the reader, and the part that answers it. */
export interface Errand {
    readonly key: string;
    readonly part: MapPart;
    /** The side that raised it, whose own part says it too (DeviceEnvironment draws every concern of its side). */
    readonly side?: string | undefined;
    /** Whose errand it is: a side's name on a many-sided computer, a sandbox's name; absent where the computer's own. */
    readonly who: string | undefined;
    readonly text: string;
    /** Info is upkeep with a press that closes it (dead links, leftovers, a sleep setting): said last, never opened on. */
    readonly tone: `warning` | `danger` | `info`;
}

// A concern about remote access readiness is answered by its checklist, which is the remote part's; any other by the
// side that raised it, where its fix and its agent's answer are.
const concernPart = (side: DeviceRow, concern: DeviceConcern): MapPart =>
    concern.jump?.id === REACH_SECTION ? { kind: `remote` } : { kind: `side`, key: side.device.key };

/**
 * Everything on the computer that wants a hand, worst first: each side's concerns that warn, then each sandbox that
 * needs a look, then the upkeep a side offers to do. A side's machine state (asleep, offline) is its dot on the picture.
 */
export const errandsOf = (
    sides: readonly { readonly side: DeviceRow; readonly title: string | undefined; readonly concerns: readonly DeviceConcern[] }[],
    tiles: readonly DeviceSandboxGroup[],
    summary: (group: DeviceSandboxGroup) => string | undefined,
): Errand[] => {
    const fromSides = sides.flatMap(({ side, title, concerns }) =>
        concerns.map(
            (concern): Errand => ({
                key: `${side.device.key}:${concern.key}`,
                part: concernPart(side, concern),
                side: side.device.key,
                who: title,
                text: concern.text,
                tone: concern.tone,
            }),
        ),
    );
    const fromSandboxes = tiles.flatMap((group): Errand[] => {
        const text = summary(group);
        return text === undefined ? [] : [{ key: `sandbox:${group.sandboxId}`, part: { kind: `sandbox`, id: group.sandboxId }, who: group.title, text, tone: `warning` }];
    });
    const toned = (tone: Errand[`tone`]): Errand[] => fromSides.filter((errand) => errand.tone === tone);
    return [...toned(`danger`), ...toned(`warning`), ...fromSandboxes, ...toned(`info`)];
};

/**
 * The part the page opens on when the URL names none: the first errand that warns, so what wants a hand is already open
 * with its fix; else the sandbox serving this page, else the first sandbox here, else the first one kept for elsewhere,
 * else the computer's first side. Upkeep waits in the strip rather than taking the page from the sandboxes.
 */
export const defaultPart = (errands: readonly Errand[], layout: MapLayout, sides: readonly DeviceRow[]): MapPart | undefined => {
    const first = errands.find((errand) => errand.tone !== `info`)?.part;
    if (first !== undefined) {
        return first;
    }
    const tile = layout.here[0] ?? layout.runners[0];
    if (tile !== undefined) {
        return { kind: `sandbox`, id: tile.group.sandboxId };
    }
    const kept = layout.elsewhere[0];
    if (kept !== undefined) {
        return { kind: `sandbox`, id: kept.sandboxId };
    }
    const side = sides[0];
    return side === undefined ? undefined : { kind: `side`, key: side.device.key };
};

/** Whether the open part already says an errand: its own part, or the side that raised it. */
export const errandShown = (errand: Errand, open: MapPart | undefined): boolean =>
    samePart(errand.part, open) || (errand.side !== undefined && samePart({ kind: `side`, key: errand.side }, open));

/** Whether a part still names something on the computer, so a stale link falls back rather than opening on nothing. */
export const partExists = (part: MapPart, groups: readonly DeviceSandboxGroup[], sides: readonly DeviceRow[], wholes: ReadonlySet<MapPart[`kind`]>): boolean => {
    switch (part.kind) {
        case `sandbox`:
            return groups.some((group) => group.sandboxId === part.id);
        case `side`:
            return sides.some((side) => side.device.key === part.key);
        default:
            return wholes.has(part.kind);
    }
};
