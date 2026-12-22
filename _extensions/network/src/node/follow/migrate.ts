import { fail, KEY_ID, pass, type Verdict } from "@intentic/network-protocol";
import type { NetworkStore } from "../../server/store.js";
import type { Source } from "../../wire.js";
import { type AuthorsDeps, resolveLocator } from "../authors.js";
import type { FollowStore } from "./follow-store.js";

/* AN intentic-network/2 OR intentic-network/3 SOURCE MOVES TO intentic-network/4 on its next read. Its locator (the host
   or domain it follows, or for a v3 source that follows an author id, the host its row says the author was found at) is
   resolved the v4 way (authors.ts `resolveLocator`): when it proves a v4 author, the source becomes one of kind
   `intentic4` under the same id, so its label, its on/off switch, its feed items and its curation stay. A v3 author id
   (`ik…`) names nothing in v4, whose ids are `ia…`, so a source with nothing else to go by cannot move. One that cannot
   move stays as it was, and its read fails saying why, which the Sources list shows. Nothing is deleted: its old rows
   stay where they were. */

export interface MoveDeps extends AuthorsDeps {
    readonly feed: NetworkStore;
    readonly follows: FollowStore;
}

const VERSION = { intentic2: `intentic-network/2`, intentic3: `intentic-network/3` } as const;

export const moveToV4 = async (deps: MoveDeps, source: Source & { readonly kind: `intentic2` | `intentic3` }, signal: AbortSignal): Promise<Verdict<Source>> => {
    const from = VERSION[source.kind];
    const locator = KEY_ID.test(source.address) ? deps.follows.v3Host(source.id) : source.address;
    if (locator === undefined) {
        return fail(
            `this ${from} source follows the author id ${source.address}, which an intentic-network/4 author does not keep (its id starts with ia…), and no host or domain is known to find it by: follow it again by its host, domain or new author id`,
        );
    }
    const located = await resolveLocator(deps, locator, signal);
    if (!located.ok) {
        return fail(`this ${from} source cannot move to intentic-network/4 yet: ${located.reason}`);
    }
    try {
        // The sources table is the feed store's; a kind change keeps the id every item and setting hangs on.
        deps.feed.db.prepare(`UPDATE sources SET kind = 'intentic4', address = ? WHERE id = ? AND kind = ?`).run(locator, source.id, source.kind);
    } catch {
        // allow(silent-catch): the one constraint an UPDATE of kind can break is UNIQUE(kind, address, schemaType), said here
        return fail(`this sandbox already follows ${locator} as an intentic-network/4 author; this source stays as it was`);
    }
    const moved = deps.feed.source(source.id);
    return moved === undefined ? fail(`the source was removed while it moved`) : pass(moved);
};
