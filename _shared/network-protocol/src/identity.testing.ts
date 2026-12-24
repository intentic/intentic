import { hsigPublicFromBytes, hsigSign, hsigSigFromBytes, hsigSigToBytes, hsigVerify } from "@intentic/sandbox-contract/crypto";
import { generateKeySet, generateRecoveryKey, type S2sKeySetV2, type S2sRecoveryKeyV2, signExtensionPayload, signIdentity, vouchFor } from "@intentic/sandbox-contract/s2s";
import { sha256 } from "@noble/hashes/sha2.js";
import { EXTENSION_SUITE_DOMAIN, keyIdOf, NETWORK_EXTENSION, type PayloadSigner, signedMessage, type SuiteVerifier } from "./author-id.js";
import { concatBytes, toBase64Url, utf8 } from "./bytes.js";
import {
    authorOf,
    type Bounds,
    checkKeySet,
    handoverStatement,
    inceptionStatement,
    type KeySet,
    type KeyStatement,
    nextStatement,
    type Removal,
    signAccept,
    signStatement,
    vouchFromDocument,
} from "./key-log.js";

// Test fixtures: real hsig/1 key sets a test can name (the same bytes every run), the suite verify a host hands in, and
// a signer that signs exactly as `api.identity.sign` does. Never for anything that ships.

const seeded = (seed: string) => {
    let counter = 0;
    return (length: number): Uint8Array => {
        const blocks: Uint8Array[] = [];
        for (let made = 0; made < length; made += 32) {
            blocks.push(sha256(utf8(`${seed}:${counter++}`)));
        }
        return concatBytes(...blocks).slice(0, length);
    };
};

export const keySetFor = (name: string): S2sKeySetV2 => generateKeySet(seeded(`network key set ${name}`));
export const recoveryKeyFor = (name: string): S2sRecoveryKeyV2 => generateRecoveryKey(seeded(`network recovery ${name}`));

// The host's suite verify, over the contract's hsig. It is a pure function and the tests read the same statements over and
// over (every order, every page), so each verdict is worked out once a file.
const verdicts = new Map<string, boolean>();
export const verify: SuiteVerifier = ({ suite, domain, message, signature, publicKey }) => {
    const asked = `${suite} ${domain} ${message.length} ${signature.length} ${toBase64Url(sha256(concatBytes(message, signature, publicKey)))}`;
    let verdict = verdicts.get(asked);
    if (verdict === undefined) {
        const key = hsigPublicFromBytes(suite, publicKey);
        const sig = hsigSigFromBytes(suite, signature);
        verdict = key !== undefined && sig !== undefined && hsigVerify(suite, domain, message, sig, key);
        verdicts.set(asked, verdict);
    }
    return verdict;
};

// What `api.identity.sign(purpose, payload)` answers in a sandbox holding this key set: its `sig.hsig`.
export const signerFor =
    (keySet: S2sKeySetV2): PayloadSigner =>
    async (purpose, payload) =>
        signExtensionPayload(NETWORK_EXTENSION, purpose, payload, keySet).hsig;

// A recovery key signing a statement itself (hsig-root/1, seconds of work).
export const recoverySignerFor =
    (recovery: S2sRecoveryKeyV2): PayloadSigner =>
    async (purpose, payload) =>
        toBase64Url(hsigSigToBytes(hsigSign(EXTENSION_SUITE_DOMAIN, signedMessage(purpose, payload), recovery.keys)));

export const deviceKeyOf = (keySet: S2sKeySetV2, sandbox?: string) =>
    sandbox === undefined ? { hsig: keySet.public.hsig, hkem: keySet.public.hkem } : { hsig: keySet.public.hsig, hkem: keySet.public.hkem, sandbox };

export const T0 = "2026-12-05T10:00:00.000Z";
export const at = (seconds: number): string => new Date(Date.parse(T0) + seconds * 1000).toISOString();

export const keyIdFor = (keySet: S2sKeySetV2): string => keyIdOf(keySet.public.hsig) ?? "";

// The key set these statements make, or a thrown reason.
export const logOf = (author: string, statements: readonly KeyStatement[]): KeySet => {
    const set = checkKeySet(author, statements, verify);
    if (!set.ok) {
        throw new Error(`identity.testing: ${set.reason}`);
    }
    return set.value;
};

// A one-key author: its inception statement (`genesis`, the name the envelope's tests know it by), the author id that
// statement hashes to, and the key set it makes. The inception names the recovery key, if any, by its public key, or by
// its s2s/2 fingerprint alone as a sandbox's node does (`fingerprintOnly`).
export const authorFor = async (
    keySet: S2sKeySetV2,
    options: { readonly sandbox?: string; readonly recovery?: S2sRecoveryKeyV2; readonly fingerprintOnly?: boolean } = {},
): Promise<{ readonly genesis: KeyStatement; readonly inception: KeyStatement; readonly author: string; readonly log: KeySet }> => {
    const key = deviceKeyOf(keySet, options.sandbox);
    const recovery = options.fingerprintOnly === true ? options.recovery?.fingerprint : options.recovery?.public;
    const statement = recovery === undefined ? inceptionStatement({ key, at: T0 }) : inceptionStatement({ key, at: T0, recovery });
    const inception = await signStatement(statement, signerFor(keySet));
    const author = authorOf(statement);
    return { genesis: inception, inception, author, log: logOf(author, [inception]) };
};

const isRecovery = (by: S2sKeySetV2 | S2sRecoveryKeyV2): by is S2sRecoveryKeyV2 => "keys" in by;
export const signerOf = (by: S2sKeySetV2 | S2sRecoveryKeyV2): PayloadSigner => (isRecovery(by) ? recoverySignerFor(by) : signerFor(by));
// Who signs, as a statement names it: a key id, or `recovery` with the recovery key itself.
export const signingAs = (by: S2sKeySetV2 | S2sRecoveryKeyV2) => (isRecovery(by) ? { signer: "recovery", recoveryKey: by.public } : { signer: keyIdFor(by) });

// An `add` as two hosts make it: the added key accepts its parent, and the parent signs the statement. `by` is the
// parent's key set, or a recovery key to bring the key in at the top.
export const addKey = async (set: KeySet, by: S2sKeySetV2 | S2sRecoveryKeyV2, added: S2sKeySetV2, seconds: number, sandbox?: string): Promise<KeyStatement> => {
    const as = signingAs(by);
    const accept = await signAccept({ author: set.state.author, key: keyIdFor(added), parent: as.signer }, signerFor(added));
    return signStatement(nextStatement(set.state, at(seconds), { op: "add", ...as, key: deviceKeyOf(added, sandbox), accept }), signerOf(by));
};

// A `remove` signed by a key set, or by a recovery key.
export const removeKey = (
    set: KeySet,
    by: S2sKeySetV2 | S2sRecoveryKeyV2,
    removal: { readonly key: string; readonly upTo: number; readonly sealedUpTo: number; readonly keysUpTo?: number; readonly keeps?: readonly string[] },
    seconds: number,
): Promise<KeyStatement> => signStatement(nextStatement(set.state, at(seconds), { op: "remove", ...signingAs(by), ...removal }), signerOf(by));

// A handover as a sandbox's node makes it after an s2s rotation: the identity document the daemon serves for the new
// key set, whose `prev` is the vouch (by the key set it replaces, or by the recovery key), wrapped and signed by the new
// key set.
export const handoverOf = async (
    author: string,
    sandbox: string,
    successor: S2sKeySetV2,
    by: S2sKeySetV2 | S2sRecoveryKeyV2,
    seconds: number,
    says: { readonly retires?: Bounds; readonly removes?: readonly Removal[] } = {},
): Promise<KeyStatement> => {
    const when = Date.parse(at(seconds));
    const prev = vouchFor(sandbox, successor, isRecovery(by) ? { by: "recovery", recovery: by } : { by: "key", keySet: by }, when);
    const read = vouchFromDocument(signIdentity({ sandbox, name: sandbox, host: `${sandbox}.box.example`, domains: [], issuedAt: when }, successor, prev));
    if (read === undefined) {
        throw new Error("identity.testing: the document carries no s2s/2 vouch");
    }
    return signStatement(handoverStatement({ author, at: at(seconds), key: read.key, vouch: read.vouch, retires: says.retires, removes: says.removes }), signerFor(successor));
};
