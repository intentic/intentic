// WHETHER TWO SIDES DIFFER, from what each round measured of both. A round's two runs stand next to each other in time, so
// whatever else the computer was doing fell on both alike, and it is their ratio that counts: the mean of its logarithm
// over the rounds, with Student's t for how far that may be off.

/** What one round measured of a figure on each side. */
export interface Pair {
    readonly a: number;
    readonly b: number;
}

export interface Compared {
    readonly rounds: number;
    /** What each side has, in the middle of its rounds (their geometric mean). */
    readonly a: number;
    readonly b: number;
    /** By which part B is slower than A, or larger: 0.02 is two percent, and below zero it is the better one. */
    readonly change: number;
    readonly low: number;
    readonly high: number;
    /** The smallest difference that a run like this one finds four times in five. */
    readonly findable: number;
    readonly verdict: "slower" | "faster" | "no difference seen";
}

const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/** The mean by which twice as slow and twice as fast even out. */
export const geometricMean = (values: readonly number[]): number => Math.exp(mean(values.map(Math.log)));

/** The one in the middle, which a few that were held up do not move. */
export const middle = (values: readonly number[]): number => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;

/** How much of Student's distribution lies within `t` of its middle, for a whole number of `degrees` (Abramowitz and Stegun, 26.7.3 and 26.7.4). */
const partWithin = (t: number, degrees: number): number => {
    const angle = Math.atan(t / Math.sqrt(degrees));
    const isOdd = degrees % 2 === 1;
    let term = isOdd ? Math.cos(angle) : 1;
    let sum = degrees === 1 ? 0 : term;
    for (let at = isOdd ? 3 : 2; at < degrees; at += 2) {
        term *= (Math.cos(angle) ** 2 * (at - 1)) / at;
        sum += term;
    }
    return isOdd ? (2 / Math.PI) * (angle + Math.sin(angle) * sum) : Math.sin(angle) * sum;
};

/** The distance from the middle within which `part` of Student's distribution lies. */
export const reach = (part: number, degrees: number): number => {
    let [near, far] = [0, 1e6];
    for (let halved = 0; halved < 100; halved += 1) {
        const half = (near + far) / 2;
        [near, far] = partWithin(half, degrees) < part ? [half, far] : [near, half];
    }
    return far;
};

/**
 * B against A, of a figure of which `worse` is what a slower browser has more or less of. The interval is of 95 % for all
 * `figures` of a run together (each has its part of the 5 %, Bonferroni's way): a run looks at several, and one in twenty
 * of them would otherwise differ by nothing but chance.
 */
export const compare = (pairs: readonly Pair[], worse: "more" | "less", figures: number): Compared => {
    const ratios = pairs.map(({ a, b }) => Math.log(worse === "more" ? b / a : a / b));
    const degrees = ratios.length - 1;
    if (degrees < 1) {
        throw new Error("one round says nothing of how far it may be off");
    }
    const between = mean(ratios);
    const error = Math.sqrt(mean(ratios.map((ratio) => (ratio - between) ** 2)) / degrees);
    const wide = reach(1 - 0.05 / figures, degrees);
    const [low, high] = [between - wide * error, between + wide * error];
    return {
        rounds: ratios.length,
        a: geometricMean(pairs.map(({ a }) => a)),
        b: geometricMean(pairs.map(({ b }) => b)),
        change: Math.expm1(between),
        low: Math.expm1(low),
        high: Math.expm1(high),
        // Four times in five is a t of 0.6 to both sides.
        findable: Math.expm1((wide + reach(0.6, degrees)) * error),
        verdict: low > 0 ? "slower" : high < 0 ? "faster" : "no difference seen",
    };
};
