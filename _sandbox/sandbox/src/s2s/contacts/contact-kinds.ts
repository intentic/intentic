import { keyedLock } from "@intentic/base/async";
import { type S2sContactNotice, S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { opt } from "../../opt.js";
import type { S2sHearing } from "../heard.js";
import type { S2sKindOutcome, S2sKinds, S2sReceived } from "../messages/kinds.js";
import { learn } from "./contact-whereabouts.js";
import { type ContactsCore, sendAccept } from "./contacts.js";
import { cleared, contactOf, type ContactRow } from "./contacts-store.js";

// THE HANDSHAKE'S KINDS, received:
// - contact.request from a stranger files it `pending-in` for a person (admission already confirmed its document against
//   its address) and tells automations; from a contact already asked, the two asked each other, so it is accepted; from
//   an accepted contact that forgot this sandbox, the accept is sent again; from one that removed this sandbox, it waits
//   on a person again;
// - contact.accept makes an asked contact accepted and lets what waited for it go;
// - contact.update carries changed grants and the contact's wake secret, or its withdrawal;
// - contact.remove marks that the far side let this sandbox go;
// - identity.rotated: a contact's key or its place changed. Admission already followed the key the envelope was signed with
//   and the address it came from; a document newer still, or one naming another host, is taken in here, and one whose new
//   host does not answer yet is asked for again (503) rather than lost.
// A document a contact sends about itself is taken in by contact-whereabouts.ts `learn`: the pinned key must be its own or
// have vouched for it, and a host other than the one known must serve it. Strangers' requests are filed one at a time, so
// two racing make one contact.

const STORED = { stored: true } as const;

const removedNotice = (at: number): S2sContactNotice => ({ kind: "removed", at, seen: false });

// A stranger's request: a contact waiting on a person, with what it said and the wake secret it gave.
const fileRequest = async (core: ContactsCore, received: S2sReceived<"contact.request">, heard: S2sHearing): Promise<S2sKindOutcome> => {
    const { payload, header } = received;
    if (payload.scope.kind !== "sandbox") {
        return { refused: "grant", error: "a person's own route between two sandboxes is made by pairing, signed in to both: not by request" };
    }
    const row = await core.deps.store.put(
        core.newRow({
            address: header.from,
            document: received.sender,
            scope: { kind: "sandbox" },
            state: "pending-in",
            grants: S2sGrantsSchema.parse({}),
            theirGrants: payload.grants,
            origin: "request",
            ...opt("note", payload.note),
            lastSeenAt: received.receivedAt,
        }),
    );
    await core.deps.secrets.setTheirs(row.id, payload.wake);
    return { stored: true, after: async () => heard({ event: "contact.request", contact: row, envelope: header.id, note: payload.note, at: received.receivedAt }) };
};

// A request from a contact this sandbox already has a row for.
const knownRequest = async (core: ContactsCore, row: ContactRow, received: S2sReceived<"contact.request">, heard: S2sHearing): Promise<S2sKindOutcome> => {
    const { payload } = received;
    await core.deps.secrets.setTheirs(row.id, payload.wake);
    const forgotten = row.state === "accepted" && !row.notices.some((notice) => notice.kind === "removed");
    if (row.state === "pending-out" || forgotten) {
        const accepted = (await core.deps.store.change(row.id, (held) => core.touch(cleared(held, ["note"]), { state: "accepted", theirGrants: payload.grants }))) ?? row;
        await sendAccept(core, accepted);
        await core.deps.outbox.kickContact(row.id);
        return STORED;
    }
    const waiting =
        (await core.deps.store.change(row.id, (held) =>
            core.touch(held, { state: "pending-in", theirGrants: payload.grants, notices: held.notices.filter((notice) => notice.kind !== "removed"), ...opt("note", payload.note) }),
        )) ?? row;
    return { stored: true, after: async () => heard({ event: "contact.request", contact: waiting, envelope: received.header.id, note: payload.note, at: received.receivedAt }) };
};

const accept = async (core: ContactsCore, row: ContactRow, received: S2sReceived<"contact.accept">): Promise<S2sKindOutcome> => {
    const { payload } = received;
    await core.deps.store.change(row.id, (held) => core.touch(cleared(held, ["note"]), { state: "accepted", theirGrants: payload.grants }));
    await learn(core.deps, row, payload.document);
    await core.deps.secrets.setTheirs(row.id, payload.wake);
    return { stored: true, after: async () => core.deps.outbox.kickContact(row.id) };
};

const update = async (core: ContactsCore, row: ContactRow, received: S2sReceived<"contact.update">): Promise<S2sKindOutcome> => {
    const { payload } = received;
    if (payload.grants !== undefined) {
        await core.deps.store.change(row.id, (held) => core.touch(held, { theirGrants: payload.grants }));
    }
    if (payload.wake !== undefined) {
        await core.deps.secrets.setTheirs(row.id, payload.wake ?? undefined);
    }
    return STORED;
};

const remove = async (core: ContactsCore, row: ContactRow): Promise<S2sKindOutcome> => {
    await core.deps.store.change(row.id, (held) => {
        const { theirGrants: _theirs, ...rest } = held;
        return core.touch(rest, { notices: [...held.notices, removedNotice(core.deps.now())] });
    });
    await core.deps.secrets.setTheirs(row.id, undefined);
    return STORED;
};

const rotated = async (core: ContactsCore, row: ContactRow, received: S2sReceived<"identity.rotated">): Promise<S2sKindOutcome> => {
    const { problem } = await learn(core.deps, row, received.payload.document);
    return problem?.later === true ? { refused: "unready", error: `your new address could not be confirmed yet: ${problem.why}` } : STORED;
};

// Each kind handled only for a contact; a stranger reaches only contact.request (admission says so).
const forContact =
    <K extends "contact.accept" | "contact.update" | "contact.remove" | "identity.rotated">(handle: (row: ContactRow, received: S2sReceived<K>) => Promise<S2sKindOutcome>) =>
    async (received: S2sReceived<K>): Promise<S2sKindOutcome> =>
        received.contact === undefined ? { refused: "not_contact", error: "only a contact sends this" } : handle(received.contact, received);

/** Registers the handshake's kinds and the rotation notice with the inbox. */
export const registerContactKinds = (core: ContactsCore, kinds: Pick<S2sKinds, "register">, heard: S2sHearing): void => {
    const strangers = keyedLock<"strangers">();
    // A stranger's request, filed once per key: one racing it in found no row, so it looks again under the lock.
    const fromStranger = async (received: S2sReceived<"contact.request">): Promise<S2sKindOutcome> =>
        strangers("strangers", async () => {
            const known = contactOf(await core.deps.store.list(), received.sender, { kind: "sandbox" });
            if (known !== undefined) {
                return knownRequest(core, known, received, heard);
            }
            return (await core.deps.store.find(received.header.from, { kind: "sandbox" })) === undefined
                ? fileRequest(core, received, heard)
                : { refused: "unready", error: "another request from this address is being filed under another key: ask again shortly" };
        });
    kinds.register("contact.request", async (received) => (received.contact === undefined ? fromStranger(received) : knownRequest(core, received.contact, received, heard)));
    kinds.register("contact.accept", forContact((row, received) => accept(core, row, received)));
    kinds.register("contact.update", forContact((row, received) => update(core, row, received)));
    kinds.register("contact.remove", forContact((row) => remove(core, row)));
    kinds.register("identity.rotated", forContact((row, received) => rotated(core, row, received)));
};
