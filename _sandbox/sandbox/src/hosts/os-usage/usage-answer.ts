import { sizeLabel } from "@intentic/base/format";
import type { IntenticOsPartUsage, IntenticOsProgramUsage, IntenticOsUsageStep } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { wallClockIn, type Zone } from "@intentic/sandbox-contract/time/zone";
import { mergeSteps } from "./usage-merge.js";
import { programsOf, type UsageEntry } from "./usage-store.js";

/* WHAT USED A PC, SAID TO AN AGENT: the machine's totals, energy and battery, the parts and programs that used the most,
   and, where the system was updated meanwhile, each version beside the other. Short enough to read whole: a day of 30
   parts comes to about 2,500 characters. */

export interface UsageQuestion {
    readonly device: string;
    readonly since: number;
    readonly until: number;
    /** How finely; without it there are only the totals. */
    readonly everyMs?: number | undefined;
    /** The clock the answer is on. */
    readonly zone: Zone;
    /** The part this sandbox's own container is counted as. */
    readonly own?: string | undefined;
}

const PARTS_SHOWN = 12;
// Beside those with the most CPU, the ones that hold the most memory.
const MEMORY_PARTS_SHOWN = 3;
const PROGRAMS_SHOWN = 10;
const VERSION_PARTS_SHOWN = 6;
const VERSIONS_SHOWN = 4;
const CAPTURES_SHOWN = 6;
export const MOST_BUCKETS = 48;

const HOUR_S = 3600;

const lasted = (seconds: number): string => {
    if (seconds < 90) {
        return `${Math.round(seconds)} s`;
    }
    return seconds < 90 * 60 ? `${Math.round(seconds / 60)} min` : `${(seconds / HOUR_S).toFixed(1)} h`;
};
const wattHours = (joules: number): string => `${(joules / HOUR_S).toFixed(joules < 10 * HOUR_S ? 2 : 1)} Wh`;
const watts = (joules: number, seconds: number): string => `${(joules / Math.max(1, seconds)).toFixed(1)} W`;
const percent = (share: number): string => {
    const value = share * 100;
    return value > 0 && value < 0.1 ? "<0.1 %" : `${value.toFixed(value < 10 ? 1 : 0)} %`;
};
const each = (count: number, seconds: number): string => {
    const rate = count / Math.max(1, seconds);
    return rate < 10 ? rate.toFixed(1) : String(Math.round(rate));
};
const table = (head: readonly string[], rows: readonly (readonly string[])[]): string[] => [
    `| ${head.join(" | ")} |`,
    `|${head.map(() => " --- |").join("")}`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
];

// Of `unexplained` alone, when the named parts add up to more than the machine's own count: no use at all.
const cpuOf = (part: IntenticOsPartUsage): number => Math.max(0, part.cpuMs);
const cpuShare = (step: IntenticOsUsageStep): number => step.machine.cpuMs / Math.max(1, step.seconds * 1000 * step.machine.processors);
const onBattery = (steps: readonly IntenticOsUsageStep[]): IntenticOsUsageStep[] => steps.filter((step) => step.machine.batteryJoules !== undefined);
// Asleep it still draws from the battery, so that time counts for it, as it does not for the processor.
const batterySeconds = (steps: readonly IntenticOsUsageStep[]): number =>
    onBattery(steps).reduce((total, step) => total + step.seconds + step.asleepSeconds, 0);
const packageSeconds = (steps: readonly IntenticOsUsageStep[]): number =>
    steps.reduce((total, step) => total + (step.machine.packageJoules === undefined ? 0 : step.seconds), 0);

/**
 * AN ESTIMATE, never a measurement: the processor's energy of each step split by the CPU time of its parts. No counter says
 * what one program drew, and what the screen, the radios, the memory and the disk took belongs to no part.
 */
const processorJoulesByPart = (steps: readonly IntenticOsUsageStep[]): Map<string, number> => {
    const joules = new Map<string, number>();
    for (const { machine, parts } of steps) {
        const cpu = parts.reduce((total, part) => total + cpuOf(part), 0);
        const energy = Math.min(machine.packageJoules ?? 0, machine.batteryJoules ?? Number.POSITIVE_INFINITY);
        if (cpu > 0 && energy > 0) {
            for (const part of parts) {
                joules.set(part.part, (joules.get(part.part) ?? 0) + (energy * cpuOf(part)) / cpu);
            }
        }
    }
    return joules;
};

const spanLine = ({ device, since, until, zone }: UsageQuestion, total: IntenticOsUsageStep, versions: readonly string[]): string => {
    const missing = (until - since) / 1000 - total.seconds - total.asleepSeconds;
    return [
        `${device}, ${wallClockIn(since, zone)} to ${wallClockIn(until, zone)} (${zone}): measured for ${lasted(total.seconds)}`,
        ...(total.asleepSeconds > 0 ? [`asleep for ${lasted(total.asleepSeconds)}`] : []),
        // A minute or two is where steps begin and end, not a time without figures.
        ...(missing > 150 ? [`no figures for ${lasted(missing)} (it was off, or has not handed them over yet)`] : []),
    ]
        .join(", ")
        .concat(`. Intentic OS ${versions.join(", then ")}.`);
};

const machineLine = (total: IntenticOsUsageStep): string => {
    const { machine } = total;
    return (
        `Machine: CPU ${percent(cpuShare(total))} of its ${machine.processors} processors (${lasted(machine.cpuMs / 1000)} of processor time), ` +
        `memory ${sizeLabel(machine.memory)} of ${sizeLabel(machine.memoryTotal)} on average, disk ${sizeLabel(machine.read)} read and ${sizeLabel(machine.written)} written, ` +
        `network ${sizeLabel(machine.received)} in and ${sizeLabel(machine.sent)} out, ${each(machine.wakes, total.seconds)} wake-ups a second. ` +
        `Programs waited ${lasted(machine.waited.cpuMs / 1000)} for a processor, ${lasted(machine.waited.memoryMs / 1000)} for memory, ${lasted(machine.waited.diskMs / 1000)} for the disk.`
    );
};

const cardWords = (card: IntenticOsUsageStep["machine"]["cards"][number]): string =>
    card.onSeconds === 0
        ? `${card.card} was off`
        : [
              `${card.card} on for ${lasted(card.onSeconds)}`,
              ...(card.busyMs === undefined ? [] : [`busy for ${lasted(card.busyMs / 1000)}`]),
              ...(card.joules === undefined ? [] : [`took ${wattHours(card.joules)}`]),
          ].join(", ");

const energyLines = (steps: readonly IntenticOsUsageStep[], total: IntenticOsUsageStep): string[] => {
    const { machine } = total;
    const battery = onBattery(steps);
    const [first, last] = [battery[0], battery.at(-1)];
    const [from, to] = [first?.machine.batteryPercent, last?.machine.batteryPercent];
    const left = to === undefined ? "" : `, ${to} % left`;
    const levels = from === undefined || to === undefined || first === last ? left : `, from ${from} % to ${to} %`;
    const batteryWords =
        machine.batteryJoules === undefined
            ? "Battery: not used (on mains, or it has none)."
            : `Battery: gave ${wattHours(machine.batteryJoules)} in ${lasted(batterySeconds(steps))}, ${watts(machine.batteryJoules, batterySeconds(steps))} on average${levels}.`;
    const processor = [
        ...(machine.packageJoules === undefined
            ? []
            : [`took ${wattHours(machine.packageJoules)}, ${watts(machine.packageJoules, packageSeconds(steps))} on average`]),
        ...(machine.celsius === undefined ? [] : [`${Math.round(machine.celsius)} °C at the hottest`]),
        ...(machine.throttledMs === undefined || machine.throttledMs === 0 ? [] : [`held back by heat for ${lasted(machine.throttledMs / 1000)}`]),
    ];
    return [
        batteryWords,
        ...(processor.length === 0 ? [] : [`Processor: ${processor.join(", ")}.`]),
        ...(machine.cards.length === 0 ? [] : [`Graphics: ${machine.cards.map(cardWords).join("; ")}.`]),
    ];
};

// What the estimate splits and what it says of it: the time on the battery where there was any, else all of it.
interface Estimate {
    readonly column: string;
    readonly joules: ReadonlyMap<string, number>;
    readonly words: string;
}
const estimateOf = (steps: readonly IntenticOsUsageStep[]): Estimate | undefined => {
    const battery = onBattery(steps);
    const over = battery.length > 0 ? battery : steps;
    const joules = processorJoulesByPart(over);
    if (joules.size === 0) {
        return undefined;
    }
    const split = [...joules.values()].reduce((total, value) => total + value, 0);
    const given = battery.reduce((total, step) => total + (step.machine.batteryJoules ?? 0), 0);
    const rest =
        given > 0
            ? ` That is ${percent(split / given)} of what the battery gave; the rest went to the screen, graphics, radios, memory and disk, which no part is counted for.`
            : "";
    return {
        column: given > 0 ? "battery, estimated" : "energy, estimated",
        joules,
        words: `The ${given > 0 ? "battery" : "energy"} column is an estimate: what the processor took${given > 0 ? " on battery" : ""}, split by CPU time.${rest}`,
    };
};

const nameOf = (part: string, own: string | undefined): string => (part === own ? `${part} (this sandbox)` : part);

const partLines = (steps: readonly IntenticOsUsageStep[], total: IntenticOsUsageStep, own: string | undefined): string[] => {
    const cpu = total.parts.reduce((all, part) => all + cpuOf(part), 0);
    const byCpu = total.parts.toSorted((left, right) => right.cpuMs - left.cpuMs);
    const top = byCpu.slice(0, PARTS_SHOWN);
    const remaining = byCpu.slice(PARTS_SHOWN);
    const heavy = remaining.toSorted((left, right) => right.memory - left.memory).slice(0, MEMORY_PARTS_SHOWN);
    const heavySet = new Set(heavy);
    const shown = [...top, ...heavy];
    const rest = remaining.filter((part) => !heavySet.has(part));
    const estimate = estimateOf(steps);
    const graphics = shown.some((part) => (part.graphicsMs ?? 0) > 0);
    const rows = shown.map((part) => [
        nameOf(part.part, own),
        lasted(cpuOf(part) / 1000),
        percent(cpuOf(part) / Math.max(1, cpu)),
        `${sizeLabel(Math.max(0, part.memory))}${part.memoryPeak === undefined ? "" : ` (${sizeLabel(part.memoryPeak)})`}`,
        part.read === undefined && part.written === undefined ? "" : `${sizeLabel(part.read ?? 0)} / ${sizeLabel(part.written ?? 0)}`,
        part.received === undefined && part.sent === undefined ? "" : `${sizeLabel(part.received ?? 0)} / ${sizeLabel(part.sent ?? 0)}`,
        ...(graphics ? [part.graphicsMs === undefined ? "" : lasted(part.graphicsMs / 1000)] : []),
        ...(estimate === undefined ? [] : [wattHours(estimate.joules.get(part.part) ?? 0)]),
    ]);
    const head = [
        "part",
        "CPU",
        "of the CPU",
        "memory (peak)",
        "disk read / written",
        "network in / out",
        ...(graphics ? ["graphics"] : []),
        ...(estimate === undefined ? [] : [estimate.column]),
    ];
    const words = [
        ...(rest.length === 0
            ? []
            : [
                  `${rest.length} more parts took ${percent(rest.reduce((all, part) => all + cpuOf(part), 0) / Math.max(1, cpu))} of the CPU time together.`,
              ]),
        ...(shown.some((part) => part.part.startsWith("work/")) ? ["`work/…` is a sandbox's container, by the start of its id."] : []),
        ...(shown.some((part) => part.part === "unexplained") ? ["`unexplained` is what the machine used and no part accounts for."] : []),
        ...(estimate === undefined
            ? ["Nothing measured the processor's energy, so CPU time is the only hint at what drew the most, and an estimate at that."]
            : [estimate.words]),
    ];
    return ["Parts, the most CPU first:", ...table(head, rows), words.join(" ")];
};

const programLines = (programs: readonly IntenticOsProgramUsage[], own: string | undefined): string[] =>
    programs.length === 0
        ? []
        : [
              "Programs, the most CPU first:",
              ...table(
                  ["program", "part", "CPU", "memory (peak)", "at once", "ended"],
                  programs
                      .slice(0, PROGRAMS_SHOWN)
                      .map((usage) => [
                          usage.program,
                          nameOf(usage.part, own),
                          lasted(usage.cpuMs / 1000),
                          `${sizeLabel(usage.memory)} (${sizeLabel(usage.memoryPeak)})`,
                          String(usage.count),
                          String(usage.ended),
                      ]),
              ),
          ];

interface Versioned {
    readonly version: string;
    readonly step: IntenticOsUsageStep;
}

// Each version by the hour it was measured, so spans of different length can be held side by side.
const versionLines = (steps: readonly Versioned[], overall: IntenticOsUsageStep, own: string | undefined): string[] => {
    const versions = [...Map.groupBy(steps, ({ version }) => version)].slice(-VERSIONS_SHOWN);
    if (versions.length < 2) {
        return [];
    }
    const parts = overall.parts.toSorted((left, right) => right.cpuMs - left.cpuMs).slice(0, VERSION_PARTS_SHOWN);
    const rows = versions.flatMap(([version, all]) => {
        const its = all.map(({ step }) => step);
        const total = mergeSteps(its);
        if (total === undefined) {
            return [];
        }
        const { machine } = total;
        const hours = Math.max(total.seconds, 1) / HOUR_S;
        const cpuByPart = new Map(total.parts.map((usage) => [usage.part, usage.cpuMs] as const));
        return [
            [
                version,
                lasted(total.seconds),
                percent(cpuShare(total)),
                each(machine.wakes, total.seconds),
                sizeLabel(machine.memory),
                machine.packageJoules === undefined ? "" : watts(machine.packageJoules, packageSeconds(its)),
                machine.batteryJoules === undefined ? "" : watts(machine.batteryJoules, batterySeconds(its)),
                ...parts.map(({ part }) => `${((cpuByPart.get(part) ?? 0) / 1000 / hours).toFixed(1)} s`),
            ],
        ];
    });
    return [
        "Each version, the parts by CPU time in an hour:",
        ...table(
            ["version", "measured", "CPU", "wake-ups a second", "memory", "processor", "battery", ...parts.map(({ part }) => nameOf(part, own))],
            rows,
        ),
    ];
};

/** The length of the pieces a time is cut into: as asked, or as much longer as leaves no more than MOST_BUCKETS. */
export const bucketMs = ({ since, until, everyMs }: Pick<UsageQuestion, "since" | "until"> & { readonly everyMs: number }): number =>
    everyMs * Math.max(1, Math.ceil((until - since) / everyMs / MOST_BUCKETS));

const middleOf = (step: IntenticOsUsageStep): number => (step.at + step.until) / 2;

const timeLines = (steps: readonly IntenticOsUsageStep[], { since, until, everyMs, zone, own }: UsageQuestion): string[] => {
    if (everyMs === undefined) {
        return [];
    }
    const length = bucketMs({ since, until, everyMs });
    const buckets = [...Map.groupBy(steps, (step) => Math.floor((middleOf(step) - since) / length))].toSorted(([left], [right]) => left - right);
    const rows = buckets.flatMap(([at, all]) => {
        const total = mergeSteps(all);
        if (total === undefined) {
            return [];
        }
        const { machine, parts } = total;
        const cpu = parts.reduce((sum, part) => sum + cpuOf(part), 0);
        const [top] = parts.toSorted((left, right) => right.cpuMs - left.cpuMs);
        return [
            [
                wallClockIn(since + at * length, zone),
                lasted(total.seconds),
                percent(cpuShare(total)),
                top === undefined || cpu === 0 ? "" : `${nameOf(top.part, own)} ${percent(cpuOf(top) / cpu)}`,
                sizeLabel(machine.memory),
                machine.packageJoules === undefined ? "" : watts(machine.packageJoules, packageSeconds(all)),
                machine.batteryJoules === undefined
                    ? ""
                    : `${watts(machine.batteryJoules, batterySeconds(all))}${machine.batteryPercent === undefined ? "" : `, ${machine.batteryPercent} %`}`,
            ],
        ];
    });
    return [
        `Every ${lasted(length / 1000)}${length === everyMs ? "" : ` (${lasted(everyMs / 1000)} would be more than ${MOST_BUCKETS} rows)`}:`,
        ...table(["from", "measured", "CPU", "most of it", "memory", "processor", "battery"], rows),
    ];
};

const captureLines = (entries: readonly UsageEntry[], { since, until, zone }: UsageQuestion): string[] => {
    const captures = entries.flatMap((entry) => entry.captures).filter((capture) => capture.at >= since && capture.at < until);
    return captures.length === 0
        ? []
        : [
              `The system took a closer look, kept on the computer (\`ic os telemetry capture <number>\` prints one): ${captures
                  .slice(-CAPTURES_SHOWN)
                  .map(
                      (capture) =>
                          `${wallClockIn(capture.at, zone)} ${capture.why === "asked" ? "because somebody asked" : `for ${capture.why}`}${capture.part === undefined ? "" : ` in ${capture.part}`} (${capture.at})`,
                  )
                  .join("; ")}.`,
          ];
};

const storeLines = (entries: readonly UsageEntry[]): string[] => {
    const stores = entries.findLast((entry) => entry.stores !== undefined)?.stores;
    return stores === undefined
        ? []
        : [
              `Disk: ${sizeLabel(stores.free)} free of ${sizeLabel(stores.total)}. Docker holds ${sizeLabel(stores.images)} of images, ${sizeLabel(stores.buildCache)} of build cache, ${sizeLabel(stores.containers)} in containers and ${sizeLabel(stores.logs)} of logs.`,
          ];
};

/** The steps of these reports that lie in the time asked for: by their middle, or, when it is shorter than one, whichever it touches. */
const stepsWithin = (entries: readonly UsageEntry[], { since, until }: Pick<UsageQuestion, "since" | "until">): Versioned[] => {
    const all = entries.flatMap((entry) => entry.steps.map((step) => ({ version: step.version ?? entry.version, step })));
    const inside = all.filter(({ step }) => middleOf(step) >= since && middleOf(step) < until);
    return inside.length > 0 ? inside : all.filter(({ step }) => step.until > since && step.at < until);
};

/** The answer in words, or undefined when none of these reports says anything of that time. */
export const usageAnswer = (entries: readonly UsageEntry[], question: UsageQuestion): string | undefined => {
    const versioned = stepsWithin(entries, question);
    const steps = versioned.map(({ step }) => step);
    const total = mergeSteps(steps);
    if (total === undefined) {
        return undefined;
    }
    const versions = [...new Set(versioned.map(({ version }) => version))];
    const sections = [programLines(programsOf(entries, question), question.own), versionLines(versioned, total, question.own), timeLines(steps, question)];
    return [
        spanLine(question, total, versions),
        "",
        machineLine(total),
        ...energyLines(steps, total),
        ...storeLines(entries),
        ...captureLines(entries, question),
        "",
        ...partLines(steps, total, question.own),
        ...sections.flatMap((lines) => (lines.length === 0 ? [] : ["", ...lines])),
    ].join("\n");
};
