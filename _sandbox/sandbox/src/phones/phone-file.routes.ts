import { Readable } from "node:stream";
import { webStream } from "@intentic/base/web-stream";
import { type PhoneFileRefusal, PhoneFileRequestSchema } from "@intentic/sandbox-contract/schemas/phone";
import type { Context } from "hono";
import type { AppEnv } from "../app-env.js";
import type { Services } from "../composition.js";
import { bearerPeer } from "../peers/peer-store.js";
import { ticketTag } from "../webext/secret-tickets.js";

// POST /system/phones/file: one APK handed to the phone that was asked to install it, for the ticket the daemon added to the
// agent's `install_app` call (apk-tickets.ts), on that phone's own token. The bytes are the answer's body, streamed; the
// log line names the file and the phone, the ticket only by its tag.
export const createPhoneFileRoute =
    (services: { readonly phones: Pick<Services["phones"], "verify">; readonly apkTickets: Pick<Services["apkTickets"], "collect">; readonly logger: Pick<Services["logger"], "info"> }) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const phone = await bearerPeer(services.phones, c);
        if (phone instanceof Response) {
            return phone;
        }
        // a body that is not JSON is answered as the 400 just below
        const asked = PhoneFileRequestSchema.safeParse(await c.req.json().catch(() => undefined));
        if (!asked.success) {
            return c.json({ error: "that request names no ticket" } satisfies PhoneFileRefusal, 400);
        }
        const apk = await services.apkTickets.collect(phone, asked.data.ticket);
        const about = { phone, ticket: ticketTag(asked.data.ticket) };
        if (!apk.ok) {
            services.logger.info({ ...about, status: apk.status }, "phones: a file ticket refused");
            return c.json({ error: apk.refusal } satisfies PhoneFileRefusal, apk.status);
        }
        services.logger.info({ ...about, name: apk.name, bytes: apk.bytes }, "phones: an app handed to the owner's phone to install");
        // The stream closes the file when it ends or the phone lets it go; no byte past the size it was judged at.
        return c.body(webStream<Uint8Array>(Readable.toWeb(apk.file.createReadStream({ start: 0, end: apk.bytes - 1 }))), 200, {
            "content-type": "application/vnd.android.package-archive",
            "content-length": String(apk.bytes),
            "cache-control": "no-store",
        });
    };
