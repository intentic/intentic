import { fail, pass, type Verdict } from "@intentic/network-protocol";
import type { NetworkStore } from "../../server/store.js";
import type { Source } from "../../wire.js";
import { type AuthorsDeps, resolveLocator } from "../authors.js";

/* AN intentic-network/2 SOURCE MOVES TO intentic-network/3. Its address (a host or a domain) is resolved the v3 way
   (authors.ts `resolveLocator`): when it proves an author, the source becomes one of kind `intentic3` under the same id,
   so its label, its on/off switch, its feed items and its curation stay. One that does not resolve stays `intentic2`, and
   the read fails with why, which the Sources list shows. Nothing is deleted: its v2 rows stay where they were. */

export const moveV2Source = async (deps: AuthorsDeps & { readonly feed: NetworkStore }, source: Source, signal: AbortSignal): Promise<Verdict<Source>> => {
    const located = await resolveLocator(deps, source.address, signal);
    if (!located.ok) {
        return fail(`this intentic-network/2 source cannot move to intentic-network/3 yet: ${located.reason}`);
    }
    try {
        // The sources table is the feed store's; a kind change keeps the id every item and setting hangs on.
        deps.feed.db.prepare(`UPDATE sources SET kind = 'intentic3' WHERE id = ? AND kind = 'intentic2'`).run(source.id);
    } catch {
        // allow(silent-catch): the one constraint an UPDATE of kind can break is UNIQUE(kind, address, schemaType), said here
        return fail(`this sandbox already follows ${source.address} as an intentic-network/3 author; this source stays as it was`);
    }
    const moved = deps.feed.source(source.id);
    return moved === undefined ? fail(`the source was removed while it moved`) : pass(moved);
};
