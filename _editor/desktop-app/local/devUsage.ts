import type {
    IntenticOsPartUsage,
    IntenticOsProgramUsage,
    IntenticOsTelemetry,
    IntenticOsUsage,
    IntenticOsUsageStep,
} from "@intentic/sandbox-contract/schemas/intentic-os-usage";

/* WHAT USES A COMPUTER, made up for a dev server (devOs.ts): the answers of `ic os telemetry` for the five a reader of
   System settings' Usage can meet. `?usage=busy` is a laptop at work with several sandboxes, short of memory a while ago;
   `server` a quiet one with no screen, battery or graphics card; `new` one that has not counted anything yet; `off` one
   told not to; `unexplained` one where much of the use belongs to nothing. The same moment always has the same figures. */

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const HOUR = 3_600_000;

export type Computer = `busy` | `server` | `new` | `off` | `unexplained`;

/** One part's day: its share of a processor's time, its memory, and what it moves, each for a second of it. */
interface Load {
    readonly part: string;
    readonly processors: number;
    readonly memory: number;
    readonly cache?: number;
    readonly graphics?: number;
    readonly disk?: number;
    readonly network?: number;
    /** From 0 (as steady as a clock) to 1 (now and then). */
    readonly swing?: number;
}

const SERVICES: readonly Load[] = [
    { part: `network`, processors: 0.002, memory: 9 * MB },
    { part: `clock`, processors: 0.0004, memory: 5 * MB },
    { part: `power`, processors: 0.001, memory: 6 * MB },
    { part: `devices`, processors: 0.001, memory: 12 * MB },
    { part: `control`, processors: 0.0006, memory: 7 * MB },
    { part: `updates`, processors: 0.002, memory: 14 * MB, network: 9_000, swing: 1 },
    { part: `telemetry`, processors: 0.004, memory: 16 * MB, disk: 2_000 },
    { part: `kernel/encryption`, processors: 0.05, memory: 0, swing: 0.6 },
    { part: `kernel/checking`, processors: 0.01, memory: 0, swing: 0.7 },
    { part: `kernel/network`, processors: 0.02, memory: 0, swing: 0.5 },
    { part: `kernel/interrupts`, processors: 0.015, memory: 0 },
    { part: `kernel/memory`, processors: 0.01, memory: 0, swing: 0.8 },
    { part: `kernel/other`, processors: 0.02, memory: 0 },
    { part: `kernel/objects`, processors: 0, memory: 420 * MB },
    { part: `kernel/files`, processors: 0, memory: 1.1 * GB },
];

const DESK: readonly Load[] = [
    { part: `session/browser`, processors: 0.62, memory: 2.3 * GB, cache: 260 * MB, graphics: 0.11, disk: 160_000, network: 420_000, swing: 0.5 },
    { part: `session/app`, processors: 0.12, memory: 480 * MB, cache: 90 * MB, graphics: 0.03, disk: 8_000, network: 14_000, swing: 0.4 },
    { part: `session/sway`, processors: 0.09, memory: 140 * MB, graphics: 0.06, swing: 0.3 },
    { part: `session/helpers`, processors: 0.01, memory: 40 * MB },
    { part: `session/sound`, processors: 0.02, memory: 22 * MB, swing: 0.9 },
    { part: `engine`, processors: 0.05, memory: 190 * MB, cache: 40 * MB, disk: 30_000 },
    { part: `containerd`, processors: 0.02, memory: 90 * MB },
    { part: `work/builds`, processors: 0.18, memory: 1.2 * GB, cache: 900 * MB, disk: 900_000, swing: 1 },
    { part: `programs/intentic-machine`, processors: 0.01, memory: 66 * MB, network: 3_000 },
    { part: `programs/keeper`, processors: 0.004, memory: 34 * MB },
    { part: `work/3f9a1c22b07e`, processors: 1.9, memory: 3.6 * GB, cache: 800 * MB, disk: 700_000, network: 90_000, swing: 0.7 },
    { part: `work/8d10ce5571aa`, processors: 0.7, memory: 2.1 * GB, cache: 400 * MB, disk: 210_000, network: 40_000, swing: 0.8 },
    { part: `work/b7710f9e4c21`, processors: 0.06, memory: 880 * MB, cache: 120 * MB, disk: 20_000, network: 4_000, swing: 0.5 },
    { part: `work/0c5de8a94f13`, processors: 0.02, memory: 610 * MB, cache: 60 * MB, disk: 6_000, network: 1_000 },
    { part: `work/77aa01be3d90`, processors: 0.15, memory: 260 * MB, disk: 90_000, swing: 1 },
];

const RACK: readonly Load[] = [
    { part: `engine`, processors: 0.02, memory: 120 * MB, disk: 6_000 },
    { part: `containerd`, processors: 0.01, memory: 60 * MB },
    { part: `programs/intentic-machine`, processors: 0.01, memory: 58 * MB, network: 2_000 },
    { part: `work/3f9a1c22b07e`, processors: 0.09, memory: 940 * MB, cache: 210 * MB, disk: 24_000, network: 6_000, swing: 0.8 },
];

const KIND: Readonly<Record<Exclude<Computer, `new` | `off`>, { readonly loads: readonly Load[]; readonly processors: number; readonly memory: number; readonly stray: number }>> = {
    busy: { loads: [...DESK, ...SERVICES], processors: 12, memory: 15.5 * GB, stray: 0.004 },
    server: { loads: [...RACK, ...SERVICES], processors: 4, memory: 7.7 * GB, stray: 0.01 },
    unexplained: { loads: [...DESK, ...SERVICES], processors: 12, memory: 31.2 * GB, stray: 0.42 },
};

// A number from 0 to 1 that a moment and a name always give the same.
const chance = (at: number, name: string): number => {
    let seed = Math.floor(at / 60_000) % 2_147_483_647;
    for (const letter of name) {
        seed = (seed * 31 + letter.charCodeAt(0)) % 2_147_483_647;
    }
    return ((seed * 48_271) % 2_147_483_647) / 2_147_483_647;
};
/** Nobody at it at night. */
const awakeness = (at: number, computer: Computer): number => {
    const hour = new Date(at).getHours();
    return computer === `server` ? 1 : hour >= 9 && hour < 19 ? 1 : hour >= 7 && hour < 23 ? 0.45 : 0;
};

const stepOf = (computer: keyof typeof KIND, at: number, until: number): IntenticOsUsageStep => {
    const { loads, processors, memory: memoryTotal, stray } = KIND[computer];
    const length = (until - at) / 1000;
    const isShort = length < 300;
    // The last hour is always at work, whatever the clock says.
    const busyness = isShort ? 1 : awakeness((at + until) / 2, computer);
    const seconds = busyness === 0 ? 0 : length;
    const parts = loads.map(({ part, processors: of, memory, cache, graphics, disk, network, swing = 0.2 }): IntenticOsPartUsage => {
        const now = busyness * (1 - swing + 2 * swing * chance(at, part));
        const isWork = part.startsWith(`work/`) || part.startsWith(`session/`) || part === `engine`;
        return {
            part,
            cpuMs: Math.round(of * now * seconds * 1000),
            memory: Math.round(memory * (0.85 + 0.15 * now)),
            ...(memory > 0 ? { memoryPeak: Math.round(memory * 1.12) } : {}),
            ...(cache === undefined ? {} : { cache: Math.round(cache * (0.85 + 0.15 * now)) }),
            ...(isWork ? { read: Math.round((disk ?? 0) * now * seconds * 0.6), written: Math.round((disk ?? 0) * now * seconds * 0.4) } : {}),
            ...(isWork || network !== undefined
                ? { received: Math.round((network ?? 0) * now * seconds * 0.85), sent: Math.round((network ?? 0) * now * seconds * 0.15) }
                : {}),
            ...(graphics === undefined || computer === `server` ? {} : { graphicsMs: Math.round(graphics * now * seconds * 1000) }),
        };
    });
    const sum = (of: (part: IntenticOsPartUsage) => number | undefined): number => parts.reduce((all, part) => all + (of(part) ?? 0), 0);
    const cpuMs = Math.round(sum((part) => part.cpuMs) / (1 - stray));
    const memory = Math.min(memoryTotal * 0.97, Math.round(sum((part) => part.memory) + memoryTotal * (computer === `unexplained` ? 0.14 : 0.006)));
    const onBattery = computer === `server` ? 0 : (at + until) / 2 - (Date.now() - 0.7 * HOUR);
    const isOnBattery = onBattery > 0;
    const watts = 6 + (cpuMs / Math.max(1, seconds) / 1000) * 4.5;
    const machine: IntenticOsUsageStep[`machine`] = {
        processors,
        cpuMs,
        memory,
        memoryTotal,
        read: sum((part) => part.read),
        written: sum((part) => part.written),
        received: sum((part) => part.received),
        sent: sum((part) => part.sent),
        waited: { cpuMs: Math.round(cpuMs * 0.02), memoryMs: computer === `busy` && isShort && chance(at, `short`) > 0.75 ? 9_000 : 0, diskMs: 400 },
        wakes: Math.round(seconds * 2_300),
        packageJoules: Math.round(watts * seconds),
        celsius: computer === `server` ? 44 : 58 + Math.round(chance(at, `heat`) * 26),
        throttledMs: 0,
        cards:
            computer === `server`
                ? []
                : [
                      { card: `intel`, onSeconds: seconds, busyMs: sum((part) => part.graphicsMs) },
                      { card: `nvidia`, onSeconds: 0 },
                  ],
        ...(computer === `server` ? {} : { batteryPercent: Math.round(100 - Math.max(0, onBattery / HOUR) * 41) }),
        ...(isOnBattery ? { batteryJoules: Math.round((watts + 7) * seconds) } : {}),
    };
    return {
        at,
        until,
        seconds,
        asleepSeconds: 0,
        machine,
        parts: [...parts, { part: `unexplained`, cpuMs: cpuMs - sum((part) => part.cpuMs), memory: memory - sum((part) => part.memory) }],
    };
};

const program = (part: string, name: string, share: number, memory: number, count = 1): IntenticOsProgramUsage => ({
    part,
    program: name,
    cpuMs: Math.round(share * HOUR),
    memory,
    memoryPeak: Math.round(memory * 1.2),
    count,
    ended: 0,
});
const PROGRAMS: readonly IntenticOsProgramUsage[] = [
    program(`session/browser`, `browser: page`, 0.44, 1.5 * GB, 12),
    program(`session/browser`, `browser: graphics`, 0.09, 310 * MB),
    program(`session/browser`, `browser`, 0.06, 260 * MB),
    program(`session/browser`, `browser: network`, 0.03, 90 * MB),
    program(`session/app`, `intentic-desktop`, 0.05, 210 * MB),
    program(`session/app`, `WebKitWebProcess`, 0.06, 230 * MB, 3),
    program(`session/sound`, `pipewire`, 0.014, 14 * MB),
    program(`session/sound`, `wireplumber`, 0.006, 8 * MB),
    program(`work/3f9a1c22b07e`, `another program`, 1.9, 2.8 * GB, 64),
];

const LOOK = `At 14:02:11, for 10 seconds, because memory ran short.

programs waited for memory 1840 ms of 10000 ms
memory 15.0 of 15.5 GiB, 210 MiB free, swapped 1.2 GiB

part                      processor      memory
work/3f9a1c22b07e             214 %     4.1 GiB
session/browser                71 %     2.4 GiB
work/8d10ce5571aa              38 %     2.2 GiB
work/builds                    22 %     0.9 GiB
kernel/memory                  11 %           0
session/app                     9 %     0.5 GiB

where the processor was
  31 %  page reclaim     shrink_folio_list
  12 %  decompression    lz4_decompress_safe
   9 %  page fault       handle_mm_fault`;

let set: IntenticOsTelemetry = `local`;

/** What the commands are given. */
export interface UsageGiven {
    readonly since?: number;
    readonly steps?: number;
    readonly telemetry?: IntenticOsTelemetry;
}

/** What `os_telemetry_*` (src/osSettings.ts) answer for `computer`. */
export const usageVerbs = (computer: Computer): Readonly<Record<string, (given: UsageGiven) => unknown>> => {
    set = computer === `off` ? `off` : `local`;
    // Off deletes what was kept, so what is turned on after it starts with nothing.
    let kept = computer === `off` ? `new` : computer;
    return {
        os_telemetry_show: ({ since = 0, steps: count = 1 }): IntenticOsUsage => {
            const now = Date.now();
            const answer = { telemetry: set, version: `2026.12.28.1449`, now, programs: [], captures: [] };
            if (set === `off`) {
                return { ...answer, steps: [] };
            }
            const length = (now - since) / count;
            const kind = kept === `new` ? `busy` : kept;
            const steps = Array.from({ length: count }, (_, index) => {
                const step = stepOf(kind, Math.round(since + index * length), Math.round(since + (index + 1) * length));
                return kept === `new` ? { ...step, seconds: 0, parts: [] } : step;
            });
            if (kept === `new`) {
                return { ...answer, steps };
            }
            return {
                ...answer,
                steps,
                programs: [...PROGRAMS],
                ...(kind === `server`
                    ? {}
                    : {
                          tabs: Array.from({ length: 12 }, (_, tab) => ({
                              tab,
                              kind: `page`,
                              cpuMs: Math.round((HOUR * 0.3) / (tab + 1) ** 1.6),
                              memory: Math.round((420 * MB) / (tab + 1) ** 0.6),
                          })),
                      }),
                stores: {
                    at: now - 24 * 60_000,
                    total: 474_989_023_232,
                    free: kind === `busy` ? 121 * GB : 301 * GB,
                    images: 41 * GB,
                    buildCache: 23 * GB,
                    containers: 6 * GB,
                    logs: 180 * MB,
                },
                captures:
                    kind === `server`
                        ? []
                        : kind === `busy`
                          ? [
                                { at: now - 34 * 60_000, why: `memory`, part: `work/3f9a1c22b07e` },
                                { at: now - 26 * HOUR, why: `processor`, part: `session/browser` },
                                { at: now - 75 * HOUR, why: `heat` },
                                { at: now - 170 * HOUR, why: `memory`, part: `work/builds` },
                                { at: now - 211 * HOUR, why: `processor`, part: `kernel/encryption` },
                            ]
                          : [{ at: now - 12 * 60_000, why: `unexplained` }],
                names: {
                    "work/3f9a1c22b07e": `harbor`,
                    ...(kind === `server` ? {} : { "work/8d10ce5571aa": `lighthouse`, "work/b7710f9e4c21": `quay`, "work/0c5de8a94f13": `family-photos` }),
                },
            };
        },
        os_telemetry_set: ({ telemetry = `local` }): null => {
            set = telemetry;
            kept = telemetry === `off` ? `new` : kept;
            return null;
        },
        os_telemetry_capture: (): string => LOOK,
    };
};
