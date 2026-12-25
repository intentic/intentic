import { ago, agoChangesIn } from "./times.js";

/* The popup's times rewrite themselves when their words change, each on a timer of its own length, instead of the whole
   popup being redrawn every 2.5 s to keep them current. */

const AT = 1_000_000_000;

test("the next rewrite is due when the words would change, and not before", () => {
    // Every elapsed time from the first seconds to past two days: the words hold until the moment given, and change there.
    for (const elapsed of [0, 3_000, 4_499, 4_500, 10_200, 59_400, 59_600, 61_000, 89_000, 3_570_000, 3_600_000, 7_000_000, 172_799_000, 172_800_000, 400_000_000]) {
        const now = AT + elapsed;
        const due = agoChangesIn(AT, now);
        expect(due).toBeGreaterThan(0);
        for (const short of [false, true]) {
            const said = ago(AT, short, now);
            expect(ago(AT, short, now + due - 1)).toBe(said);
            expect(ago(AT, short, now + due + 500)).not.toBe(said);
        }
    }
});
