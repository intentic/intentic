import type { S2sKeySetV2, S2sRecoveryKeyV2 } from "@intentic/sandbox-contract/s2s";
import { at, deviceKeyOf, keyIdFor, signerFor, signerOf, signingAs } from "../identity.testing.js";
import { addStatement, type KeySet, type KeyStatement, keysInForce, removeStatement, signAccept, signStatement, statementId } from "../key-log.js";

// What the key set's tests share: statements at counts a test names (so it can sign two at one count), and what a
// reading says about one statement. Never for anything that ships.

export const inForce = (set: KeySet): string[] => keysInForce(set.state).map((record) => record.id).toSorted();

// Why the reading left a statement out, or undefined when the state rests on it.
export const why = (set: KeySet, signed: KeyStatement): string | undefined => {
    const dropped = set.dropped.find((each) => each.id === statementId(signed));
    return dropped === undefined ? undefined : `${dropped.kind}: ${dropped.reason}`;
};

// An `add` at a count: the added key accepts its parent (`accepts`, when a test has it accept another), and the parent
// signs. `by` is a key set, or a recovery key to bring the key in at the top.
export const addAt = async (author: string, by: S2sKeySetV2 | S2sRecoveryKeyV2, n: number, added: S2sKeySetV2, options: { readonly accepts?: string; readonly sandbox?: string } = {}): Promise<KeyStatement> => {
    const as = signingAs(by);
    const accept = await signAccept({ author, key: keyIdFor(added), parent: options.accepts ?? as.signer }, signerFor(added));
    return signStatement(addStatement({ author, ...as, n, at: at(n), key: deviceKeyOf(added, options.sandbox), accept }), signerOf(by));
};

export interface Removing {
    readonly key: string;
    readonly upTo?: number;
    readonly sealedUpTo?: number;
    readonly keysUpTo?: number;
    readonly keeps?: readonly string[];
}
// A `remove` at a count, keeping nothing unless the test says what.
export const removeAt = (author: string, by: S2sKeySetV2 | S2sRecoveryKeyV2, n: number, { key, upTo = 0, sealedUpTo = 0, keysUpTo = 0, keeps }: Removing): Promise<KeyStatement> =>
    signStatement(removeStatement({ author, ...signingAs(by), n, at: at(100 + n), key, upTo, sealedUpTo, keysUpTo, keeps }), signerOf(by));
