import { record } from "./envelope.testing.js";
import { authorFor, keySetFor } from "./identity.testing.js";
import { edgesOf } from "./record-edges.js";
import { parseRecordKey, targetRkey, timeRkey } from "./record-key.js";
import { checkRecord, deletionOf, keyOf, sheltersOf } from "./records.js";
import { blobUri } from "./refs.js";

const LEAF = "cd".repeat(32);
const POST_URI = `inp://alice.example/7/${LEAF}`;
const ALICE = (await authorFor(keySetFor("alice"))).log.state.author;
const BOB = (await authorFor(keySetFor("bob"))).log.state.author;
const POST_ID = timeRkey(Date.parse("2026-12-04T10:00:00Z"), 1);

describe("records", () => {
    it("takes a post that carries its identifier, the rkey of its key", () => {
        const post = record("SocialMediaPosting", { identifier: POST_ID, text: "hello" });
        expect(checkRecord(post, ALICE)).toEqual({ ok: true, value: post });
        expect(checkRecord(record("SocialMediaPosting", { text: "hello" }), ALICE)).toEqual({ ok: false, reason: "the SocialMediaPosting carries no identifier, which is the rkey of its key" });
        expect(checkRecord(record("SocialMediaPosting", { identifier: "not an rkey", text: "hello" }), ALICE).ok).toBe(false);
    });

    it("holds a profiled type to its profile but keeps a newer writer's fields, and leaves another type open", () => {
        expect(checkRecord(record("SocialMediaPosting", { identifier: POST_ID }), ALICE).ok).toBe(false);
        expect(checkRecord(record("SocialMediaPosting", { identifier: POST_ID, text: "hi", futureField: { a: 1 } }), ALICE).ok).toBe(true);
        expect(checkRecord(record("Recipe", { recipeIngredient: ["flour"] }), ALICE).ok).toBe(true);
    });

    it("needs a comment to answer something it can reference", () => {
        expect(checkRecord(record("Comment", { identifier: POST_ID, text: "agreed", parentItem: { "@id": POST_URI } }), ALICE).ok).toBe(true);
        expect(checkRecord(record("Comment", { identifier: POST_ID, text: "agreed" }), ALICE).ok).toBe(false);
        expect(checkRecord(record("Comment", { identifier: POST_ID, text: "agreed", parentItem: { "@id": "inp://alice.example" } }), ALICE)).toEqual({
            ok: false,
            reason: "the Comment is malformed: its parentItem is not a reference to a record",
        });
    });

    it("follows authors only, and answers or likes content", () => {
        const envelope = `inp://${BOB}/${LEAF}`;
        for (const [type, target, ok] of [
            ["FollowAction", `inp://${BOB}`, true],
            ["FollowAction", "inp://bob.example", true],
            ["FollowAction", envelope, false],
            ["LikeAction", envelope, true],
        ] as const) {
            expect(checkRecord(record(type, { object: { "@id": target } }), ALICE).ok).toBe(ok);
        }
        expect(checkRecord(record("LikeAction", {}), ALICE).ok).toBe(false);
    });

    it("takes a DeleteAction that names its own author's record or envelope, and nothing else", () => {
        const byKey = record("DeleteAction", { object: { "@id": `inp://${ALICE}/SocialMediaPosting/${POST_ID}` } });
        const byId = record("DeleteAction", { object: { "@id": `inp://${ALICE}/${LEAF}` } });
        expect(checkRecord(byKey, ALICE).ok).toBe(true);
        expect(checkRecord(byId, ALICE).ok).toBe(true);
        expect(deletionOf(byKey)).toEqual({ kind: "record", author: ALICE, key: `SocialMediaPosting/${POST_ID}` });
        expect(deletionOf(byId)).toEqual({ kind: "envelope", author: ALICE, id: LEAF });
        expect(checkRecord(byKey, BOB)).toEqual({ ok: false, reason: `it deletes content of ${ALICE}, and an author deletes only its own` });
        for (const object of [`inp://${ALICE}`, "https://example.com/post", POST_URI]) {
            expect(checkRecord(record("DeleteAction", { object: { "@id": object } }), ALICE)).toEqual({ ok: false, reason: "the DeleteAction is malformed: its object is not a record by key or an envelope" });
        }
        expect(deletionOf(record("LikeAction", { object: { "@id": `inp://${ALICE}/${LEAF}` } }))).toBeUndefined();
    });

    it("lists an author's shelters on its profile, in order, as https locators", () => {
        const person = record("Person", {
            name: "Alice",
            contactPoint: [
                { "@type": "ContactPoint", contactType: "shelter", url: "https://shelter.example/door/intentic.network/v4/" },
                { "@type": "ContactPoint", contactType: "customer support", url: "https://alice.example/help" },
                { "@type": "ContactPoint", contactType: "shelter", url: "https://backup.example/v4/" },
            ],
        });
        expect(checkRecord(person, ALICE).ok).toBe(true);
        expect(sheltersOf(person)).toEqual(["https://shelter.example/door/intentic.network/v4/", "https://backup.example/v4/"]);
        const insecure = record("Person", { name: "Alice", contactPoint: [{ "@type": "ContactPoint", contactType: "shelter", url: "http://shelter.example/" }] });
        expect(checkRecord(insecure, ALICE).ok).toBe(false);
    });

    it("refuses a record over the size limit", () => {
        expect(checkRecord(record("Thing", { text: "x".repeat(70_000) }), ALICE).ok).toBe(false);
    });
});

describe("record keys", () => {
    it("derives a key from the record's own data, by the rule its type's profile states", () => {
        expect(keyOf(record("Person", { name: "Alice", identifier: "ignored" }))).toBe("Person/self");
        expect(keyOf(record("SocialMediaPosting", { identifier: POST_ID, text: "hello" }))).toBe(`SocialMediaPosting/${POST_ID}`);
        expect(keyOf(record("LikeAction", { object: { "@id": POST_URI }, identifier: "ignored" }))).toBe(`LikeAction/${targetRkey(POST_URI)}`);
        expect(keyOf(record("FollowAction", { object: { "@id": `inp://${BOB}` } }))).toBe(`FollowAction/${targetRkey(`inp://${BOB}`)}`);
    });

    it("keys a type without a profile by its identifier, and leaves one without an identifier a one-off", () => {
        expect(keyOf(record("Recipe", { identifier: "bread" }))).toBe("Recipe/bread");
        for (const identifier of [undefined, "", "two words", "..", 7, { "@type": "PropertyValue", value: "bread" }]) {
            expect(keyOf(record("Recipe", identifier === undefined ? {} : { identifier }))).toBeUndefined();
        }
    });

    it("files a DeleteAction at the key it deletes, and at none when it names one envelope", () => {
        expect(keyOf(record("DeleteAction", { object: { "@id": `inp://${ALICE}/Person/self` } }))).toBe("Person/self");
        expect(keyOf(record("DeleteAction", { object: { "@id": `inp://${ALICE}/${LEAF}` } }))).toBeUndefined();
    });

    it("makes time ids that sort by time", () => {
        const earlier = timeRkey(Date.parse("2026-12-04T10:00:00Z"), 0);
        const later = timeRkey(Date.parse("2026-12-04T10:00:00.001Z"), 0);
        expect(earlier).toHaveLength(13);
        expect(earlier < later).toBe(true);
        expect(parseRecordKey(`Comment/${earlier}`)).toEqual({ type: "Comment", rkey: earlier });
    });
});

describe("edges", () => {
    it("files a reply under its parent and its thread", () => {
        const root = `inp://alice.example/1/${LEAF}`;
        expect(edgesOf(record("Comment", { text: "x", parentItem: { "@id": POST_URI }, isPartOf: { "@id": root } }))).toEqual([
            { rel: "Comment.parentItem", target: POST_URI },
            { rel: "Comment.isPartOf", target: root },
        ]);
    });

    it("files a like, a quote and each mention once", () => {
        expect(edgesOf(record("LikeAction", { object: { "@id": POST_URI } }))).toEqual([{ rel: "LikeAction.object", target: POST_URI }]);
        const post = record("SocialMediaPosting", {
            text: "see",
            sharedContent: { "@id": POST_URI },
            mentions: [{ "@id": "inp://bob.example" }, { "@id": "inp://bob.example" }],
        });
        expect(edgesOf(post)).toEqual([
            { rel: "SocialMediaPosting.sharedContent", target: POST_URI },
            { rel: "SocialMediaPosting.mentions", target: "inp://bob.example" },
        ]);
    });

    it("files any relation of any type, nested ones by their nearest property", () => {
        const act = record("Legislation", {
            name: "Parks Act amendment",
            legislationChanges: [{ "@id": "inp://council.example/Legislation/parks-act" }],
            legislationPassedBy: { "@type": "Organization", member: [{ "@id": "inp://ola.example" }] },
        });
        expect(edgesOf(act)).toEqual([
            { rel: "Legislation.legislationChanges", target: "inp://council.example/Legislation/parks-act" },
            { rel: "Legislation.member", target: "inp://ola.example" },
        ]);
    });

    it("files nothing for a link card or a blob", () => {
        expect(edgesOf(record("SocialMediaPosting", { text: "x", sharedContent: { "@type": "WebPage", url: "https://example.com/" } }))).toEqual([]);
        expect(edgesOf(record("Dataset", { distribution: { "@id": blobUri(new Uint8Array([1, 2, 3])) } }))).toEqual([]);
    });
});

