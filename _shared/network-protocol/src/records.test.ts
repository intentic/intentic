import { edgesOf } from "./record-edges.js";
import { parseRecordKey, targetRkey, timeRkey } from "./record-key.js";
import { checkRecord, type NetworkRecord } from "./records.js";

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
            { rel: "reply", target: POST_URI },
            { rel: "thread", target: root },
        ]);
    });

    it("files a like, a quote and each mention once", () => {
        expect(edgesOf(record("LikeAction", { object: { "@id": POST_URI } }))).toEqual([{ rel: "like", target: POST_URI }]);
        const post = record("SocialMediaPosting", {
            text: "see",
            sharedContent: { "@id": POST_URI },
            mentions: [{ "@id": "inp://bob.example" }, { "@id": "inp://bob.example" }, { "@id": POST_URI }],
        });
        expect(edgesOf(post)).toEqual([
            { rel: "quote", target: POST_URI },
            { rel: "mention", target: "inp://bob.example" },
        ]);
    });

    it("files nothing for a link card", () => {
        expect(edgesOf(record("SocialMediaPosting", { text: "x", sharedContent: { "@type": "WebPage", url: "https://example.com/" } }))).toEqual([]);
    });
});
