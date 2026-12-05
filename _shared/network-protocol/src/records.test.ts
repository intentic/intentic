import { edgesOf } from "./record-edges.js";
import { parseRecordKey, targetRkey, timeRkey } from "./record-key.js";
import { checkRecord, type NetworkRecord, sheltersOf } from "./records.js";
import { blobUri } from "./refs.js";

const LEAF = "cd".repeat(32);
const POST_URI = `inp://alice.example/7/${LEAF}`;
const record = (type: string, fields: Record<string, NetworkRecord[string]>): NetworkRecord => ({ "@context": "https://schema.org", "@type": type, ...fields });

describe("records", () => {
    it("takes a post at a time key", () => {
        expect(checkRecord(`SocialMediaPosting/${timeRkey(Date.parse("2026-12-04T10:00:00Z"), 1)}`, record("SocialMediaPosting", { text: "hello" })).ok).toBe(true);
    });

    it("refuses a record whose type is not its key's", () => {
        expect(checkRecord("Article/abc", record("SocialMediaPosting", { text: "hello" }))).toEqual({ ok: false, reason: "a SocialMediaPosting cannot live at Article/abc" });
    });

    it("holds a profiled type to its profile, and leaves another type open", () => {
        expect(checkRecord("SocialMediaPosting/abc", record("SocialMediaPosting", {})).ok).toBe(false);
        expect(checkRecord("Recipe/abc", record("Recipe", { recipeIngredient: ["flour"] })).ok).toBe(true);
    });

    it("keeps unknown fields of a profiled type, so a newer writer's record is not refused", () => {
        expect(checkRecord("SocialMediaPosting/abc", record("SocialMediaPosting", { text: "hi", futureField: { a: 1 } })).ok).toBe(true);
    });

    it("needs a comment to answer something it can reference", () => {
        expect(checkRecord("Comment/abc", record("Comment", { text: "agreed", parentItem: { "@id": POST_URI } })).ok).toBe(true);
        expect(checkRecord("Comment/abc", record("Comment", { text: "agreed" })).ok).toBe(false);
        expect(checkRecord("Comment/abc", record("Comment", { text: "agreed", parentItem: { "@id": "inp://alice.example" } }))).toEqual({
            ok: false,
            reason: "the Comment is malformed: its parentItem is not a reference to a record",
        });
    });

    it("puts a like at the one key its target derives", () => {
        const like = record("LikeAction", { object: { "@id": POST_URI } });
        expect(checkRecord(`LikeAction/${targetRkey(POST_URI)}`, like).ok).toBe(true);
        expect(checkRecord("LikeAction/3kxyz", like).ok).toBe(false);
    });

    it("follows authors only", () => {
        const follow = record("FollowAction", { object: { "@id": "inp://bob.example" } });
        expect(checkRecord(`FollowAction/${targetRkey("inp://bob.example")}`, follow).ok).toBe(true);
        const followPost = record("FollowAction", { object: { "@id": POST_URI } });
        expect(checkRecord(`FollowAction/${targetRkey(POST_URI)}`, followPost).ok).toBe(false);
    });

    it("keeps one profile per author, at Person/self", () => {
        expect(checkRecord("Person/self", record("Person", { name: "Alice" })).ok).toBe(true);
        expect(checkRecord("Person/alice", record("Person", { name: "Alice" })).ok).toBe(false);
        expect(checkRecord("SocialMediaPosting/self", record("SocialMediaPosting", { text: "x" })).ok).toBe(false);
    });

    it("takes intentic-network/3's references: an envelope to answer, an author id to follow", () => {
        const author = `ik${"a".repeat(52)}`;
        const envelope = `inp://${author}/${LEAF}`;
        expect(checkRecord("Comment/abc", record("Comment", { text: "agreed", parentItem: { "@id": envelope } })).ok).toBe(true);
        expect(checkRecord(`FollowAction/${targetRkey(`inp://${author}`)}`, record("FollowAction", { object: { "@id": `inp://${author}` } })).ok).toBe(true);
        expect(checkRecord(`FollowAction/${targetRkey(envelope)}`, record("FollowAction", { object: { "@id": envelope } }))).toEqual({
            ok: false,
            reason: "the FollowAction is malformed: its object is not a reference to an author",
        });
    });

    it("lists an author's shelters on its profile, in order, as https locators", () => {
        const person = record("Person", {
            name: "Alice",
            contactPoint: [
                { "@type": "ContactPoint", contactType: "shelter", url: "https://shelter.example/door/intentic.network/v3/" },
                { "@type": "ContactPoint", contactType: "customer support", url: "https://alice.example/help" },
                { "@type": "ContactPoint", contactType: "shelter", url: "https://backup.example/v3/" },
            ],
        });
        expect(checkRecord("Person/self", person).ok).toBe(true);
        expect(sheltersOf(person)).toEqual(["https://shelter.example/door/intentic.network/v3/", "https://backup.example/v3/"]);
        const insecure = record("Person", { name: "Alice", contactPoint: [{ "@type": "ContactPoint", contactType: "shelter", url: "http://shelter.example/" }] });
        expect(checkRecord("Person/self", insecure).ok).toBe(false);
    });

    it("refuses a record over the size limit", () => {
        expect(checkRecord("Thing/big", record("Thing", { text: "x".repeat(70_000) })).ok).toBe(false);
    });
});

describe("record keys", () => {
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

describe("governance and blobs", () => {
    it("keeps one vote per author per question, changed by putting it again", () => {
        const question = "inp://council.example/Question/3l2a";
        expect(checkRecord(`VoteAction/${targetRkey(question)}`, record("VoteAction", { object: { "@id": question }, actionOption: "yes" })).ok).toBe(true);
        expect(checkRecord("VoteAction/3l2a", record("VoteAction", { object: { "@id": question } })).ok).toBe(false);
    });

    it("endorses an author or a record", () => {
        expect(checkRecord(`EndorseAction/${targetRkey("inp://bob.example")}`, record("EndorseAction", { object: { "@id": "inp://bob.example" } })).ok).toBe(true);
    });

    it("takes media whose bytes are a blob", () => {
        const media = { "@type": "VideoObject", contentUrl: blobUri(new Uint8Array(1000)), contentSize: 1000, encodingFormat: "video/mp4" };
        expect(checkRecord("SocialMediaPosting/3l2a", record("SocialMediaPosting", { text: "watch", associatedMedia: [media] })).ok).toBe(true);
    });
});
