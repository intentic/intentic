import { SIGN_PURPOSES, type SuiteCheck, type SuiteVerifier, verifyPayload } from "../author-id.js";
import { authorOf, KEY_SET_MAX, type KeyStatement, type KeyStatementBody, KeyStatementSchema, statementId } from "./key-statement.js";
import { fail, pass, type Verdict } from "../verdict.js";

/* THE FIRST PASS OVER AN AUTHOR'S STATEMENTS (key-set.ts reads the rest): each is parsed and given its id, the copies
   of one statement are folded together, another author's are set aside, and the inception is found and checked. What is
   kept and what is left out is collected here as the reading goes on, with the copy of each statement whose signature
   verified: an id hashes the statement and not its signature, so a holder can serve a copy under a signature that does
   not verify, and the reading keeps one that does. */

// One statement, with every signature it arrived under, in the order of the signatures: hsig/1 signs anew each time, so
// one statement may come twice, and each copy is tried.
export interface Held {
    readonly id: string;
    readonly statement: KeyStatementBody;
    readonly sigs: string[];
}
export type Of<Op extends KeyStatementBody["op"]> = Held & { readonly statement: Extract<KeyStatementBody, { op: Op }> };
export const isOp = <Op extends KeyStatementBody["op"]>(held: Held, op: Op): held is Of<Op> => held.statement.op === op;

// A statement the state does not rest on, and why:
// - `invalid`: malformed, another author's, or a signature in it does not verify. Never worth keeping.
// - `pending`: nothing checked it yet, because the key that signed or vouched is not in the set. It may count once more
//   of the set arrives.
// - `void`: it verifies, and a rule of the set voids it. A holder keeps it: a void statement is evidence (of a count
//   signed twice, a place handed over twice), and it stands again if the recovery key annuls what voided it.
// `copy` is the statement under a signature that verified, when the reading checked one: what a holder keeps of it.
export interface DroppedStatement {
    readonly id: string;
    readonly reason: string;
    readonly kind: "invalid" | "pending" | "void";
    readonly copy?: KeyStatement | undefined;
}

export interface Reading {
    readonly author: string;
    readonly verify: SuiteVerifier;
    // The statements the state rests on, by id, each under a signature that verified, in an order where every statement
    // comes after the ones it rests on.
    readonly used: Map<string, KeyStatement>;
    readonly dropped: Map<string, DroppedStatement>;
    readonly malformed: DroppedStatement[];
    // Each statement under the first of its signatures that verified, once one did.
    readonly verified: Map<string, KeyStatement>;
}

export const use = (reading: Reading, held: Held, copy: KeyStatement): void => {
    if (!reading.dropped.has(held.id)) {
        reading.used.set(held.id, copy);
    }
};
export const drop = (reading: Reading, held: Held, kind: DroppedStatement["kind"], reason: string): void => {
    if (!reading.used.has(held.id) && !reading.dropped.has(held.id)) {
        reading.dropped.set(held.id, { id: held.id, reason, kind });
    }
};
export const settled = (reading: Reading, held: Held): boolean => reading.used.has(held.id) || reading.dropped.has(held.id);

// The copy of a statement whose signature verifies under this key, if one does: each copy is tried, in the order of their
// signatures, so which one is kept does not depend on the order they arrived in.
export const signedCopy = (reading: Reading, held: Held, suite: SuiteCheck["suite"], publicKey: string): KeyStatement | undefined => {
    const sig = held.sigs.find((each) => verifyPayload({ verify: reading.verify, suite, publicKey, purpose: SIGN_PURPOSES.keySet, payload: held.statement, sig: each }));
    if (sig === undefined) {
        return undefined;
    }
    const copy = { statement: held.statement, sig };
    if (!reading.verified.has(held.id)) {
        reading.verified.set(held.id, copy);
    }
    return copy;
};
// The copy of a statement whose signature verified in this reading, if one did.
export const verifiedCopy = (reading: Reading, id: string): KeyStatement | undefined => reading.verified.get(id);

const byId = (left: { readonly id: string }, right: { readonly id: string }): number => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
export const sortedById = <T extends { readonly id: string }>(items: Iterable<T>): T[] => [...items].toSorted(byId);

// Every statement that parses, by id, with the signatures it came under.
const parsed = (reading: Reading, items: readonly unknown[]): Held[] => {
    const held = new Map<string, Held>();
    for (const item of items) {
        const signed = KeyStatementSchema.safeParse(item);
        if (!signed.success) {
            reading.malformed.push({ id: "", reason: `a statement is malformed: ${signed.error.issues[0]?.message ?? "malformed"}`, kind: "invalid" });
            continue;
        }
        const id = statementId(signed.data);
        const known = held.get(id);
        if (known === undefined) {
            held.set(id, { id, statement: signed.data.statement, sigs: [signed.data.sig] });
        } else if (!known.sigs.includes(signed.data.sig)) {
            known.sigs.push(signed.data.sig);
            known.sigs.sort();
        }
    }
    return sortedById(held.values());
};

export interface FirstPass {
    readonly reading: Reading;
    readonly inception: Of<"inception">;
    // Every other statement of this author, by id.
    readonly held: readonly Held[];
}

// The author's statements from whatever was fetched. Fails only when the author's inception is not among them, or does
// not verify under the key it names: nothing else can be checked without it.
export const readStatements = (author: string, items: readonly unknown[], verify: SuiteVerifier): Verdict<FirstPass> => {
    if (items.length > KEY_SET_MAX * 4) {
        return fail(`a key set is read from at most ${KEY_SET_MAX * 4} statements`);
    }
    const reading: Reading = { author, verify, used: new Map(), dropped: new Map(), malformed: [], verified: new Map() };
    const held: Held[] = [];
    let inception: Of<"inception"> | undefined;
    for (const each of parsed(reading, items)) {
        if (authorOf(each.statement) !== author) {
            drop(reading, each, "invalid", "it is a statement of another author");
        } else if (isOp(each, "inception")) {
            inception = each;
        } else {
            held.push(each);
        }
    }
    const copy = inception === undefined ? undefined : signedCopy(reading, inception, "hsig/1", inception.statement.key.hsig);
    if (inception === undefined || copy === undefined) {
        return fail(`no inception statement of ${author} verifies`);
    }
    use(reading, inception, copy);
    return pass({ reading, inception, held });
};
