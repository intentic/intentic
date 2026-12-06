import {
    ancestryOf,
    type CheckedEnvelope,
    checkEnvelope,
    checkPow,
    type DeliverBodySchema,
    deletionOf,
    deliverySubject,
    edgesOf,
    envelopeId,
    keyOf,
    type KeyStatement,
    parseReference,
} from "@intentic/network-protocol";
import type { z } from "zod";
import { heldKeySet, mergeKeySet } from "./key-sets.js";
import type { NodeStore } from "./node-store.js";
import type { SelfAuthor } from "./self.js";
import { suiteVerify } from "./suite-verify.js";

/* POST v4/deliver, INTO THIS AUTHOR'S INBOX: anyone may hand this node an envelope about its author, as a notify was in
   intentic-network/2, and it is kept and indexed only when:
   - it is addressed to this node's author and carries the work the catalog asks for, over the holder, the recipient and
     the envelope's id;
   - it verifies against its own author's key set, read from what this node holds and the statements the delivery
     carries (the signer's way in from the inception, `ancestryOf`, so a node that holds none of the set reads it whole);
   - it concerns this author: its record names this author or one of its records, or it is a newer version or a
     DeleteAction of something of the sender's this node already holds;
   - its sender has not delivered too often this minute.
   A delivery already held is accepted again with nothing written. A sealed envelope is refused: it is not opened yet.
   When this node is a shelter (roles/shelter.ts), a delivery for an author it shelters is checked the same way, against
   that author instead of its own, a sealed one included since nobody here can tell whom it is for, and handed to the
   shelter, which holds it in that author's inbox until the author pulls it. */

export type DeliverBody = z.infer<typeof DeliverBodySchema>;
export type DeliverOutcome =
    | { readonly ok: true; readonly id: string; readonly stored: boolean }
    | { readonly ok: false; readonly status: 400 | 403 | 404 | 422 | 429 | 503; readonly error: string; readonly pow?: number | undefined; readonly retryAfterS?: number | undefined };

// A checked delivery: the envelope verified against its author's key set, and the statements that read its signer in
// from nothing (what an inbox item carries on).
export interface VerifiedDelivery {
    readonly checked: CheckedEnvelope;
    readonly statements: readonly KeyStatement[];
}

// Where a delivery for another author goes when this node shelters that author.
export interface ShelterIntake {
    readonly shelters: (author: string) => Promise<boolean>;
    readonly hold: (body: DeliverBody, verified: VerifiedDelivery) => Promise<DeliverOutcome>;
}

export interface DeliverDeps {
    readonly store: NodeStore;
    readonly self: SelfAuthor;
    readonly deliverBits: number;
    readonly now: () => number;
    readonly log: (message: string) => void;
    readonly shelter?: ShelterIntake | undefined;
}

const PER_SENDER_PER_MINUTE = 20;
const refuse = (status: 400 | 403 | 404 | 422 | 429 | 503, error: string, extra: { readonly pow?: number; readonly retryAfterS?: number } = {}): DeliverOutcome => ({ ok: false, status, error, ...extra });

// At most `perMinute` deliveries a minute from one sender, counted here (the door's own window counts by caller address).
const senderLimit = (perMinute: number) => {
    const seen = new Map<string, number[]>();
    return (sender: string, now: number): boolean => {
        if (seen.size > 5000) {
            seen.clear();
        }
        const recent = (seen.get(sender) ?? []).filter((at) => now - at < 60_000);
        const allowed = recent.length < perMinute;
        seen.set(sender, allowed ? [...recent, now] : recent);
        return allowed;
    };
};

// Whether an envelope of `sender` concerns `own`: its record names it, or this node already holds a version at the key
// it is a version at (or takes down), or the envelope a DeleteAction names.
const concerns = (store: NodeStore, own: string, body: Pick<DeliverBody, `envelope`>): boolean => {
    const { head, record } = body.envelope;
    if (record === undefined) {
        return false;
    }
    const named = edgesOf(record).some((edge) => {
        const ref = parseReference(edge.target);
        return ref !== undefined && (ref.kind === `author` || ref.kind === `envelope` || ref.kind === `record`) && ref.author === own;
    });
    const key = keyOf(record);
    const deletion = deletionOf(record);
    return named || (key !== undefined && store.holdsKey(head.author, key)) || (deletion?.kind === `envelope` && store.held(deletion.id)?.author === head.author);
};

// Why a delivery is not for this node as it stands (missing work, sealed where that is not taken, the recipient's own),
// or undefined. `holder` is this node's author, whose work the delivery must carry; `recipient` whom it is for.
const addressProblem = (deps: DeliverDeps, holder: string, body: DeliverBody, id: string, sealedTaken: boolean): DeliverOutcome | undefined => {
    if (!checkPow(deliverySubject({ holder, to: body.to, id }), body.pow, deps.deliverBits)) {
        return refuse(403, `the delivery does not carry the work this node asks for`, { pow: deps.deliverBits });
    }
    if (body.envelope.head.lane === `sealed` && !sealedTaken) {
        return refuse(422, `sealed deliveries are not opened here yet`);
    }
    return body.envelope.head.author === body.to ? refuse(400, `an author's own envelopes are not delivered to it`) : undefined;
};

// The envelope checked against its author's key set, and the statements that read its signer in; or the refusal saying
// why not. A sealed envelope cannot be read for whom it concerns, so it is taken as concerning the recipient it was
// sent to.
export const verifiedOf = (store: NodeStore, recipient: string, body: Pick<DeliverBody, `envelope` | `statements`>): VerifiedDelivery | DeliverOutcome => {
    const { head } = body.envelope;
    const set = heldKeySet(store, head.author, body.statements ?? []);
    if (!set.ok) {
        return refuse(422, `its author's key set does not verify: ${set.reason}`);
    }
    const checked = checkEnvelope(body.envelope, set.value.state, suiteVerify);
    if (!checked.ok) {
        return refuse(422, `the envelope does not verify: ${checked.reason}`);
    }
    if (head.lane !== `sealed` && !concerns(store, recipient, body)) {
        return refuse(422, `the envelope does not concern ${recipient}`);
    }
    return { checked: checked.value, statements: ancestryOf(set.value, head.signer) ?? [] };
};

// A delivery for an author this node shelters: checked as one for its own author would be, then held for that author.
const forSheltered = async (deps: DeliverDeps, shelter: ShelterIntake, holder: string, body: DeliverBody, id: string, allow: (sender: string, now: number) => boolean): Promise<DeliverOutcome> => {
    const problem = addressProblem(deps, holder, body, id, true);
    if (problem !== undefined) {
        return problem;
    }
    const verified = verifiedOf(deps.store, body.to, body);
    if (`ok` in verified) {
        return verified;
    }
    const sender = body.envelope.head.author;
    return allow(sender, deps.now()) ? shelter.hold(body, verified) : refuse(429, `${sender} delivered to this node too often; slow down`, { retryAfterS: 60 });
};

export const createDelivery = (deps: DeliverDeps) => {
    const allow = senderLimit(PER_SENDER_PER_MINUTE);
    return async (body: DeliverBody): Promise<DeliverOutcome> => {
        const self = await deps.self.ensure().catch((error: Error) => error);
        if (self instanceof Error) {
            return refuse(503, `this node cannot take deliveries now: ${self.message}`);
        }
        const id = envelopeId(body.envelope);
        if (body.to !== self.author) {
            const { shelter } = deps;
            if (shelter !== undefined && (await shelter.shelters(body.to))) {
                return forSheltered(deps, shelter, self.author, body, id, allow);
            }
            return refuse(404, `this node takes deliveries for ${self.author} and the authors it shelters only`);
        }
        const problem = addressProblem(deps, self.author, body, id, false);
        if (problem !== undefined) {
            return problem;
        }
        if (deps.store.has(id)) {
            return { ok: true, id, stored: false };
        }
        const verified = verifiedOf(deps.store, self.author, body);
        if (`ok` in verified) {
            return verified;
        }
        const sender = body.envelope.head.author;
        if (!allow(sender, deps.now())) {
            return refuse(429, `${sender} delivered to this node too often; slow down`, { retryAfterS: 60 });
        }
        deps.store.transaction(() => {
            mergeKeySet(deps.store, sender, verified.statements, deps.now());
            deps.store.accept(verified.checked, { via: `deliver`, receivedAt: deps.now() });
        });
        return { ok: true, id, stored: true };
    };
};
