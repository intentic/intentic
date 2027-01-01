import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
    DevicePingSchema,
    HOST_CRASH_LOOKBACK_MS,
    HOST_NATIVE_ENVIRONMENT,
    type HostCrashEvent,
    hostConnectionKey,
    parseHostConnection,
} from "@intentic/sandbox-contract/schemas/hosts";
import { GPU_PAUSE_MAX } from "@intentic/sandbox-contract/schemas/settings";
import { HOST_CRASHES_FILE } from "../../system/boot/restarts/restart-record.js";
import { type HostCrashRow, readHostCrashes } from "../../system/boot/restarts/host-crash-rows.js";
import type { Pinged } from "../../peers/peer-hub.js";
import type { GpuPause } from "./gpu-pause.js";
import { type GpuHold, type GpuUseSpan, heldAround } from "./gpu-use.js";

/* THE HOST'S CRASHES AND GPU RESETS, KEPT AND ACTED ON (2026-11-03). On 2026-11-02 rog's display GPU hung under a page an
   agent rendered through WSL (LiveKernelEvent 0x141) and the PC powered off; the sandbox could only say its run "was
   killed without warning", and nothing stopped the next GPU job. The Windows side's agent now answers each heartbeat with
   what Windows logged of the last day (DevicePingSchema `crashes`, environments/windows-crash-events.ts in
   @intentic/machine). This keeps each event once, in HOST_CRASHES_FILE beside the restart record, where the diagnostics
   `restarts` tool names it as the cause of a run killed without warning; and the first time it hears of a GPU reset on
   the computer running this sandbox, it pauses GPU work (gpu-pause.ts, which gpu-run refuses on) until the owner
   resumes it.

   (2026-12-21) Only a sandbox that was using the GPU when it reset pauses (gpu-use.ts keeps who had it): a reset with
   nothing of this sandbox's on the GPU (rog's that day came while the laptop slept) is kept and logged, and GPU work
   carries on, rather than every sandbox on that computer waiting for its own resume. A pause the daemon wrote before
   that, in a sandbox with no GPU of its own, is lifted at boot (liftsUnheldPause), since nothing here could have held it.

   Only the computer running this sandbox counts: a crash on another connected machine says nothing about this sandbox's
   GPU. While which computer that is is not known yet (nothing has listed the devices since boot), nothing is kept: the
   agent repeats the day's events on every beat, so they are kept on the first beat after it is known. */

// The rows kept, newest last: months of a crash-prone PC, and small enough to rewrite whole.
export const HOST_CRASHES_KEPT = 200;

/** The events a door's last heartbeat carried; none for an agent older than the field or an answer that does not parse. */
export const crashesOf = (pinged: Pinged | undefined): HostCrashEvent[] => {
    const parsed = DevicePingSchema.safeParse(pinged?.answer);
    return parsed.success ? (parsed.data.crashes ?? []) : [];
};

/** The doors that speak for the computer running this sandbox: its own, and that machine's Windows side. Pure. */
const selfDoors = (self: string): string[] => [...new Set([self, hostConnectionKey(parseHostConnection(self).card, HOST_NATIVE_ENVIRONMENT)])];

/** What is new among `events`, against what is kept: by id, once per machine card. Pure. */
export const unheard = (kept: readonly HostCrashRow[], card: string, events: readonly HostCrashEvent[]): HostCrashEvent[] => {
    const known = new Set(kept.filter((row) => row.host === card).map((row) => row.id));
    const seen = new Set<string>();
    return events.filter((event) => {
        if (known.has(event.id) || seen.has(event.id)) {
            return false;
        }
        seen.add(event.id);
        return true;
    });
};

// Every pause this daemon writes says what in this sandbox had the GPU, in these words; one written before it did lacks them.
const HELD_HERE = "in this sandbox had the GPU";
const PAUSE_TAIL = "A GPU hang can freeze or power off that computer, so gpu-run is paused until you look.";

// The names, the first three and how many more.
const named = (names: readonly string[]): string => {
    const shown = names.slice(0, 3).join(", ");
    return names.length > 3 ? `${shown} and ${String(names.length - 3)} more` : shown;
};

/** The sentence GPU work is paused for: the event, and what in this sandbox had the GPU then. At most GPU_PAUSE_MAX. Pure. */
export const pauseReason = (card: string, event: HostCrashEvent, hold: GpuHold): string => {
    const head = `${card} reported a GPU reset at ${event.at} (${event.code}`;
    const held = hold.down
        ? `); this sandbox went down at ${hold.span.to} while ${named(hold.names)} ${HELD_HERE}. ${PAUSE_TAIL}`
        : `) while ${named(hold.names)} ${HELD_HERE}. ${PAUSE_TAIL}`;
    const room = GPU_PAUSE_MAX - head.length - held.length - 2;
    const detail = event.detail === undefined || room < 20 ? "" : `: ${event.detail.slice(0, room)}`;
    return `${head}${detail}${held}`.slice(0, GPU_PAUSE_MAX);
};

/**
 * The GPU reset newly heard that should pause GPU work, with what of this sandbox's had the GPU then: the newest one
 * within the day before `now` that `held` finds this sandbox using the GPU at, when nothing is paused already (the
 * owner's resume is never undone by an event they have already seen). Pure.
 */
export const resetToPause = (
    fresh: readonly HostCrashEvent[],
    pausedFor: string | undefined,
    now: number,
    held: (event: HostCrashEvent) => GpuHold | undefined,
): { readonly event: HostCrashEvent; readonly hold: GpuHold } | undefined => {
    if (pausedFor !== undefined) {
        return undefined;
    }
    for (const event of fresh
        .filter((one) => one.kind === "gpu-reset" && now - Date.parse(one.at) <= HOST_CRASH_LOOKBACK_MS)
        .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
        const hold = held(event);
        if (hold !== undefined) {
            return { event, hold };
        }
    }
    return undefined;
};

/**
 * Whether a standing pause is one the daemon wrote before it knew who had the GPU, in a sandbox with no GPU of its own:
 * every sandbox on rog paused on any reset then, and nothing here could have been on that GPU. Pure.
 */
export const liftsUnheldPause = (pausedFor: string | undefined, gpuHere: boolean): boolean =>
    !gpuHere && pausedFor !== undefined && !pausedFor.includes(HELD_HERE) && / reported a GPU reset at /u.test(pausedFor);

// Appends, and rewrites the file whole once it holds more than it keeps.
const keepRows = async (logsDir: string, kept: readonly HostCrashRow[], added: readonly HostCrashRow[]): Promise<void> => {
    const path = join(logsDir, HOST_CRASHES_FILE);
    const lines = (rows: readonly HostCrashRow[]): string => rows.map((row) => `${JSON.stringify(row)}\n`).join("");
    if (kept.length + added.length > HOST_CRASHES_KEPT) {
        await writeFile(path, lines([...kept, ...added].slice(-HOST_CRASHES_KEPT)));
        return;
    }
    await appendFile(path, lines(added));
};

// What a kept event's log line carries.
export interface CrashLogFields {
    readonly host: string;
    readonly code: string;
    readonly at: string;
    readonly kind?: HostCrashEvent["kind"];
}

export interface CrashWatchDeps {
    readonly logsDir: string;
    // The hub key of the door running this sandbox; undefined while unknown.
    readonly self: () => Promise<string | undefined>;
    // Asks for a device listing, by which `self` becomes known; called at most once per FIND_SELF_MS.
    readonly findSelf: () => void;
    readonly pinged: (door: string) => Pinged | undefined;
    readonly connected: () => readonly string[];
    readonly pause: Pick<GpuPause, "reason" | "set">;
    // What used a GPU from this sandbox, and when (gpu-use.ts): only a reset that found it using one pauses GPU work.
    readonly gpuUse: () => readonly GpuUseSpan[];
    readonly log: { readonly warn: (fields: CrashLogFields, message: string) => void };
    readonly now?: () => number;
}

const FIND_SELF_MS = 5 * 60_000;

// Pauses GPU work on the newest fresh GPU reset this sandbox had the GPU at, and says of each other that work carries on.
const pauseIfHeld = async (deps: CrashWatchDeps, card: string, fresh: readonly HostCrashEvent[], now: number): Promise<void> => {
    const spans = deps.gpuUse();
    const held = (event: HostCrashEvent): GpuHold | undefined => heldAround(spans, card, card, Date.parse(event.at));
    for (const event of fresh.filter((one) => one.kind === "gpu-reset" && held(one) === undefined)) {
        deps.log.warn({ host: card, code: event.code, at: event.at, kind: event.kind }, `gpu: nothing in this sandbox had the GPU when ${card}'s GPU reset at ${event.at}, so GPU work here carries on`);
    }
    const reset = resetToPause(fresh, await deps.pause.reason(), now, held);
    if (reset === undefined) {
        return;
    }
    await deps.pause.set(pauseReason(card, reset.event, reset.hold));
    deps.log.warn(
        { host: card, code: reset.event.code, at: reset.event.at },
        `gpu: GPU work paused after the host's GPU reset, which came while ${reset.hold.names.join(", ")} in this sandbox had the GPU; gpu-run refuses until the owner resumes it`,
    );
};

/** One pass: keep what the running computer reported that is new, and pause GPU work on a fresh GPU reset. */
export const createCrashWatch = (deps: CrashWatchDeps): (() => Promise<void>) => {
    const now = deps.now ?? Date.now;
    let askedAt = Number.NEGATIVE_INFINITY;
    let running = false;
    // Loaded lazily on the first non-empty heartbeat crash report and kept in step with our own writes so 60 s ticks
    // never re-read or re-parse host-crashes.jsonl when there are no crashes or only already-recorded ones.
    let keptCache: HostCrashRow[] | undefined;
    let lastCheckedSelf: string | undefined;
    const lastPinged = new Map<string, Pinged | undefined>();
    return async () => {
        if (running) {
            return;
        }
        running = true;
        try {
            const self = await deps.self();
            if (self === undefined) {
                // Something is connected and might be the machine running this sandbox; a listing says which.
                if (deps.connected().some((door) => crashesOf(deps.pinged(door)).length > 0) && now() - askedAt >= FIND_SELF_MS) {
                    askedAt = now();
                    deps.findSelf();
                }
                return;
            }
            const doors = selfDoors(self);
            const currentPings = doors.map((door) => [door, deps.pinged(door)] as const);
            if (lastCheckedSelf === self && currentPings.every(([door, ping]) => ping !== undefined && lastPinged.get(door) === ping)) {
                return;
            }
            const reported = currentPings.flatMap(([, ping]) => crashesOf(ping));
            lastCheckedSelf = self;
            lastPinged.clear();
            for (const [door, ping] of currentPings) {
                lastPinged.set(door, ping);
            }
            if (reported.length === 0) {
                return;
            }
            const card = parseHostConnection(self).card;
            const kept = (keptCache ??= await readHostCrashes(deps.logsDir));
            const fresh = unheard(kept, card, reported);
            if (fresh.length === 0) {
                return;
            }
            const heardAt = new Date(now()).toISOString();
            const added: HostCrashRow[] = fresh.map((event) => ({ ...event, host: card, heardAt }));
            await keepRows(deps.logsDir, kept, added);
            keptCache = [...kept, ...added].slice(-HOST_CRASHES_KEPT);
            for (const event of fresh) {
                deps.log.warn({ host: card, code: event.code, at: event.at, kind: event.kind }, `host: ${card} reported ${event.kind === "gpu-reset" ? "a GPU reset" : "a crash"} (${event.code}) at ${event.at}`);
            }
            await pauseIfHeld(deps, card, fresh, now());
        } finally {
            running = false;
        }
    };
};
