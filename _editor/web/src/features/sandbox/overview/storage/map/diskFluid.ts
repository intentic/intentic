// The part of a tile that can go now, drawn as a liquid standing in it (DiskFluid.vue). Its surface is a swell that
// repeats every `period`, drawn one period wider than the tile, so sliding it by one period lands on the same picture and
// the drift has no seam. The surface is seen from a little above: its near edge and its far one, the plane between them
// lit. Both swing about the level the figure sets, so the liquid takes the share of the tile that can go, however it
// moves. Pure, in pixels, so it is tested without a layout.

export interface FluidRoom {
    readonly width: number;
    readonly height: number;
    /** The part of the tile that can go, 0 to 1. */
    readonly share: number;
    /** One rem in pixels: the swell follows the interface scale, like the words it runs between. */
    readonly rem: number;
    /** Where along its swell this tile starts, 0 to 1, so tiles side by side do not wave in step. */
    readonly phase: number;
    /** How far across the tile's words reach: bubbles keep past them, where one cannot pass for a mark in the text. */
    readonly words: number;
}

export interface FluidShape {
    /** Everything the liquid covers, its far edge included: what the words on it are clipped to. */
    readonly outline: string;
    /** The liquid under its near edge, and that edge alone. */
    readonly body: string;
    readonly surface: string;
    readonly period: number;
    /** From the tile's top to the surface at rest. */
    readonly level: number;
}

const LENGTH = 11;
const SWELL = 0.2;
// Half the surface's depth as seen, from its middle to either edge.
const PLANE = 0.15;
// The least of a liquid worth drawing: below this it would be a line.
const SHALLOW = 0.3;
const STEPS = 8;
const TURN = 2 * Math.PI;

const fixed = (value: number): string => value.toFixed(1);

type FluidStand = Pick<FluidRoom, "height" | "share" | "rem">;

const standing = ({ height, share, rem }: FluidStand): { readonly level: number; readonly swell: number; readonly plane: number } => {
    const depth = Math.min(height, Math.max(height * share, SHALLOW * rem));
    const swell = Math.min(SWELL * rem, depth * 0.3);
    // Full to the brim still shows its surface, just under the rim.
    return { level: Math.max(height - depth, swell), swell, plane: Math.min(PLANE * rem, depth * 0.25) };
};

/** The stretch of the tile's height its surface ever passes over, from its top: what words had better keep clear of. */
export const fluidBand = (stand: FluidStand): { readonly from: number; readonly to: number } => {
    const { level, swell, plane } = standing(stand);
    return { from: level - plane - swell, to: level + plane + swell };
};

export const fluidShape = ({ width, height, share, rem, phase }: FluidRoom): FluidShape => {
    const { level, swell, plane } = standing({ height, share, rem });
    const period = Math.max(3, Math.min(LENGTH, (width / rem) * 0.9)) * rem;
    const step = period / STEPS;
    const across = Math.ceil((width + period) / step);
    // A sine with a little of its own octave in it, joined by curves that share their slope at every joint.
    const edge = (middle: number, from: number): string => {
        const first = (x: number): number => TURN * (x / period + from);
        const second = (x: number): number => TURN * ((2 * x) / period + 2.7 * from + 0.2);
        const at = (x: number): number => middle + swell * (0.86 * Math.sin(first(x)) + 0.14 * Math.sin(second(x)));
        const slope = (x: number): number => (swell * TURN * (0.86 * Math.cos(first(x)) + 0.28 * Math.cos(second(x)))) / period;
        const curve = Array.from({ length: across }, (_, index) => {
            const x = index * step;
            const next = x + step;
            return `C${fixed(x + step / 3)} ${fixed(at(x) + (slope(x) * step) / 3)} ${fixed(next - step / 3)} ${fixed(at(next) - (slope(next) * step) / 3)} ${fixed(next)} ${fixed(at(next))}`;
        });
        return `M0 ${fixed(at(0))}${curve.join(``)}`;
    };
    const closed = (line: string): string => `${line}V${fixed(height)}H0Z`;
    const surface = edge(level + plane, phase);
    const body = closed(surface);
    return { outline: `${body}${closed(edge(level - plane, phase + 0.42))}`, body, surface, period, level };
};

export interface FluidBubble {
    /** From the tile's left, and across, in pixels. */
    readonly left: number;
    readonly size: number;
    /** Seconds from the foot to the surface, and how far into that it is while the liquid rests. */
    readonly rise: number;
    readonly into: number;
}

// Below this depth, in rems, a bubble has nowhere to rise.
const DEEP = 1.75;
// The strip clear of the words that is wide enough for one, and what it keeps from either side of it.
const NARROW = 0.75;
const BESIDE = 0.375;
const SIZES = [0.22, 0.36, 0.16, 0.28, 0.42, 0.2] as const;

export const fluidBubbles = ({ width, height, share, rem, phase, words }: FluidRoom): readonly FluidBubble[] => {
    const depth = (height * share) / rem;
    const clear = (width - words) / rem - 2 * BESIDE;
    if (depth < DEEP || clear < NARROW) {
        return [];
    }
    const count = Math.min(SIZES.length, 1 + Math.floor((depth * clear) / 6));
    // Spread by the golden ratio, which leaves no two of a handful near each other.
    const spread = (index: number, by: number): number => ((index + 1) * by + phase) % 1;
    return SIZES.slice(0, count).map((size, index) => {
        const rise = 4 + depth * 0.5 + 3 * spread(index, 0.755);
        return { left: words + rem * (BESIDE + spread(index, 0.618) * (clear - size)), size: size * rem, rise, into: rise * (0.15 + 0.7 * spread(index, 0.382)) };
    });
};
