import type { IntenticOsPartUsage, IntenticOsUsage, IntenticOsUsageStep } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { groupsOf, type Names, type PartGroup } from "./usageParts";
import { partsTogether, type Whole } from "./usageSums";

// WHAT CAN BE USED UP, AND WHO USED IT: the six measures System settings shows, how much of each every part had, and the
// list of them, heaviest first. The parts and what belongs to none always add up to the whole. Pure.

export const MEASURES = [`processor`, `memory`, `graphics`, `disk`, `network`, `battery`] as const;
export type Measure = (typeof MEASURES)[number];

/** Those this computer has figures for: a graphics card that says how busy it is or that it is off, a battery. */
export const measuresHere = ({ machine }: Whole): readonly Measure[] =>
    MEASURES.filter((measure) =>
        measure === `graphics` ? machine.cards.length > 0 : measure === `battery` ? machine.batteryPercent !== undefined : true,
    );

/** Of a part's memory, the copies of files that are given back when something else needs the room. */
export const cacheOf = (part: IntenticOsPartUsage): number =>
    Math.min(Math.max(0, part.memory), part.cache ?? (part.part === `kernel/files` ? part.memory : 0));
export const heldOf = (part: IntenticOsPartUsage): number => part.memory - cacheOf(part);
/** What all of it holds and cannot give back. */
export const memoryHeld = ({ machine, parts }: Pick<Whole, `machine` | `parts`>): number =>
    Math.max(0, machine.memory - parts.reduce((sum, part) => sum + cacheOf(part), 0));

const both = (one: number | undefined, other: number | undefined): number | undefined =>
    one === undefined && other === undefined ? undefined : (one ?? 0) + (other ?? 0);

const OWN: Readonly<Record<Exclude<Measure, `battery`>, (part: IntenticOsPartUsage) => number | undefined>> = {
    processor: (part) => part.cpuMs,
    memory: heldOf,
    graphics: (part) => part.graphicsMs,
    disk: (part) => both(part.read, part.written),
    network: (part) => both(part.received, part.sent),
};

/** Who a measure went to, by part, and what of it went to none. */
export interface Shares {
    readonly of: ReadonlyMap<string, number>;
    /** Below zero where the parts add up to more than the whole; undefined where nothing says. */
    readonly rest: number | undefined;
}

const TOTAL: Readonly<Record<`disk` | `network`, (machine: Whole[`machine`]) => number>> = {
    disk: (machine) => machine.read + machine.written,
    network: (machine) => machine.received + machine.sent,
};

const measured = ({ machine, parts }: Whole, measure: Exclude<Measure, `battery`>): Shares => {
    const of = new Map<string, number>();
    let rest: number | undefined;
    for (const part of parts) {
        const amount = OWN[measure](part);
        if (amount === undefined) {
            continue;
        }
        if (part.part === `unexplained`) {
            rest = amount;
        } else {
            of.set(part.part, amount);
        }
    }
    if (rest === undefined && of.size > 0 && (measure === `disk` || measure === `network`)) {
        rest = TOTAL[measure](machine) - [...of.values()].reduce((sum, amount) => sum + amount, 0);
    }
    return { of, rest };
};

/* THE BATTERY has one counter for all of the computer. The processor and the graphics cards have their own, and those are
   shared out by how busy each part kept them; what is left is the screen, the drives and the radios. Only of the steps on
   battery: on mains nothing is taken from it. */
const drained = (steps: readonly IntenticOsUsageStep[]): Shares => {
    const of = new Map<string, number>();
    let rest: number | undefined;
    const shareOut = (parts: readonly IntenticOsPartUsage[], joules: number, by: (part: IntenticOsPartUsage) => number): number => {
        const busy = parts.map((part) => [part.part, part.part === `unexplained` ? 0 : Math.max(0, by(part))] as const);
        const all = busy.reduce((sum, [, amount]) => sum + amount, 0);
        if (all === 0) {
            return 0;
        }
        for (const [part, amount] of busy) {
            of.set(part, (of.get(part) ?? 0) + (joules * amount) / all);
        }
        return joules;
    };
    for (const { machine, parts } of steps) {
        const { batteryJoules } = machine;
        if (batteryJoules === undefined) {
            continue;
        }
        // A step may have begun on mains, when the processor used more than the battery gave.
        const processor = Math.min(batteryJoules, machine.packageJoules ?? 0);
        const cards = Math.min(
            batteryJoules - processor,
            machine.cards.reduce((sum, card) => sum + (card.joules ?? 0), 0),
        );
        const shared =
            shareOut(parts, processor, (part) => part.cpuMs) + shareOut(parts, cards, (part) => part.graphicsMs ?? 0);
        rest = (rest ?? 0) + batteryJoules - shared;
    }
    of.delete(`unexplained`);
    return { of, rest };
};

export const sharesOf = (whole: Whole, steps: readonly IntenticOsUsageStep[], measure: Measure): Shares =>
    measure === `battery` ? drained(steps) : measured(whole, measure);

/** One line of the list. */
export interface UsageRow extends PartGroup {
    /** What it had of the measure: milliseconds, bytes or joules. */
    readonly amount: number;
    /** How far its bar reaches, 0 to 1, of the longest; `held` is where the part of its memory it cannot give back ends. */
    readonly bar: number;
    readonly held?: number;
    /** All its parts as one. */
    readonly sum: IntenticOsPartUsage;
    /** What each part had of the measure, by its name. */
    readonly of: ReadonlyMap<string, number>;
}

/** Everyone who had some of `measure`, heaviest first, and last what belongs to no part. */
export const rowsOf = (whole: Whole, steps: readonly IntenticOsUsageStep[], measure: Measure, names: Names): readonly UsageRow[] => {
    const { of, rest } = sharesOf(whole, steps, measure);
    const rows = groupsOf(whole.parts, names).flatMap((group) => {
        const sum = partsTogether(group.parts.map((part) => ({ ...part, cache: cacheOf(part) })));
        const amount = group.family === `unexplained` ? rest : group.parts.reduce((all, part) => all + (of.get(part.part) ?? 0), 0);
        // Only what belongs to none can be less than nothing.
        if (sum === undefined || amount === undefined || amount === 0 || (amount < 0 && group.family !== `unexplained`)) {
            return [];
        }
        const parts = [...group.parts].sort((one, other) => (of.get(other.part) ?? 0) - (of.get(one.part) ?? 0));
        return [{ ...group, parts, sum, of, amount, reach: measure === `memory` ? Math.max(amount, sum.memory) : amount }];
    });
    // Nothing among the parts says it for a measure only this page closes the books of.
    const closed = rows.some((row) => row.family === `unexplained`) || rest === undefined || rest === 0;
    const every = closed
        ? rows
        : [...rows, { key: `unexplained`, family: `unexplained` as const, parts: [], sum: { part: `unexplained`, cpuMs: 0, memory: 0 }, of, amount: rest, reach: rest }];
    const longest = Math.max(...every.map((row) => row.reach), 0) || 1;
    return every
        .map(({ reach, ...row }) => ({
            ...row,
            bar: Math.max(0, reach) / longest,
            ...(measure === `memory` ? { held: Math.max(0, row.amount) / longest } : {}),
        }))
        .sort((one, other) => Number(one.family === `unexplained`) - Number(other.family === `unexplained`) || other.amount - one.amount);
};

/** What a line of the list is made of. */
export interface UsageLine {
    readonly name: string;
    /** How many of a program ran at once, at most. */
    readonly count?: number;
    /** What it had of the measure. Of a program only the processor and the memory are known. */
    readonly amount: number;
    readonly cpuMs: number;
    readonly memory: number;
}

/** A program the system does not know: said of the only one in a sandbox, it tells nobody anything. */
const NAMELESS = `another program`;

/** The parts it stands for, or for a single one the programs that ran in it, heaviest first by the measure of the list. */
export const linesOf = ({ parts, of }: UsageRow, { programs }: Pick<IntenticOsUsage, `programs`>, measure: Measure): readonly UsageLine[] => {
    if (parts.length > 1) {
        return parts.map((part) => ({ name: part.part, amount: of.get(part.part) ?? 0, cpuMs: part.cpuMs, memory: heldOf(part) }));
    }
    const lines = programs
        .filter(({ part }) => part === parts[0]?.part)
        .map(({ program, count, cpuMs, memory }) => ({ name: program, count, amount: measure === `memory` ? memory : cpuMs, cpuMs, memory }))
        .sort((one, other) => other.amount - one.amount);
    return lines.every(({ name }) => name === NAMELESS) ? [] : lines;
};
