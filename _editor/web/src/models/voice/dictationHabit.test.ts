import { DICTATED_KEY, dictationHabit, RECENT_DICTATION_MS } from "./dictationHabit";

// Who a hover over the mic loads the speech model for: a person whose dictated words were written in the last week.

const DAY = 24 * 60 * 60_000;

// A storage of its own and a clock the test moves.
const kept = () => {
    const values = new Map<string, string>();
    let now = 1_800_000_000_000;
    const habit = dictationHabit({ now: () => now, read: (key) => values.get(key), write: (key, value) => values.set(key, value) });
    return { habit, values, later: (ms: number) => (now += ms) };
};

describe(`whether a person dictates`, () => {
    it(`is no for someone who never has`, () => {
        expect(kept().habit.recent()).toBe(false);
    });

    it(`is yes for a week after their words were last written by dictation, and no from then on`, () => {
        const { habit, values, later } = kept();
        habit.dictated();
        expect(values.get(DICTATED_KEY)).toBe(`1800000000000`);
        expect(habit.recent()).toBe(true);
        later(RECENT_DICTATION_MS - 1);
        expect(habit.recent()).toBe(true);
        later(1);
        expect(habit.recent()).toBe(false);
        // Dictating again starts the week over.
        habit.dictated();
        later(6 * DAY);
        expect(habit.recent()).toBe(true);
    });

    it(`is kept with the signed-in account, under its own name`, () => {
        expect(DICTATED_KEY).toBe(`intentic.voice.dictatedAt`);
    });
});
