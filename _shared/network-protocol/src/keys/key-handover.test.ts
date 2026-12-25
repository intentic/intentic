import { at, authorFor, deviceKeyOf, handoverOf, keyIdFor, keySetFor, logOf, signerFor } from "../identity.testing.js";
import { ancestryOf, handoverStatement, KeyStatementBodySchema, type KeyStatement, keyStatus, locatorBinds, signedBy, signStatement, statementId, vouchFromDocument } from "../key-log.js";
import { addAt, inForce, removeAt, why } from "./key-set.testing.js";

// The recovery key's own handovers are in key-recovery*.test.ts: it takes seconds a signature, so they run apart.

const SANDBOX = "sbx-alice";
const v1 = keySetFor("alice");
const v2 = keySetFor("alice rotated");
const v3 = keySetFor("alice rotated twice");
const v4 = keySetFor("alice rotated thrice");
const laptop = keySetFor("alice laptop");
const laptop2 = keySetFor("alice laptop rotated");
const phone = keySetFor("alice phone");
const watch = keySetFor("alice watch");
const thief = keySetFor("thief");
const V1 = keyIdFor(v1);
const V2 = keyIdFor(v2);
const V3 = keyIdFor(v3);
const V4 = keyIdFor(v4);
const LAPTOP = keyIdFor(laptop);
const LAPTOP2 = keyIdFor(laptop2);
const PHONE = keyIdFor(phone);
const EVERYTHING = { upTo: 9, sealedUpTo: 9, keysUpTo: 9 };

// Every order of a few statements.
const orders = <T>(items: readonly T[]): T[][] => (items.length <= 1 ? [[...items]] : items.flatMap((item, index) => orders(items.toSpliced(index, 1)).map((rest) => [item, ...rest])));

describe("an s2s key rotation, as a handover", () => {
    it("puts the successor in the place of the key that vouched for it", async () => {
        const { inception, author } = await authorFor(v1, { sandbox: SANDBOX });
        const addLaptop = await addAt(author, v1, 1, laptop);
        const late = await addAt(author, v1, 2, thief);
        const handover = await handoverOf(author, SANDBOX, v2, v1, 60, { retires: { upTo: 4, sealedUpTo: 1, keysUpTo: 1 } });
        const set = logOf(author, [inception, addLaptop, late, handover]);

        expect(inForce(set)).toEqual([LAPTOP, V2].toSorted());
        expect(set.state.keys.get(V2)).toMatchObject({ follows: V1, path: [inception, handover].map(statementId), key: deviceKeyOf(v2, SANDBOX) });
        expect(set.state.keys.get(V2)?.parent).toBeUndefined();
        // The key it replaced is retired at the counts the handover states, on all three lanes.
        expect(set.state.keys.get(V1)?.removed).toEqual({ at: at(60), upTo: 4, sealedUpTo: 1, keysUpTo: 1, by: [statementId(handover)], successor: V2 });
        expect(keyStatus(set.state, V1, "public", 4)).toBe("ok");
        expect(keyStatus(set.state, V1, "public", 5)).toBe("void");
        expect(keyStatus(set.state, V1, "sealed", 2)).toBe("void");
        expect(why(set, late)).toBe("void: its signer left the set at a lower count");
        expect(locatorBinds(set.state, v2.public)).toBe(true);
        expect(locatorBinds(set.state, v1.public)).toBe(false);

        // What hung under the old key hangs under the successor: it may remove the laptop the old key added.
        const remove = await removeAt(author, v2, 1, { key: LAPTOP });
        expect(inForce(logOf(author, [inception, addLaptop, handover, remove]))).toEqual([V2]);
    });

    it("lets no replaced key remove what its successor added", async () => {
        const { inception, author } = await authorFor(v1, { sandbox: SANDBOX });
        const handover = await handoverOf(author, SANDBOX, v2, v1, 60, { retires: EVERYTHING });
        const addLaptop = await addAt(author, v2, 1, laptop);
        const remove = await removeAt(author, v1, 1, { key: LAPTOP });
        const set = logOf(author, [inception, handover, addLaptop, remove]);
        expect(inForce(set)).toEqual([LAPTOP, V2].toSorted());
        expect(why(set, remove)).toBe("void: its signer may remove only itself and the keys below it");
    });

    it("says what the replaced key keeps, and reads no vouch from a document without one", async () => {
        const { author } = await authorFor(v1, { sandbox: SANDBOX });
        const handover = await handoverOf(author, SANDBOX, v2, v1, 60, { retires: EVERYTHING });
        if (handover.statement.op !== "handover") {
            throw new Error("not a handover");
        }
        const { key, vouch } = handover.statement;
        expect(KeyStatementBodySchema.safeParse(handoverStatement({ author, at: at(60), key, vouch })).success).toBe(false);
        expect(KeyStatementBodySchema.safeParse(handoverStatement({ author, at: at(60), key, vouch, retires: EVERYTHING, removes: [{ key: V1, ...EVERYTHING }] })).success).toBe(false);
        expect(vouchFromDocument({ sandbox: SANDBOX, keys: v1.public })).toBeUndefined();
    });

    it("resolves chains of two and three rotations in whatever order they arrive", async () => {
        const { inception, author } = await authorFor(v1, { sandbox: SANDBOX });
        const first = await handoverOf(author, SANDBOX, v2, v1, 60, { retires: { upTo: 3, sealedUpTo: 0, keysUpTo: 0 } });
        const second = await handoverOf(author, SANDBOX, v3, v2, 120, { retires: { upTo: 2, sealedUpTo: 0, keysUpTo: 0 } });
        const third = await handoverOf(author, SANDBOX, v4, v3, 180, { retires: { upTo: 1, sealedUpTo: 0, keysUpTo: 0 } });

        for (const order of orders([inception, first, second])) {
            const set = logOf(author, order);
            expect(inForce(set)).toEqual([V3]);
            expect(set.state.keys.get(V3)).toMatchObject({ follows: V2, path: [inception, first, second].map(statementId) });
            expect(set.state.keys.get(V1)?.removed).toMatchObject({ upTo: 3, successor: V2 });
            expect(set.state.keys.get(V2)?.removed).toMatchObject({ upTo: 2, successor: V3 });
        }
        for (const order of orders([inception, first, second, third])) {
            const set = logOf(author, order);
            expect(inForce(set)).toEqual([V4]);
            expect(set.dropped).toEqual([]);
        }

        // A link that has not arrived leaves the later ones waiting, and the set as it was.
        const gap = logOf(author, [third, inception, second]);
        expect(inForce(gap)).toEqual([V1]);
        expect(why(gap, second)).toBe("pending: the key that vouches for it is not a key this set holds");
        expect(why(gap, third)).toBe("pending: the key that vouches for it is not a key this set holds");

        // The inception and the handovers on the way are all a node that holds nothing needs to verify the newest key.
        const carried = ancestryOf(logOf(author, [inception, first, second, third]), V4) ?? [];
        expect(carried.map(statementId)).toEqual([inception, first, second, third].map(statementId));
        expect(inForce(logOf(author, carried))).toEqual([V4]);
    });

    it("voids both handovers when one key hands its place to two", async () => {
        const { inception, author } = await authorFor(v1);
        const addLaptop = await addAt(author, v1, 1, laptop, { sandbox: "sbx-laptop" });
        const toSuccessor = await handoverOf(author, "sbx-laptop", laptop2, laptop, 60, { retires: { upTo: 5, sealedUpTo: 0, keysUpTo: 0 } });
        const toThief = await handoverOf(author, "sbx-laptop", thief, laptop, 61, { retires: EVERYTHING });
        const set = logOf(author, [inception, addLaptop, toSuccessor, toThief]);
        expect(inForce(set)).toEqual([LAPTOP, V1].toSorted());
        expect(why(set, toSuccessor)).toBe("void: the key that vouches for it handed its place to more than one key");
        expect(why(set, toThief)).toBe("void: the key that vouches for it handed its place to more than one key");
        expect([...set.state.flagged]).toEqual([LAPTOP]);

        // The key above settles it: it removes the copied key, keeping the one handover that was the laptop's own.
        const remove = await removeAt(author, v1, 2, { key: LAPTOP, upTo: 7, keeps: [statementId(toSuccessor)] });
        const repaired = logOf(author, [inception, addLaptop, toSuccessor, toThief, remove]);
        expect(inForce(repaired)).toEqual([LAPTOP2, V1].toSorted());
        expect(repaired.state.keys.get(LAPTOP2)).toMatchObject({ parent: V1, follows: LAPTOP });
        expect(repaired.state.keys.get(LAPTOP)?.removed).toMatchObject({ upTo: 5, successor: LAPTOP2 });
        expect(why(repaired, toThief)).toBe("void: the key that vouches for it was removed keeping other statements");
    });

    it("outlives the removal of the key that vouched, which is why a stolen key is removed naming what to keep", async () => {
        const { inception, author } = await authorFor(v1);
        const addLaptop = await addAt(author, v1, 1, laptop, { sandbox: "sbx-laptop" });
        const addPhone = await addAt(author, laptop, 1, phone);
        const handover = await handoverOf(author, "sbx-laptop", laptop2, laptop, 60, { retires: { upTo: 5, sealedUpTo: 5, keysUpTo: 5 } });
        // The successor stays when the key it replaced is removed afterwards, and the lower bounds hold.
        const remove = await removeAt(author, v1, 2, { key: LAPTOP, upTo: 2, sealedUpTo: 9, keysUpTo: 1 });
        const removed = logOf(author, [inception, addLaptop, addPhone, handover, remove]);
        expect(inForce(removed)).toEqual([LAPTOP2, PHONE, V1].toSorted());
        expect(removed.state.keys.get(LAPTOP)?.removed).toMatchObject({ upTo: 2, sealedUpTo: 5, keysUpTo: 1, successor: LAPTOP2 });

        // So a removal by counts alone leaves a stolen key able to hand its place on. A removal that lists what the
        // set rests on (`signedBy`) leaves it nothing: no handover, and no second statement at a count it used.
        const byThief = await handoverOf(author, "sbx-laptop", thief, laptop, 61, { retires: EVERYTHING });
        const twice = await addAt(author, laptop, 1, watch);
        expect(inForce(logOf(author, [inception, addLaptop, addPhone, remove, byThief]))).toContain(keyIdFor(thief));
        const trusted = signedBy(logOf(author, [inception, addLaptop, addPhone]), LAPTOP);
        expect([...trusted].toSorted()).toEqual([addLaptop, addPhone].map(statementId).toSorted());
        const frozen = await removeAt(author, v1, 2, { key: LAPTOP, upTo: 2, keysUpTo: 1, keeps: trusted });
        const set = logOf(author, [inception, addLaptop, addPhone, frozen, byThief, twice]);
        expect(inForce(set)).toEqual([PHONE, V1].toSorted());
        expect(why(set, byThief)).toBe("void: the key that vouches for it was removed keeping other statements");
        expect(why(set, twice)).toBe("void: its signer was removed keeping other statements");
    });

    it("holds the lowest counts when a handover is signed again, until a removal of the successor names the one to keep", async () => {
        const { inception, author } = await authorFor(v1);
        const addLaptop = await addAt(author, v1, 1, laptop, { sandbox: "sbx-laptop" });
        const handover = await handoverOf(author, "sbx-laptop", laptop2, laptop, 60, { retires: { upTo: 5, sealedUpTo: 5, keysUpTo: 5 } });
        if (handover.statement.op !== "handover") {
            throw new Error("not a handover");
        }
        // Whoever holds the successor can wrap the same vouch again, saying the old key keeps nothing.
        const { key, vouch } = handover.statement;
        const again = await signStatement(handoverStatement({ author, at: at(90), key, vouch, retires: { upTo: 0, sealedUpTo: 0, keysUpTo: 0 } }), signerFor(laptop2));
        const both = logOf(author, [inception, addLaptop, handover, again]);
        expect(both.state.keys.get(LAPTOP)?.removed).toMatchObject({ upTo: 0, sealedUpTo: 0, keysUpTo: 0 });
        expect(inForce(both)).toEqual([LAPTOP2, V1].toSorted());
        const remove = await removeAt(author, v1, 2, { key: LAPTOP2, upTo: 3, keeps: [statementId(handover)] });
        const settled = logOf(author, [inception, addLaptop, handover, again, remove]);
        expect(settled.state.keys.get(LAPTOP)?.removed).toMatchObject({ upTo: 5, sealedUpTo: 5, keysUpTo: 5 });
        expect(settled.state.keys.get(LAPTOP2)?.removed).toMatchObject({ upTo: 3 });
        expect(inForce(settled)).toEqual([V1]);
    });

    it("refuses a vouch that is not the vouching key's word for this very successor", async () => {
        const { inception, author } = await authorFor(v1, { sandbox: SANDBOX });
        const good = await handoverOf(author, SANDBOX, v2, v1, 60, { retires: EVERYTHING });
        if (good.statement.op !== "handover") {
            throw new Error("not a handover");
        }
        const reads = (statement: KeyStatement) => {
            const set = logOf(author, [inception, statement]);
            return { inForce: inForce(set), why: why(set, statement) };
        };

        // The vouch lifted into a handover for another key: it is for the successor's fingerprint, and this is not it.
        const lifted = await signStatement(handoverStatement({ author, at: at(61), key: deviceKeyOf(thief, SANDBOX), vouch: good.statement.vouch, retires: EVERYTHING }), signerFor(thief));
        expect(reads(lifted)).toEqual({ inForce: [V1], why: "invalid: the vouch's signature does not verify" });
        // The handover signed by another key than the one it brings in.
        const forged = await signStatement(good.statement, signerFor(thief));
        expect(reads(forged)).toEqual({ inForce: [V1], why: "invalid: its signature does not verify" });
        // A vouch the key gave for another sandbox.
        const elsewhere = await handoverOf(author, "sbx-other", v2, v1, 60, { retires: EVERYTHING });
        expect(reads(elsewhere)).toEqual({ inForce: [V1], why: "void: the vouch is for another sandbox than the vouching key's" });
        // A vouch by a key that is not the author's.
        const stranger = await handoverOf(author, SANDBOX, v2, thief, 60, { retires: EVERYTHING });
        expect(reads(stranger)).toEqual({ inForce: [V1], why: "pending: the key that vouches for it is not a key this set holds" });
        expect(reads(good)).toEqual({ inForce: [V2], why: undefined });
    });
});
