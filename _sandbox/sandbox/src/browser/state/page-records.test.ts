import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { pageRecorded, recordOfPage } from "./page-records.js";

// A tab's record looked up by its page, waited for on the window's own registration rather than on a clock.
test("a page's record is answered as its window registers it, and undefined at the deadline when only another page's was", async () => {
    jest.useFakeTimers();
    try {
        const [page, other] = [{}, {}];
        const pages = new Map<string, { readonly id: string; readonly page: object }>();
        const waiting = recordOfPage({ pages }, page, 500);
        const missed = recordOfPage({ pages }, {}, 500);
        pages.set("p3", { id: "p3", page: other });
        pageRecorded(other);
        pages.set("p2", { id: "p2", page });
        pageRecorded(page);
        // Neither has the clock to thank: no time has passed.
        expect((await waiting)?.id).toBe("p2");
        expect((await recordOfPage({ pages }, page, 500))?.id).toBe("p2");
        await advanceTimersByTimeAsync(500);
        expect(await missed).toBeUndefined();
    } finally {
        jest.useRealTimers();
    }
});
