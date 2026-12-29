import { z } from "zod";

// WHAT USES THE MACHINE on Intentic OS, part by part, as its own system counted it: what `ic os telemetry` prints and is
// asked, held to the same golden (golden/intentic-os.json). The base keeps it (_hosts/os/base/telemetry): 48 hours in full
// and 14 days by the minute.
//
// It names parts of the system and programs of its verified image, and nothing of the person's: no sandbox, tab, file,
// network or command line. A program that is not the image's is "another program".

/** Where the figures may go: only on the machine (the default), to the sandbox it is connected to as well, or nowhere. */
export const IntenticOsTelemetrySchema = z.enum(["local", "send", "off"]);
export type IntenticOsTelemetry = z.infer<typeof IntenticOsTelemetrySchema>;

const count = z.number().nonnegative();

/** How long some of it had to wait for something it needed. */
export const IntenticOsWaitedSchema = z.object({ cpuMs: count, memoryMs: count, diskMs: count });

/* One part. Its name is where it is counted: `session/browser` for the browser in the desktop session, `engine` for Docker,
   `kernel/…` for a kind of the kernel's own work, `work/<12 digits>` for a sandbox's container by the start of its id, and
   `unexplained` for the difference between everything named and what the machine used. Amounts are for the step, memory is
   its mean in bytes. What is missing was not measured. */
export const IntenticOsPartUsageSchema = z.object({
    part: z.string(),
    // Below zero only for `unexplained`, when the named parts add up to more than the machine's own count.
    cpuMs: z.number(),
    memory: z.number(),
    memoryPeak: count.optional(),
    // Of `memory`, copies of files that the kernel gives back when something else needs the room.
    cache: count.optional(),
    read: count.optional(),
    written: count.optional(),
    received: count.optional(),
    sent: count.optional(),
    waited: IntenticOsWaitedSchema.optional(),
    // Of the graphics cards' time.
    graphicsMs: count.optional(),
    // How often it woke a processor. Only a kernel built for tracing knows.
    wakes: count.optional(),
});
export type IntenticOsPartUsage = z.infer<typeof IntenticOsPartUsageSchema>;

/** A graphics card: `intel`, `amd` or `nvidia`. Reading this never wakes one that is switched off. */
export const IntenticOsCardUsageSchema = z.object({
    card: z.string(),
    onSeconds: count,
    busyMs: count.optional(),
    memory: count.optional(),
    joules: count.optional(),
    celsius: z.number().optional(),
});

/** The whole machine in a step: what the parts add up to, and what only the machine has. */
export const IntenticOsMachineUsageSchema = z.object({
    processors: z.number().int().positive(),
    cpuMs: count,
    memory: count,
    memoryTotal: count,
    read: count,
    written: count,
    received: count,
    sent: count,
    waited: IntenticOsWaitedSchema,
    // How often a program was put on a processor, in all of the machine.
    wakes: count,
    // The processor package by its own counter. Missing for a processor without one.
    packageJoules: count.optional(),
    // What the battery gave. Missing on mains and without a battery.
    batteryJoules: count.optional(),
    batteryPercent: count.optional(),
    // The hottest the processor was.
    celsius: z.number().optional(),
    // How long it held itself back because of the heat.
    throttledMs: count.optional(),
    cards: z.array(IntenticOsCardUsageSchema),
});

export const IntenticOsUsageStepSchema = z.object({
    at: z.number().int(),
    until: z.number().int(),
    // How much of it was measured: less than the step where the machine was off, and `asleepSeconds` where it slept.
    seconds: count,
    asleepSeconds: count,
    // The system it was measured on, which is not the one that answers once an update came between.
    version: z.string().optional(),
    machine: IntenticOsMachineUsageSchema,
    parts: z.array(IntenticOsPartUsageSchema),
});
export type IntenticOsUsageStep = z.infer<typeof IntenticOsUsageStepSchema>;

/** A program of a part, over everything asked for. `count` ran at once at most, and `ended` came to an end meanwhile. */
export const IntenticOsProgramUsageSchema = z.object({
    part: z.string(),
    program: z.string(),
    cpuMs: count,
    memory: count,
    memoryPeak: count,
    count: z.number().int().nonnegative(),
    ended: z.number().int().nonnegative(),
});
export type IntenticOsProgramUsage = z.infer<typeof IntenticOsProgramUsageSchema>;

/** The browser's own account of its pages, without a title or address: `tab` tells them apart while it runs. */
export const IntenticOsTabUsageSchema = z.object({ tab: z.number().int(), kind: z.string(), cpuMs: count, memory: count });

/** What Docker and the rest of the disk hold, in bytes, read about once an hour. */
export const IntenticOsStoresSchema = z.object({
    at: z.number().int(),
    total: count,
    free: count,
    images: count,
    buildCache: count,
    containers: count,
    logs: count,
});

/** A closer look the system took by itself because something was wrong (`ic os telemetry capture <at>`). */
export const IntenticOsCaptureNoteSchema = z.object({
    at: z.number().int(),
    why: z.enum(["memory", "processor", "heat", "unexplained", "asked"]),
    part: z.string().optional(),
});

export const IntenticOsUsageSchema = z.object({
    telemetry: IntenticOsTelemetrySchema,
    // The system's version, which is what two answers are compared by.
    version: z.string(),
    now: z.number().int(),
    // Oldest first. Without `steps` asked for there is one, of all the time asked for.
    steps: z.array(IntenticOsUsageStepSchema),
    // The heaviest first. From the figures by the minute, so an answer about less than one has none.
    programs: z.array(IntenticOsProgramUsageSchema),
    tabs: z.array(IntenticOsTabUsageSchema).optional(),
    stores: IntenticOsStoresSchema.optional(),
    captures: z.array(IntenticOsCaptureNoteSchema),
    // What the sandboxes' containers are called here, by part. Only for the machine's own screen (`--names`): it is in no
    // figure that is kept or sent.
    names: z.record(z.string(), z.string()).optional(),
});
export type IntenticOsUsage = z.infer<typeof IntenticOsUsageSchema>;

/** The most steps one answer has. */
export const INTENTIC_OS_USAGE_MOST_STEPS = 120;

/** What to answer for: from `since` until `until`, milliseconds since 1970, in `steps` equal steps. */
export interface IntenticOsUsageAsk {
    readonly since: number;
    readonly until?: number;
    readonly steps?: number;
    readonly names?: boolean;
}

const moment = z.number().int().nonnegative();
const steps = z.number().int().min(1).max(INTENTIC_OS_USAGE_MOST_STEPS);

export const icOsTelemetryArgs = (ask: IntenticOsUsageAsk): string[] => [
    "os",
    "telemetry",
    "show",
    "--since",
    String(moment.parse(ask.since)),
    ...(ask.until === undefined ? [] : ["--until", String(moment.parse(ask.until))]),
    ...(ask.steps === undefined ? [] : ["--steps", String(steps.parse(ask.steps))]),
    ...(ask.names === true ? ["--names"] : []),
    "--json",
];
export const icOsTelemetrySetArgs = (telemetry: IntenticOsTelemetry): string[] => ["os", "telemetry", "set", IntenticOsTelemetrySchema.parse(telemetry)];
/** One capture, as the text the system wrote. */
export const icOsTelemetryCaptureArgs = (at: number): string[] => ["os", "telemetry", "capture", String(moment.parse(at))];
