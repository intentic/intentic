import { pruneAnnounced } from "./watermark.js";
import { addressedTo, newMessageIds } from "./poller.js";

describe("newMessageIds", () => {
    /* A message appears once per history record it touched, and Gmail emits several for one arrival (added, then labelled). */
    it("collects each message that landed in INBOX once, across every page of history", () => {
        expect(
            newMessageIds([
                {
                    history: [
                        { messagesAdded: [{ message: { id: "m1", labelIds: ["INBOX"] } }] },
                        { messagesAdded: [{ message: { id: "m1", labelIds: ["INBOX"] } }] },
                    ],
                },
                { history: [{ messagesAdded: [{ message: { id: "m2", labelIds: ["INBOX", "UNREAD"] } }, { message: { id: "sent", labelIds: ["SENT"] } }] }] },
                { historyId: "9" },
            ]),
        ).toEqual(["m1", "m2"]);
    });

    // Sent mail, drafts and anything filtered straight to a label are changes, not arrivals in the inbox.
});

describe("addressedTo", () => {
    it("is true only when this account is an actual addressee", () => {
        expect(addressedTo("ana@x.com", "Ana <ana@x.com>, sam@x.com")).toBe(true);
        expect(addressedTo("ana@x.com", "ANA@X.COM")).toBe(true);
        expect(addressedTo("ana@x.com", "team@x.com")).toBe(false);
        expect(addressedTo("ana@x.com", "")).toBe(false);
    });
});

describe("pruneAnnounced", () => {
    const now = Date.parse("2026-08-09T12:00:00Z");

    /* Unpruned this map is the only thing in the watcher that grows forever: a year of meetings in a file. */
    it("forgets events whose start is well past the window that could surface them", () => {
        expect(
            pruneAnnounced({ old: "2026-08-09T09:00:00Z", recent: "2026-08-09T11:45:00Z", soon: "2026-08-09T12:05:00Z" }, now, 60 * 60_000),
        ).toEqual({ recent: "2026-08-09T11:45:00Z", soon: "2026-08-09T12:05:00Z" });
    });

});
