import type { RouteMeta } from "../route-meta.js";

// The sandbox-to-sandbox part of the daemon's raw routes (raw-routes.ts RAW_ROUTES spreads it where these register),
// held in a file of its own since the table outgrew one. Same rules as there: keyed `METHOD /path`, in registration order.
export const S2S_RAW_ROUTES = {
    // SANDBOX-TO-SANDBOX (schemas/s2s.ts). The doors another daemon calls: this one's
    // public identity (no credential: answering at all says it speaks s2s/1), the inbox each signed envelope is admitted
    // at, call sessions and calls, and the one-time upgrades an existing link, route pairing or report pass vouches for.
    "GET /s2s/identity": { auth: "door", control: "never" },
    // (2026-12-01) The directory card (schemas/s2s-directory.ts): this sandbox's signed word about itself, answered to
    // anyone while it is listed and 404 while not, so a reader of a directory checks a card at its own address.
    "GET /s2s/card": { auth: "door", control: "never" },
    "POST /s2s/inbox": { auth: "door", control: "never", lane: "bulk" },
    "POST /s2s/session": { auth: "door", control: "never" },
    "POST /s2s/call/{method}": { auth: "door", control: "never" },
    "POST /link/upgrade": { auth: "door", control: "never" },
    "POST /account/pairings/upgrade": { auth: "door", control: "never" },
    "POST /account/contact-bootstrap": { auth: "door", control: "never" },
    // This sandbox's identity: its own domains and their checks, rotation, and the recovery key, which is the owner's alone.
    "GET /s2s/me": { floor: "maintainer", control: "never" },
    "POST /s2s/me/domains": { panel: false, control: "never" },
    "DELETE /s2s/me/domains/{domain}": { panel: false, control: "never" },
    "POST /s2s/me/domains/{domain}/check": { control: "never" },
    "POST /s2s/me/rotate": { panel: false, control: "never" },
    "POST /s2s/me/recovery": { floor: "owner", panel: false, control: "never" },
    "POST /s2s/me/recover": { floor: "owner", panel: false, control: "never" },
    // (2026-11-28) Attestations: what other sandboxes vouched for and this one carries in its document, listed, added from
    // the contact's message and removed by the owner or a maintainer; asking a contact to vouch for this sandbox, and
    // vouching for one, both the sandbox speaking as itself. No agent token: an agent never signs or adds one.
    "GET /s2s/me/attestations": { floor: "maintainer", control: "never" },
    "POST /s2s/me/attestations": { panel: false, control: "never" },
    "DELETE /s2s/me/attestations/{id}": { panel: false, control: "never" },
    "POST /s2s/me/attestations/ask": { panel: false, control: "never" },
    "POST /s2s/attestations/issue": { panel: false, control: "never" },
    // (2026-12-01) The directory: whether this sandbox is listed and what its card says, the owner's or a maintainer's,
    // since listing publishes it; and a search of the platform's directory, each card checked at its own address, for
    // anyone who may make a contact request and for the `messages` command (`contacts find`) with its turn proof.
    "GET /s2s/me/listing": { floor: "maintainer", control: "never" },
    "PUT /s2s/me/listing": { panel: false, control: "never" },
    // (2026-12-14) The platforms this sandbox is listed on besides its home (schemas/s2s-listing.ts): read, and left by the
    // owner or a maintainer; and the consent the editor of another platform asks for while it attaches the sandbox there,
    // which adds that platform. The consent names the asking person's own account, never one the request names.
    "GET /s2s/me/listing/platforms": { floor: "maintainer", control: "never" },
    "POST /s2s/me/listing/platforms": { panel: false, control: "never" },
    "DELETE /s2s/me/listing/platforms/{host}": { panel: false, control: "never" },
    "GET /s2s/directory": { floor: "viewer", agent: true, control: "never" },
    // Contacts: a sandbox-scoped one is the owner's or a maintainer's to make, accept, re-grant and block. A person-scoped
    // one is that person's own (a viewer's too), so listing, pairing back, removing and trusting a new key floor at the
    // viewer and the handler holds a person to their own. `paired` first: it would otherwise read as a contact's id. The
    // `messages` command lists the contacts and the outbox with its turn proof: the handler cuts both to the contacts that
    // turn may use, as it cuts a person's to their own.
    "GET /s2s/contacts": { floor: "viewer", agent: true, control: "never" },
    "POST /s2s/contacts/paired": { floor: "viewer", panel: false, control: "never" },
    "POST /s2s/contacts": { panel: false, control: "never" },
    "POST /s2s/contacts/{id}": { panel: false, control: "never" },
    "DELETE /s2s/contacts/{id}": { floor: "viewer", panel: false, control: "never" },
    "POST /s2s/contacts/{id}/accept": { panel: false, control: "never" },
    "POST /s2s/contacts/{id}/block": { panel: false, control: "never" },
    "POST /s2s/contacts/{id}/trust-key": { floor: "viewer", panel: false, control: "never" },
    // The tasks contacts handed this sandbox (cut to the contacts the reader may use), and the owner's or a maintainer's
    // Allow or Decline for one that waits on them: what a link's task waiting on Access ▸ Programs was.
    "GET /s2s/tasks": { control: "never" },
    "POST /s2s/contacts/{id}/tasks/{request}": { panel: false, control: "never" },
    // A task this sandbox handed a contact, its live status asked of that contact (`task.watch`), for whoever may use the
    // contact (the handler holds a person to their own, as the contacts' list does).
    "GET /s2s/contacts/{id}/tasks/{request}/watch": { floor: "viewer", control: "never" },
    "GET /s2s/outbox": { floor: "viewer", agent: true, control: "never" },
    // A signed-in person's side: pairing with a sandbox they are also in, and the inbox, each thread shown to the people it
    // is for and to maintainers (the handler cuts the list); the `messages` command reads and sends with its turn proof.
    // Taking files writes into the workspace, so it is the collaborator's.
    "POST /s2s/pairings": { floor: "viewer", panel: false, control: "never" },
    "GET /s2s/threads": { floor: "viewer", agent: true, control: "never" },
    "GET /s2s/threads/{id}": { floor: "viewer", agent: true, control: "never" },
    "DELETE /s2s/threads/{id}": { floor: "viewer", control: "never" },
    "POST /s2s/threads/{id}/read": { floor: "viewer", control: "never" },
    "POST /s2s/messages": { floor: "viewer", agent: true, control: "never" },
    "GET /s2s/messages/{id}/files/{name}": { floor: "viewer", agent: true, control: "never", lane: "bulk" },
    "POST /s2s/messages/{id}/take": { floor: "collaborator", agent: true, control: "never" },
} as const satisfies Readonly<Record<`${"GET" | "POST" | "PUT" | "DELETE"} /${string}`, RouteMeta>>;
