import type { RouteMeta } from "../route-meta.js";

// The sandbox-to-sandbox part of the daemon's raw routes (raw-routes.ts RAW_ROUTES spreads it where these register),
// held in a file of its own since the table outgrew one. Same rules as there: keyed `METHOD /path`, in registration order.
export const S2S_RAW_ROUTES = {
    // SANDBOX-TO-SANDBOX (schemas/s2s.ts). The doors another daemon calls: this one's
    // public identity (no credential: answering at all says it takes contacts), the inbox each signed envelope is admitted
    // at, call sessions and calls, and the one-time upgrades an existing link, route pairing or report pass vouches for.
    "GET /s2s/identity": { auth: "door", control: "never" },
    // (2026-12-01) The directory card (schemas/s2s-directory.ts): this sandbox's signed word about itself, answered to
    // anyone while it is listed and 404 while not, so a reader of a directory checks a card at its own address.
    "GET /s2s/card": { auth: "door", control: "never" },
    "POST /s2s/inbox": { auth: "door", control: "never", lane: "bulk" },
    "POST /s2s/session": { auth: "door", control: "never" },
    "POST /s2s/call/{method}": { auth: "door", control: "never" },
    // compat(daemon<1.437.0): these two; the introduction after them is how a report's first contact is made.
    "POST /link/upgrade": { auth: "door", control: "never" },
    "POST /account/pairings/upgrade": { auth: "door", control: "never" },
    "POST /account/contact-bootstrap": { auth: "door", control: "never" },
    // One message's file, its bytes. The rest of the inbox is contracts/messages.contract.ts.
    "GET /s2s/messages/{id}/files/{name}": { floor: "viewer", agent: true, control: "never", lane: "bulk" },
} as const satisfies Readonly<Record<`${"GET" | "POST" | "PUT" | "DELETE"} /${string}`, RouteMeta>>;
