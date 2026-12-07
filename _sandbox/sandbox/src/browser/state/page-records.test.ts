import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { pageRecorded, recordOfPage } from "./page-records.js";

// A tab's record looked up by its page, waited for on the window's own registration rather than on a clock.

interface Entry {
    readonly id: string;
    readonly page: object;
}

describe("a page's record, once its window registers it", () => {
    test("answers at once when the window already holds it", async () => {
        const page = {};
        const pages = new Map<string, Entry>([["p1", { id: "p1", page }]]);
        expect((await recordOfPage({ pages }, page, 500))?.id).toBe("p1");
    });

    test("answers as the window registers it, without waiting out the deadline", async () => {
        jest.useFakeTimers();
        try {
            const page = {};
            const pages = new Map<string, Entry>();
            let answer: Entry | undefined;
            const waiting = recordOfPage({ pages }, page, 500).then((entry) => (answer = entry));
            await advanceTimersByTimeAsync(10);
            expect(answer).toBeUndefined();
            pages.set("p2", { id: "p2", page });
            pageRecorded(page);
            await waiting;
            expect(answer?.id).toBe("p2");
        } finally {
            jest.useRealTimers();
        }
    });

    test("a page never registered is answered undefined at the deadline, and another page's registration is not it", async () => {
        jest.useFakeTimers();
        try {
            const page = {};
            const pages = new Map<string, Entry>();
            let settled = false;
            const waiting = recordOfPage({ pages }, page, 500).then((entry) => {
                settled = true;
                return entry;
            });
            const other = {};
            pages.set("p3", { id: "p3", page: other });
            pageRecorded(other);
            await advanceTimersByTimeAsync(499);
            expect(settled).toBe(false);
            await advanceTimersByTimeAsync(1);
            expect(await waiting).toBeUndefined();
        } finally {
            jest.useRealTimers();
        }
    });
});
