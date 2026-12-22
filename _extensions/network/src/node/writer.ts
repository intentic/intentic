import type { IdentityReach } from "@intentic/extension-api";
import { APPROVAL_FIELD, type CheckedEnvelope, checkEnvelope, checkRecord, type Envelope, envelopeHead, type Json, laneOf, type NetworkRecord, SIGN_PURPOSES } from "@intentic/network-protocol";
import type { Accepted, NodeStore } from "./node-store.js";
import { deviceSigner, RotatedError, type SelfAuthor } from "./self.js";
import { suiteVerify } from "./suite-verify.js";

/* THIS SANDBOX'S ENVELOPES, WRITTEN ONE AT A TIME. Behind one lock, so the device key's count is one past every count it
   used: the record checked against its profile and its key rule (an authored work carries its `identifier`, a
   DeleteAction names one of this author's own records or envelopes), the head built from it (its count, a signed time
   never earlier than the author's last, the record's digest), signed through `api.identity.sign("envelope", head)`, the
   envelope checked as any reader checks it (against this author's own key set), and only then kept, with what it makes
   the node drop and its index, in one transaction. A signer that fails writes nothing. A signature that came back from
   another key (the sandbox rotated its s2s key between reading its document and signing) is thrown away and the
   envelope written again under the new key, once the key set has followed. */

export interface WriterDeps {
    readonly store: NodeStore;
    readonly self: SelfAuthor;
    readonly identity: IdentityReach;
    readonly now: () => number;
}

// What a write chooses: the record, whose data says what it is (a new version at its key, a DeleteAction…). The device
// adds its key, count and clock.
export interface EnvelopeChoice {
    readonly record: NetworkRecord;
    // The host's proof of a person's yes, carried in the head (envelope.ts APPROVAL).
    readonly cosign?: Json | undefined;
}

export interface Written extends Accepted {
    readonly checked: CheckedEnvelope;
}

const isoOf = (at: number): string => new Date(at).toISOString();

// A signed time no earlier than the author's last, so a later write is a later version.
const nextAt = (now: number, last: string | undefined): string => {
    const at = isoOf(now);
    return last === undefined || at > last ? at : isoOf(Date.parse(last) + 1);
};

export const createWriter = (deps: WriterDeps) => {
    const { store } = deps;
    let chain: Promise<unknown> = Promise.resolve();
    const serial = <T>(run: () => Promise<T>): Promise<T> => {
        const next = chain.then(run, run);
        // allow(silent-catch): the caller of `next` hears its failure; the chain only orders the writes after it
        chain = next.catch(() => undefined);
        return next;
    };

    const attempt = async (choice: EnvelopeChoice, fresh: boolean): Promise<Written> => {
        const self = await deps.self.ensure(fresh);
        const record = checkRecord(choice.record, self.author);
        if (!record.ok) {
            throw new Error(record.reason);
        }
        const head = envelopeHead({
            author: self.author,
            signer: self.signer,
            n: store.nextCount(self.author, self.signer, `public`),
            at: nextAt(deps.now(), store.lastAt(self.author)),
            record: choice.record,
        });
        if (choice.cosign !== undefined) {
            head[APPROVAL_FIELD] = choice.cosign;
        }
        const sig = await deviceSigner(deps.identity, self.signer)(SIGN_PURPOSES.envelope, head);
        const envelope: Envelope = { head, sig, record: choice.record };
        const checked = checkEnvelope(envelope, self.state, suiteVerify);
        if (!checked.ok) {
            throw new Error(`the envelope this sandbox signed does not verify: ${checked.reason}`);
        }
        const accepted = store.accept(checked.value, { via: `self`, receivedAt: deps.now() });
        return { ...accepted, checked: checked.value };
    };

    const append = (choice: EnvelopeChoice): Promise<Written> =>
        serial(async () => {
            try {
                return await attempt(choice, false);
            } catch (error) {
                if (!(error instanceof RotatedError)) {
                    throw error;
                }
                return attempt(choice, true);
            }
        });

    return { append, laneOf };
};

export type Writer = ReturnType<typeof createWriter>;
