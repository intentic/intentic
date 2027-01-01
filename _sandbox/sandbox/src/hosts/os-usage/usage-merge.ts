import type {
    IntenticOsCardUsageSchema,
    IntenticOsPartUsage,
    IntenticOsProgramUsage,
    IntenticOsUsageStep,
    IntenticOsWaitedSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import type { z } from "zod";
import { opt } from "../../opt.js";

/* SEVERAL STEPS OF A PC'S USE AS ONE. The store shortens old days with it (usage-store.ts) and the tool answers with it
   (usage-answer.ts), so an hour that was shortened adds up to the same as its steps. Amounts add up, memory is the mean by
   the time measured, peaks and heat are the highest. What no step measured stays missing, never zero. */

type Waited = z.infer<typeof IntenticOsWaitedSchema>;
type Card = z.infer<typeof IntenticOsCardUsageSchema>;

// A step that says it measured nothing still counts a little, so steps of nothing but sleep have a mean too.
const weightOf = (seconds: number): number => Math.max(seconds, 0.001);

interface CardAcc {
    onSeconds: number;
    busyMs: number;
    hasBusy: boolean;
    memory: number;
    hasMemory: boolean;
    joules: number;
    hasJoules: boolean;
    celsius: number;
    hasCelsius: boolean;
}

const mergeCards = (steps: readonly IntenticOsUsageStep[]): Card[] => {
    const byCard = new Map<string, CardAcc>();
    for (const step of steps) {
        for (const card of step.machine.cards) {
            let acc = byCard.get(card.card);
            if (acc === undefined) {
                acc = {
                    onSeconds: 0,
                    busyMs: 0,
                    hasBusy: false,
                    memory: Number.NEGATIVE_INFINITY,
                    hasMemory: false,
                    joules: 0,
                    hasJoules: false,
                    celsius: Number.NEGATIVE_INFINITY,
                    hasCelsius: false,
                };
                byCard.set(card.card, acc);
            }
            acc.onSeconds += card.onSeconds;
            if (card.busyMs !== undefined) {
                acc.busyMs += card.busyMs;
                acc.hasBusy = true;
            }
            if (card.memory !== undefined) {
                if (card.memory > acc.memory) {acc.memory = card.memory;}
                acc.hasMemory = true;
            }
            if (card.joules !== undefined) {
                acc.joules += card.joules;
                acc.hasJoules = true;
            }
            if (card.celsius !== undefined) {
                if (card.celsius > acc.celsius) {acc.celsius = card.celsius;}
                acc.hasCelsius = true;
            }
        }
    }
    const out: Card[] = [];
    for (const [card, acc] of byCard) {
        out.push({
            card,
            onSeconds: Math.round(acc.onSeconds),
            ...opt("busyMs", acc.hasBusy ? Math.round(acc.busyMs) : undefined),
            ...opt("memory", acc.hasMemory ? acc.memory : undefined),
            ...opt("joules", acc.hasJoules ? Math.round(acc.joules) : undefined),
            ...opt("celsius", acc.hasCelsius ? acc.celsius : undefined),
        });
    }
    return out;
};

interface PartAcc {
    cpuMs: number;
    memoryWeighted: number;
    memoryPeak: number;
    hasMemoryPeak: boolean;
    cacheWeighted: number;
    hasCache: boolean;
    read: number;
    hasRead: boolean;
    written: number;
    hasWritten: boolean;
    received: number;
    hasReceived: boolean;
    sent: number;
    hasSent: boolean;
    waitedCpuMs: number;
    waitedMemoryMs: number;
    waitedDiskMs: number;
    hasWaited: boolean;
    graphicsMs: number;
    hasGraphics: boolean;
    wakes: number;
    hasWakes: boolean;
}

// A part that was not there in some steps used nothing in them, so its mean is over the whole time and the parts still add
// up to the machine; its peak says what it took while it ran.
const mergeParts = (steps: readonly IntenticOsUsageStep[], overSeconds: number): IntenticOsPartUsage[] => {
    const byPart = new Map<string, PartAcc>();
    for (const step of steps) {
        const w = weightOf(step.seconds);
        for (const usage of step.parts) {
            let acc = byPart.get(usage.part);
            if (acc === undefined) {
                acc = {
                    cpuMs: 0,
                    memoryWeighted: 0,
                    memoryPeak: Number.NEGATIVE_INFINITY,
                    hasMemoryPeak: false,
                    cacheWeighted: 0,
                    hasCache: false,
                    read: 0,
                    hasRead: false,
                    written: 0,
                    hasWritten: false,
                    received: 0,
                    hasReceived: false,
                    sent: 0,
                    hasSent: false,
                    waitedCpuMs: 0,
                    waitedMemoryMs: 0,
                    waitedDiskMs: 0,
                    hasWaited: false,
                    graphicsMs: 0,
                    hasGraphics: false,
                    wakes: 0,
                    hasWakes: false,
                };
                byPart.set(usage.part, acc);
            }
            acc.cpuMs += usage.cpuMs;
            acc.memoryWeighted += usage.memory * w;
            const peak = usage.memoryPeak ?? (usage.memory < 0 ? undefined : usage.memory);
            if (peak !== undefined) {
                if (peak > acc.memoryPeak) {acc.memoryPeak = peak;}
                acc.hasMemoryPeak = true;
            }
            if (usage.cache !== undefined) {
                acc.cacheWeighted += usage.cache * w;
                acc.hasCache = true;
            }
            if (usage.read !== undefined) {
                acc.read += usage.read;
                acc.hasRead = true;
            }
            if (usage.written !== undefined) {
                acc.written += usage.written;
                acc.hasWritten = true;
            }
            if (usage.received !== undefined) {
                acc.received += usage.received;
                acc.hasReceived = true;
            }
            if (usage.sent !== undefined) {
                acc.sent += usage.sent;
                acc.hasSent = true;
            }
            if (usage.waited !== undefined) {
                acc.waitedCpuMs += usage.waited.cpuMs;
                acc.waitedMemoryMs += usage.waited.memoryMs;
                acc.waitedDiskMs += usage.waited.diskMs;
                acc.hasWaited = true;
            }
            if (usage.graphicsMs !== undefined) {
                acc.graphicsMs += usage.graphicsMs;
                acc.hasGraphics = true;
            }
            if (usage.wakes !== undefined) {
                acc.wakes += usage.wakes;
                acc.hasWakes = true;
            }
        }
    }
    const out: IntenticOsPartUsage[] = [];
    for (const [part, acc] of byPart) {
        const waited: Waited | undefined = acc.hasWaited
            ? { cpuMs: Math.round(acc.waitedCpuMs), memoryMs: Math.round(acc.waitedMemoryMs), diskMs: Math.round(acc.waitedDiskMs) }
            : undefined;
        out.push({
            part,
            cpuMs: Math.round(acc.cpuMs),
            memory: Math.round(acc.memoryWeighted / overSeconds),
            ...opt("memoryPeak", acc.hasMemoryPeak ? acc.memoryPeak : undefined),
            ...opt("cache", acc.hasCache ? Math.round(acc.cacheWeighted / overSeconds) : undefined),
            ...opt("read", acc.hasRead ? Math.round(acc.read) : undefined),
            ...opt("written", acc.hasWritten ? Math.round(acc.written) : undefined),
            ...opt("received", acc.hasReceived ? Math.round(acc.received) : undefined),
            ...opt("sent", acc.hasSent ? Math.round(acc.sent) : undefined),
            ...opt("waited", waited),
            ...opt("graphicsMs", acc.hasGraphics ? Math.round(acc.graphicsMs) : undefined),
            ...opt("wakes", acc.hasWakes ? Math.round(acc.wakes) : undefined),
        });
    }
    return out;
};

/** The steps, oldest first, as one that spans them all; undefined for none. */
export const mergeSteps = (steps: readonly IntenticOsUsageStep[]): IntenticOsUsageStep | undefined => {
    const [first] = steps;
    const last = steps.at(-1);
    if (first === undefined || last === undefined || first === last) {
        return first;
    }
    let overSeconds = 0;
    let seconds = 0;
    let asleepSeconds = 0;
    let sameVersion = true;
    let processors = Number.NEGATIVE_INFINITY;
    let cpuMs = 0;
    let memoryWeighted = 0;
    let memoryTotal = Number.NEGATIVE_INFINITY;
    let read = 0;
    let written = 0;
    let received = 0;
    let sent = 0;
    let waitedCpuMs = 0;
    let waitedMemoryMs = 0;
    let waitedDiskMs = 0;
    let wakes = 0;
    let packageJoules = 0;
    let hasPackageJoules = false;
    let batteryJoules = 0;
    let hasBatteryJoules = false;
    let batteryPercent: number | undefined;
    let celsius = Number.NEGATIVE_INFINITY;
    let hasCelsius = false;
    let throttledMs = 0;
    let hasThrottledMs = false;

    for (const step of steps) {
        const w = weightOf(step.seconds);
        overSeconds += w;
        seconds += step.seconds;
        asleepSeconds += step.asleepSeconds;
        if (step.version !== first.version) {
            sameVersion = false;
        }
        const m = step.machine;
        if (m.processors > processors) {processors = m.processors;}
        cpuMs += m.cpuMs;
        memoryWeighted += m.memory * w;
        if (m.memoryTotal > memoryTotal) {memoryTotal = m.memoryTotal;}
        read += m.read;
        written += m.written;
        received += m.received;
        sent += m.sent;
        waitedCpuMs += m.waited.cpuMs;
        waitedMemoryMs += m.waited.memoryMs;
        waitedDiskMs += m.waited.diskMs;
        wakes += m.wakes;
        if (m.packageJoules !== undefined) {
            packageJoules += m.packageJoules;
            hasPackageJoules = true;
        }
        if (m.batteryJoules !== undefined) {
            batteryJoules += m.batteryJoules;
            hasBatteryJoules = true;
        }
        if (m.batteryPercent !== undefined) {
            batteryPercent = m.batteryPercent;
        }
        if (m.celsius !== undefined) {
            if (m.celsius > celsius) {celsius = m.celsius;}
            hasCelsius = true;
        }
        if (m.throttledMs !== undefined) {
            throttledMs += m.throttledMs;
            hasThrottledMs = true;
        }
    }

    return {
        at: first.at,
        until: last.until,
        seconds: Math.round(seconds),
        asleepSeconds: Math.round(asleepSeconds),
        // Only where it is true of all of them.
        ...opt("version", sameVersion ? first.version : undefined),
        machine: {
            processors,
            cpuMs: Math.round(cpuMs),
            memory: Math.round(memoryWeighted / overSeconds),
            memoryTotal,
            read: Math.round(read),
            written: Math.round(written),
            received: Math.round(received),
            sent: Math.round(sent),
            waited: { cpuMs: Math.round(waitedCpuMs), memoryMs: Math.round(waitedMemoryMs), diskMs: Math.round(waitedDiskMs) },
            wakes: Math.round(wakes),
            ...opt("packageJoules", hasPackageJoules ? Math.round(packageJoules) : undefined),
            ...opt("batteryJoules", hasBatteryJoules ? Math.round(batteryJoules) : undefined),
            // Where the span left the battery.
            ...opt("batteryPercent", batteryPercent),
            ...opt("celsius", hasCelsius ? celsius : undefined),
            ...opt("throttledMs", hasThrottledMs ? Math.round(throttledMs) : undefined),
            cards: mergeCards(steps),
        },
        parts: mergeParts(steps, overSeconds),
    };
};

interface ProgramAcc {
    readonly part: string;
    readonly program: string;
    cpuMs: number;
    memoryWeighted: number;
    memoryPeak: number;
    count: number;
    ended: number;
}

/** The programs of several reports, each program once, the heaviest first. `share` is how much of a report counts. */
export const mergePrograms = (
    reports: readonly { readonly programs: readonly IntenticOsProgramUsage[]; readonly seconds: number; readonly share?: number }[],
): IntenticOsProgramUsage[] => {
    let overSeconds = 0;
    const byProgram = new Map<string, ProgramAcc>();
    for (const { programs, seconds, share = 1 } of reports) {
        const w = weightOf(seconds);
        overSeconds += w;
        for (const usage of programs) {
            const key = `${usage.part}\0${usage.program}`;
            let acc = byProgram.get(key);
            if (acc === undefined) {
                acc = {
                    part: usage.part,
                    program: usage.program,
                    cpuMs: 0,
                    memoryWeighted: 0,
                    memoryPeak: Number.NEGATIVE_INFINITY,
                    count: Number.NEGATIVE_INFINITY,
                    ended: 0,
                };
                byProgram.set(key, acc);
            }
            acc.cpuMs += usage.cpuMs * share;
            acc.memoryWeighted += usage.memory * w;
            if (usage.memoryPeak > acc.memoryPeak) {acc.memoryPeak = usage.memoryPeak;}
            if (usage.count > acc.count) {acc.count = usage.count;}
            acc.ended += usage.ended * share;
        }
    }
    const out: IntenticOsProgramUsage[] = [];
    for (const acc of byProgram.values()) {
        out.push({
            part: acc.part,
            program: acc.program,
            cpuMs: Math.round(acc.cpuMs),
            memory: Math.round(acc.memoryWeighted / overSeconds),
            memoryPeak: acc.memoryPeak,
            count: acc.count,
            ended: Math.round(acc.ended),
        });
    }
    out.sort((left, right) => right.cpuMs - left.cpuMs);
    return out;
};

const HOUR_MS = 60 * 60_000;
const onBattery = (step: IntenticOsUsageStep): boolean => step.machine.batteryJoules !== undefined;

/**
 * The steps in steps of at most an hour of the clock. Time on the battery and on mains stays apart, since only the first
 * says what the battery gave and for how long, and so do two versions of the system, which are held side by side later.
 */
export const hourly = (steps: readonly IntenticOsUsageStep[]): IntenticOsUsageStep[] => {
    const runs: IntenticOsUsageStep[][] = [];
    for (const step of steps) {
        const run = runs.at(-1);
        const [first] = run ?? [];
        if (
            run !== undefined &&
            first !== undefined &&
            Math.floor(first.at / HOUR_MS) === Math.floor(step.at / HOUR_MS) &&
            onBattery(first) === onBattery(step) &&
            first.version === step.version
        ) {
            run.push(step);
        } else {
            runs.push([step]);
        }
    }
    return runs.flatMap((run) => mergeSteps(run) ?? []);
};
