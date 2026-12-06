import { authorFor, keyIdFor, keySetFor, logOf } from "../identity.testing.js";
import { ancestryOf, KEY_PATH_MAX } from "../key-log.js";
import { addAt } from "../keys/key-set.testing.js";
import { KEYS_PAGE_MAX, KeysAnswerSchema, KeysQuerySchema, STATEMENTS_CARRIED_MAX, StreamKeysEventSchema } from "./node-wire.js";

const alice = keySetFor("alice");
const laptop = keySetFor("alice laptop");

describe("the keys door", () => {
    it("serves an author's key set a page at a time, by cursor", async () => {
        const { inception, author } = await authorFor(alice);
        expect(KeysQuerySchema.parse({ author })).toEqual({ author });
        expect(KeysQuerySchema.parse({ author, cursor: "page-2" })).toEqual({ author, cursor: "page-2" });
        // A key id is not an author id: an author is the hash of its inception.
        expect(KeysQuerySchema.safeParse({ author: keyIdFor(alice) }).success).toBe(false);

        const page = KeysAnswerSchema.parse({ author, statements: [inception], cursor: "page-2" });
        expect(page.cursor).toBe("page-2");
        expect(KeysAnswerSchema.parse({ author, statements: [inception] }).cursor).toBeUndefined();
        const tooMany = Array.from({ length: KEYS_PAGE_MAX + 1 }, () => inception);
        expect(KeysAnswerSchema.safeParse({ author, statements: tooMany }).success).toBe(false);
        expect(StreamKeysEventSchema.safeParse({ author, statement: inception }).success).toBe(true);
    });

    it("lets a push or a delivery carry all it takes to verify its signer", async () => {
        const { inception, author } = await authorFor(alice);
        expect(STATEMENTS_CARRIED_MAX).toBe(KEY_PATH_MAX);
        const set = logOf(author, [inception, await addAt(author, alice, 1, laptop)]);
        const carried = ancestryOf(set, keyIdFor(laptop)) ?? [];
        expect(carried).toHaveLength(2);
        expect(carried.length).toBeLessThanOrEqual(STATEMENTS_CARRIED_MAX);
        expect(KeysAnswerSchema.safeParse({ author, statements: carried }).success).toBe(true);
    });
});
