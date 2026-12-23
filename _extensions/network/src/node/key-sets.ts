import { checkKeySet, KEY_SET_MAX, type KeySet, type KeyStatement, statementId, type Verdict } from "@intentic/network-protocol";
import type { NodeStore } from "./node-store.js";
import { suiteVerify } from "./suite-verify.js";

/* AN AUTHOR'S KEY SET AS THIS NODE READS AND KEEPS IT. A key set is read from whatever statements are at hand, in any
   order (checkKeySet): the ones this node holds and any more a push, a delivery or a holder's keys door brought. What it
   keeps of them is what the protocol asks of a holder (SPEC.md, "Serving and carrying a set"): the statements the state
   rests on, in the order they rest on each other, then the void ones (evidence), then a few pending ones (they count
   once what they wait on arrives), never an invalid one, and never more than KEY_SET_MAX. The keys door serves them in
   that order.

   WHICH COPY. A statement's id hashes the statement and not its signature, so two holders can serve one statement under
   two signatures, one of which does not verify. Of each statement this node keeps the copy whose signature the reading
   verified (checkKeySet says which), and when the reading verified none (a pending statement whose signer is not in the
   set yet), the copy it held already, or else the first that arrived: a copy that verified is never replaced by one that
   did not, and one that did not is replaced by one that did as soon as it arrives. */

// The pending statements kept for one author: what may count later, without letting anyone fill the set with them.
const PENDING_KEPT_MAX = 64;

// An author's key set from what this node holds and `more`.
export const heldKeySet = (store: Pick<NodeStore, `statements`>, author: string, more: readonly unknown[] = []): Verdict<KeySet> =>
    checkKeySet(author, [...store.statements(author), ...more], suiteVerify);

// What a holder keeps of the statements a set was read from (those it held first), in the order it serves them: of
// each, the copy the reading verified, or else the first copy among them.
const keptOf = (set: KeySet, statements: readonly KeyStatement[]): KeyStatement[] => {
    const first = new Map<string, KeyStatement>();
    for (const statement of statements) {
        const id = statementId(statement);
        if (!first.has(id)) {
            first.set(id, statement);
        }
    }
    const of = (kind: `pending` | `void`): KeyStatement[] => set.dropped.flatMap((dropped) => (dropped.kind === kind ? (dropped.copy ?? first.get(dropped.id) ?? []) : []));
    return [...set.used, ...of(`void`), ...of(`pending`).slice(0, PENDING_KEPT_MAX)].slice(0, KEY_SET_MAX);
};

// An author's key set with `more` merged into what this node holds, kept as a holder keeps it when it reads. Nothing is
// kept when it does not (no inception among them, or one that does not verify).
export const mergeKeySet = (store: Pick<NodeStore, `statements` | `keepStatements`>, author: string, more: readonly KeyStatement[], at: number): Verdict<KeySet> => {
    const all = [...store.statements(author), ...more];
    const set = checkKeySet(author, all, suiteVerify);
    if (set.ok) {
        store.keepStatements(author, keptOf(set.value, all), at);
    }
    return set;
};
