import type { NetworkRecord } from "./records.js";
import { formatRef, type Ref, RefFieldSchema, refOf } from "./refs.js";

/* WHAT AN INDEXER FILES A RECORD UNDER: each reference the record makes, named by what it means. This is the reverse
   index every reader needs and no author's log holds (all the replies to a post, how many like it, who follows an
   author), derived the same way by every indexer, so two indexers that saw the same entries agree, and a reader can
   recompute any answer from the bundles it is handed. */

export const EDGE_RELS = ["reply", "thread", "like", "share", "follow", "quote", "mention"] as const;
export type EdgeRel = (typeof EDGE_RELS)[number];

export interface Edge {
    readonly rel: EdgeRel;
    // The target's reference URI, as formatRef spells it.
    readonly target: string;
}

const refAt = (record: NetworkRecord, field: string): Ref | undefined => refOf(RefFieldSchema.safeParse(record[field]).data);

// The field each rel reads, per type; `mentions` is read on every type.
type EdgeFields = readonly (readonly [EdgeRel, string])[];
const fieldsByType: ReadonlyMap<string, EdgeFields> = new Map<string, EdgeFields>([
    ["Comment", [
        ["reply", "parentItem"],
        ["thread", "isPartOf"],
    ]],
    ["LikeAction", [["like", "object"]]],
    ["ShareAction", [["share", "object"]]],
    ["FollowAction", [["follow", "object"]]],
    ["SocialMediaPosting", [["quote", "sharedContent"]]],
]);

export const edgesOf = (record: NetworkRecord): readonly Edge[] => {
    const edges: Edge[] = [];
    for (const [rel, field] of fieldsByType.get(record["@type"]) ?? []) {
        const ref = refAt(record, field);
        if (ref !== undefined) {
            edges.push({ rel, target: formatRef(ref) });
        }
    }
    const mentions = record["mentions"];
    for (const mention of Array.isArray(mentions) ? mentions : []) {
        const ref = refOf(RefFieldSchema.safeParse(mention).data);
        if (ref?.kind === "author") {
            edges.push({ rel: "mention", target: formatRef(ref) });
        }
    }
    return edges.filter((edge, at) => edges.findIndex((other) => other.rel === edge.rel && other.target === edge.target) === at);
};
