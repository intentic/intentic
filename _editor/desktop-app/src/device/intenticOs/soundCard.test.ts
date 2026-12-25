import { example, GOLDEN } from "./golden.testing";
import { mergeChange, soundAfter, volumeChange, volumeOf, wheelVolumeOf } from "./soundCard";

const playing = example(GOLDEN.soundStatus, 0);
const muted = example(GOLDEN.soundStatus, 1);

it(`keeps the volume a whole number from 0 to 100, wherever the slider or the wheel left it`, () => {
    expect([-3, 39.6, 140, Number.NaN].map(volumeOf)).toEqual([0, 40, 100, 0]);
    expect([[40, -120], [40, 3], [40, 0], [99, -1], [1, 1]].map(([from = 0, by = 0]) => wheelVolumeOf(from, by))).toEqual([42, 38, 40, 100, 0]);
});

it(`turns the sound back on when the slider moves while it is off, and sends two changes as one`, () => {
    expect([volumeChange(playing, 55), volumeChange(muted, 55)]).toEqual([{ volume: 55 }, { volume: 55, muted: false }]);
    expect(soundAfter(playing, { volume: 70.4 })).toEqual({ ...playing, volume: 70 });
    expect(mergeChange({ volume: 10, muted: false }, { volume: 30 })).toEqual({ volume: 30, muted: false });
    expect(mergeChange({ volume: 10 }, { muted: true })).toEqual({ volume: 10, muted: true });
});
