import { barsFrom } from "./audioWave";

// The waveform a clip is drawn as: the peak of each window, not the mean (speech averages to a flat line), scaled so the
// loudest bar fills the chip.
it.each<[string, number[], number, number[]]>([
    [`takes the loudest sample of a window`, [0, 0, 0, 0, 0, 0, 1, 0], 4, [0, 0, 0, 1]],
    [`fills the chip with a quiet recording`, [0.25, 0.25, 0.5, 0.5], 2, [0.5, 1]],
    [`reads a trough as loud as a crest`, [-1, -0.5], 2, [1, 0.5]],
    // A zero loudest would make every bar NaN, which draws nothing at all.
    [`draws silence flat`, [0, 0, 0, 0], 2, [0, 0]],
    [`spreads a clip shorter than the bars over all of them`, [1, 0.5], 4, [1, 1, 0.5, 0.5]],
    [`draws an empty clip flat`, [], 3, [0, 0, 0]],
])(`%s`, (_name, samples, bars, drawn) => {
    expect(barsFrom(Float32Array.from(samples), bars)).toEqual(drawn);
});
