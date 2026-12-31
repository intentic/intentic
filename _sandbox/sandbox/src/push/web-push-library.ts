import { createRequire } from "node:module";

// allow(crypto-primitives): Web Push (RFC 8291, RFC 8292): VAPID and the payload encryption are P-256, which the browsers' push services fix
type WebPushLibrary = typeof import("web-push");

/** `web-push`, loaded by the first notification: imported, it cost every start of the daemon 50 ms (2026-12-31). */
export const webPush = (): WebPushLibrary =>
    // SAFETY: require returns web-push's module.exports, which is what its typings describe.
    createRequire(import.meta.url)("web-push") as WebPushLibrary;
