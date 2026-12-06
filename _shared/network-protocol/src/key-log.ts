import type { DeviceKey, RecoveryKey } from "./author-id.js";
import { type KeySetState, nextCount } from "./keys/key-set-state.js";
import {
    addStatement,
    annulStatement,
    type Bounds,
    handoverStatement,
    type KeyStatementBody,
    recoveryStatement,
    type Removal,
    removeStatement,
    type SandboxKey,
    type Vouch,
} from "./keys/key-statement.js";

/* AN AUTHOR'S KEYS (intentic-network/4), under the name the rest of the package imports them by. The key log of
   intentic-network/3, a chain of statements with fork rules, is gone: an author's statements are now a set, read in any
   order into a tree of authority.
   - keys/key-statement.ts: the statements, their ids, and the writers;
   - keys/key-set.ts: reading a set into its state (`checkKeySet`), and the statements that carry one key (`ancestryOf`);
   - keys/key-set-state.ts: the state, and what the envelope code and the doors ask of it (`keyStatus`, `keyInForce`…). */

export type { DroppedStatement } from "./keys/key-set-read.js";
export * from "./keys/key-set-state.js";
export * from "./keys/key-set.js";
export * from "./keys/key-statement.js";

// The recovery key signs under `signer: "recovery"`, and its statement carries the key: the one the set shows, or the
// one named here (`recoveryKey`) when the set knows it only by fingerprint.
interface ByRecovery {
    readonly recoveryKey?: RecoveryKey;
}
type Next =
    | ({ readonly op: "add"; readonly signer: string; readonly key: DeviceKey; readonly accept: string } & ByRecovery)
    | ({ readonly op: "remove"; readonly signer: string; readonly key: string; readonly upTo: number; readonly sealedUpTo: number; readonly keysUpTo?: number; readonly keeps?: readonly string[] } & ByRecovery)
    | { readonly op: "handover"; readonly key: SandboxKey; readonly vouch: Vouch; readonly retires?: Bounds; readonly removes?: readonly Removal[] }
    | ({ readonly op: "recovery"; readonly recovery: RecoveryKey; readonly keeps?: readonly string[] } & ByRecovery)
    | ({ readonly op: "annul"; readonly statements: readonly string[] } & ByRecovery);

const signingRecovery = (state: KeySetState, given: RecoveryKey | undefined): RecoveryKey => {
    const hsigRoot = given?.hsigRoot ?? state.recovery?.hsigRoot;
    if (hsigRoot === undefined) {
        throw new TypeError("the set does not show this author's recovery key: name it (`recoveryKey`)");
    }
    return { hsigRoot };
};

// A statement written from the set a host holds: its author, and for a counted one the signer's next count. A removal
// that names no `keysUpTo` keeps every statement of the removed key this set has seen (its own, when a key removes
// itself); a host that removes a stolen key names the last count it trusts instead.
export const nextStatement = (state: KeySetState, at: string, next: Next): KeyStatementBody => {
    const { author } = state;
    if (next.op === "handover") {
        return handoverStatement({ author, at, key: next.key, vouch: next.vouch, retires: next.retires, removes: next.removes });
    }
    if (next.op === "recovery" || next.op === "annul") {
        const signed = { author, n: nextCount(state, "recovery"), at, recoveryKey: signingRecovery(state, next.recoveryKey) };
        return next.op === "recovery" ? recoveryStatement({ ...signed, recovery: next.recovery, keeps: next.keeps }) : annulStatement({ ...signed, statements: next.statements });
    }
    const signed = { author, signer: next.signer, n: nextCount(state, next.signer), at, recoveryKey: next.signer === "recovery" ? signingRecovery(state, next.recoveryKey) : undefined };
    if (next.op === "add") {
        return addStatement({ ...signed, key: next.key, accept: next.accept });
    }
    const keysUpTo = next.keysUpTo ?? (next.signer === next.key ? signed.n : nextCount(state, next.key) - 1);
    return removeStatement({ ...signed, key: next.key, upTo: next.upTo, sealedUpTo: next.sealedUpTo, keysUpTo, keeps: next.keeps });
};
