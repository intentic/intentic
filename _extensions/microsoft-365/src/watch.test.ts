import { Graph } from "./graph.js";
import { account, httpQueue } from "./testing.js";
import { deltaMail } from "./watch.js";

const CURSOR = "https://graph.microsoft.com/v1.0/cursor";

test("the first poll records where the inbox stands across every page and finds nothing to tell", async () => {
    const initial = httpQueue([
        { body: { value: [{ id: "old" }], "@odata.nextLink": "https://graph.microsoft.com/v1.0/page2" } },
        { body: { value: [{ id: "older" }], "@odata.deltaLink": CURSOR } },
    ]);
    expect(await deltaMail(new Graph(account, async () => "token", initial.http), undefined)).toEqual({ cursor: CURSOR, arrived: [] });
    expect(new URL(initial.calls[0]!.url).searchParams.get("changeType")).toBe("created");
});

test("a later poll answers what arrived, oldest first, without removals, and the next cursor", async () => {
    const newer = { id: "newer", receivedDateTime: "2026-12-01T10:02:00Z" };
    const older = { id: "older", receivedDateTime: "2026-12-01T10:01:00Z" };
    const later = httpQueue([
        { body: { value: [newer, { id: "gone", "@removed": { reason: "deleted" } }], "@odata.nextLink": "https://graph.microsoft.com/v1.0/page2" } },
        { body: { value: [older], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/next" } },
    ]);
    expect(await deltaMail(new Graph(account, async () => "token", later.http), CURSOR)).toEqual({
        cursor: "https://graph.microsoft.com/v1.0/next",
        arrived: [older, newer],
    });
});
