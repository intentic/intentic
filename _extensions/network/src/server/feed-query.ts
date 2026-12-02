import type { SQLInputValue } from "node:sqlite";
import { z } from "zod";
import type { FeedOrder, FeedScope, Item } from "../wire.js";

/* THE FEED'S ONE READ, AS SQL (store.ts `feed`): a scope narrows the rows, an order sorts them by keys that end in the
   item id, so no two rows tie and a page boundary is exact, and the cursor is the last row's values of exactly those keys.
   The next page starts strictly after it (keyset paging), so an item that arrives while someone scrolls shifts nothing
   already read: nothing is shown twice and nothing is skipped. */

const TIME = `COALESCE(publishedAt, fetchedAt)`;
const SCORE = `COALESCE(score, 0)`;
// Each order's sort keys, most significant first, all descending.
const SORT_KEYS = { latest: [TIME, `id`], top: [SCORE, TIME, `id`] } as const satisfies Record<FeedOrder, readonly string[]>;

export interface Clause {
    readonly sql: string;
    readonly args: readonly SQLInputValue[];
}

const POSTS = `type IN ('SocialMediaPosting', 'Comment')`;
const ARTICLES = `type IN ('Article', 'BlogPosting')`;
const SIGNED = `verification = 'signature-valid'`;
// The coarse columns the counts read: one aggregate per kind (store.ts `counts`).
export const KIND_COUNTS = `COUNT(*) AS everything, COALESCE(SUM(${POSTS}), 0) AS posts, COALESCE(SUM(${ARTICLES}), 0) AS articles, COALESCE(SUM(${SIGNED}), 0) AS signed`;

export const scopeClause = (scope: FeedScope): Clause | undefined => {
    if (scope === `posts`) {
        return { sql: POSTS, args: [] };
    }
    if (scope === `articles`) {
        return { sql: ARTICLES, args: [] };
    }
    if (scope === `signed`) {
        return { sql: SIGNED, args: [] };
    }
    if (scope.startsWith(`source:`)) {
        return { sql: `sourceId = ?`, args: [scope.slice(`source:`.length)] };
    }
    if (scope.startsWith(`topic:`)) {
        return { sql: `EXISTS (SELECT 1 FROM json_each(items.labels) WHERE value = ?)`, args: [scope.slice(`topic:`.length)] };
    }
    return undefined;
};

export const orderClause = (order: FeedOrder): string => SORT_KEYS[order].map((key) => `${key} DESC`).join(`, `);

// The row's own values of its order's keys, as the SQL computes them.
const keysOf = (order: FeedOrder, item: Item): (number | string)[] => {
    const time = item.publishedAt ?? item.fetchedAt;
    return order === `latest` ? [time, item.id] : [item.score ?? 0, time, item.id];
};

// The keys as `keysOf` wrote them: [time, id] for latest, [score, time, id] for top.
const CursorSchema = z.union([
    z.object({ o: z.literal(`latest`), k: z.tuple([z.number(), z.string()]) }),
    z.object({ o: z.literal(`top`), k: z.tuple([z.number(), z.number(), z.string()]) }),
]);

export const cursorAfter = (order: FeedOrder, item: Item): string => Buffer.from(JSON.stringify({ o: order, k: keysOf(order, item) })).toString(`base64url`);

// Rows strictly after the cursor's row in this order. A cursor from another order, or one no page made, is refused.
export const afterClause = (order: FeedOrder, cursor: string): Clause => {
    let decoded: unknown;
    try {
        decoded = JSON.parse(Buffer.from(cursor, `base64url`).toString(`utf8`));
    } catch {
        // allow(silent-catch): a cursor that is not JSON is refused below, with the same words as any other bad cursor
        decoded = undefined;
    }
    const parsed = CursorSchema.safeParse(decoded);
    const keys = SORT_KEYS[order];
    if (!parsed.success || parsed.data.o !== order) {
        throw new Error(`not a cursor of this feed's ${order} order`);
    }
    return { sql: `(${keys.join(`, `)}) < (${keys.map(() => `?`).join(`, `)})`, args: parsed.data.k };
};
