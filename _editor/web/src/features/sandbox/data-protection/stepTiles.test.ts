import type { StepCounts } from "./dataProtection";
import { type StepsRead, stepTiles } from "./stepTiles";

// The tiles say what is left to do only where the guardrails ask for it.

const counts: StepCounts = { protectionsOn: 8, protections: 25, changes: 16, places: 20, outsideEea: 10, questions: 2 };
const read = (extra: Partial<StepsRead>): StepsRead => ({ recommends: false, counts, presetRead: true, reportFailed: false, presetFailed: false, ...extra });
const shown = (extra: Partial<StepsRead>) => stepTiles(read(extra)).map(({ done, line, note, icon }) => ({ done, says: [...(line ?? []), ...(note === undefined ? [] : [note.text])], icon }));

it(`counts what is left under Secure`, () => {
    expect(shown({ recommends: true })).toEqual([
        { done: false, says: [`8 of 25 on`, `16 to apply`], icon: undefined },
        { done: false, says: [`20 in use`, `10 outside EEA`, `2 open questions`], icon: undefined },
        { done: false, says: [`3 drafts`, `Best after step\u00A01`], icon: undefined },
    ]);
    const settled = shown({ recommends: true, counts: { ...counts, changes: 0, questions: 0 } });
    expect(settled.map(({ done, says }) => [done, says.at(-1)])).toEqual([
        [true, `All recommended on`],
        [false, `10 outside EEA`],
        [false, `3 drafts`],
    ]);
});

it(`ticks nothing and warns of nothing before the posture is read`, () => {
    const tiles = stepTiles(read({ recommends: undefined }));
    expect(tiles.map(({ done, note }) => [done, note])).toEqual([
        [false, undefined],
        [false, undefined],
        [false, undefined],
    ]);
});
