import { z } from "zod";
import { canonicalBytes } from "./bytes.js";
import { isTargetKeyed, parseRecordKey, SELF, SINGLETONS, TARGET_KEYED, targetRkey, TYPE_NAME } from "./record-key.js";
import { type ReadRef, readRef, type RefCategory } from "./log-refs.js";
import { parseExternal, type RefField, RefFieldSchema } from "./refs.js";
import { fail, pass, type Verdict } from "./verdict.js";

/* WHAT A RECORD IS: a schema.org JSON-LD object, Atlas's choice over a vocabulary of our own, so a record reads in any
   JSON-LD tool and a search engine's crawler without a mapping. schema.org alone is loose, so the types this protocol
   gives meaning to each have a profile here (ATProto's Lexicon, kept small): which fields a writer may set, their
   bounds, and which ones are references. A record of any other type is still a record (the world is open): it is
   carried, hashed and verified like the rest, and an indexer that does not know its type stores it unread.

   Profiles evolve by adding optional fields only. Every profile is a loose object, so a reader keeps the fields it does
   not know (they are inside what the author signed and must hash the same), and a record from a newer writer is never
   refused for having more. */

export const SCHEMA_ORG = "https://schema.org";
// The most canonical-JSON bytes one record may take: a long article fits, a video does not (media are referenced).
export const RECORD_MAX_BYTES = 64 * 1024;

export const RecordSchema = z.looseObject({
    "@context": z.literal(SCHEMA_ORG),
    "@type": z.string().regex(TYPE_NAME, "a record's @type is a schema.org type name"),
});
export type NetworkRecord = z.infer<typeof RecordSchema>;

/* THE CONSENSUS TIER (`@intentic/network-ledger`). A record whose `additionalType` is this marker is an entry of an
   account's chain on the ledger: witnesses certify it and the agreed state applies it, so a log may never take it back.
   It is never sealed (sealRecord throws, openSealed refuses one) and never erased (checkEnvelopeErasures, and the strict
   log's checkErasures and checkRange); a `del` of its key hides it from the social tier and undoes nothing on the
   ledger. */
export const CONSENSUS_TIER = "intentic-ledger/1";
export const isConsensusTier = (record: NetworkRecord): boolean => record["additionalType"] === CONSENSUS_TIER;


const text = (max: number) => z.string().min(1).max(max);
const isHttps = (value: string): boolean => URL.canParse(value) && new URL(value).protocol === "https:";
const HttpsUrl = z.string().max(2048).refine(isHttps, { message: "an https address" });
// Where media's bytes are: an https address, or a blob by its hash (refs.ts), which any node may serve.
const ContentUrl = z.string().max(2048).refine((value) => isHttps(value) || parseExternal(value)?.kind === "blob", { message: "an https address or an ni: blob" });

const MediaSchema = z.looseObject({
    "@type": z.enum(["ImageObject", "VideoObject", "AudioObject", "MediaObject"]),
    contentUrl: ContentUrl,
    contentSize: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().describe("Bytes, for a blob."),
    encodingFormat: z.string().max(255).optional().describe("Its media type."),
    thumbnailUrl: HttpsUrl.optional(),
    caption: text(1000).optional(),
    width: z.number().int().positive().max(100_000).optional(),
    height: z.number().int().positive().max(100_000).optional(),
});
const WebPageSchema = z.looseObject({ "@type": z.literal("WebPage"), url: HttpsUrl, name: text(300).optional(), description: text(1000).optional(), image: HttpsUrl.optional() });

// Fields any authored work may carry.
const work = {
    inLanguage: z.string().min(2).max(35).optional(),
    keywords: z.array(text(64)).max(16).optional(),
    mentions: z.array(RefFieldSchema).max(32).optional().describe("Authors this work names, as author references."),
    datePublished: z.iso.datetime().optional().describe("The author's own claim; the entry's `at` is when the log took it."),
    contentRating: z.literal("sensitive").optional(),
};

export const SocialMediaPostingSchema = RecordSchema.extend({
    ...work,
    text: text(10_000),
    associatedMedia: z.array(MediaSchema).max(10).optional(),
    sharedContent: z.union([RefFieldSchema, WebPageSchema]).optional().describe("The record it quotes (a reference), or the web page it links with its preview."),
});

const articleFields = {
    ...work,
    headline: text(300),
    abstract: text(2000).optional(),
    articleBody: text(60_000).optional(),
    url: HttpsUrl.optional(),
    image: z.array(HttpsUrl).max(4).optional(),
};
export const ArticleSchema = RecordSchema.extend(articleFields);

export const CommentSchema = RecordSchema.extend({
    ...work,
    text: text(10_000),
    parentItem: RefFieldSchema.describe("What it answers: a record, an entry, or a post on another network."),
    isPartOf: RefFieldSchema.optional().describe("The thread's first record, when the parent is itself a comment, so an indexer finds a whole thread at once."),
    associatedMedia: z.array(MediaSchema).max(10).optional(),
});

const ActionSchema = RecordSchema.extend({ object: RefFieldSchema });

// Where an author can be reached. `contactType: "shelter"` names one of the author's shelters by the https address its
// doors are mounted at (Atlas's Person lists its shelters the same way): where to write to it and where its envelopes
// are while its own sandbox sleeps. A locator only: whoever answers there proves nothing by it.
export const SHELTER_CONTACT = "shelter";
const ContactPointSchema = z.looseObject({ "@type": z.literal("ContactPoint"), contactType: text(64), url: HttpsUrl });

export const PersonSchema = RecordSchema.extend({
    name: text(100),
    alternateName: text(100).optional(),
    description: text(2000).optional(),
    image: HttpsUrl.optional(),
    url: HttpsUrl.optional(),
    sameAs: z.array(HttpsUrl).max(8).optional(),
    contactPoint: z.array(ContactPointSchema).max(8).optional().describe("Its shelters (contactType shelter), first preferred, and any other contact points."),
});

// The shelters an author's profile lists, in its order of preference.
export const sheltersOf = (person: NetworkRecord): readonly string[] =>
    (PersonSchema.safeParse(person).data?.contactPoint ?? []).filter((point) => point.contactType === SHELTER_CONTACT).map((point) => point.url);

// What an author says it publishes, so a registry can choose it by type without reading everything (Atlas's DataCatalog
// announcement, as a record of the author's own). A holder's catalog of what it holds is catalog.ts.
export const DataCatalogSchema = RecordSchema.extend({
    dataset: z.array(z.looseObject({ "@type": z.literal("Dataset"), name: z.string().regex(TYPE_NAME) })).max(64),
    keywords: z.array(text(64)).max(32).optional(),
    inLanguage: z.array(z.string().min(2).max(35)).max(16).optional(),
});

// The profiled types, and the reference fields each must hold a readable reference in, with what each may name: an
// author, or content (an envelope, a record by key, another network's post, a web page).
const CONTENT: readonly RefCategory[] = ["content"];
const ANYONE: readonly RefCategory[] = ["author", "content"];
interface Profile {
    readonly schema: z.ZodType;
    readonly refs: Readonly<Record<string, readonly RefCategory[]>>;
}
export const PROFILES = {
    SocialMediaPosting: { schema: SocialMediaPostingSchema, refs: {} },
    Article: { schema: ArticleSchema, refs: {} },
    BlogPosting: { schema: ArticleSchema, refs: {} },
    Comment: { schema: CommentSchema, refs: { parentItem: CONTENT, isPartOf: CONTENT } },
    LikeAction: { schema: ActionSchema, refs: { object: CONTENT } },
    DislikeAction: { schema: ActionSchema, refs: { object: CONTENT } },
    ShareAction: { schema: ActionSchema, refs: { object: CONTENT } },
    BookmarkAction: { schema: ActionSchema, refs: { object: CONTENT } },
    AgreeAction: { schema: ActionSchema, refs: { object: CONTENT } },
    DisagreeAction: { schema: ActionSchema, refs: { object: CONTENT } },
    VoteAction: { schema: ActionSchema, refs: { object: CONTENT } },
    EndorseAction: { schema: ActionSchema, refs: { object: ANYONE } },
    FollowAction: { schema: ActionSchema, refs: { object: ["author"] } },
    Person: { schema: PersonSchema, refs: {} },
    DataCatalog: { schema: DataCatalogSchema, refs: {} },
} as const satisfies Readonly<Record<string, Profile>>;
const profileByType: ReadonlyMap<string, Profile> = new Map(Object.entries(PROFILES));
const profileOf = (type: string): Profile | undefined => profileByType.get(type);

// The reference a record field holds, in either version's spelling, or undefined.
export const refOfField = (field: RefField | undefined): ReadRef | undefined => (field === undefined ? undefined : readRef(field["@id"], field.cid));

// What a record's field holds as a reference: nothing, something unreadable, or a reference.
interface FieldRef {
    readonly present: boolean;
    readonly ref?: ReadRef | undefined;
}
const fieldRef = (record: NetworkRecord, field: string): FieldRef => {
    const value = record[field];
    return value === undefined ? ({ present: false } satisfies FieldRef) : ({ present: true, ref: refOfField(RefFieldSchema.safeParse(value).data) } satisfies FieldRef);
};

const whatItNames = (categories: readonly RefCategory[]): string =>
    categories.includes("author") ? (categories.includes("content") ? "an author or a record" : "an author") : "a record";

const refsProblem = (record: NetworkRecord, profile: Profile): string | undefined => {
    for (const [field, categories] of Object.entries(profile.refs)) {
        const { present, ref } = fieldRef(record, field);
        if (present && (ref === undefined || !categories.includes(ref.category))) {
            return `its ${field} is not a reference to ${whatItNames(categories)}`;
        }
    }
    const mentions = record["mentions"];
    if (Array.isArray(mentions) && mentions.some((field) => refOfField(RefFieldSchema.safeParse(field).data)?.category !== "author")) {
        return "a mention is not an author reference";
    }
    return undefined;
};

// The rule each kind of rkey keeps (record-key.ts).
const keyProblem = (type: string, rkey: string, record: NetworkRecord): string | undefined => {
    if (SINGLETONS.has(type)) {
        return rkey === SELF ? undefined : `an author has one ${type}, at ${type}/${SELF}`;
    }
    if (rkey === SELF) {
        return `${type}/${SELF} is kept for the types an author has one of`;
    }
    if (isTargetKeyed(type)) {
        const ref = fieldRef(record, TARGET_KEYED[type]).ref;
        const expected = ref === undefined ? undefined : targetRkey(ref.uri);
        return rkey === expected ? undefined : `a ${type} lives at the key its target derives (${type}/${expected ?? "?"})`;
    }
    return undefined;
};

// Whether `record` may be put at `key`: its size, its base shape, its type matching the key, its profile when the type
// has one, its references readable, and its rkey of the kind its type keeps.
export const checkRecord = (key: string, record: NetworkRecord): Verdict<NetworkRecord> => {
    if (canonicalBytes(record).length > RECORD_MAX_BYTES) {
        return fail(`the record is over ${RECORD_MAX_BYTES / 1024} KB`);
    }
    const base = RecordSchema.safeParse(record);
    if (!base.success) {
        return fail(`the record is not a schema.org record: ${base.error.issues[0]?.message ?? "malformed"}`);
    }
    const parsedKey = parseRecordKey(key);
    if (parsedKey?.type === "Sealed") {
        return fail("a Sealed/ key holds sealed records only");
    }
    if (parsedKey === undefined || parsedKey.type !== record["@type"]) {
        return fail(`a ${record["@type"]} cannot live at ${key}`);
    }
    const profile = profileOf(parsedKey.type);
    if (profile !== undefined) {
        const profiled = profile.schema.safeParse(record);
        if (!profiled.success) {
            const issue = profiled.error.issues[0];
            return fail(`the ${parsedKey.type} does not fit its profile: ${issue?.path.join(".") ?? ""} ${issue?.message ?? "malformed"}`.trim());
        }
        const refs = refsProblem(record, profile);
        if (refs !== undefined) {
            return fail(`the ${parsedKey.type} is malformed: ${refs}`);
        }
    }
    const keyed = keyProblem(parsedKey.type, parsedKey.rkey, record);
    return keyed === undefined ? pass(record) : fail(keyed);
};
