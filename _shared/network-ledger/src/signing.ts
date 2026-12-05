import { sha256 } from "@noble/hashes/sha2.js";
import { canonicalBytes, type Checkpoint, concatBytes, SIGNING, toHex, utf8 } from "@intentic/network-protocol";
import { type HsigPublicKey, type HsigSig, HsigSigSchema } from "./codec.js";

/* WHO SIGNS WHAT, and the exact bytes. Every signature on the ledger is hsig/1 (Ed25519 and ML-DSA-87, both must verify),
   over `intentic-sig/1 <domain>\n` and a message; this package never holds a key, so the host hands in a signer and a
   verifier (README, Signatures). Four signers:
   - A WITNESS signs its batch headers and its close statements as its sandbox identity, through the host's extension
     signing door: domain `s2s/2:ext`, message `ext:intentic.network/<purpose>\n` and the statement's canonical JSON,
     purpose `ledger.batch` or `ledger.close`. The witness never holds its identity key, and no such signature verifies as
     anything the core signs.
   - A PERSONHOOD KEY signs its key-chain entries: domain `intentic-ledger/1:entry`, message the entry's canonical JSON
     without `sig`. It is held by the person's own client, never by a sandbox.
   - An OPERATOR (a personhood key in the `operator` namespace) signs its consent to run a witness: domain
     `intentic-ledger/1:operator`, message the consent's canonical JSON.
   - A LOG AUTHOR signs its log's checkpoints as its sandbox identity (network-protocol's SIGNING): domain `s2s/2:ext`,
     message `ext:intentic.network/log.checkpoint\n` and `{ body }`'s canonical JSON. The ledger checks that signature
     under the key its state pins for the account (README, Checkpoint keys), never under a node's own pin. */

export const LEDGER_EXTENSION = "intentic.network";
export const EXTENSION_SUITE_DOMAIN = "s2s/2:ext";
export const WITNESS_PURPOSES = ["ledger.batch", "ledger.close"] as const;
export type WitnessPurpose = (typeof WITNESS_PURPOSES)[number];
export const KEY_CHAIN_DOMAIN = "intentic-ledger/1:entry";
export const OPERATOR_DOMAIN = "intentic-ledger/1:operator";

// The message a witness's statement is signed as, under EXTENSION_SUITE_DOMAIN.
export const witnessMessage = <T>(purpose: WitnessPurpose, statement: T): Uint8Array =>
    concatBytes(utf8(`ext:${LEDGER_EXTENSION}/${purpose}\n`), canonicalBytes(statement));

// What an operator signs to let a registry witness: the ledger, the witness and its key, so the consent is for that key only.
export interface OperatorConsent {
    readonly v: 1;
    readonly kind: "operator";
    readonly ledger: string;
    readonly witness: string;
    readonly witnessKey: HsigPublicKey;
}
export const operatorConsent = (ledger: string, witness: string, witnessKey: HsigPublicKey): OperatorConsent => ({ v: 1, kind: "operator", ledger, witness, witnessKey });

// The host's hsig/1 check: true only when both halves of `sig` verify over `intentic-sig/1 <domain>\n` ‖ message under `key`.
export type HsigVerifier = (domain: string, message: Uint8Array, key: HsigPublicKey, sig: HsigSig) => boolean | Promise<boolean>;
// A witness's signing door: the host signs `witnessMessage(purpose, statement)` under EXTENSION_SUITE_DOMAIN as itself.
export type WitnessSigner = <T>(purpose: WitnessPurpose, statement: T) => Promise<HsigSig>;

// The message a log checkpoint is signed as, under EXTENSION_SUITE_DOMAIN.
export const checkpointMessage = (body: string): Uint8Array => concatBytes(utf8(`ext:${SIGNING.extension}/${SIGNING.purpose}\n`), canonicalBytes({ body }));

// Whether `key` signed this checkpoint: its signature is hsig/1 (P6) and verifies over its body. Nothing about the body is
// read here; the caller checks it names the log and the tree it should.
export const checkpointSignedBy = async (verify: HsigVerifier, key: HsigPublicKey, checkpoint: Checkpoint): Promise<boolean> => {
    const sig = HsigSigSchema.safeParse(checkpoint.sig);
    return sig.success && (await verify(EXTENSION_SUITE_DOMAIN, checkpointMessage(checkpoint.body), key, sig.data));
};

// Whether a witness signed `statement` for `purpose`.
export const verifyWitness = async <T>(verify: HsigVerifier, key: HsigPublicKey, purpose: WitnessPurpose, statement: T, sig: HsigSig): Promise<boolean> =>
    await verify(EXTENSION_SUITE_DOMAIN, witnessMessage(purpose, statement), key, sig);

/* A verifier that remembers its answers: a batch header's signature is checked once however many certificates cite it,
   and one close checks the same reveal for its own computation and for scoring. Keyed by SHA-256 of what was checked. */
const DIGESTS_KEPT = 4096;
export const cachingVerifier = (verify: HsigVerifier, max = 1 << 16): HsigVerifier => {
    const seen = new Map<string, boolean>();
    // A key (3.5 KB) or signature (6.3 KB) is hashed once however often it comes back: the same string each time.
    const digests = new Map<string, string>();
    const digestOf = (text: string): string => {
        let digest = digests.get(text);
        if (digest === undefined) {
            digest = toHex(sha256(utf8(text)));
            if (digests.size >= DIGESTS_KEPT) {
                digests.clear();
            }
            digests.set(text, digest);
        }
        return digest;
    };
    return async (domain, message, key, sig) => {
        const id = toHex(sha256(concatBytes(utf8(`${domain}\n${digestOf(key.hsig)}\n${digestOf(sig.hsig)}\n`), message)));
        const known = seen.get(id);
        if (known !== undefined) {
            return known;
        }
        const answer = await verify(domain, message, key, sig);
        if (seen.size >= max) {
            seen.clear();
        }
        seen.set(id, answer);
        return answer;
    };
};
