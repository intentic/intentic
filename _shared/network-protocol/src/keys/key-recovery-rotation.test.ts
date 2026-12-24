import { at, authorFor, handoverOf, keyIdFor, keySetFor, logOf, recoveryKeyFor, recoverySignerFor } from "../identity.testing.js";
import { nextStatement, recoveryHandovers, recoveryStatement, signStatement, statementId } from "../key-log.js";
import { addAt, inForce, why } from "./key-set.testing.js";

const SANDBOX = "sbx-alice";
const v1 = keySetFor("alice");
const v2 = keySetFor("alice rotated");
const v3 = keySetFor("alice rotated twice");
const tablet = keySetFor("alice tablet");
const thief = keySetFor("thief");
const recovery = recoveryKeyFor("alice");
const nextRecovery = recoveryKeyFor("alice next");
const otherRecovery = recoveryKeyFor("thief");
const V1 = keyIdFor(v1);
const V2 = keyIdFor(v2);
const V3 = keyIdFor(v3);
const TABLET = keyIdFor(tablet);
// Each of these signs with a recovery key, hsig-root/1, which takes seconds a signature.
const SLOW = 120_000;

describe("the recovery key, naming its successor", () => {
    let made: ReturnType<typeof rotate> | undefined;
    const rotate = async () => {
        const { inception, author } = await authorFor(v1, { sandbox: SANDBOX, recovery });
        const kept = await handoverOf(author, SANDBOX, v2, recovery, 30);
        const unkept = await handoverOf(author, SANDBOX, v3, recovery, 31);
        const before = logOf(author, [inception, kept, unkept]);
        const rotation = await signStatement(nextStatement(before.state, at(40), { op: "recovery", recovery: nextRecovery.public, keeps: [statementId(kept)] }), recoverySignerFor(recovery));
        const byNext = await addAt(author, nextRecovery, 1, tablet);
        return { inception, author, kept, unkept, before, rotation, byNext };
    };
    const rotated = (): ReturnType<typeof rotate> => {
        made ??= rotate();
        return made;
    };

    it("names its successor, and from that count on signs and vouches for nothing more", async () => {
        const { inception, author, kept, unkept, before, rotation, byNext } = await rotated();
        expect(inForce(before)).toEqual([V1, V2, V3].toSorted());
        expect(recoveryHandovers(before).toSorted()).toEqual([kept, unkept].map(statementId).toSorted());
        const early = logOf(author, [inception, kept, unkept, byNext]);
        expect(why(early, byNext)).toBe("pending: it is signed by a recovery key this set does not know for this author");

        const late = await addAt(author, recovery, 2, thief);
        const set = logOf(author, [byNext, late, rotation, unkept, kept, inception]);
        expect(set.state.recovery).toEqual({ fingerprint: nextRecovery.fingerprint, hsigRoot: nextRecovery.public.hsigRoot });
        expect(set.state.counts.get("recovery")).toBe(1);
        expect(inForce(set)).toEqual([TABLET, V1, V2].toSorted());
        expect(set.state.keys.get(TABLET)?.path).toEqual([inception, rotation, byNext].map(statementId));
        expect(why(set, late)).toBe("void: the recovery key signed it after it named its successor");
        expect(why(set, unkept)).toBe("void: the recovery key that vouches for it named its successor without keeping it");
        expect(set.state.flagged.size).toBe(0);
    }, SLOW);

    it("has no successor when the count that names one was signed twice", async () => {
        const { inception, author, kept, unkept, rotation, byNext } = await rotated();
        const again = await signStatement(recoveryStatement({ author, n: 1, at: at(41), recoveryKey: recovery.public, recovery: otherRecovery.public }), recoverySignerFor(recovery));
        const set = logOf(author, [inception, kept, unkept, rotation, again, byNext]);
        // Neither key it named is the recovery key, and its vouches count for nothing: it cannot be told which was meant.
        expect(why(set, rotation)).toBe("void: the recovery key signed two statements at count 1");
        expect(why(set, again)).toBe("void: the recovery key signed two statements at count 1");
        expect(why(set, byNext)).toBe("pending: it is signed by a recovery key this set does not know for this author");
        expect(set.state.recovery?.fingerprint).toBe(recovery.fingerprint);
        expect([...set.state.flagged]).toEqual(["recovery"]);
        expect(inForce(set)).toEqual([V1]);
    }, SLOW);
});
