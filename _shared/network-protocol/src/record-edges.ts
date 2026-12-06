import { z } from "zod";
import type { Json } from "./bytes.js";
import { type NetworkRecord, refOfField } from "./records.js";
import { RefFieldSchema } from "./refs.js";

/* WHAT AN INDEXER FILES A RECORD UNDER: every reference the record makes, whatever its type and whatever the property.
   A relation is not a list this protocol keeps. It is any schema.org property whose value is a reference, so a reply
   (`Comment.parentItem`), a like (`LikeAction.object`), an amendment (`Legislation.legislationChanges`), a citation
   (`ScholarlyArticle.citation`) or a vote (`VoteAction.object`) are all filed the same way, and a type nobody here has
   heard of files its relations too.

   An edge's `rel` is `<Type>.<property>`: the record's type and the property holding the reference (the nearest one, for
   a reference inside a nested object). That is precise enough to count ("how many LikeAction.object point at this
   post") and needs no table of names. Every index derives the same edges, so two that saw the same envelopes agree, and
   a reader can recompute any answer from the envelopes it is handed.

   An index files the records that stand (`liveRecords` in envelope-state.ts). A DeleteAction's `object` is a reference
   like any other, so `edgesOf` reads an edge from it too, but a DeleteAction is never a record that stands, so no index
   lists it among what points at a thing. */

// A relation's name: `<Type>.<property>`, e.g. `Comment.parentItem`, matching REL.
export type EdgeRel = string;

export interface Edge {
    readonly rel: EdgeRel;
    // The target's reference URI, in its one spelling (formatReference, or the strict log's formatRef).
    readonly target: string;
}

export const REL = /^[A-Z][A-Za-z0-9]{0,63}\.[A-Za-z][A-Za-z0-9]{0,63}$/u;
// The most edges one record files, and how deep into nested objects references are looked for.
export const EDGES_MAX = 256;
const DEPTH_MAX = 4;
const PROPERTY = /^[A-Za-z][A-Za-z0-9]{0,63}$/u;

const isObject = (value: Json | undefined): value is { readonly [key: string]: Json } => typeof value === "object" && value !== null && !Array.isArray(value);

// The reference a value is, when it is one: `{ "@id": uri }` with an inp:, at:, nostr: or https: URI, in its one spelling.
const referenceIn = (value: Json): string | undefined => {
    const ref = refOfField(RefFieldSchema.safeParse(value).data);
    return ref === undefined || ref.category === "blob" ? undefined : ref.uri;
};

const collect = (value: Json, type: string, property: string, depth: number, into: Map<string, Edge>): void => {
    if (into.size >= EDGES_MAX || depth > DEPTH_MAX) {
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            collect(item, type, property, depth, into);
        }
        return;
    }
    if (!isObject(value)) {
        return;
    }
    const target = referenceIn(value);
    if (target !== undefined) {
        const rel = `${type}.${property}`;
        into.set(`${rel} ${target}`, { rel, target });
        return;
    }
    for (const [key, member] of Object.entries(value)) {
        if (PROPERTY.test(key)) {
            collect(member, type, key, depth + 1, into);
        }
    }
};

export const edgesOf = (record: NetworkRecord): readonly Edge[] => {
    const json = z.json().safeParse(record);
    const into = new Map<string, Edge>();
    for (const [property, value] of isObject(json.data) ? Object.entries(json.data) : []) {
        if (PROPERTY.test(property)) {
            collect(value, record["@type"], property, 1, into);
        }
    }
    return [...into.values()];
};
