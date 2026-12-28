import type { RouteMeta } from "../route-meta.js";

// The sandbox-to-sandbox part of the daemon's raw routes (raw-routes.ts RAW_ROUTES spreads it where these register),
// held in a file of its own since the table outgrew one. Same rules as there: keyed `METHOD /path`, in registration order.
export const S2S_RAW_ROUTES = {
    // SANDBOX-TO-SANDBOX (schemas/s2s.ts). The doors another daemon calls: this one's
    // public identity (no credential: answering at all says it takes contacts), the inbox each signed envelope is admitted
    // at, call sessions and calls, and the introduction a report pass vouches for, which is how a first report's contact is made.
    "GET /s2s/identity": { auth: "door", control: "never" },
    // (2026-12-01) The directory card (schemas/s2s-directory.ts): this sandbox's signed word about itself, answered to
    // anyone while it is listed and 404 while not, so a reader of a directory checks a card at its own address.
    "GET /s2s/card": { auth: "door", control: "never" },
    "POST /s2s/inbox": { auth: "door", control: "never", lane: "bulk" },
    "POST /s2s/session": { auth: "door", control: "never" },
    "POST /s2s/call/{method}": { auth: "door", control: "never" },
    // (2026-12-27) Copying between two sandboxes of one owner (schemas/sandbox-copies.ts), the source's side: a session
    // opened over an offer's ticket by the one sandbox it names, what that sandbox asks (what is here, sizes, one item
    // packed), and the contents. Every answer is a stream sealed to the asker, so nothing on the way reads it.
    "POST /s2s/copy/session": { auth: "door", control: "never" },
    "POST /s2s/copy/ask": { auth: "door", control: "never", stream: true },
    "POST /s2s/copy/bytes": { auth: "door", control: "never", lane: "bulk", stream: true },
    "POST /account/contact-bootstrap": { auth: "door", control: "never" },
    // One message's file, its bytes. The rest of the inbox is contracts/messages.contract.ts.
    "GET /s2s/messages/{id}/files/{name}": { floor: "viewer", agent: true, control: "never", lane: "bulk" },
    // (2026-12-23) A message's picture, or a frame of its video, at the size a conversation draws it: tens of kilobytes where the
    // file is megabytes, so it is no transfer and rides with the calls. 415 for one there is nothing smaller of, which is
    // then drawn from the file itself.
    "GET /s2s/messages/{id}/pictures/{name}": { floor: "viewer", control: "never" },
    // (2026-12-23) A message's file in byte ranges, for a player or a browser saving it, which send no header: the ticket
    // (messages.mediaTicket) names the one file, and is checked in the handler.
    "GET /s2s/media/{ticket}": { auth: "door", control: "never", lane: "bulk" },
} as const satisfies Readonly<Record<`${"GET" | "POST" | "PUT" | "DELETE"} /${string}`, RouteMeta>>;
