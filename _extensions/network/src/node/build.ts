import { randomInt } from "node:crypto";
import {
    checkRecord,
    type EntryChoice,
    formatRef,
    type NetworkRecord,
    parseRef,
    type Ref,
    recordKey,
    RefFieldSchema,
    refField,
    refOf,
    SCHEMA_ORG,
    SELF,
    targetRkey,
    timeRkey,
} from "@intentic/network-protocol";
import { z } from "zod";

/* THE RECORDS THIS NODE WRITES, built to their profiles (records.ts in the protocol), and the keys they live at: a like,
   a share or a follow at the key its target derives, a comment at a time id, the catalog at `DataCatalog/self`. */

export const REACTIONS = [`like`, `share`, `follow`] as const;
export type Reaction = (typeof REACTIONS)[number];
const TYPE_OF = { like: `LikeAction`, share: `ShareAction`, follow: `FollowAction` } as const satisfies Record<Reaction, string>;

export const CATALOG_KEY = recordKey(`DataCatalog`, SELF);

// A reference from its URI, or why it is none this protocol reads.
export const refFrom = (uri: string): Ref => {
    const ref = parseRef(uri.trim());
    if (ref === undefined) {
        throw new Error(`"${uri.slice(0, 120)}" is no reference this network reads: inp://<address>/<seq>/<leaf>, inp://<address>/<Type>/<rkey>, inp://<address>, at://, nostr: or https://`);
    }
    return ref;
};

// What a reaction names: the record itself for a like or a share, its author for a follow.
export const reactionTarget = (reaction: Reaction, uri: string): Ref => {
    const ref = refFrom(uri);
    if (reaction === `follow`) {
        if (ref.kind === `author` || ref.kind === `entry` || ref.kind === `record`) {
            return { kind: `author`, address: ref.address };
        }
        throw new Error(`a follow names an author of this network (inp://<address>)`);
    }
    if (ref.kind === `author`) {
        throw new Error(`a ${reaction} names a record, not an author: inp://<address>/<seq>/<leaf>`);
    }
    return ref;
};

const reactionKey = (reaction: Reaction, target: Ref): string => recordKey(TYPE_OF[reaction], targetRkey(formatRef(target)));

export const reactionChoice = (reaction: Reaction, target: Ref): EntryChoice => ({
    op: `put`,
    key: reactionKey(reaction, target),
    record: { "@context": SCHEMA_ORG, "@type": TYPE_OF[reaction], object: refField(target) },
});

// A comment as it is assembled: its thread and language only when known. A type alias, not an interface, so it reads as
// the open record it becomes.
type CommentDraft = {
    readonly "@context": typeof SCHEMA_ORG;
    readonly "@type": `Comment`;
    readonly text: string;
    readonly parentItem: ReturnType<typeof refField>;
    readonly datePublished: string;
    isPartOf?: ReturnType<typeof refField>;
    inLanguage?: string;
};

export interface CommentInput {
    readonly text: string;
    readonly parent: Ref;
    // The thread's first record, when the parent is itself a comment in one.
    readonly thread?: Ref | undefined;
    readonly inLanguage?: string | undefined;
    readonly now: number;
}

export const commentChoice = (input: CommentInput): EntryChoice => {
    const record: CommentDraft = { "@context": SCHEMA_ORG, "@type": `Comment`, text: input.text, parentItem: refField(input.parent), datePublished: new Date(input.now).toISOString() };
    if (input.thread !== undefined) {
        record.isPartOf = refField(input.thread);
    }
    if (input.inLanguage !== undefined) {
        record.inLanguage = input.inLanguage;
    }
    return { op: `put`, key: recordKey(`Comment`, timeRkey(input.now, randomInt(1024))), record };
};

export const postChoice = (text: string, now: number): EntryChoice => ({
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
export const publicationChoice = (input: Publication, now: number): EntryChoice => {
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
    const object = refOf(RefFieldSchema.safeParse(record?.[`object`]).data);
    return object === undefined ? undefined : formatRef(object);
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

// The URI of one of this log's entries: what another author's record references it by.
export const entryUri = (address: string, seq: number, leaf: string): string => formatRef({ kind: `entry`, address, seq, leaf });
