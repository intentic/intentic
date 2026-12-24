import { at, authorFor, handoverOf, keyIdFor, keySetFor, logOf, recoveryKeyFor, recoverySignerFor, signerFor } from "../identity.testing.js";
import { ancestryOf, handoverStatement, keyStatus, nextStatement, signStatement, statementId } from "../key-log.js";
import { addAt, inForce, removeAt, why } from "./key-set.testing.js";

const SANDBOX = "sbx-alice";
const v1 = keySetFor("alice");
const v2 = keySetFor("alice rotated");
const v3 = keySetFor("alice rotated twice");
const v4 = keySetFor("alice rotated thrice");
const laptop = keySetFor("alice laptop");
const phone = keySetFor("alice phone");
const tablet = keySetFor("alice tablet");
const watch = keySetFor("alice watch");
const thief = keySetFor("thief");
const recovery = recoveryKeyFor("alice");
const V1 = keyIdFor(v1);
const V2 = keyIdFor(v2);
const V3 = keyIdFor(v3);
const V4 = keyIdFor(v4);
const LAPTOP = keyIdFor(laptop);
const PHONE = keyIdFor(phone);
const TABLET = keyIdFor(tablet);
const WATCH = keyIdFor(watch);
const EVERYTHING = { upTo: 9, sealedUpTo: 9, keysUpTo: 9 };
// Each of these signs with a recovery key, hsig-root/1, which takes seconds a signature.
const SLOW = 120_000;

describe("the recovery key", () => {
    it("vouches a key in at the top, removing the sandbox's earlier keys the handover lists", async () => {
        const { inception, author } = await authorFor(v1, { sandbox: SANDBOX, recovery, fingerprintOnly: true });
        const addLaptop = await addAt(author, v1, 1, laptop, { sandbox: "sbx-laptop" });
        const rotated = await handoverOf(author, SANDBOX, v2, v1, 60, { retires: EVERYTHING });
        const before = logOf(author, [inception, addLaptop, rotated]);
        expect(before.state.recovery).toEqual({ fingerprint: recovery.fingerprint, hsigRoot: undefined });

        const removes = [
            { key: V1, upTo: 2, sealedUpTo: 0, keysUpTo: 1 },
            { key: V2, upTo: 0, sealedUpTo: 0, keysUpTo: 0 },
            { key: LAPTOP, upTo: 0, sealedUpTo: 0, keysUpTo: 0 },
        ];
        const recovered = await handoverOf(author, SANDBOX, v3, recovery, 120, { removes });
        const set = logOf(author, [recovered, rotated, addLaptop, inception]);

        // The inception named the recovery key by fingerprint alone: the vouch carries the key, and that is enough.
        expect(set.state.recovery).toEqual({ fingerprint: recovery.fingerprint, hsigRoot: recovery.public.hsigRoot });
        expect(set.state.keys.get(V3)).toMatchObject({ path: [inception, recovered].map(statementId) });
        expect(set.state.keys.get(V3)?.parent).toBeUndefined();
        expect(set.state.keys.get(V3)?.follows).toBeUndefined();
        // The sandbox's earlier keys leave at the counts it lists, the lowest holding; a key of another sandbox stays.
        expect(inForce(set)).toEqual([LAPTOP, V3].toSorted());
        expect(set.state.keys.get(V1)?.removed).toMatchObject({ upTo: 2, sealedUpTo: 0, keysUpTo: 1, successor: V2 });
        expect(set.state.keys.get(V2)?.removed).toMatchObject({ upTo: 0, sealedUpTo: 0, keysUpTo: 0 });
        expect(inForce(logOf(author, ancestryOf(set, V3) ?? []))).toEqual([V3]);

        // A later recovery removes the key of this one. That key, stolen, signs its handover again to remove the newer
        // key in turn, and reaches nothing: the recovery key vouched for the newer one later, by its own clock.
        const again = await handoverOf(author, SANDBOX, v4, recovery, 180, { removes: [{ key: V3, upTo: 1, sealedUpTo: 0, keysUpTo: 0 }] });
        if (recovered.statement.op !== "handover") {
            throw new Error("not a handover");
        }
        const { key, vouch } = recovered.statement;
        const back = await signStatement(handoverStatement({ author, at: at(200), key, vouch, removes: [{ key: V4, upTo: 0, sealedUpTo: 0, keysUpTo: 0 }] }), signerFor(v3));
        const later = logOf(author, [inception, addLaptop, rotated, recovered, again, back]);
        expect(inForce(later)).toEqual([LAPTOP, V4].toSorted());
        expect(later.state.keys.get(V3)?.removed).toMatchObject({ upTo: 1 });
        expect(why(later, back)).toBeUndefined();
    }, SLOW);

    it("brings a key in at the top and removes any key, known by its fingerprint alone", async () => {
        const { inception, author, log } = await authorFor(v1, { recovery, fingerprintOnly: true });
        const addLaptop = await addAt(author, v1, 1, laptop);
        const top = await addAt(author, recovery, 1, tablet);
        const gone = await removeAt(author, recovery, 2, { key: V1, upTo: 3, keysUpTo: 1 });
        const set = logOf(author, [inception, addLaptop, top, gone]);
        expect(inForce(set)).toEqual([LAPTOP, TABLET].toSorted());
        expect(set.state.keys.get(TABLET)).toMatchObject({ path: [inception, top].map(statementId) });
        expect(set.state.keys.get(TABLET)?.parent).toBeUndefined();
        expect(keyStatus(set.state, V1, "public", 3)).toBe("ok");
        expect(keyStatus(set.state, V1, "public", 4)).toBe("void");
        expect(set.state.counts.get("recovery")).toBe(2);
        expect(set.state.recovery?.hsigRoot).toBe(recovery.public.hsigRoot);
        // A key at the top is beside the others, not above them.
        const reach = await removeAt(author, tablet, 1, { key: LAPTOP });
        expect(why(logOf(author, [inception, addLaptop, top, reach]), reach)).toBe("void: its signer may remove only itself and the keys below it");
        // Writing from the set needs the key itself while the set knows only its fingerprint.
        expect(() => nextStatement(log.state, at(1), { op: "annul", statements: [statementId(top)] })).toThrow("recovery key");
        expect(nextStatement(set.state, at(1), { op: "annul", statements: [statementId(top)] })).toMatchObject({ n: 3, recoveryKey: recovery.public });
    }, SLOW);

    it("annuls a statement, which is then read as absent", async () => {
        const { inception, author, log } = await authorFor(v1, { recovery });
        const one = await addAt(author, v1, 1, laptop);
        const other = await addAt(author, v1, 1, thief);
        expect(inForce(logOf(author, [inception, one, other]))).toEqual([V1]);
        const annul = await signStatement(nextStatement(log.state, at(50), { op: "annul", statements: [statementId(other)] }), recoverySignerFor(recovery));
        const set = logOf(author, [annul, other, one, inception]);
        expect(inForce(set)).toEqual([LAPTOP, V1].toSorted());
        expect(why(set, other)).toBe("void: the recovery key annulled it");
        expect(set.state.flagged.size).toBe(0);
    }, SLOW);

    it("gives a key that signed its way into two places the one it names, as it removes it", async () => {
        const { inception, author } = await authorFor(v1, { recovery });
        const tree = [inception, await addAt(author, v1, 1, laptop), await addAt(author, v1, 2, tablet)];
        const underLaptop = await addAt(author, laptop, 1, phone);
        const underTablet = await addAt(author, tablet, 1, phone);
        const byPhone = await addAt(author, phone, 1, watch);
        const remove = await removeAt(author, recovery, 1, { key: PHONE, upTo: 5, keysUpTo: 1, keeps: [underLaptop, byPhone].map(statementId) });
        const set = logOf(author, [...tree, underLaptop, underTablet, byPhone, remove]);
        // The phone is gone, but from one place: what it signed up to its bounds stands, the watch it added included.
        expect(set.state.keys.get(PHONE)).toMatchObject({ parent: LAPTOP, removed: { upTo: 5, keysUpTo: 1 } });
        expect(keyStatus(set.state, PHONE, "public", 5)).toBe("ok");
        expect(inForce(set)).toEqual([LAPTOP, TABLET, V1, WATCH].toSorted());
        expect(why(set, underTablet)).toBe("void: the key it brings in was removed keeping another of its ways in");
        expect(set.state.flagged.size).toBe(0);
    }, SLOW);
});
