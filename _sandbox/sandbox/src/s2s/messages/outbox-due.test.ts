import { soonestDue } from "./outbox.js";

// The one timer the outbox keeps is set for the soonest entry due by itself: a waiting entry's next try, an undelivered
// entry's record let go thirty days after it ended. With nothing waiting and nothing kept, there is nothing to set.

const DAY = 24 * 60 * 60 * 1000;

test("the soonest of the waiting entries' tries and the undelivered records' ends; nothing for an empty outbox", () => {
    expect(soonestDue([])).toBeUndefined();
    expect(
        soonestDue([
            { state: "waiting", nextAt: 5_000, firstAt: 0 },
            { state: "waiting", nextAt: 3_000, firstAt: 0 },
        ]),
    ).toBe(3_000);
    expect(soonestDue([{ state: "undelivered", nextAt: 0, firstAt: 0, endedAt: 1_000 }])).toBe(1_000 + 30 * DAY);
    expect(
        soonestDue([
            { state: "undelivered", nextAt: 0, firstAt: 0, endedAt: 1_000 },
            { state: "waiting", nextAt: 2 * DAY, firstAt: 0 },
        ]),
    ).toBe(2 * DAY);
});
