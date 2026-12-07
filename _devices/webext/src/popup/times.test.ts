import { ago, agoChangesIn } from "./times.js";

/* The popup's times rewrite themselves when their words change, each on a timer of its own length, instead of the whole
   popup being redrawn every 2.5 s to keep them current. */

const AT = 1_000_000_000;

test("a time says how long ago, in the unit that fits", () => {
    expect(ago(AT, false, AT + 2_000)).toBe("just now");
    expect(ago(AT, true, AT + 24_000)).toBe("24s");
    expect(ago(AT, false, AT + 5 * 60_000)).toBe("5 min ago");
    expect(ago(AT, true, AT + 3 * 3_600_000)).toBe("3h");
    expect(ago(AT, false, AT + 3 * 86_400_000)).toBe("3 days ago");
});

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

test("an old time is rewritten rarely: hourly once it is hours old, daily once it is days old", () => {
    expect(agoChangesIn(AT, AT + 5 * 3_600_000)).toBeGreaterThan(29 * 60_000);
    expect(agoChangesIn(AT, AT + 5 * 86_400_000)).toBeGreaterThan(11 * 3_600_000);
});
