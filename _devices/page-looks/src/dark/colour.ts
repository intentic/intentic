// COLOUR AS THE EYE SEES IT: sRGB to OKLCH and back. The curves (curves.ts) move lightness and leave the hue, which only
// means what it says in a space where equal steps look equal.

/** Red, green and blue from 0 to 1, and how opaque. */
export interface Rgb {
    readonly r: number;
    readonly g: number;
    readonly b: number;
    readonly a: number;
}

/** Lightness 0 to 1, chroma from 0 to about 0.37, hue in degrees, and how opaque. */
export interface Lch {
    readonly l: number;
    readonly c: number;
    readonly h: number;
    readonly a: number;
}

const linear = (channel: number): number => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
const encoded = (channel: number): number => (channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055);

/** How much light it gives, as WCAG counts it. */
const luminance = ({ r, g, b }: Pick<Rgb, `r` | `g` | `b`>): number => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

/** WCAG's contrast between two, from 1 to 21. */
export const contrast = (one: Pick<Rgb, `r` | `g` | `b`>, other: Pick<Rgb, `r` | `g` | `b`>): number => {
    const [dim, bright] = [luminance(one), luminance(other)].toSorted((a, b) => a - b);
    return ((bright ?? 0) + 0.05) / ((dim ?? 0) + 0.05);
};

export const toLch = ({ r, g, b, a }: Rgb): Lch => {
    const [red, green, blue] = [linear(r), linear(g), linear(b)];
    const l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
    const m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
    const s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
    const light = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const c = Math.hypot(x, y);
    // A grey has no hue; what rounding leaves of one would tint whatever it is mixed into.
    return { l: light, c: c < 0.0005 ? 0 : c, h: c < 0.0005 ? 0 : ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360, a };
};

const straight = ({ l: light, c, h, a }: Lch): Rgb => {
    const [x, y] = [c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
    const l = (light + 0.3963377774 * x + 0.2158037573 * y) ** 3;
    const m = (light - 0.1055613458 * x - 0.0638541728 * y) ** 3;
    const s = (light - 0.0894841775 * x - 1.291485548 * y) ** 3;
    return {
        r: encoded(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        g: encoded(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        b: encoded(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
        a,
    };
};

const shown = ({ r, g, b }: Rgb): boolean => [r, g, b].every((channel) => channel >= -0.0005 && channel <= 1.0005);
const within = (channel: number): number => Math.min(1, Math.max(0, channel));

/** Back to what a screen shows. A colour no screen has gives up chroma and never its hue, as clipping would. */
export const toRgb = (colour: Lch): Rgb => {
    const whole = straight(colour);
    let [low, high] = [0, colour.c];
    for (let halving = 0; halving < 12 && !shown(whole); halving += 1) {
        const middle = (low + high) / 2;
        if (shown(straight({ ...colour, c: middle }))) {
            low = middle;
        } else {
            high = middle;
        }
    }
    const { r, g, b, a } = shown(whole) ? whole : straight({ ...colour, c: low });
    return { r: within(r), g: within(g), b: within(b), a };
};

/** `over` laid on an opaque `under`. */
export const laidOn = (over: Rgb, under: Rgb): Rgb => ({
    r: over.r * over.a + under.r * (1 - over.a),
    g: over.g * over.a + under.g * (1 - over.a),
    b: over.b * over.a + under.b * (1 - over.a),
    a: 1,
});

const byte = (channel: number): number => Math.round(channel * 255);

export const written = ({ r, g, b, a }: Rgb): string =>
    a >= 1 ? `rgb(${byte(r)}, ${byte(g)}, ${byte(b)})` : `rgba(${byte(r)}, ${byte(g)}, ${byte(b)}, ${Number(a.toFixed(3))})`;

const PARTS = /^rgba?\(\s*([\d.]+)(?:\s*,\s*|\s+)([\d.]+)(?:\s*,\s*|\s+)([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/;
const HEX = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;

/** Reads the two forms worth reading without asking the engine: what `getComputedStyle` answers in, and a hex code. */
export const readRgb = (text: string): Rgb | undefined => {
    const parts = PARTS.exec(text);
    if (parts !== null) {
        const [, r, g, b, a, percent] = parts;
        const alpha = a === undefined ? 1 : Number(a) / (percent === `%` ? 100 : 1);
        return { r: Number(r) / 255, g: Number(g) / 255, b: Number(b) / 255, a: alpha };
    }
    const hex = HEX.exec(text)?.[1];
    if (hex === undefined) {
        return undefined;
    }
    const pairs = hex.length <= 4 ? [...hex].map((digit) => digit + digit) : (hex.match(/../g) ?? []);
    const [r = 0, g = 0, b = 0, a = 1] = pairs.map((pair) => Number.parseInt(pair, 16) / 255);
    return { r, g, b, a };
};
