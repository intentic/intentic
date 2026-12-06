import { AUTHOR_ID, authorIdOf, KEY_ID } from "./author-id.js";
import { addKey, at, authorFor, deviceKeyOf, handoverOf, keyIdFor, keySetFor, logOf, removeKey, signerFor, verify } from "./identity.testing.js";
import { addAt, inForce, removeAt, why } from "./keys/key-set.testing.js";
import {
    ancestryOf,
    authorOf,
    checkKeySet,
    inceptionStatement,
    KEY_PATH_MAX,
    type KeySet,
    type KeyStatement,
    KeyStatementBodySchema,
    keyInForce,
    keysInForceAt,
    keyStatus,
    locatorBinds,
    removeStatement,
    signedBy,
    signStatement,
    statementId,
} from "./key-log.js";

const alice = keySetFor("alice");
const laptop = keySetFor("alice laptop");
const phone = keySetFor("alice phone");
const tablet = keySetFor("alice tablet");
const watch = keySetFor("alice watch");
const thief = keySetFor("thief");
const ALICE = keyIdFor(alice);
const LAPTOP = keyIdFor(laptop);
const PHONE = keyIdFor(phone);
const TABLET = keyIdFor(tablet);
const WATCH = keyIdFor(watch);
const THIEF = keyIdFor(thief);

// Everything a reading says, in a spelling two readings can be compared by.
const said = (set: KeySet) => ({
    keys: [...set.state.keys.values()].toSorted((left, right) => (left.id < right.id ? -1 : 1)),
    recovery: set.state.recovery,
    flagged: [...set.state.flagged].toSorted(),
    counts: [...set.state.counts].toSorted(),
    used: set.used.map(statementId).toSorted(),
    dropped: set.dropped,
});
// The same items in another order, the same one every run.
const shuffled = <T>(items: readonly T[], seed: number): T[] => {
    const out = [...items];
    let state = seed;
    for (let index = out.length - 1; index > 0; index -= 1) {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        const other = state % (index + 1);
        const here = out[index];
        const there = out[other];
        if (here !== undefined && there !== undefined) {
            out[index] = there;
            out[other] = here;
        }
    }
    return out;
};

describe("an author's inception", () => {
    it("names the author by the hash of the statement, in a spelling that fits a URI authority", async () => {
        const { inception, author, log } = await authorFor(alice);
        expect(author).toMatch(AUTHOR_ID);
        expect(author).not.toMatch(KEY_ID);
        expect(author).toBe(authorIdOf(inception.statement));
        expect(log.state.author).toBe(author);
        expect(inForce(log)).toEqual([ALICE]);
        expect(log.state.keys.get(ALICE)?.path).toEqual([statementId(inception)]);
        expect(locatorBinds(log.state, alice.public)).toBe(true);
        expect(locatorBinds(log.state, laptop.public)).toBe(false);
    });

    it("makes a second inception by the same key another author", async () => {
        const { inception, author } = await authorFor(alice);
        const second = await signStatement(inceptionStatement({ key: deviceKeyOf(alice), at: at(1) }), signerFor(alice));
        const other = authorOf(second.statement);
        expect(other).not.toBe(author);
        expect(inForce(logOf(other, [second]))).toEqual([ALICE]);
        // Under the first author it is another author's statement: nothing to choose between, and nothing changes.
        const both = logOf(author, [second, inception]);
        expect(why(both, second)).toBe("invalid: it is a statement of another author");
        expect(said(both).keys).toEqual(said(logOf(author, [inception])).keys);
        expect(checkKeySet(author, [second], verify)).toEqual({ ok: false, reason: `no inception statement of ${author} verifies` });
    });

    it("refuses an inception another key signed, and gives one statement signed twice one id", async () => {
        const { inception, author } = await authorFor(alice);
        const forged = await signStatement(inception.statement, signerFor(thief));
        expect(checkKeySet(author, [forged], verify).ok).toBe(false);
        expect(checkKeySet(author, [], verify).ok).toBe(false);
        const again = await signStatement(inception.statement, signerFor(alice));
        expect(again.sig).not.toBe(inception.sig);
        expect(statementId(again)).toBe(statementId(inception));
        expect(logOf(author, [inception, again, forged]).used).toHaveLength(1);
    });
});

describe("the tree of an author's keys", () => {
    it("hangs each key under the key that added it, with the added key's consent", async () => {
        const { inception, author, log } = await authorFor(alice);
        const addLaptop = await addKey(log, alice, laptop, 10);
        const addPhone = await addAt(author, laptop, 1, phone);
        const set = logOf(author, [addPhone, addLaptop, inception]);
        expect(inForce(set)).toEqual([ALICE, LAPTOP, PHONE].toSorted());
        expect(set.state.keys.get(LAPTOP)).toMatchObject({ parent: ALICE, added: { at: at(10), statement: statementId(addLaptop) } });
        expect(set.state.keys.get(PHONE)).toMatchObject({ parent: LAPTOP, path: [inception, addLaptop, addPhone].map(statementId) });
        expect(set.used.map(statementId)).toEqual([inception, addLaptop, addPhone].map(statementId));
        expect(set.state.counts.get(ALICE)).toBe(1);

        // A key given a parent it did not accept is not added: the accept names the parent.
        const forced = await addAt(author, alice, 2, tablet, { accepts: LAPTOP });
        expect(why(logOf(author, [inception, addLaptop, forced]), forced)).toBe("invalid: the key it adds did not accept this parent");
        // A statement by a key the set does not bring in waits for the rest of the set.
        const early = logOf(author, [inception, addPhone]);
        expect(why(early, addPhone)).toBe("pending: its signer is not a key this set holds");
        expect(inForce(early)).toEqual([ALICE]);
    });

    it("lets a key remove itself and the keys below it, never one above it or beside it", async () => {
        const { inception, author } = await authorFor(alice);
        const tree = [inception, await addAt(author, alice, 1, laptop), await addAt(author, alice, 2, tablet), await addAt(author, laptop, 1, phone)];
        const all = [ALICE, LAPTOP, PHONE, TABLET].toSorted();
        const refused = "void: its signer may remove only itself and the keys below it";

        const upward = await removeAt(author, phone, 1, { key: LAPTOP });
        const toTheRoot = await removeAt(author, tablet, 1, { key: ALICE });
        const sideways = await removeAt(author, tablet, 2, { key: PHONE });
        const sibling = await removeAt(author, tablet, 3, { key: LAPTOP });
        const tried = logOf(author, [...tree, upward, toTheRoot, sideways, sibling]);
        expect(inForce(tried)).toEqual(all);
        expect([upward, toTheRoot, sideways, sibling].map((each) => why(tried, each))).toEqual([refused, refused, refused, refused]);

        const byParent = await removeAt(author, laptop, 2, { key: PHONE });
        expect(inForce(logOf(author, [...tree, byParent]))).toEqual([ALICE, LAPTOP, TABLET].toSorted());
        const byGrandparent = await removeAt(author, alice, 3, { key: PHONE });
        expect(inForce(logOf(author, [...tree, byGrandparent]))).toEqual([ALICE, LAPTOP, TABLET].toSorted());
        const itself = await removeAt(author, tablet, 1, { key: TABLET, keysUpTo: 1 });
        expect(inForce(logOf(author, [...tree, itself]))).toEqual([ALICE, LAPTOP, PHONE].toSorted());
    });

    it("keeps what a removed key signed up to its bounds on each lane, and voids the rest", async () => {
        const { inception, author, log } = await authorFor(alice);
        const addLaptop = await addKey(log, alice, laptop, 10);
        const addPhone = await addAt(author, laptop, 1, phone);
        const addWatch = await addAt(author, laptop, 2, watch);
        const dropPhone = await removeAt(author, laptop, 3, { key: PHONE });
        const remove = await removeKey(logOf(author, [inception, addLaptop]), alice, { key: LAPTOP, upTo: 5, sealedUpTo: 2, keysUpTo: 1 }, 20);
        const set = logOf(author, [inception, addLaptop, addPhone, addWatch, dropPhone, remove]);

        // The phone, added at the laptop's count 1, stays: a removed key's earlier grants stand. The watch, added at
        // count 2, never counts, and neither does the removal the laptop signed at count 3.
        expect(inForce(set)).toEqual([ALICE, PHONE].toSorted());
        expect(set.state.keys.has(WATCH)).toBe(false);
        expect(why(set, addWatch)).toBe("void: its signer left the set at a lower count");
        expect(why(set, dropPhone)).toBe("void: its signer left the set at a lower count");
        expect(set.state.keys.get(LAPTOP)?.removed).toEqual({ at: at(20), upTo: 5, sealedUpTo: 2, keysUpTo: 1, by: [statementId(remove)], successor: undefined });
        expect(keyInForce(set.state, LAPTOP)).toBeUndefined();

        expect(keyStatus(set.state, LAPTOP, "public", 5)).toBe("ok");
        expect(keyStatus(set.state, LAPTOP, "public", 6)).toBe("void");
        expect(keyStatus(set.state, LAPTOP, "sealed", 2)).toBe("ok");
        expect(keyStatus(set.state, LAPTOP, "sealed", 3)).toBe("void");
        expect(keyStatus(set.state, PHONE, "public", 1_000)).toBe("ok");
        expect(keyStatus(set.state, THIEF, "public", 1)).toBe("unknown");
        // By signed times, for showing a moment in the past: the laptop from its add at 10 s to its removal at 20 s.
        expect(keysInForceAt(set.state, at(0)).map((record) => record.id)).toEqual([ALICE]);
        expect(keysInForceAt(set.state, at(15)).map((record) => record.id).toSorted()).toEqual([ALICE, LAPTOP, PHONE].toSorted());
        expect(keysInForceAt(set.state, at(25)).map((record) => record.id).toSorted()).toEqual([ALICE, PHONE].toSorted());
    });

    it("holds the lowest bound on each lane when a key is removed more than once", async () => {
        const { inception, author } = await authorFor(alice);
        const addLaptop = await addAt(author, alice, 1, laptop);
        const byParent = await removeAt(author, alice, 2, { key: LAPTOP, upTo: 5, sealedUpTo: 9, keysUpTo: 4 });
        const itself = await removeAt(author, laptop, 2, { key: LAPTOP, upTo: 7, sealedUpTo: 3, keysUpTo: 2 });
        const removed = logOf(author, [inception, addLaptop, itself, byParent]).state.keys.get(LAPTOP)?.removed;
        expect(removed).toMatchObject({ upTo: 5, sealedUpTo: 3, keysUpTo: 2 });
        expect([...(removed?.by ?? [])].toSorted()).toEqual([byParent, itself].map(statementId).toSorted());
        // Removing only ever takes away: a later, wider removal gives nothing back.
        const wider = await removeAt(author, alice, 3, { key: LAPTOP, upTo: 100, sealedUpTo: 100, keysUpTo: 100 });
        expect(logOf(author, [inception, addLaptop, itself, byParent, wider]).state.keys.get(LAPTOP)?.removed).toMatchObject({ upTo: 5, sealedUpTo: 3, keysUpTo: 2 });
    });

    it("refuses a self-removal that would cut off the statement that makes it", async () => {
        const { author } = await authorFor(alice);
        const body = removeStatement({ author, signer: LAPTOP, n: 3, at: at(1), key: LAPTOP, upTo: 0, sealedUpTo: 0, keysUpTo: 2 });
        expect(KeyStatementBodySchema.safeParse(body).success).toBe(false);
        expect(KeyStatementBodySchema.safeParse({ ...body, keysUpTo: 3 }).success).toBe(true);
        expect(KeyStatementBodySchema.safeParse({ ...body, keysUpTo: 3, keeps: [] }).success).toBe(false);
    });
});

describe("a signer against itself", () => {
    it("voids both statements a signer made at one count, and flags the signer", async () => {
        const { inception, author } = await authorFor(alice);
        const one = await addAt(author, alice, 1, laptop);
        const other = await addAt(author, alice, 1, thief);
        const next = await addAt(author, alice, 2, tablet);
        const set = logOf(author, [inception, one, other, next]);
        expect(inForce(set)).toEqual([ALICE, TABLET].toSorted());
        expect(why(set, one)).toBe("void: its signer signed two statements at count 1");
        expect(why(set, other)).toBe("void: its signer signed two statements at count 1");
        expect([...set.state.flagged]).toEqual([ALICE]);
        expect(set.state.counts.get(ALICE)).toBe(2);
        // The same statement under two signatures is one statement.
        const resigned = await signStatement(one.statement, signerFor(alice));
        const once = logOf(author, [inception, one, resigned]);
        expect(inForce(once)).toEqual([ALICE, LAPTOP].toSorted());
        expect(once.state.flagged.size).toBe(0);
    });

    it("keeps a copy of each statement under a signature that verifies, whichever copy came first", async () => {
        const { inception, author } = await authorFor(alice);
        const one = await addAt(author, alice, 1, laptop);
        const other = await addAt(author, alice, 1, thief);
        // `one` under `other`'s signature: the same statement, so the same id, under a signature that does not verify.
        const forged = { statement: one.statement, sig: other.sig };
        expect(statementId(forged)).toBe(statementId(one));
        const copyOf = (set: KeySet) => set.dropped.find((each) => each.id === statementId(one));
        for (const order of [
            [inception, forged, one, other],
            [inception, one, other, forged],
        ]) {
            expect(copyOf(logOf(author, order))).toMatchObject({ kind: "void", copy: one });
            expect(logOf(author, order.filter((each) => each !== other)).used).toContainEqual(one);
        }
        expect(copyOf(logOf(author, [inception, forged]))).toEqual({ id: statementId(one), kind: "invalid", reason: "its signature does not verify" });
    });

    it("lets the key above repair it: a removal that names what to keep", async () => {
        const { inception, author } = await authorFor(alice);
        const addLaptop = await addAt(author, alice, 1, laptop);
        // The laptop is copied: its thief signs at a count the laptop already used, and at the next.
        const addPhone = await addAt(author, laptop, 1, phone);
        const addThief = await addAt(author, laptop, 1, thief);
        const addWatch = await addAt(author, laptop, 2, watch);
        const broken = logOf(author, [inception, addLaptop, addPhone, addThief, addWatch]);
        expect(inForce(broken)).toEqual([ALICE, LAPTOP, WATCH].toSorted());
        expect([...broken.state.flagged]).toEqual([LAPTOP]);

        const remove = await removeAt(author, alice, 2, { key: LAPTOP, upTo: 3, keysUpTo: 2, keeps: [statementId(addPhone)] });
        const repaired = logOf(author, [inception, addLaptop, addPhone, addThief, addWatch, remove]);
        expect(inForce(repaired)).toEqual([ALICE, PHONE].toSorted());
        expect(why(repaired, addThief)).toBe("void: its signer was removed keeping other statements");
        expect(why(repaired, addWatch)).toBe("void: its signer was removed keeping other statements");
        expect(repaired.state.flagged.size).toBe(0);
    });

    it("gives no place to a key that signed its way into two", async () => {
        const { inception, author } = await authorFor(alice);
        const tree = [inception, await addAt(author, alice, 1, laptop), await addAt(author, alice, 2, tablet)];
        const underLaptop = await addAt(author, laptop, 1, phone);
        const underTablet = await addAt(author, tablet, 1, phone);
        const byPhone = await addAt(author, phone, 1, watch);
        const set = logOf(author, [...tree, underLaptop, underTablet, byPhone]);
        expect(inForce(set)).toEqual([ALICE, LAPTOP, TABLET].toSorted());
        expect(why(set, underLaptop)).toBe("void: the key it brings in signed its way into two places, and holds none");
        expect(why(set, byPhone)).toBe("pending: its signer signed its way into two places, and holds none");
        expect([...set.state.flagged]).toEqual([PHONE]);
        // Added twice by one parent it is in one place.
        const again = await addAt(author, laptop, 2, phone);
        expect(inForce(logOf(author, [...tree, underLaptop, again]))).toEqual([ALICE, LAPTOP, PHONE, TABLET].toSorted());
    });
});

describe("where a key stands", () => {
    const stranger = keySetFor("stranger");
    const desk = keySetFor("alice desk");
    const DESK = keyIdFor(desk);
    const NEARER = "void: the key it brings in stands nearer the top by another way in";
    const NOTHING = { upTo: 0, sealedUpTo: 0, keysUpTo: 0 };
    // What a reading says of the keys, to compare readings that differ only in what they left out.
    const placed = (set: KeySet) => ({ keys: said(set).keys, flagged: said(set).flagged });

    it("leaves the thief of a removed key no way in that unplaces it or the keys below it", async () => {
        const { inception, author } = await authorFor(alice);
        const addLaptop = await addAt(author, alice, 1, laptop);
        const addPhone = await addAt(author, laptop, 1, phone);
        const keeps = signedBy(logOf(author, [inception, addLaptop, addPhone]), LAPTOP);
        const honest = [inception, addLaptop, addPhone, await removeAt(author, alice, 2, { key: LAPTOP, upTo: 5, sealedUpTo: 5, keysUpTo: 1, keeps })];
        const before = logOf(author, honest);
        expect(keyStatus(before.state, LAPTOP, "public", 2)).toBe("ok");
        expect(keyStatus(before.state, PHONE, "public", 1)).toBe("ok");

        // The laptop accepts a parent nobody brought in; it is wrapped in a handover a key outside the set vouched for; it
        // adds the thief's key and is added under it; it hands its place to itself.
        const dangling = await addAt(author, thief, 1, laptop);
        const throwaway = await handoverOf(author, "sbx-laptop", laptop, stranger, 60, { retires: NOTHING });
        const down = await addAt(author, laptop, 2, thief);
        const itself = await handoverOf(author, "sbx-laptop", laptop, laptop, 61, { retires: NOTHING });
        for (const moves of [[dangling], [throwaway], [down, dangling], [itself], [dangling, throwaway, down, itself]]) {
            const after = logOf(author, [...honest, ...moves]);
            expect(placed(after)).toEqual(placed(before));
            expect(keyStatus(after.state, LAPTOP, "public", 2)).toBe("ok");
            expect(keyStatus(after.state, PHONE, "public", 1)).toBe("ok");
        }
        const all = [...honest, dangling, throwaway, down, itself];
        const set = logOf(author, all);
        expect([dangling, throwaway, down, itself].map((each) => why(set, each))).toEqual([
            "pending: its signer is not a key this set holds",
            "pending: the key that vouches for it is not a key this set holds",
            "void: its signer was removed keeping other statements",
            "void: the key that vouches for it was removed keeping other statements",
        ]);
        for (let seed = 1; seed <= 10; seed += 1) {
            expect(said(logOf(author, shuffled(all, seed)))).toEqual(said(set));
        }
    });

    it("ignores a way in further from the top than the one a key stands at, so no cycle reaches back up", async () => {
        const { inception, author } = await authorFor(alice);
        const tree = [inception, await addAt(author, alice, 1, laptop), await addAt(author, laptop, 1, phone)];
        // A key in force adds a key, which adds it back; and it hands its place to itself.
        const down = await addAt(author, laptop, 2, thief);
        const back = await addAt(author, thief, 1, laptop);
        const itself = await handoverOf(author, "sbx-laptop", laptop, laptop, 61, { retires: NOTHING });
        const set = logOf(author, [...tree, down, back, itself]);
        expect(inForce(set)).toEqual([ALICE, LAPTOP, PHONE, THIEF].toSorted());
        expect(set.state.keys.get(LAPTOP)?.parent).toBe(ALICE);
        expect(set.state.keys.get(THIEF)?.parent).toBe(LAPTOP);
        expect(keyStatus(set.state, LAPTOP, "public", 1_000)).toBe("ok");
        expect(why(set, back)).toBe(NEARER);
        expect(why(set, itself)).toBe(NEARER);
        expect(set.state.flagged.size).toBe(0);
    });

    it("places a key at its nearest way in, and nowhere when two at that distance name two places, in any order", async () => {
        const { inception, author } = await authorFor(alice);
        const tree = [inception, await addAt(author, alice, 1, laptop), await addAt(author, alice, 2, tablet), await addAt(author, laptop, 1, phone), await addAt(author, tablet, 1, watch)];
        // The phone, under the laptop, also accepts the watch, a key as deep as itself: that way in is one deeper.
        const deeper = await addAt(author, watch, 1, phone);
        // The desk accepts the laptop and the tablet, side by side.
        const underLaptop = await addAt(author, laptop, 2, desk);
        const underTablet = await addAt(author, tablet, 2, desk);
        const all = [...tree, deeper, underLaptop, underTablet];
        const set = logOf(author, all);
        expect(inForce(set)).toEqual([ALICE, LAPTOP, PHONE, TABLET, WATCH].toSorted());
        expect(set.state.keys.get(PHONE)?.parent).toBe(LAPTOP);
        expect(why(set, deeper)).toBe(NEARER);
        expect(why(set, underLaptop)).toBe("void: the key it brings in signed its way into two places, and holds none");
        expect(why(set, underTablet)).toBe("void: the key it brings in signed its way into two places, and holds none");
        expect([...set.state.flagged]).toEqual([DESK]);
        for (let seed = 1; seed <= 25; seed += 1) {
            expect(said(logOf(author, shuffled(all, seed)))).toEqual(said(set));
        }
    });

    it("lets a key above both of a key's places settle where it stands, as it removes it", async () => {
        const { inception, author } = await authorFor(alice);
        const tree = [inception, await addAt(author, alice, 1, laptop), await addAt(author, alice, 2, tablet)];
        const underLaptop = await addAt(author, laptop, 1, phone);
        const underTablet = await addAt(author, tablet, 1, phone);
        // The laptop is above only one of them, so it cannot claim the phone on its own.
        const byLaptop = await removeAt(author, laptop, 2, { key: PHONE, upTo: 5, keeps: [statementId(underLaptop)] });
        const claimed = logOf(author, [...tree, underLaptop, underTablet, byLaptop]);
        expect(inForce(claimed)).toEqual([ALICE, LAPTOP, TABLET].toSorted());
        expect([...claimed.state.flagged]).toEqual([PHONE]);
        // The root is above both.
        const byRoot = await removeAt(author, alice, 3, { key: PHONE, upTo: 5, keeps: [statementId(underLaptop)] });
        const set = logOf(author, [...tree, underLaptop, underTablet, byRoot]);
        expect(set.state.keys.get(PHONE)).toMatchObject({ parent: LAPTOP, removed: { upTo: 5, by: [statementId(byRoot)] } });
        expect(keyStatus(set.state, PHONE, "public", 5)).toBe("ok");
        expect(why(set, underTablet)).toBe("void: the key it brings in was removed keeping another of its ways in");
        expect(set.state.flagged.size).toBe(0);
    });
});

describe("a key set as a set", () => {
    const built = async () => {
        const { inception, author } = await authorFor(alice);
        const statements = [
            inception,
            await addAt(author, alice, 1, laptop),
            await addAt(author, alice, 2, tablet),
            await addAt(author, laptop, 1, phone),
            await addAt(author, laptop, 2, watch),
            await addAt(author, laptop, 2, thief),
            await addAt(author, phone, 1, thief),
            await removeAt(author, alice, 3, { key: LAPTOP, upTo: 4, sealedUpTo: 1, keysUpTo: 1 }),
            await removeAt(author, tablet, 1, { key: PHONE }),
            await removeAt(author, phone, 2, { key: PHONE, upTo: 9, keysUpTo: 2 }),
            await removeAt(author, thief, 1, { key: ALICE }),
        ];
        return { author, statements };
    };

    it("reads the same state whatever order the statements arrive in", async () => {
        const { author, statements } = await built();
        const expected = said(logOf(author, statements));
        // The thief's key accepted two parents, but the laptop's add of it is void (the laptop signed two statements at
        // that count): it stands at the one way in that does, under the phone, and may remove nothing above it.
        expect(expected.keys.map((record) => record.id)).toEqual([ALICE, LAPTOP, PHONE, TABLET, THIEF].toSorted());
        expect(expected.keys.find((record) => record.id === THIEF)?.parent).toBe(PHONE);
        expect(expected.flagged).toEqual([LAPTOP]);
        for (let seed = 1; seed <= 25; seed += 1) {
            expect(said(logOf(author, shuffled(statements, seed)))).toEqual(expected);
        }
        expect(said(logOf(author, statements.toReversed()))).toEqual(expected);
        expect(said(logOf(author, [...statements, ...statements]))).toEqual(expected);
    });

    it("lists the statements it rests on so that each comes after the ones it rests on", async () => {
        const { author, statements } = await built();
        const { used } = logOf(author, shuffled(statements, 7));
        expect(used[0]?.statement.op).toBe("inception");
        // Any page of them, read alone from the start, leaves nothing waiting for a statement it has not got.
        for (let length = 1; length <= used.length; length += 1) {
            const page = logOf(author, used.slice(0, length));
            expect(page.dropped.filter((each) => each.kind === "pending")).toEqual([]);
            expect(page.used).toHaveLength(length);
        }
    });

    it("verifies a signer from its inception and the statements on its way in, and nothing else", async () => {
        const { author, statements } = await built();
        const set = logOf(author, statements);
        const carried = ancestryOf(set, PHONE) ?? [];
        expect(carried.map((signed) => signed.statement.op)).toEqual(["inception", "add", "add"]);
        expect(carried.length).toBeLessThanOrEqual(KEY_PATH_MAX);
        const alone = logOf(author, carried);
        expect(alone.dropped).toEqual([]);
        expect(alone.state.keys.get(PHONE)?.key).toEqual(deviceKeyOf(phone));
        expect(keyStatus(alone.state, PHONE, "public", 1)).toBe("ok");
        expect(ancestryOf(set, WATCH)).toBeUndefined();
    });

    it("never counts a key further from the inception than a push can carry", async () => {
        const { inception, author } = await authorFor(alice);
        const chain = [alice, ...Array.from({ length: KEY_PATH_MAX }, (_, index) => keySetFor(`alice deep ${index}`))];
        const adds: KeyStatement[] = [];
        for (const [index, parent] of chain.slice(0, -1).entries()) {
            adds.push(await addAt(author, parent, 1, chain[index + 1] ?? parent));
        }
        const set = logOf(author, [inception, ...adds]);
        const deepest = keyIdFor(chain.at(-2) ?? alice);
        expect(set.state.keys.size).toBe(KEY_PATH_MAX);
        expect(ancestryOf(set, deepest)).toHaveLength(KEY_PATH_MAX);
        expect(why(set, adds.at(-1) ?? inception)).toBe(`void: the key it brings in would need more than ${KEY_PATH_MAX} statements to be verified from the inception`);
        // Signs once for every statement of the longest path a key may have.
    }, 60_000);
});
