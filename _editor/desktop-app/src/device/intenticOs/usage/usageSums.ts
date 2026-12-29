import type { IntenticOsPartUsage, IntenticOsUsageStep } from "@intentic/sandbox-contract/schemas/intentic-os-usage";

// ONE STEP OF ALL THE TIME ASKED FOR, summed from the steps of a chart: the base answers for either, and asking twice would
// make it count twice. Amounts add up; what is a level (memory, a temperature) is the mean of the time it was measured, or
// the highest. Pure.

type Machine = IntenticOsUsageStep[`machine`];
type Card = Machine[`cards`][number];

/** All of a span, as one step of it. */
export interface Whole {
    readonly at: number;
    /** How much of it was measured: this computer on, and awake. */
    readonly seconds: number;
    readonly machine: Machine;
    /** By name, in no order. */
    readonly parts: readonly IntenticOsPartUsage[];
}

type Known = number | undefined;

const added = (one: Known, other: Known): Known => (one === undefined ? other : other === undefined ? one : one + other);
const highest = (one: Known, other: Known): Known => (one === undefined ? other : other === undefined ? one : Math.max(one, other));

// A field nobody measured stays missing: "not measured" is not nothing.
const known = <Fields extends Readonly<Record<string, unknown>>>(fields: Fields): Fields =>
    // SAFETY: only fields holding undefined go, and every field that may be undefined is optional where this is used.
    Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Fields;

const waited = (one: Machine[`waited`], other: Machine[`waited`]): Machine[`waited`] => ({
    cpuMs: one.cpuMs + other.cpuMs,
    memoryMs: one.memoryMs + other.memoryMs,
    diskMs: one.diskMs + other.diskMs,
});

/** `part` with its levels as they weigh in a mean over `total` seconds, `seconds` of which they held. */
const weighed = (part: IntenticOsPartUsage, share: number): IntenticOsPartUsage => ({
    ...part,
    memory: part.memory * share,
    ...(part.cache === undefined ? {} : { cache: part.cache * share }),
});

const partsAdded = (one: IntenticOsPartUsage, other: IntenticOsPartUsage): IntenticOsPartUsage =>
    known({
        part: one.part,
        cpuMs: one.cpuMs + other.cpuMs,
        memory: one.memory + other.memory,
        memoryPeak: highest(one.memoryPeak, other.memoryPeak),
        cache: added(one.cache, other.cache),
        read: added(one.read, other.read),
        written: added(one.written, other.written),
        received: added(one.received, other.received),
        sent: added(one.sent, other.sent),
        waited: one.waited === undefined ? other.waited : other.waited === undefined ? one.waited : waited(one.waited, other.waited),
        graphicsMs: added(one.graphicsMs, other.graphicsMs),
        wakes: added(one.wakes, other.wakes),
    });

const cardsAdded = (one: readonly Card[], other: readonly Card[]): Card[] => {
    const cards = new Map(one.map((card) => [card.card, card]));
    for (const card of other) {
        const before = cards.get(card.card);
        cards.set(
            card.card,
            before === undefined
                ? card
                : known({
                      card: card.card,
                      onSeconds: before.onSeconds + card.onSeconds,
                      busyMs: added(before.busyMs, card.busyMs),
                      memory: highest(before.memory, card.memory),
                      joules: added(before.joules, card.joules),
                      celsius: highest(before.celsius, card.celsius),
                  }),
        );
    }
    return [...cards.values()];
};

const machinesAdded = (one: Machine, other: Machine): Machine =>
    known({
        // What it has is what it had last: memory added, or a virtual machine given more.
        processors: other.processors,
        memoryTotal: other.memoryTotal,
        cpuMs: one.cpuMs + other.cpuMs,
        memory: one.memory + other.memory,
        read: one.read + other.read,
        written: one.written + other.written,
        received: one.received + other.received,
        sent: one.sent + other.sent,
        waited: waited(one.waited, other.waited),
        wakes: one.wakes + other.wakes,
        packageJoules: added(one.packageJoules, other.packageJoules),
        batteryJoules: added(one.batteryJoules, other.batteryJoules),
        batteryPercent: other.batteryPercent ?? one.batteryPercent,
        celsius: highest(one.celsius, other.celsius),
        throttledMs: added(one.throttledMs, other.throttledMs),
        cards: cardsAdded(one.cards, other.cards),
    });

/**
 * Several parts as one, under the first one's name: a line of the list that stands for all of them. What they held at most
 * goes: each had its own moment of it, so of all together nobody knows.
 */
export const partsTogether = (parts: readonly IntenticOsPartUsage[]): IntenticOsPartUsage | undefined => {
    const [first, ...others] = parts;
    if (first === undefined || others.length === 0) {
        return first;
    }
    const { memoryPeak: _, ...sum } = others.reduce(partsAdded, first);
    return sum;
};

/** Every step as one; undefined while nothing was measured in any. */
export const wholeOf = (steps: readonly IntenticOsUsageStep[]): Whole | undefined => {
    const measured = steps.filter((step) => step.seconds > 0);
    const [first] = measured;
    const seconds = measured.reduce((sum, step) => sum + step.seconds, 0);
    if (first === undefined) {
        return undefined;
    }
    const parts = new Map<string, IntenticOsPartUsage>();
    let machine: Machine | undefined;
    for (const step of measured) {
        const share = step.seconds / seconds;
        const own = { ...step.machine, memory: step.machine.memory * share };
        machine = machine === undefined ? own : machinesAdded(machine, own);
        for (const part of step.parts) {
            const before = parts.get(part.part);
            const now = weighed(part, share);
            parts.set(part.part, before === undefined ? now : partsAdded(before, now));
        }
    }
    return { at: first.at, seconds, machine: machine ?? first.machine, parts: [...parts.values()] };
};
