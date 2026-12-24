import { Graph } from "./graph.js";
import { account, httpQueue } from "./testing.js";
import type { GatewayCtx } from "@intentic/connector-runtime";
import { unstubbed } from "@intentic/testing";
import { deltaMail, headersOf, listenerMessage } from "./watch.js";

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

test("a mail's sender is an address once Exchange's own header vouches for it, and only a claim when the headers cannot be read", async () => {
    const mail = { id: "m1", subject: "Hi", from: { emailAddress: { name: "Ada", address: "ada@acme.dev" } } };
    const read = async (answers: Parameters<typeof httpQueue>[0]) => {
        const { http, calls } = httpQueue(answers);
        const graph = new Graph(account, async () => "token", http);
        const ctx = unstubbed<GatewayCtx>("ctx", { log: { info: () => {}, warn: () => {}, error: () => {} } });
        const message = listenerMessage(graph, "me@acme.dev", mail, await headersOf(ctx, graph, mail.id));
        return { names: message.parameters?.map(({ name }) => name), asked: calls.map(({ url }) => new URL(url).pathname + new URL(url).search) };
    };
    const vouched = await read([{ body: { internetMessageHeaders: [{ name: "X-MS-Exchange-Organization-AuthAs", value: "Internal" }] } }]);
    expect(vouched.names).toEqual(["mail.address", "mail.domain"]);
    expect(decodeURIComponent(vouched.asked[0] ?? "")).toBe("/v1.0/me/messages/m1?$select=internetMessageHeaders");
    expect((await read([{ status: 403, body: { error: { code: "ErrorAccessDenied", message: "no" } } }])).names).toEqual(["mail.claimed-address", "mail.claimed-domain"]);
});
