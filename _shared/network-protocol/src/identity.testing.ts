import { hsigPublicFromBytes, hsigSign, hsigSigFromBytes, hsigSigToBytes, hsigVerify } from "@intentic/sandbox-contract/crypto";
import { generateKeySet, generateRecoveryKey, type S2sKeySetV2, type S2sRecoveryKeyV2, signExtensionPayload } from "@intentic/sandbox-contract/s2s";
import { sha256 } from "@noble/hashes/sha2.js";
import { EXTENSION_SUITE_DOMAIN, NETWORK_EXTENSION, type PayloadSigner, signedMessage, type SuiteVerifier } from "./author-id.js";
import { concatBytes, toBase64Url, utf8 } from "./bytes.js";
import { checkKeyLog, genesisStatement, type KeyLog, type KeyStatement, signStatement } from "./key-log.js";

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

// The host's suite verify, over the contract's hsig.
export const verify: SuiteVerifier = ({ suite, domain, message, signature, publicKey }) => {
    const key = hsigPublicFromBytes(suite, publicKey);
    const sig = hsigSigFromBytes(suite, signature);
    return key !== undefined && sig !== undefined && hsigVerify(suite, domain, message, sig, key);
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

// A one-key author: its genesis statement and the log it makes. Its genesis names the recovery key, if any, by its
// public key, or by its s2s/2 fingerprint alone as a sandbox's node does (`fingerprintOnly`).
export const authorFor = async (
    keySet: S2sKeySetV2,
    options: { readonly sandbox?: string; readonly recovery?: S2sRecoveryKeyV2; readonly fingerprintOnly?: boolean } = {},
): Promise<{ readonly genesis: KeyStatement; readonly log: KeyLog }> => {
    const key = deviceKeyOf(keySet, options.sandbox);
    const recovery = options.fingerprintOnly === true ? options.recovery?.fingerprint : options.recovery?.public;
    const statement = recovery === undefined ? genesisStatement({ key, at: T0 }) : genesisStatement({ key, at: T0, recovery });
    const genesis = await signStatement(statement, signerFor(keySet));
    const log = checkKeyLog(statement.author, [genesis], verify);
    if (!log.ok) {
        throw new Error(`identity.testing: ${log.reason}`);
    }
    return { genesis, log: log.value };
};

// The log these statements make, or a thrown reason.
export const logOf = (author: string, statements: readonly KeyStatement[]): KeyLog => {
    const log = checkKeyLog(author, statements, verify);
    if (!log.ok) {
        throw new Error(`identity.testing: ${log.reason}`);
    }
    return log.value;
};
