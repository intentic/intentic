import { type Any, apply, kindOf, native, type Patches } from "./patches.js";

// SOUND A PAGE MAKES AND READS BACK, which comes out a hair different by processor and system. It is made quieter by less
// than a thousandth, by the site: beyond hearing, and the same each time.

/** From the middle, as the ear has it: nothing stays nothing. */
const quieter = (read: Any, middle: number, by: number): void => {
    const isWhole = !(read instanceof Float32Array);
    for (let at = 0; at < read.length; at += 1) {
        const off = (read[at] - middle) * by;
        read[at] = middle + (isWhole ? Math.trunc(off) : off);
    }
};

export const disguiseSound = (patches: Patches, seed: () => Uint32Array): void => {
    const by = (): number => 0.999 + (seed()[5] ?? 0) / 2 ** 32 / 1000;
    const buffer = kindOf(`AudioBuffer`);
    const channel = native(buffer, `getChannelData`);
    if (channel !== undefined) {
        /** What was made quieter, once: a page is handed the sound itself, and may be writing it. */
        const done = new WeakMap<object, Set<number>>();
        const once = (of: object, which: number): Any => {
            const sound = channel(of, which);
            const had = done.get(of) ?? new Set();
            if (!had.has(which)) {
                done.set(of, had.add(which));
                quieter(sound, 0, by());
            }
            return sound;
        };
        patches.call(buffer, `getChannelData`, (real, self, args) => {
            apply(real, self, args);
            return once(self, Number(args[0]) >>> 0);
        });
        patches.call(buffer, `copyFromChannel`, (real, self, args) => {
            apply(real, self, args);
            once(self, Number(args[1]) >>> 0);
            return apply(real, self, args);
        });
    }
    for (const [name, middle] of [
        [`getFloatFrequencyData`, 0],
        [`getByteFrequencyData`, 0],
        [`getFloatTimeDomainData`, 0],
        [`getByteTimeDomainData`, 128],
    ] as const) {
        patches.call(kindOf(`AnalyserNode`), name, (real, self, args) => {
            apply(real, self, args);
            quieter(args[0], middle, by());
        });
    }
};
