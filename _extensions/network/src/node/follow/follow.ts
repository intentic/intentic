import { AUTHOR_ID, approvalDigest, clipRanges, flaggedKeys, type KeySet, type KeySetState, rangesOf, sizeOf } from "@intentic/network-protocol";
import { PasskeyCosignSchema, verifyPasskeyCosign } from "@intentic/sandbox-contract/s2s";
import { z } from "zod";
import type { BridgeItem } from "../../server/records.js";
import type { NetworkStore } from "../../server/store.js";
import type { CoverageKey, HolderView, Source } from "../../wire.js";
import { type Holder, type Located, PERSON_KEY, resolveLocator } from "../authors.js";
import type { Finder } from "../client/holders.js";
import { readAuthor } from "../client/read-author.js";
import type { NodeNet } from "../node-net.js";
import type { NodeStore } from "../node-store.js";
import { RoleStore } from "../roles/role-store.js";
import { itemOf, type Signer } from "./follow-items.js";
import type { Followed, FollowStore } from "./follow-store.js";
import type { HoldersRead } from "./read.js";

/* FOLLOWING AN intentic-network/4 AUTHOR (a source of kind `intentic4`), by its author id or by a locator. A locator (a
   host or a domain) is resolved each read and its catalog, key set and s2s identity document checked (authors.ts
   `resolveLocator`); the source keeps the author it first found, and a locator that later answers as another author is
   said, not followed. Then, each read:
   - its key set, merged from what this node holds and what its holders serve;
   - its envelopes, from its holders (its own node, the shelters its profile lists, any other holder known, and the
     registries the guides in the `guides` setting name) ranked by coverage after spot checks (client/read-author.ts),
     every one checked against the key set, the gaps one leaves filled by the next (read.ts), and settled as the
     author's records say (node-store.ts): what a later version replaced or a DeleteAction covers is kept as a husk;
   - coverage per device key, counts held of the highest count shown verified, and the keys a duplicate count flags;
   - in one transaction, each reference whose record changed since the last read (a record key, or a one-off's
     envelope) becomes a feed item, or leaves the feed when nothing stands there any more (a DeleteAction took it down)
     or what stands is one the feed does not draw.
   Nothing holds the source: what falls short is said on its row in the Peers tab. */

export interface FollowRead {
    readonly items: BridgeItem[];
    // Native ids that leave the feed (a key that never had an item is named too; forgetting it changes nothing).
    readonly removed: string[];
}

export interface FollowDeps {
    readonly store: NetworkStore;
    readonly follows: FollowStore;
    readonly node: NodeStore;
    readonly net: Pick<NodeNet, `get` | `resolve`>;
    // Holders of an author tried after its own node and its shelters.
    readonly extraHolders?: ((author: string) => readonly Holder[]) | undefined;
    // The registries the guides name for an author (client/holders.ts); left out, no guide is asked.
    readonly finder?: Finder | undefined;
    // Where spot checks are kept; left out, the tables on the feed's own database.
    readonly roles?: RoleStore | undefined;
    readonly now: () => number;
}

const NOTHING: FollowRead = { items: [], removed: [] };
const AUTHORED = [`SocialMediaPosting`, `Article`, `BlogPosting`, `Comment`];
const COSIGN_CHECKED_MAX = 200;
const PROBLEMS_SHOWN = 3;
const NameSchema = z.object({ name: z.string().trim().min(1).max(200) });

interface Who {
    readonly author: string;
    readonly located?: Located | undefined;
    readonly problem?: string | undefined;
}

// The author a source follows: its address when that is an author id, else what its locator proves, or the author
// pinned before when the locator cannot be checked now or answers as another.
const whoIs = async (deps: FollowDeps, source: Source, pinned: Followed | undefined, signal: AbortSignal): Promise<Who> => {
    if (AUTHOR_ID.test(source.address)) {
        return { author: source.address };
    }
    const located = await resolveLocator({ store: deps.node, net: deps.net, now: deps.now }, source.address, signal);
    if (!located.ok) {
        if (pinned === undefined) {
            throw new Error(located.reason);
        }
        return { author: pinned.author, problem: `${source.address} could not be checked: ${located.reason}` };
    }
    if (pinned !== undefined && pinned.author !== located.value.author) {
        return { author: pinned.author, problem: `${source.address} now answers as another author (${located.value.author}); this source keeps following ${pinned.author}` };
    }
    return { author: located.value.author, located: located.value };
};

// Per device key: the counts held of the highest count shown verified, and whether a duplicate count flags it.
const coverageOf = (node: NodeStore, author: string, state: KeySetState): CoverageKey[] => {
    const flagged = flaggedKeys(node.duplicates(author));
    const maxes = new Map(node.heads(author).keys.map((head) => [head.key, head.max]));
    return [...state.keys.keys()].map((key) => {
        const max = maxes.get(key) ?? 0;
        return { key, held: sizeOf(clipRanges(rangesOf(node.heldCounts(author, key)), max)), max, flagged: flagged.has(key) };
    });
};

// How many of the author's authored records that stand carry a passkey co-signature that verifies over what was approved.
const countCosigned = async (node: NodeStore, author: string, state: KeySetState): Promise<{ readonly cosigned: number; readonly records: number }> => {
    const records = node.currentRecords(author, AUTHORED, COSIGN_CHECKED_MAX);
    let cosigned = 0;
    for (const { envelope } of records) {
        const cosign = PasskeyCosignSchema.safeParse(envelope?.head[`cosign`]);
        const sandbox = envelope === undefined ? undefined : state.keys.get(envelope.head.signer)?.key.sandbox;
        if (envelope !== undefined && cosign.success && sandbox !== undefined && (await verifyPasskeyCosign(cosign.data, { sandbox, digest: approvalDigest(envelope.head) })).ok) {
            cosigned += 1;
        }
    }
    return { cosigned, records: records.length };
};

// What changed in the feed since `since`: the record that stands at each touched reference as an item, or the item at
// that reference gone.
const feedChanges = (node: NodeStore, author: string, since: number, signer: Signer): FollowRead => {
    const items: BridgeItem[] = [];
    const removed: string[] = [];
    for (const ref of node.touchedSince(author, since)) {
        const standing = node.standing(ref);
        const item = standing?.envelope === undefined ? undefined : itemOf(signer, { id: standing.id, envelope: standing.envelope, via: standing.via }, ref);
        if (item === undefined) {
            removed.push(ref);
        } else {
            items.push(item);
        }
    }
    return { items, removed };
};

const nameOf = (node: NodeStore, author: string, who: Who, pinned: Followed | undefined): string =>
    NameSchema.safeParse(node.currentRecord(author, PERSON_KEY)?.record).data?.name ?? who.located?.document.name ?? pinned?.name ?? author;

interface Weighed {
    readonly read: HoldersRead;
    readonly holders: readonly HolderView[];
    readonly problems: readonly string[];
}

const keep = async (deps: FollowDeps, source: Source, who: Who, set: KeySet, { read, holders, problems: found }: Weighed): Promise<FollowRead> => {
    const { node } = deps;
    const pinned = deps.follows.followed(source.id);
    // What arrives from here on (a delivery while this read commits) is a change of the next read; what arrived before
    // is in this one's.
    const at = deps.now();
    const name = nameOf(node, who.author, who, pinned);
    const changes = feedChanges(node, who.author, pinned?.readFrom ?? 0, { author: who.author, followed: source.address, name, statements: set.used.length, at });
    const counted = await countCosigned(node, who.author, set.state);
    const problems = [...(who.problem === undefined ? [] : [who.problem]), ...read.problems, ...found].slice(0, PROBLEMS_SHOWN);
    const committed = deps.store.transaction(() => {
        if (!deps.store.source(source.id)?.enabled || deps.follows.followed(source.id)?.author !== who.author) {
            return false;
        }
        deps.store.ingest(source.id, changes.items, at);
        deps.store.forget(source.id, changes.removed);
        deps.follows.synced(
            source.id,
            {
                coverage: coverageOf(node, who.author, set.state),
                holders: read.answered,
                ranked: holders,
                problem: problems.length === 0 ? null : problems.join(`; `).slice(0, 1000),
                name,
                ...counted,
                readFrom: at,
            },
            at,
        );
        return true;
    });
    return committed ? changes : NOTHING;
};

export const followAuthor = async (deps: FollowDeps, source: Source, signal: AbortSignal): Promise<FollowRead> => {
    const pinned = deps.follows.followed(source.id);
    const who = await whoIs(deps, source, pinned, signal);
    deps.follows.pin(source.id, who.author, who.located === undefined ? undefined : { host: who.located.host, document: who.located.document });
    const roles = deps.roles ?? new RoleStore(deps.store.db);
    const found = await readAuthor({ node: deps.node, roles, net: deps.net, now: deps.now, finder: deps.finder }, who.author, deps.extraHolders?.(who.author) ?? [], signal);
    const { read } = found;
    if (read.answered.length === 0) {
        deps.follows.setProblem(source.id, read.problems.slice(0, PROBLEMS_SHOWN).join(`; `).slice(0, 1000));
        throw new Error(read.problems.join(`; `) || `no holder of ${who.author} answered`);
    }
    return keep(deps, source, who, found.set, found);
};
