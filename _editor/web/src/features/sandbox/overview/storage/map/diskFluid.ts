// The part of a tile that can go now, standing in it like a liquid: a flat fill whose top edge is one long, low wave.
// The wave swings about the level the figure sets, so the fill takes the share of the tile that can go. Pure, in pixels.

export interface FluidRoom {
    readonly width: number;
    readonly height: number;
    /** The part of the tile that can go, 0 to 1. */
    readonly share: number;
    /** One rem in pixels: the wave follows the interface scale, like the words it runs between. */
    readonly rem: number;
    /** Where along the wave this tile starts, 0 to 1, so tiles side by side do not wave in step. */
    readonly phase: number;
}

const LENGTH = 9;
const SWELL = 0.2;
// The least of a fill worth drawing: below this it would be a line.
const SHALLOW = 0.3;
const STEPS = 8;

const fixed = (value: number): string => value.toFixed(1);

const standing = ({ height, share, rem }: Pick<FluidRoom, "height" | "share" | "rem">): { readonly level: number; readonly swell: number } => {
    const depth = Math.min(height, Math.max(height * share, SHALLOW * rem));
    const swell = Math.min(SWELL * rem, depth * 0.4);
    // Full to the brim still shows its wave, just under the rim.
    return { level: Math.max(height - depth, swell), swell };
};

/** The stretch of the tile's height the edge passes through, from its top: what words had better keep clear of. */
export const fluidBand = (room: Pick<FluidRoom, "height" | "share" | "rem">): { readonly from: number; readonly to: number } => {
    const { level, swell } = standing(room);
    return { from: level - swell, to: level + swell };
};

/** The fill's outline as an SVG path: a sine drawn in curves that share their slope at every joint. */
export const fluidPath = (room: FluidRoom): string => {
    const { level, swell } = standing(room);
    const length = LENGTH * room.rem;
    const step = length / STEPS;
    const turn = (x: number): number => 2 * Math.PI * (x / length + room.phase);
    const at = (x: number): number => level + swell * Math.sin(turn(x));
    const rise = (x: number): number => ((swell * 2 * Math.PI) / length) * Math.cos(turn(x)) * (step / 3);
    const curves = Array.from({ length: Math.ceil(room.width / step) }, (_, index) => {
        const from = index * step;
        const to = from + step;
        return `C${fixed(from + step / 3)} ${fixed(at(from) + rise(from))} ${fixed(to - step / 3)} ${fixed(at(to) - rise(to))} ${fixed(to)} ${fixed(at(to))}`;
    });
    return `M0 ${fixed(at(0))}${curves.join(``)}V${fixed(room.height)}H0Z`;
};
