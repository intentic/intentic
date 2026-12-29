import type { IntenticOsUsageStep } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import type { LineSeries } from "@intentic/ui/line-chart";
import { formatPercent } from "@intentic/ui/format";
import { type Measure, memoryHeld, sharesOf } from "./usageMeasures";
import { wholeOf } from "./usageSums";

// A MEASURE OVER THE TIME SHOWN: all of the computer, and beside it the line of the list that is open, so "what was that at
// three in the morning" is answered by opening the likely ones. A step this computer was off or asleep for is a gap. Pure.

export interface Drawing {
    readonly series: readonly LineSeries[];
    readonly unit: string;
    /** The least and the most it can be, where there is a most. */
    readonly limit?: readonly [number, number];
}

const UNITS = [`B`, `KB`, `MB`, `GB`, `TB`] as const;
const BINARY = [`B`, `KiB`, `MiB`, `GiB`, `TiB`] as const;
const stepsUp = (most: number): number => Math.min(UNITS.length - 1, most < 1024 ? 0 : Math.floor(Math.log(most) / Math.log(1024)));

// The sign as the reader's language writes it, "%" or " %".
const percentSign = (): string => formatPercent(1, 0).replace(`1`, ``);
// As exact as the list says it, which is more than a line of this height shows.
const short = (value: number | null): number | null => (value === null ? null : Number(value.toFixed(value < 10 ? 1 : 0)));
const scaled = (series: readonly LineSeries[], by: number): LineSeries[] =>
    series.map((line) => ({ ...line, values: line.values.map((value) => short(value === null ? null : value / by)) }));
const mostOf = (series: readonly LineSeries[]): number => Math.max(0, ...series.flatMap(({ values }) => values.map((value) => value ?? 0)));

export interface OpenLine {
    readonly name: string;
    readonly parts: ReadonlySet<string>;
}

/** What all of the computer did of `measure` in a step, in the chart's own terms. */
const levelOf = (step: IntenticOsUsageStep, measure: Exclude<Measure, `graphics`>): number | null => {
    const { machine, seconds } = step;
    if (seconds <= 0) {
        return null;
    }
    switch (measure) {
        case `processor`:
            return machine.cpuMs / (seconds * 10 * machine.processors);
        case `memory`:
            return memoryHeld(step);
        case `disk`:
            return (machine.read + machine.written) / seconds;
        case `network`:
            return (machine.received + machine.sent) / seconds;
        case `battery`:
            return machine.batteryPercent ?? null;
    }
};

const partLevel = (step: IntenticOsUsageStep, measure: Exclude<Measure, `battery`>, parts: ReadonlySet<string>): number | null => {
    const whole = wholeOf([step]);
    if (whole === undefined) {
        return null;
    }
    const { of, rest } = sharesOf(whole, [step], measure);
    const amount = [...parts].reduce((sum, part) => sum + (part === `unexplained` ? Math.max(0, rest ?? 0) : (of.get(part) ?? 0)), 0);
    switch (measure) {
        case `processor`:
            return amount / (whole.seconds * 10 * whole.machine.processors);
        case `graphics`:
            return amount / (whole.seconds * 10);
        case `memory`:
            return amount;
        default:
            return amount / whole.seconds;
    }
};

/** `total` names the line for all of the computer, `cardOf` a graphics card's. */
export const drawingOf = (
    steps: readonly IntenticOsUsageStep[],
    measure: Measure,
    words: { readonly total: string; readonly cardOf: (card: string) => string },
    open?: OpenLine,
): Drawing => {
    // A battery's level is not anybody's: what each took of it is the list's.
    const line: LineSeries[] =
        open === undefined || measure === `battery` ? [] : [{ name: open.name, values: steps.map((step) => partLevel(step, measure, open.parts)) }];
    if (measure === `graphics`) {
        const cards = [...new Set(steps.flatMap(({ machine }) => machine.cards.filter((card) => card.busyMs !== undefined).map((card) => card.card)))];
        const series = cards.map((card) => ({
            name: words.cardOf(card),
            values: steps.map(({ machine, seconds }) => {
                const busy = machine.cards.find((each) => each.card === card)?.busyMs;
                return seconds <= 0 ? null : (busy ?? 0) / (seconds * 10);
            }),
        }));
        return { series: scaled([...series, ...line], 1), unit: percentSign() };
    }
    const series = [{ name: words.total, values: steps.map((step) => levelOf(step, measure)) }, ...line];
    switch (measure) {
        case `processor`:
            return { series: scaled(series, 1), unit: percentSign() };
        case `battery`:
            return { series: scaled(series, 1), unit: percentSign(), limit: [0, 100] };
        case `memory`: {
            const total = Math.max(0, ...steps.map(({ machine }) => machine.memoryTotal));
            const up = stepsUp(total);
            return { series: scaled(series, 1024 ** up), unit: ` ${BINARY[up]}`, ...(total > 0 ? { limit: [0, total / 1024 ** up] as const } : {}) };
        }
        default: {
            const up = stepsUp(mostOf(series));
            return { series: scaled(series, 1024 ** up), unit: ` ${UNITS[up]}/s` };
        }
    }
};

/** The highest of the steps' means, in percent; undefined where nothing was measured. */
export const busiestOf = (steps: readonly IntenticOsUsageStep[]): number | undefined => {
    const levels = steps.map((step) => levelOf(step, `processor`)).filter((level) => level !== null);
    return levels.length === 0 ? undefined : Math.max(...levels);
};

/** A step longer than this is not now. */
const NOW_MS = 5 * 60_000;
/** How busy the processor is as of the last step, in percent; undefined where the steps are too long to say. */
export const busyNow = (steps: readonly IntenticOsUsageStep[]): number | undefined => {
    const last = steps.at(-1);
    return last === undefined || last.until - last.at > NOW_MS ? undefined : (levelOf(last, `processor`) ?? undefined);
};
