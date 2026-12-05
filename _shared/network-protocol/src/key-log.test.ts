import { signIdentity, vouchFor } from "@intentic/sandbox-contract/s2s";
import { KEY_ID, keyIdOf } from "./author-id.js";
import { at, authorFor, deviceKeyOf, keySetFor, logOf, recoveryKeyFor, recoverySignerFor, signerFor, T0, verify } from "./identity.testing.js";
import {
    checkKeyLog,
    genesisStatement,
    type KeyLog,
    type KeyStatement,
    keysInForce,
    keysInForceAt,
    keyStatus,
    locatorBinds,
    nextStatement,
    signStatement,
    statementId,
    vouchFromDocument,
    VouchSchema,
} from "./key-log.js";

const SANDBOX = "sbx-alice";
const alice = keySetFor("alice");
const laptop = keySetFor("alice laptop");
const phone = keySetFor("alice phone");
const rotated = keySetFor("alice rotated");
const thief = keySetFor("thief");
const recovery = recoveryKeyFor("alice");
const ALICE = keyIdOf(alice.public.hsig) ?? "";
const LAPTOP = keyIdOf(laptop.public.hsig) ?? "";
const T0_MS = Date.parse(T0);

const facts = { sandbox: SANDBOX, name: "Alice", host: "alice.box.example", domains: [], issuedAt: T0_MS };
// The documents the daemon serves after a rotation by key, and after a recovery: their `prev` is what the log reads.
const rotatedDoc = signIdentity(facts, rotated, vouchFor(SANDBOX, rotated, { by: "key", keySet: alice }, T0_MS + 60_000));
const recoveredDoc = signIdentity(facts, rotated, vouchFor(SANDBOX, rotated, { by: "recovery", recovery }, T0_MS + 60_000));

const append = async (log: KeyLog, signer: Parameters<typeof signStatement>[1], next: Parameters<typeof nextStatement>[2], seconds: number): Promise<KeyStatement> =>
    signStatement(nextStatement(log.state, at(seconds), next), signer);

describe("an author's key log", () => {
    it("names the author by its genesis key, in a spelling that fits a URI authority", async () => {
        const { log } = await authorFor(alice, { sandbox: SANDBOX });
        expect(ALICE).toMatch(KEY_ID);
        expect(log.state.author).toBe(ALICE);
        expect(keysInForce(log.state).map((record) => record.id)).toEqual([ALICE]);
        expect(locatorBinds(log.state, alice.public)).toBe(true);
        expect(locatorBinds(log.state, laptop.public)).toBe(false);
    });

    it("refuses a genesis another key signed, and a log with no genesis", async () => {
        const { genesis } = await authorFor(alice);
        const forged = await signStatement(genesis.statement, signerFor(thief));
        expect(checkKeyLog(ALICE, [forged], verify)).toEqual({ ok: false, reason: `no genesis statement of ${ALICE} verifies` });
        expect(checkKeyLog(ALICE, [], verify).ok).toBe(false);
    });

    it("adds and removes device keys, a removal keeping what the key signed up to its bounds", async () => {
        const { genesis, log } = await authorFor(alice);
        const add = await append(log, signerFor(alice), { op: "add", key: deviceKeyOf(laptop), signer: ALICE }, 10);
        const withLaptop = logOf(ALICE, [genesis, add]);
        const remove = await append(withLaptop, signerFor(laptop), { op: "remove", key: ALICE, upTo: 10, sealedUpTo: 2, signer: LAPTOP }, 20);
        const after = logOf(ALICE, [remove, add, genesis]);
        expect(after.chain.map((signed) => signed.statement.op)).toEqual(["genesis", "add", "remove"]);
        expect(keysInForce(after.state).map((record) => record.id)).toEqual([LAPTOP]);
        expect([keyStatus(after.state, ALICE, "public", 10), keyStatus(after.state, ALICE, "public", 11)]).toEqual(["ok", "void"]);
        expect([keyStatus(after.state, ALICE, "sealed", 2), keyStatus(after.state, ALICE, "sealed", 3)]).toEqual(["ok", "void"]);
        expect(keyStatus(after.state, keyIdOf(thief.public.hsig) ?? "", "public", 1)).toBe("unknown");
        expect(keysInForceAt(after.state, at(15)).map((record) => record.id).toSorted()).toEqual([ALICE, LAPTOP].toSorted());
        expect(keysInForceAt(after.state, at(25)).map((record) => record.id)).toEqual([LAPTOP]);
    });

    it("drops statements by a key it never added, by a removed key, signed earlier than the one before, or changed", async () => {
        const { genesis, log } = await authorFor(alice);
        const stranger = await append(log, signerFor(thief), { op: "add", key: deviceKeyOf(thief), signer: keyIdOf(thief.public.hsig) ?? "" }, 10);
        expect(logOf(ALICE, [genesis, stranger]).dropped).toEqual([{ id: statementId(stranger), reason: "it is signed by a key the log never added" }]);

        const selfRemoval = await append(log, signerFor(alice), { op: "remove", key: ALICE, upTo: 3, sealedUpTo: 0, signer: ALICE }, 10);
        const removed = logOf(ALICE, [genesis, selfRemoval]);
        const late = await append(removed, signerFor(alice), { op: "add", key: deviceKeyOf(laptop), signer: ALICE }, 20);
        expect(logOf(ALICE, [genesis, selfRemoval, late]).dropped).toEqual([{ id: statementId(late), reason: "it is signed by a removed key" }]);

        const backdated = await signStatement({ ...nextStatement(log.state, at(10), { op: "add", key: deviceKeyOf(laptop), signer: ALICE }), at: "2026-12-05T09:00:00.000Z" }, signerFor(alice));
        expect(logOf(ALICE, [genesis, backdated]).dropped[0]?.reason).toBe("it is signed earlier than the statement before it");

        const add = await append(log, signerFor(alice), { op: "add", key: deviceKeyOf(laptop), signer: ALICE }, 10);
        const changed = { ...add, statement: { ...add.statement, key: deviceKeyOf(phone) } };
        expect(logOf(ALICE, [genesis, changed]).dropped[0]?.reason).toBe("its signature does not verify");
    });

    it("lets only the recovery key name its successor", async () => {
        const { genesis, log } = await authorFor(alice, { recovery });
        const bySelf = await signStatement({ ...nextStatement(log.state, at(10), { op: "recovery", recovery: recoveryKeyFor("other").public }), signer: ALICE }, signerFor(alice));
        expect(logOf(ALICE, [genesis, bySelf]).dropped[0]?.reason).toBe("only the recovery key names its successor");
    });
});

describe("rotation through the s2s identity document", () => {
    it("adds the successor the document's prev vouches for, and retires the voucher at its last count", async () => {
        const { genesis, log } = await authorFor(alice, { sandbox: SANDBOX });
        const fromDoc = vouchFromDocument(rotatedDoc);
        expect(fromDoc?.vouch.by).toBe("key");
        if (fromDoc === undefined) {
            return;
        }
        const vouch = await append(log, signerFor(rotated), { op: "vouch", ...fromDoc, removes: [{ key: ALICE, upTo: 41, sealedUpTo: 3 }] }, 60);
        const after = logOf(ALICE, [genesis, vouch]);
        expect(after.dropped).toEqual([]);
        expect(keysInForce(after.state).map((record) => record.id)).toEqual([keyIdOf(rotated.public.hsig)]);
        expect(locatorBinds(after.state, rotatedDoc.keys)).toBe(true);
        expect(locatorBinds(after.state, alice.public)).toBe(false);
        expect([keyStatus(after.state, ALICE, "public", 41), keyStatus(after.state, ALICE, "public", 42)]).toEqual(["ok", "void"]);
        // The author id stays the genesis key's: rotation never renames an author.
        expect(after.state.author).toBe(ALICE);
    });

    it("refuses a vouch for another sandbox, by a key not in force, or wrapped by another key", async () => {
        const { genesis, log } = await authorFor(alice, { sandbox: SANDBOX });
        const fromDoc = vouchFromDocument(rotatedDoc);
        if (fromDoc === undefined) {
            throw new Error("the rotated document carries a vouch");
        }
        const elsewhere = await append(log, signerFor(rotated), { op: "vouch", key: { ...fromDoc.key, sandbox: "sbx-other" }, vouch: fromDoc.vouch }, 60);
        expect(logOf(ALICE, [genesis, elsewhere]).dropped[0]?.reason).toBe("the vouch is for another sandbox than the vouching key's");

        const stranger = vouchFor(SANDBOX, rotated, { by: "key", keySet: thief }, T0_MS);
        const byStranger = await append(log, signerFor(rotated), { op: "vouch", key: fromDoc.key, vouch: VouchSchema.parse(stranger) }, 60);
        expect(logOf(ALICE, [genesis, byStranger]).dropped[0]?.reason).toBe("the vouching key is not in force");

        const wrapped = await signStatement(nextStatement(log.state, at(60), { op: "vouch", ...fromDoc }), signerFor(alice));
        expect(logOf(ALICE, [genesis, wrapped]).dropped[0]?.reason).toBe("its signature does not verify");
    });
});

describe("conflicts", () => {
    it("lets the branch that leads to the recovery key win over a thief's, whatever its ids", async () => {
        const { genesis, log } = await authorFor(alice, { sandbox: SANDBOX, recovery });
        // The thief holds alice's key: it adds its own and removes nothing the owner can see coming.
        const stolen = await append(log, signerFor(alice), { op: "add", key: deviceKeyOf(thief), signer: ALICE }, 30);
        const thiefLog = logOf(ALICE, [genesis, stolen]);
        const entrench = await append(thiefLog, signerFor(thief), { op: "remove", key: ALICE, upTo: 0, sealedUpTo: 0, signer: keyIdOf(thief.public.hsig) ?? "" }, 31);
        // The owner recovers from genesis: the daemon's recovery vouch for a fresh key, which also cuts the stolen key off.
        const fromDoc = vouchFromDocument(recoveredDoc);
        if (fromDoc === undefined) {
            throw new Error("the recovered document carries a vouch");
        }
        const recover = await append(log, signerFor(rotated), { op: "vouch", ...fromDoc, removes: [{ key: ALICE, upTo: 12, sealedUpTo: 0 }] }, 90);
        const settled = logOf(ALICE, [genesis, stolen, entrench, recover]);
        expect(settled.chain.map(statementId)).toEqual([statementId(genesis), statementId(recover)]);
        expect(settled.dropped.map((dropped) => dropped.id).toSorted()).toEqual([statementId(stolen), statementId(entrench)].toSorted());
        expect(keysInForce(settled.state).map((record) => record.id)).toEqual([keyIdOf(rotated.public.hsig)]);
        expect(keyStatus(settled.state, ALICE, "public", 12)).toBe("ok");
    });

    it("lets a removal beat an addition racing it for the same place", async () => {
        const { genesis, log } = await authorFor(alice);
        const add = await append(log, signerFor(alice), { op: "add", key: deviceKeyOf(laptop), signer: ALICE }, 10);
        const two = logOf(ALICE, [genesis, add]);
        const addPhone = await append(two, signerFor(alice), { op: "add", key: deviceKeyOf(phone), signer: ALICE }, 20);
        const removeAlice = await append(two, signerFor(laptop), { op: "remove", key: ALICE, upTo: 7, sealedUpTo: 0, signer: LAPTOP }, 21);
        const settled = logOf(ALICE, [genesis, add, addPhone, removeAlice]);
        expect(settled.chain.at(-1)).toEqual(removeAlice);
        expect(settled.dropped).toEqual([{ id: statementId(addPhone), reason: `it is on a branch that lost the fork at place 2 to ${statementId(removeAlice)}` }]);
    });

    it("otherwise keeps the lower statement id, and a device signs its loser again after the winner", async () => {
        const { genesis, log } = await authorFor(alice);
        const addLaptop = await append(log, signerFor(alice), { op: "add", key: deviceKeyOf(laptop), signer: ALICE }, 10);
        const addPhone = await append(log, signerFor(alice), { op: "add", key: deviceKeyOf(phone), signer: ALICE }, 10);
        const [winner, loser] = [addLaptop, addPhone].toSorted((a, b) => (statementId(a) < statementId(b) ? -1 : 1));
        if (winner === undefined || loser === undefined) {
            throw new Error("two statements");
        }
        const settled = logOf(ALICE, [genesis, addPhone, addLaptop]);
        expect(settled.chain.at(-1)).toEqual(winner);
        const again = await signStatement(nextStatement(settled.state, at(11), { op: "add", key: loser.statement.op === "add" ? loser.statement.key : deviceKeyOf(phone), signer: ALICE }), signerFor(alice));
        expect(keysInForce(logOf(ALICE, [genesis, addPhone, addLaptop, again]).state)).toHaveLength(3);
    });
});

describe("a second genesis", () => {
    // The owner's log: its genesis names the sandbox's recovery key by fingerprint, then the laptop retires the genesis key.
    const ownersLog = async () => {
        const { genesis, log } = await authorFor(alice, { sandbox: SANDBOX, recovery, fingerprintOnly: true });
        const add = await append(log, signerFor(alice), { op: "add", key: deviceKeyOf(laptop), signer: ALICE }, 10);
        const retire = await append(logOf(ALICE, [genesis, add]), signerFor(laptop), { op: "remove", key: ALICE, upTo: 3, sealedUpTo: 0, signer: LAPTOP }, 20);
        return { genesis, owned: [genesis, add, retire] };
    };

    // A thief holding the retired genesis key signs a genesis of its own for the same author, at whatever time makes its id
    // fall on the side of the owner's that it wants.
    const forkedGenesis = async (owners: KeyStatement, side: "lower" | "higher", recoveryNamed?: { readonly hsigRoot: string }): Promise<KeyStatement> => {
        for (let seconds = 1; seconds < 256; seconds++) {
            const key = deviceKeyOf(alice, SANDBOX);
            const body = recoveryNamed === undefined ? genesisStatement({ key, at: at(-seconds) }) : genesisStatement({ key, recovery: recoveryNamed, at: at(-seconds) });
            const signed = await signStatement(body, signerFor(alice));
            if ((statementId(signed) < statementId(owners)) === (side === "lower")) {
                return signed;
            }
        }
        throw new Error("no time gave an id on that side");
    };

    it("never wins on a recovery key of its own, which only its own genesis names", async () => {
        const { genesis, owned } = await ownersLog();
        const thiefRecovery = recoveryKeyFor("thief");
        // An id that loses to the owner's genesis, so only the thief's recovery key could carry its branch.
        const forked = await forkedGenesis(genesis, "higher", thiefRecovery.public);
        const entrench = await append(logOf(ALICE, [forked]), recoverySignerFor(thiefRecovery), { op: "add", key: deviceKeyOf(thief), signer: "recovery" }, 30);
        const settled = logOf(ALICE, [...owned, forked, entrench]);
        expect(settled.chain).toEqual(owned);
        expect(keysInForce(settled.state).map((record) => record.id)).toEqual([LAPTOP]);
        expect(settled.dropped.map((dropped) => dropped.id).toSorted()).toEqual([statementId(forked), statementId(entrench)].toSorted());
        expect(settled.dropped[0]?.reason).toContain("second genesis");
        // A real hsig-root/1 (SLH-DSA) signature by the thief's recovery key takes seconds, well past the default timeout.
    }, 60_000);

    it("never displaces the genesis a reader already holds, whatever its id", async () => {
        const { genesis, owned } = await ownersLog();
        const forked = await forkedGenesis(genesis, "lower");
        const entrench = await append(logOf(ALICE, [forked]), signerFor(alice), { op: "add", key: deviceKeyOf(thief), signer: ALICE }, 30);
        const held = checkKeyLog(ALICE, [forked, entrench, ...owned], verify, { genesis: statementId(genesis) });
        expect(held.ok && held.value.chain).toEqual(owned);
        // A reader holding no genesis yet cannot tell the two apart from the statements alone: the lower id stands, and the
        // other is listed as a second genesis.
        const fresh = logOf(ALICE, [...owned, forked, entrench]);
        expect(fresh.chain).toEqual([forked, entrench]);
        expect(fresh.dropped.find((dropped) => dropped.id === statementId(genesis))?.reason).toContain("second genesis");
    });
});

describe("a recovery key signing a statement itself", () => {
    it("removes a key without any device, and only the named recovery key may", async () => {
        const { genesis, log } = await authorFor(alice, { recovery });
        const removal = await append(log, recoverySignerFor(recovery), { op: "remove", key: ALICE, upTo: 5, sealedUpTo: 0, signer: "recovery" }, 30);
        const after = logOf(ALICE, [genesis, removal]);
        expect(keysInForce(after.state)).toEqual([]);
        const { genesis: bare } = await authorFor(alice);
        expect(logOf(ALICE, [bare, { ...removal, statement: { ...removal.statement, prev: statementId(bare) } }]).dropped[0]?.reason).toBe(
            "it is signed by a recovery key, and the log names none",
        );
        // A real hsig-root/1 (SLH-DSA) signature by the recovery key takes seconds, well past the default timeout.
    }, 60_000);
});

describe("a recovery key the genesis names by its fingerprint alone", () => {
    const recoveryVouch = () => {
        const fromDoc = vouchFromDocument(recoveredDoc);
        if (fromDoc?.vouch.by !== "recovery") {
            throw new Error("the recovered document carries the recovery key's vouch");
        }
        return fromDoc;
    };

    it("follows a recovery the recovery key vouched for, and knows the key from then on", async () => {
        const { genesis, log } = await authorFor(alice, { sandbox: SANDBOX, recovery, fingerprintOnly: true });
        expect(genesis.statement).toMatchObject({ op: "genesis", recovery: recovery.fingerprint });
        expect(log.state.recovery).toEqual({ fingerprint: recovery.fingerprint });

        const recover = await append(log, signerFor(rotated), { op: "vouch", ...recoveryVouch(), removes: [{ key: ALICE, upTo: 12, sealedUpTo: 0 }] }, 90);
        const after = logOf(ALICE, [genesis, recover]);
        expect(after.dropped).toEqual([]);
        expect(after.state.author).toBe(ALICE);
        expect(keysInForce(after.state).map((record) => record.id)).toEqual([keyIdOf(rotated.public.hsig)]);
        expect(after.state.recovery).toEqual({ fingerprint: recovery.fingerprint, hsigRoot: recovery.public.hsigRoot });
    });

    it("refuses a recovery vouch whose key has another fingerprint, and anything else the recovery key signs before it shows the key", async () => {
        const { genesis, log } = await authorFor(alice, { sandbox: SANDBOX, recovery: recoveryKeyFor("other"), fingerprintOnly: true });
        const recover = await append(log, signerFor(rotated), { op: "vouch", ...recoveryVouch() }, 90);
        expect(logOf(ALICE, [genesis, recover]).dropped).toEqual([{ id: statementId(recover), reason: "the vouch is by a recovery key the log does not name" }]);

        const { genesis: bare, log: bareLog } = await authorFor(alice, { sandbox: SANDBOX });
        const recoverBare = await append(bareLog, signerFor(rotated), { op: "vouch", ...recoveryVouch() }, 90);
        expect(logOf(ALICE, [bare, recoverBare]).dropped[0]?.reason).toBe("the vouch is by a recovery key, and the log names none");

        // The log cannot check a signature by a key it knows only by fingerprint: the signer is refused before its signature
        // is read, so these carry a device's signature rather than seconds of hsig-root/1.
        const { genesis: named, log: namedLog } = await authorFor(alice, { recovery, fingerprintOnly: true });
        const removal = await append(namedLog, signerFor(alice), { op: "remove", key: ALICE, upTo: 5, sealedUpTo: 0, signer: "recovery" }, 30);
        expect(logOf(ALICE, [named, removal]).dropped[0]?.reason).toBe("it is signed by a recovery key the log knows only by its fingerprint, and does not show the key");
        const successor = await append(namedLog, signerFor(alice), { op: "recovery", recovery: recoveryKeyFor("other").public }, 30);
        expect(logOf(ALICE, [named, successor]).dropped[0]?.reason).toBe("it is signed by a recovery key the log knows only by its fingerprint, and the key it names has another");
    });

    it("lets the recovery branch win over a thief's, whatever its ids", async () => {
        const { genesis, log } = await authorFor(alice, { sandbox: SANDBOX, recovery, fingerprintOnly: true });
        const stolen = await append(log, signerFor(alice), { op: "add", key: deviceKeyOf(thief), signer: ALICE }, 30);
        const entrench = await append(logOf(ALICE, [genesis, stolen]), signerFor(thief), { op: "remove", key: ALICE, upTo: 0, sealedUpTo: 0, signer: keyIdOf(thief.public.hsig) ?? "" }, 31);
        const recover = await append(log, signerFor(rotated), { op: "vouch", ...recoveryVouch(), removes: [{ key: ALICE, upTo: 12, sealedUpTo: 0 }] }, 90);
        const settled = logOf(ALICE, [entrench, recover, stolen, genesis]);
        expect(settled.chain.map(statementId)).toEqual([statementId(genesis), statementId(recover)]);
        expect(settled.dropped.map((dropped) => dropped.id).toSorted()).toEqual([statementId(stolen), statementId(entrench)].toSorted());
        expect(keysInForce(settled.state).map((record) => record.id)).toEqual([keyIdOf(rotated.public.hsig)]);
    });

    it("lets the owner's newer recovery beat a thief who replays an older recovery's vouch at an earlier place", async () => {
        const { genesis, log } = await authorFor(alice, { sandbox: SANDBOX, recovery, fingerprintOnly: true });
        const first = recoveryVouch();
        const recover = await append(log, signerFor(rotated), { op: "vouch", ...first, removes: [{ key: ALICE, upTo: 12, sealedUpTo: 0 }] }, 90);
        // The key the first recovery brought in is stolen, so the owner recovers again, onto a fresh key.
        const again = keySetFor("alice recovered again");
        const second = vouchFromDocument(signIdentity(facts, again, vouchFor(SANDBOX, again, { by: "recovery", recovery }, T0_MS + 600_000)));
        if (second === undefined) {
            throw new Error("the document carries the recovery key's vouch");
        }
        const recoverAgain = await append(logOf(ALICE, [genesis, recover]), signerFor(again), { op: "vouch", ...second, removes: [{ key: keyIdOf(rotated.public.hsig) ?? "", upTo: 4, sealedUpTo: 0 }] }, 600);
        // The thief wraps the first recovery's vouch again at the same place, at whatever time gives it the lower id.
        let replayed = await append(log, signerFor(rotated), { op: "vouch", ...first, removes: [{ key: ALICE, upTo: 0, sealedUpTo: 0 }] }, 91);
        for (let seconds = 92; statementId(replayed) > statementId(recover); seconds++) {
            replayed = await append(log, signerFor(rotated), { op: "vouch", ...first, removes: [{ key: ALICE, upTo: 0, sealedUpTo: 0 }] }, seconds);
        }
        const entrench = await append(logOf(ALICE, [genesis, replayed]), signerFor(rotated), { op: "add", key: deviceKeyOf(thief), signer: keyIdOf(rotated.public.hsig) ?? "" }, 700);
        const settled = logOf(ALICE, [genesis, replayed, entrench, recover, recoverAgain]);
        expect(settled.chain).toEqual([genesis, recover, recoverAgain]);
        expect(keysInForce(settled.state).map((record) => record.id)).toEqual([keyIdOf(again.public.hsig)]);
        // A real hsig-root/1 (SLH-DSA) signature for the second recovery's vouch takes seconds, past the default timeout.
    }, 60_000);

    it("learns the key from a recovery statement that names that very key, signed by it", async () => {
        const { genesis, log } = await authorFor(alice, { recovery, fingerprintOnly: true });
        const shown = await append(log, recoverySignerFor(recovery), { op: "recovery", recovery: recovery.public }, 30);
        const after = logOf(ALICE, [genesis, shown]);
        expect(after.dropped).toEqual([]);
        expect(after.state.recovery).toEqual({ fingerprint: recovery.fingerprint, hsigRoot: recovery.public.hsigRoot });
        // A real hsig-root/1 signature by the recovery key takes seconds.
    }, 60_000);
});
