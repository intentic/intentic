import type { IntenticOsUsage } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { memoryHeld } from "./usageMeasures";
import type { Whole } from "./usageSums";

// WHETHER SOMETHING IS WRONG, for the line over the figures: what ran short over the time shown, worst first. The system
// looks closer by itself when a part strays far from its own week (`captures`), which no fixed limit here could tell, so a
// closer look counts too where no figure already says the same. Pure.

export type Why = IntenticOsUsage[`captures`][number][`why`];

export type Trouble =
    /** Nearly full: how much of how much, or how much is left. */
    | { readonly kind: `memory`; readonly used: number; readonly total: number }
    | { readonly kind: `disk`; readonly free: number }
    /** Programs stood still for want of it, this long. */
    | { readonly kind: `memoryWaits`; readonly seconds: number }
    /** The processor held itself back, this long. */
    | { readonly kind: `heat`; readonly seconds: number }
    /** The processor had hardly a moment free: 0 to 1. */
    | { readonly kind: `processor`; readonly share: number }
    /** Belongs to no part, or the parts add up to that much too much: a share of the processor, bytes of memory. */
    | { readonly kind: `unexplained`; readonly processor?: number; readonly memory?: number }
    /** The system looked closer at a moment none of the above says. */
    | { readonly kind: `looked`; readonly why: Exclude<Why, `asked`>; readonly at: number };

const FULL = 0.9;
const BUSY = 0.85;
/** Of a disk, how little free is little. */
const LEFT = 0.08;
/** Of the time, waiting for memory or slowed by heat: under it a start or one large build does it. */
const WAITING = 0.05;
const HOT = 0.01;
/** What belongs to no part is a line in the list; past this share it is a fault in the counting, or something hiding. */
const UNEXPLAINED = 0.1;
/** Of all the processor could do: a tenth of next to nothing is nothing. */
const WORTH_SAYING = 0.01;

const COVERS: Readonly<Record<Exclude<Why, `asked`>, readonly Trouble[`kind`][]>> = {
    memory: [`memory`, `memoryWaits`],
    processor: [`processor`],
    heat: [`heat`],
    unexplained: [`unexplained`],
};

const strays = ({ machine, parts, seconds }: Whole): Trouble | undefined => {
    const stray = parts.find((part) => part.part === `unexplained`);
    if (stray === undefined) {
        return undefined;
    }
    const processor = Math.abs(stray.cpuMs) / (seconds * 1000 * machine.processors);
    const memory = Math.abs(stray.memory);
    const isBusy = Math.abs(stray.cpuMs) >= UNEXPLAINED * machine.cpuMs && processor >= WORTH_SAYING;
    const isLarge = memory >= UNEXPLAINED * machine.memoryTotal;
    return isBusy || isLarge ? { kind: `unexplained`, ...(isBusy ? { processor } : {}), ...(isLarge ? { memory } : {}) } : undefined;
};

export const troublesOf = ({ stores, captures }: Pick<IntenticOsUsage, `stores` | `captures`>, whole: Whole): readonly Trouble[] => {
    const { machine, seconds } = whole;
    const used = memoryHeld(whole);
    const waited = machine.waited.memoryMs / 1000;
    const slowed = (machine.throttledMs ?? 0) / 1000;
    const busy = machine.cpuMs / (seconds * 1000 * machine.processors);
    const stray = strays(whole);
    const found: Trouble[] = [
        ...(used >= FULL * machine.memoryTotal ? [{ kind: `memory` as const, used, total: machine.memoryTotal }] : []),
        ...(waited >= WAITING * seconds ? [{ kind: `memoryWaits` as const, seconds: waited }] : []),
        ...(stores !== undefined && stores.free < LEFT * stores.total ? [{ kind: `disk` as const, free: stores.free }] : []),
        ...(slowed >= HOT * seconds ? [{ kind: `heat` as const, seconds: slowed }] : []),
        ...(busy >= BUSY ? [{ kind: `processor` as const, share: busy }] : []),
        ...(stray === undefined ? [] : [stray]),
    ];
    const said = new Set(found.map(({ kind }) => kind));
    // The newest of each cause.
    const looks = [...captures].sort((one, other) => other.at - one.at).flatMap(({ why, at }): Trouble[] => {
        if (why === `asked` || at < whole.at || COVERS[why].some((kind) => said.has(kind))) {
            return [];
        }
        COVERS[why].forEach((kind) => said.add(kind));
        return [{ kind: `looked`, why, at }];
    });
    return [...found, ...looks];
};
