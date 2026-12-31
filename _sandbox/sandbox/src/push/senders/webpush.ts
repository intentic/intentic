import type { PushNotification, WebPushChannel } from "@intentic/sandbox-contract/schemas/push";
// allow(crypto-primitives): Web Push (RFC 8291, RFC 8292): VAPID and the payload encryption are P-256, which the browsers' push services fix
import { sendNotification, WebPushError } from "web-push";
import { type ChannelSend, DEAD, SEND_TIMEOUT_MS } from "./send.js";

/* Web push sends encrypted payloads with the sandbox VAPID key. */

// `mailto:` is required by the VAPID spec as the contact a push service can reach; it is never sent anywhere else and
// identifies the software, not the user (the daemon has no address of its own).
export const VAPID_SUBJECT = "mailto:agent@intentic.dev";

// 403 has a transport-specific meaning worth naming: the endpoint is alive but was minted for a DIFFERENT
// VAPID key. This is the easier one to miss, and it happens whenever the sandbox is recreated: push-store
// mints a fresh keypair while browsers keep subscriptions bound to the old one. Our key never rotates back,
// so this endpoint will refuse every send forever, a dead row like any 404/410.
export const sendWebPush =
    (keys: { publicKey: string; privateKey: string }): ChannelSend<WebPushChannel> =>
    async (channel: WebPushChannel, notification: PushNotification) => {
        try {
            const { endpoint, keys: encryption } = channel;
            await sendNotification({ endpoint, keys: encryption }, JSON.stringify(notification), {
                TTL: 600,
                timeout: SEND_TIMEOUT_MS,
                vapidDetails: { subject: VAPID_SUBJECT, ...keys },
            });
            return { delivered: true };
        } catch (error) {
            if (error instanceof WebPushError && DEAD.has(error.statusCode)) {
                return { delivered: false, dead: true };
            }
            return { delivered: false, error };
        }
    };
