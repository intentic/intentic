import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deliveryReceipts } from "./durable/delivery-receipts.js";
import { unsentReplies } from "./durable/unsent-replies.js";
import { deliverAnswer } from "./gateway.js";
import type { Logger } from "./log.js";
import { GatewayRefusal } from "./post-failure.js";
import { deliverChunked } from "./reply.js";

// The status a delivery answers is what the daemon's outbox decides by: 503 was not posted and is tried for a day, 504
// may have been and is not tried again, 502 as every failure read before.
describe("the deliver door", () => {
    const silent: Logger = { info: () => {}, warn: () => {}, error: () => {} };
    const door = () => {
        const receipts = deliveryReceipts(join(mkdtempSync(join(tmpdir(), "deliver-")), "receipts.json"), silent);
        const owed: string[] = [];
        const unsent = unsentReplies({ owe: async ({ replies }) => void owed.push(...replies.map(({ id }) => id)) });
        const ask = async (deliver: () => Promise<void>, id = "r1") =>
            (await deliverAnswer("test", deliver, { receipts, unsent, log: silent }, JSON.stringify({ channelId: "c", text: "hi", id }))).status;
        return { ask, unsent, owed };
    };
    const failing = (error: Error) => async (): Promise<void> => {
        throw error;
    };

    test("says whether a failed post may be tried again", async () => {
        const { ask } = door();
        expect(await ask(failing(new GatewayRefusal("not connected", "unsent")))).toBe(503);
        expect(await ask(failing(new Error("anything")))).toBe(502);
        expect(await ask(async () => {})).toBe(200);
    });

    test("a post that may have arrived is not posted again by a repeat of its id", async () => {
        const { ask } = door();
        expect(await ask(failing(new GatewayRefusal("no confirmation", "unconfirmed")))).toBe(504);
        let posted = 0;
        expect(await ask(async () => void (posted += 1))).toBe(504);
        expect(posted).toBe(0);
    });

    test("a long text that failed halfway keeps its bounded tries, since each posts its start again", async () => {
        const { ask } = door();
        let sent = 0;
        const halfway = async (): Promise<void> => {
            const post = async (): Promise<void> => {
                sent += 1;
                if (sent > 1) {
                    throw new GatewayRefusal("not connected", "unsent");
                }
            };
            await deliverChunked(["bot"], post, "aabb", 2, () => new Error("none"));
        };
        expect(await ask(halfway)).toBe(502);
    });

    test("a kept text's arrival lets the chat be answered live again", async () => {
        const { ask, unsent, owed } = door();
        const place = { channelId: "c" };
        await unsent.keep(place, ["hi"]);
        expect(await ask(failing(new GatewayRefusal("not connected", "unsent")), owed[0])).toBe(503);
        expect(unsent.waiting(place)).toBe(true);
        expect(await ask(async () => {}, owed[0])).toBe(200);
        expect(unsent.waiting(place)).toBe(false);
    });
});
