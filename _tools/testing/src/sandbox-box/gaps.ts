import type { Sample } from "./hand.js";

export interface Gaps {
    /** The share of samples that were not up. */
    readonly down: number;
    readonly longestMs: number;
    /** Up in every sample of the last `tailMs`. */
    readonly settled: boolean;
}

/** How often and how long a watched route was not up. A gap runs from the last good answer to the next one. */
export const gapsIn = (samples: readonly Sample[], isUp: (sample: Sample) => boolean, tailMs = 0): Gaps => {
    const last = samples.at(-1);
    if (last === undefined) {
        throw new Error("nothing was sampled");
    }
    let longestMs = 0;
    let since: number | undefined;
    let good = samples[0]!.at;
    for (const sample of samples) {
        const ended = sample.at + sample.ms;
        if (!isUp(sample)) {
            since ??= good;
        }
        if (since !== undefined && (isUp(sample) || sample === last)) {
            longestMs = Math.max(longestMs, ended - since);
            since = undefined;
        }
        if (isUp(sample)) {
            good = ended;
        }
    }
    const down = samples.filter((sample) => !isUp(sample)).length / samples.length;
    return { down, longestMs, settled: samples.filter((sample) => sample.at >= last.at - tailMs).every(isUp) };
};
