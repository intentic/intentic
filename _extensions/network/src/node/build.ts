import { randomInt } from "node:crypto";
import {
    checkRecord,
    formatReference,
    type NetworkRecord,
    parseReference,
    type Reference,
    recordKey,
    RefFieldSchema,
    referenceField,
    referenceOf,
    SCHEMA_ORG,
    SELF,
    targetRkey,
    timeRkey,
} from "@intentic/network-protocol";
import { z } from "zod";
import type { EnvelopeChoice } from "./writer.js";

/* THE RECORDS THIS NODE WRITES, built to their profiles (records.ts in the protocol), and the keys they live at: a like,
   a share or a follow at the key its target derives, a comment at a time id, the catalog at `DataCatalog/self`. Each
   names what it is about by an intentic-network/3 reference (refs.ts): an author by its author id, a record by key. */

export const REACTIONS = [`like`, `share`, `follow`] as const;
export type Reaction = (typeof REACTIONS)[number];
const TYPE_OF = { like: `LikeAction`, share: `ShareAction`, follow: `FollowAction` } as const satisfies Record<Reaction, string>;

export const CATALOG_KEY = recordKey(`DataCatalog`, SELF);

// A reference from its URI, or why it is none this protocol reads.
export const refFrom = (uri: string): Reference => {
    const ref = parseReference(uri.trim());
    if (ref === undefined || ref.kind === `blob`) {
        throw new Error(`"${uri.slice(0, 120)}" is no reference this network reads: inp://<author id>/<envelope id>, inp://<author id>/<Type>/<rkey>, inp://<author id>, at://, nostr: or https://`);
    }
    return ref;
};

// What a reaction names: the record itself for a like or a share, its author for a follow.
export const reactionTarget = (reaction: Reaction, uri: string): Reference => {
    const ref = refFrom(uri);
    if (reaction === `follow`) {
        if (ref.kind === `author` || ref.kind === `envelope` || ref.kind === `record`) {
            return { kind: `author`, author: ref.author };
        }
        throw new Error(`a follow names an author of this network (inp://<author id>)`);
    }
    if (ref.kind === `author`) {
        throw new Error(`a ${reaction} names a record, not an author: inp://<author id>/<Type>/<rkey> or inp://<author id>/<envelope id>`);
    }
    return ref;
};

const reactionKey = (reaction: Reaction, target: Reference): string => recordKey(TYPE_OF[reaction], targetRkey(formatReference(target)));

export const reactionChoice = (reaction: Reaction, target: Reference): EnvelopeChoice & { readonly record: NetworkRecord } => ({
    op: `put`,
    key: reactionKey(reaction, target),
    record: { "@context": SCHEMA_ORG, "@type": TYPE_OF[reaction], object: referenceField(target) },
});

// A comment as it is assembled: its thread and language only when known. A type alias, not an interface, so it reads as
// the open record it becomes.
type CommentDraft = {
    readonly "@context": typeof SCHEMA_ORG;
    readonly "@type": `Comment`;
    readonly text: string;
    readonly parentItem: ReturnType<typeof referenceField>;
    readonly datePublished: string;
    isPartOf?: ReturnType<typeof referenceField>;
    inLanguage?: string;
};

export interface CommentInput {
    readonly text: string;
    readonly parent: Reference;
    // The thread's first record, when the parent is itself a comment in one.
    readonly thread?: Reference | undefined;
    readonly inLanguage?: string | undefined;
    readonly now: number;
}

export const commentChoice = (input: CommentInput): EnvelopeChoice => {
    const record: CommentDraft = { "@context": SCHEMA_ORG, "@type": `Comment`, text: input.text, parentItem: referenceField(input.parent), datePublished: new Date(input.now).toISOString() };
    if (input.thread !== undefined) {
        record.isPartOf = referenceField(input.thread);
    }
    if (input.inLanguage !== undefined) {
        record.inLanguage = input.inLanguage;
    }
    return { op: `put`, key: recordKey(`Comment`, timeRkey(input.now, randomInt(1024))), record };
};

export const postChoice = (text: string, now: number): EnvelopeChoice => ({
    op: `put`,
    key: recordKey(`SocialMediaPosting`, timeRkey(now, randomInt(1024))),
    record: { "@context": SCHEMA_ORG, "@type": `SocialMediaPosting`, text, datePublished: new Date(now).toISOString() },
});

// What a post, an article or a blog post is written from: the composer's fields, or `network_publish`'s.
export interface Publication {
    readonly type: `SocialMediaPosting` | `Article` | `BlogPosting`;
    readonly text: string;
    readonly headline?: string | undefined;
    readonly url?: string | undefined;
    readonly inLanguage?: string | undefined;
    readonly keywords?: readonly string[] | undefined;
}

// A record's opening line, cut to `max`: what a list names it by when it has no headline.
const openingOf = (text: string, max: number): string => {
    const line = text.trim().split(`\n`, 1)[0]?.trim() ?? ``;
    return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
};

// A publication as it is assembled: each optional field set only when it has a value (canonical JSON refuses undefined).
type PublicationDraft = {
    readonly "@context": typeof SCHEMA_ORG;
    readonly "@type": Publication[`type`];
    readonly datePublished: string;
    text?: string;
    headline?: string;
    articleBody?: string;
    url?: string;
    keywords?: string[];
    inLanguage?: string;
};

const isHttps = (value: string): boolean => URL.canParse(value) && new URL(value).protocol === `https:`;

// A publication as a record of its profile, at a time id: a post keeps its words as `text`, an article or a blog post
// takes a headline (its first line when none was given) and its words as `articleBody`. A record its profile refuses is
// refused here, before anyone is asked to approve it.
export const publicationChoice = (input: Publication, now: number): EnvelopeChoice & { readonly record: NetworkRecord } => {
    const record: PublicationDraft = { "@context": SCHEMA_ORG, "@type": input.type, datePublished: new Date(now).toISOString() };
    if (input.type === `SocialMediaPosting`) {
        record.text = input.text;
    } else {
        record.headline = input.headline !== undefined && input.headline.trim() !== `` ? input.headline.trim().slice(0, 300) : openingOf(input.text, 160);
        record.articleBody = input.text;
        if (input.url !== undefined && isHttps(input.url)) {
            record.url = input.url;
        }
    }
    const keywords = (input.keywords ?? []).map((word) => word.trim()).filter((word) => word !== `` && word.length <= 64).slice(0, 16);
    if (keywords.length > 0) {
        record.keywords = keywords;
    }
    if (input.inLanguage !== undefined && input.inLanguage.length >= 2) {
        record.inLanguage = input.inLanguage;
    }
    const key = recordKey(input.type, timeRkey(now, randomInt(1024)));
    const checked = checkRecord(key, record);
    if (!checked.ok) {
        throw new Error(checked.reason);
    }
    return { op: `put`, key, record };
};

// The words a list names a record by: its headline, a post's or a comment's opening, a name, else what an action is of.
const NamedSchema = z.object({ headline: z.string().min(1) }).or(z.object({ text: z.string().min(1) })).or(z.object({ name: z.string().min(1) }));
export const headlineOf = (record: NetworkRecord | undefined): string | undefined => {
    const named = NamedSchema.safeParse(record);
    if (named.success) {
        return openingOf(`headline` in named.data ? named.data.headline : `text` in named.data ? named.data.text : named.data.name, 160);
    }
    const object = referenceOf(RefFieldSchema.safeParse(record?.[`object`]).data);
    return object === undefined ? undefined : formatReference(object);
};

const words = (text: string): string[] =>
    text
        .split(/[\n,]+/u)
        .map((word) => word.trim())
        .filter((word) => word !== ``);

// The catalog of what the log holds now: its types, and the owner's keywords and languages, cut to the profile's bounds.
export const catalogRecord = (types: readonly string[], keywords: string, languages: string): NetworkRecord => ({
    "@context": SCHEMA_ORG,
    "@type": `DataCatalog`,
    dataset: types.slice(0, 64).map((name) => ({ "@type": `Dataset`, name })),
    keywords: words(keywords)
        .filter((word) => word.length <= 64)
        .slice(0, 32),
    inLanguage: words(languages)
        .filter((code) => code.length >= 2 && code.length <= 35)
        .slice(0, 16),
});

// The types a catalog record lists, sorted.
const DatasetSchema = z.array(z.looseObject({ name: z.string() }));
export const catalogTypes = (record: NetworkRecord | undefined): string[] => (DatasetSchema.safeParse(record?.[`dataset`]).data ?? []).map((each) => each.name).toSorted();

// The URI of one of an author's records by key: what a feed item, a like or a comment names it by, whatever its version.
export const recordUri = (author: string, key: string): string => formatReference({ kind: `record`, author, key });
