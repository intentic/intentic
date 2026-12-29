// <LineChart>'s geometry, apart from the component so it is tested without one. Everything is a percentage of the plot,
// so the drawing needs no measuring and follows its box.

export interface LineSeries {
    readonly name: string;
    /** One per place on x; null where there is none. */
    readonly values: readonly (number | null)[];
}

export interface LineScale {
    readonly min: number;
    readonly max: number;
    readonly ticks: readonly number[];
}

const STEPS = [1, 2, 2.5, 5, 10];
const TICKS = 4;

// Counted in steps and rounded once, so no tick reads 0.30000000000000004.
const ticksOf = (first: number, last: number, step: number): number[] =>
    Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12)));
const roundStep = (span: number, ticks: number): number => {
    const rough = span / ticks;
    const power = 10 ** Math.floor(Math.log10(rough));
    return power * (STEPS.find((candidate) => candidate * power >= rough * 0.999) ?? 10);
};

/** The axis of a measure that has a limit: all of it, however little of it the values take, with ticks in round steps. */
export const limitScale = ([min, max]: readonly [number, number], ticks = TICKS): LineScale => {
    const step = roundStep(max - min, ticks);
    return { min, max, ticks: ticksOf(Math.ceil(min / step - 1e-9), Math.floor(max / step + 1e-9), step) };
};

/** An axis over `values` in round steps. It starts at zero unless they all lie well away from it. */
export const lineScale = (values: readonly number[], most = TICKS): LineScale => {
    const [low, high] = values.reduce(
        ([min, max], value) => [Math.min(min, value), Math.max(max, value)],
        [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
    );
    if (!Number.isFinite(low) || !Number.isFinite(high)) {
        return { min: 0, max: 1, ticks: [0, 1] };
    }
    const from = low >= 0 && low < high * 0.7 ? 0 : low;
    // One value all along still has a line to draw, across the middle.
    const [bottom, top] = from === high ? [from - (Math.abs(from) || 1) / 2, high + (Math.abs(high) || 1) / 2] : [from, high];
    const step = roundStep(top - bottom, most);
    const ticks = ticksOf(Math.floor(bottom / step + 1e-9), Math.ceil(top / step - 1e-9), step);
    return { min: ticks[0] ?? 0, max: ticks.at(-1) ?? 1, ticks };
};

export const leftOf = (index: number, places: number): number => (places < 2 ? 50 : (index / (places - 1)) * 100);
export const topOf = (value: number, { min, max }: LineScale): number => 100 - ((value - min) / (max - min)) * 100;

/** A line's path, broken where it has no value; one with none on either side of it is a dot. */
export const linePath = (values: readonly (number | null)[], scale: LineScale): string => {
    let isDrawing = false;
    return values
        .map((value, index) => {
            if (value === null) {
                isDrawing = false;
                return ``;
            }
            const point = `${leftOf(index, values.length).toFixed(3)} ${topOf(value, scale).toFixed(3)}`;
            const isAlone = !isDrawing && (values[index + 1] ?? null) === null;
            const said = isDrawing ? `L${point}` : `M${point}${isAlone ? `L${point}` : ``}`;
            isDrawing = true;
            return said;
        })
        .join(``);
};

// What a row of labels under the plot has room for on the narrowest screen, in letters.
const ROOM = 48;
/** Which places on x say their name: the last one, and evenly back from it as many as fit in `room` letters. */
export const labelledPlaces = (x: readonly string[], room = ROOM): readonly number[] => {
    const longest = Math.max(...x.map((name) => name.length), 1);
    const most = Math.max(2, Math.min(6, Math.floor(room / (longest + 2))));
    const step = Math.max(1, Math.ceil((x.length - 1) / (most - 1)));
    return Array.from({ length: Math.floor(Math.max(0, x.length - 1) / step) + 1 }, (_, index) => x.length - 1 - index * step).toReversed();
};
