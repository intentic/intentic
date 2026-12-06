import { keyIdOf, s2sKeySetFingerprint, s2sRecoveryFingerprint, SIGN_PURPOSES, type SuiteCheck, VOUCH_SUITE_DOMAIN, verifyPayload } from "../author-id.js";
import { canonicalBytes, fromBase64Url } from "../bytes.js";
import { drop, type Held, isOp, type Of, type Reading, signedCopy } from "./key-set-read.js";
import { acceptPayload, type HandoverBody, type KeyStatement } from "./key-statement.js";

/* HOW A KEY ENTERS, checked on its own before the tree is read: an `add` whose key accepted its parent, a `handover`
   whose vouch and signature verify. Neither counts yet: a way in stands only when what signed it stands (the parent of
   the add, the key that vouched), and where a key stands is its nearest way in that does. That is the tree's to say
   (key-set.ts), read from the top. */

// A handover that verifies by itself: the key that vouched (`recovery` for the recovery key) and the key it brings in.
export interface Handover {
    readonly held: Of<"handover">;
    readonly copy: KeyStatement;
    readonly from: string;
    readonly to: string;
}

const verifiesRaw = (reading: Reading, suite: SuiteCheck["suite"], key: string, sig: string, message: Uint8Array): boolean => {
    const signature = fromBase64Url(sig);
    const publicKey = fromBase64Url(key);
    return signature !== undefined && publicKey !== undefined && reading.verify({ suite, domain: VOUCH_SUITE_DOMAIN, message, signature, publicKey });
};

// Why an s2s vouch does not carry the successor, read exactly as s2s/2 made it: its fingerprint is over the keys it
// shows, and its signature verifies over the canonical `{ sandbox, successor, by, fingerprint, at }` under
// `s2s/2:identity-prev`, where `successor` is the new key set's `isk2:` fingerprint.
const vouchProblem = (reading: Reading, { vouch, key }: HandoverBody): string | undefined => {
    const message = canonicalBytes({ sandbox: key.sandbox, successor: s2sKeySetFingerprint(key), by: vouch.by, fingerprint: vouch.fingerprint, at: vouch.at });
    if (vouch.by === "key") {
        if (s2sKeySetFingerprint(vouch.keys) !== vouch.fingerprint) {
            return "the vouch's keys are not the ones its fingerprint names";
        }
        return verifiesRaw(reading, "hsig/1", vouch.keys.hsig, vouch.sig.hsig, message) ? undefined : "the vouch's signature does not verify";
    }
    if (s2sRecoveryFingerprint(vouch.keys) !== vouch.fingerprint) {
        return "the vouch's recovery key is not the one its fingerprint names";
    }
    return verifiesRaw(reading, "hsig-root/1", vouch.keys.hsigRoot, vouch.sig.hsigRoot, message) ? undefined : "the recovery key's vouch does not verify";
};

// The handovers whose vouch verifies and whose successor signed them. Whether the key that vouched is one of this
// author's is the tree's to say.
export const readHandovers = (reading: Reading, held: readonly Held[]): Handover[] => {
    const handovers: Handover[] = [];
    for (const each of held) {
        if (!isOp(each, "handover")) {
            continue;
        }
        const { vouch, key } = each.statement;
        const problem = vouchProblem(reading, each.statement);
        const copy = problem === undefined ? signedCopy(reading, each, "hsig/1", key.hsig) : undefined;
        if (copy === undefined) {
            drop(reading, each, "invalid", problem ?? "its signature does not verify");
        } else {
            handovers.push({ held: each, copy, from: vouch.by === "key" ? (keyIdOf(vouch.keys.hsig) ?? "") : "recovery", to: each.statement.signer });
        }
    }
    return handovers;
};

// The adds whose key accepted the parent that signs them: the added key's own signature, for the purpose `key-accept`,
// over `{ v, author, key, parent }`. Whether the parent's signature stands is the tree's to say.
export const readAdds = (reading: Reading, held: readonly Held[]): Of<"add">[] => {
    const adds: Of<"add">[] = [];
    for (const each of held) {
        if (!isOp(each, "add")) {
            continue;
        }
        const { key, signer, accept } = each.statement;
        const payload = acceptPayload({ author: reading.author, key: keyIdOf(key.hsig) ?? "", parent: signer });
        if (verifyPayload({ verify: reading.verify, suite: "hsig/1", publicKey: key.hsig, purpose: SIGN_PURPOSES.keyAccept, payload, sig: accept })) {
            adds.push(each);
        } else {
            drop(reading, each, "invalid", "the key it adds did not accept this parent");
        }
    }
    return adds;
};
