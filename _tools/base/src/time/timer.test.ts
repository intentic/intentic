import { timerDelay } from "./timer.js";

describe(`timerDelay`, () => {
    test(`an instant ahead is that far, one past is now, and one further out than a timer reaches wakes early instead of at once`, () => {
        expect(timerDelay(1_500, 1_000)).toBe(500);
        expect(timerDelay(500, 1_000)).toBe(0);
        expect(timerDelay(Number.POSITIVE_INFINITY, 0)).toBe(2 ** 31 - 1);
        expect(timerDelay(40 * 86_400_000, 0)).toBe(2 ** 31 - 1);
    });
});
