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

const sum = (values: readonly number[]): number => Math.round(values.reduce((total, value) => total + value, 0));
const measured = (values: readonly (number | undefined)[]): number[] => values.filter((value) => value !== undefined);
const sumOf = (values: readonly (number | undefined)[]): number | undefined => {
    const known = measured(values);
    return known.length === 0 ? undefined : sum(known);
};
const highest = (values: readonly (number | undefined)[]): number | undefined => {
    const known = measured(values);
    return known.length === 0 ? undefined : Math.max(...known);
};

// One value of each step with how long that step was measured. A step that says it measured nothing still counts a little,
// so steps of nothing but sleep have a mean too.
type Weighed = readonly { readonly value: number; readonly seconds: number }[];
const weightOf = (seconds: number): number => Math.max(seconds, 0.001);
const mean = (values: Weighed, overSeconds: number): number =>
    Math.round(values.reduce((total, { value, seconds }) => total + value * weightOf(seconds), 0) / overSeconds);

const waitedOf = (all: readonly (Waited | undefined)[]): Waited | undefined => {
    const known = all.filter((waited) => waited !== undefined);
    return known.length === 0
        ? undefined
        : {
              cpuMs: sum(known.map((each) => each.cpuMs)),
              memoryMs: sum(known.map((each) => each.memoryMs)),
              diskMs: sum(known.map((each) => each.diskMs)),
          };
};

const mergeCards = (steps: readonly IntenticOsUsageStep[]): Card[] =>
    [
        ...Map.groupBy(
            steps.flatMap((step) => step.machine.cards),
            (card) => card.card,
        ),
    ].map(([card, all]) => ({
        card,
        onSeconds: sum(all.map((each) => each.onSeconds)),
        ...opt("busyMs", sumOf(all.map((each) => each.busyMs))),
        ...opt("memory", highest(all.map((each) => each.memory))),
        ...opt("joules", sumOf(all.map((each) => each.joules))),
        ...opt("celsius", highest(all.map((each) => each.celsius))),
    }));

// A part that was not there in some steps used nothing in them, so its mean is over the whole time and the parts still add
// up to the machine; its peak says what it took while it ran.
const mergeParts = (steps: readonly IntenticOsUsageStep[], overSeconds: number): IntenticOsPartUsage[] =>
    [
        ...Map.groupBy(
            steps.flatMap((step) => step.parts.map((usage) => ({ usage, seconds: step.seconds }))),
            ({ usage }) => usage.part,
        ),
    ].map(([part, all]) => {
        const each = <T>(field: (usage: IntenticOsPartUsage) => T): T[] => all.map(({ usage }) => field(usage));
        return {
            part,
            cpuMs: sum(each((usage) => usage.cpuMs)),
            memory: mean(
                all.map(({ usage, seconds }) => ({ value: usage.memory, seconds })),
                overSeconds,
            ),
            ...opt("memoryPeak", highest(each((usage) => usage.memoryPeak ?? (usage.memory < 0 ? undefined : usage.memory)))),
            ...opt(
                "cache",
                all.every(({ usage }) => usage.cache === undefined)
                    ? undefined
                    : mean(
                          all.map(({ usage, seconds }) => ({ value: usage.cache ?? 0, seconds })),
                          overSeconds,
                      ),
            ),
            ...opt("read", sumOf(each((usage) => usage.read))),
            ...opt("written", sumOf(each((usage) => usage.written))),
            ...opt("received", sumOf(each((usage) => usage.received))),
            ...opt("sent", sumOf(each((usage) => usage.sent))),
            ...opt("waited", waitedOf(each((usage) => usage.waited))),
            ...opt("graphicsMs", sumOf(each((usage) => usage.graphicsMs))),
            ...opt("wakes", sumOf(each((usage) => usage.wakes))),
        };
    });

/** The steps, oldest first, as one that spans them all; undefined for none. */
export const mergeSteps = (steps: readonly IntenticOsUsageStep[]): IntenticOsUsageStep | undefined => {
    const [first] = steps;
    const last = steps.at(-1);
    if (first === undefined || last === undefined || first === last) {
        return first;
    }
    const overSeconds = steps.reduce((total, step) => total + weightOf(step.seconds), 0);
    const machines = steps.map((step) => step.machine);
    const total = (field: (machine: IntenticOsUsageStep["machine"]) => number): number => sum(machines.map(field));
    return {
        at: first.at,
        until: last.until,
        seconds: sum(steps.map((step) => step.seconds)),
        asleepSeconds: sum(steps.map((step) => step.asleepSeconds)),
        // Only where it is true of all of them.
        ...opt("version", steps.every((step) => step.version === first.version) ? first.version : undefined),
        machine: {
            processors: Math.max(...machines.map((machine) => machine.processors)),
            cpuMs: total((machine) => machine.cpuMs),
            memory: mean(
                steps.map((step) => ({ value: step.machine.memory, seconds: step.seconds })),
                overSeconds,
            ),
            memoryTotal: Math.max(...machines.map((machine) => machine.memoryTotal)),
            read: total((machine) => machine.read),
            written: total((machine) => machine.written),
            received: total((machine) => machine.received),
            sent: total((machine) => machine.sent),
            waited: waitedOf(machines.map((machine) => machine.waited)) ?? { cpuMs: 0, memoryMs: 0, diskMs: 0 },
            wakes: total((machine) => machine.wakes),
            ...opt("packageJoules", sumOf(machines.map((machine) => machine.packageJoules))),
            ...opt("batteryJoules", sumOf(machines.map((machine) => machine.batteryJoules))),
            // Where the span left the battery.
            ...opt("batteryPercent", machines.findLast((machine) => machine.batteryPercent !== undefined)?.batteryPercent),
            ...opt("celsius", highest(machines.map((machine) => machine.celsius))),
            ...opt("throttledMs", sumOf(machines.map((machine) => machine.throttledMs))),
            cards: mergeCards(steps),
        },
        parts: mergeParts(steps, overSeconds),
    };
};

/** The programs of several reports, each program once, the heaviest first. `share` is how much of a report counts. */
export const mergePrograms = (
    reports: readonly { readonly programs: readonly IntenticOsProgramUsage[]; readonly seconds: number; readonly share?: number }[],
): IntenticOsProgramUsage[] => {
    const overSeconds = reports.reduce((total, report) => total + weightOf(report.seconds), 0);
    const all = reports.flatMap(({ programs, seconds, share = 1 }) => programs.map((usage) => ({ usage, seconds, share })));
    return [...Map.groupBy(all, ({ usage }) => `${usage.part}\0${usage.program}`).values()]
        .flatMap((same) => {
            const [first] = same;
            return first === undefined
                ? []
                : [
                      {
                          part: first.usage.part,
                          program: first.usage.program,
                          cpuMs: sum(same.map(({ usage, share }) => usage.cpuMs * share)),
                          memory: mean(
                              same.map(({ usage, seconds }) => ({ value: usage.memory, seconds })),
                              overSeconds,
                          ),
                          memoryPeak: Math.max(...same.map(({ usage }) => usage.memoryPeak)),
                          count: Math.max(...same.map(({ usage }) => usage.count)),
                          ended: sum(same.map(({ usage, share }) => usage.ended * share)),
                      },
                  ];
        })
        .toSorted((left, right) => right.cpuMs - left.cpuMs);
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
