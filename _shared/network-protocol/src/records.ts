import { z } from "zod";
import { canonicalBytes } from "./bytes.js";
import { recordKey, RkeySchema, SELF, targetRkey, TYPE_NAME } from "./record-key.js";
import { type ReadRef, readRef, type RefCategory } from "./log-refs.js";
import { parseExternal, type Reference, referenceOf, type RefField, RefFieldSchema } from "./refs.js";
import { fail, pass, type Verdict } from "./verdict.js";

/* WHAT A RECORD IS: a schema.org JSON-LD object, Atlas's choice over a vocabulary of our own, so a record reads in any
   JSON-LD tool and a search engine's crawler without a mapping. schema.org alone is loose, so the types this protocol
   gives meaning to each have a profile here (ATProto's Lexicon, kept small): which fields a writer may set, their
   bounds, which ones are references, and how the record's key is derived from its data. A record of any other type is
   still a record (the world is open): it is carried, hashed and verified like the rest, and an indexer that does not
   know its type stores it unread.

   The envelope around a record says only who signed it and when. What the record means for the author's other records
   is read from the record itself: its key says which record it is a version of (`keyOf`), and a `DeleteAction` says
   which record or envelope its author takes down (`deletionOf`).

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
   account's chain on the ledger: witnesses certify it and the agreed state applies it, so nothing may take it back. It
   is never sealed (sealRecord throws, openSealed refuses one) and no holder drops it: a DeleteAction naming it, or a
   later version at its key, hides it from the social tier and undoes nothing on the ledger (envelope-state.ts), as the
   strict log never erases one (its checkErasures and checkRange). */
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

// Fields any authored work may carry. Its `identifier` is the rkey of its key (`<Type>/<identifier>`): the writer sets a
// time id (`timeRkey`) on a new work and signs the same identifier again to edit it. An envelope's work must carry one
// (`checkRecord`); the strict log, which names the key in its entry, does not ask for it.
const work = {
    identifier: RkeySchema.optional(),
    inLanguage: z.string().min(2).max(35).optional(),
    keywords: z.array(text(64)).max(16).optional(),
    mentions: z.array(RefFieldSchema).max(32).optional().describe("Authors this work names, as author references."),
    datePublished: z.iso.datetime().optional().describe("The author's own claim; the envelope's `at` is when its device signed it."),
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

// Taking down one's own content: `object` names a record by key (`inp://<author>/<Type>/<rkey>`) or one envelope
// (`inp://<author>/<envelope id>`), of the author who signs the DeleteAction.
export const DELETE_ACTION = "DeleteAction";
export const DeleteActionSchema = ActionSchema.extend({ "@type": z.literal(DELETE_ACTION) });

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

/* HOW A TYPE'S RECORDS ARE KEYED (record-key.ts), which each profile states, so a new type states its own rule:
   - `self`: an author has one, at `<Type>/self`;
   - `target`: one per thing acted on, at `<Type>/<targetRkey of its object>`;
   - `identifier`: at `<Type>/<identifier>`, the record's own schema.org `identifier`;
   - `deleted`: a DeleteAction has no key of its own. One that names a record by key is a version at that record's key,
     the one that says there is no record; one that names an envelope has none.
   A type without a profile is keyed by `identifier` when it carries one that is an rkey, and is a one-off otherwise. */
export type KeyRule = "self" | "target" | "identifier" | "deleted";

// The profiled types: each one's fields, the reference fields that must hold a readable reference with what each may
// name (an author, or content: an envelope, a record by key, another network's post, a web page), and its key rule.
const CONTENT: readonly RefCategory[] = ["content"];
const ANYONE: readonly RefCategory[] = ["author", "content"];
interface Profile {
    readonly schema: z.ZodType;
    readonly refs: Readonly<Record<string, readonly RefCategory[]>>;
    readonly key: KeyRule;
}
export const PROFILES = {
    SocialMediaPosting: { schema: SocialMediaPostingSchema, refs: {}, key: "identifier" },
    Article: { schema: ArticleSchema, refs: {}, key: "identifier" },
    BlogPosting: { schema: ArticleSchema, refs: {}, key: "identifier" },
    Comment: { schema: CommentSchema, refs: { parentItem: CONTENT, isPartOf: CONTENT }, key: "identifier" },
    LikeAction: { schema: ActionSchema, refs: { object: CONTENT }, key: "target" },
    DislikeAction: { schema: ActionSchema, refs: { object: CONTENT }, key: "target" },
    ShareAction: { schema: ActionSchema, refs: { object: CONTENT }, key: "target" },
    BookmarkAction: { schema: ActionSchema, refs: { object: CONTENT }, key: "target" },
    AgreeAction: { schema: ActionSchema, refs: { object: CONTENT }, key: "target" },
    DisagreeAction: { schema: ActionSchema, refs: { object: CONTENT }, key: "target" },
    VoteAction: { schema: ActionSchema, refs: { object: CONTENT }, key: "target" },
    EndorseAction: { schema: ActionSchema, refs: { object: ANYONE }, key: "target" },
    FollowAction: { schema: ActionSchema, refs: { object: ["author"] }, key: "target" },
    DeleteAction: { schema: DeleteActionSchema, refs: {}, key: "deleted" },
    Person: { schema: PersonSchema, refs: {}, key: "self" },
    DataCatalog: { schema: DataCatalogSchema, refs: {}, key: "self" },
} as const satisfies Readonly<Record<string, Profile>>;
const profileByType: ReadonlyMap<string, Profile> = new Map(Object.entries(PROFILES));
const profileOf = (type: string): Profile | undefined => profileByType.get(type);
// The key rule of a type: its profile's, or `identifier` for a type without one.
export const keyRuleOf = (type: string): KeyRule => profileOf(type)?.key ?? "identifier";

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

// What a DeleteAction takes down: a record by key, or one envelope, with the author its `object` names. Undefined for
// any other record, and for a DeleteAction whose object is neither.
export type Deletion = Extract<Reference, { readonly kind: "record" | "envelope" }>;
export const isDeleteAction = (record: NetworkRecord): boolean => record["@type"] === DELETE_ACTION;
export const deletionOf = (record: NetworkRecord): Deletion | undefined => {
    const named = isDeleteAction(record) ? referenceOf(RefFieldSchema.safeParse(record["object"]).data) : undefined;
    return named?.kind === "record" || named?.kind === "envelope" ? named : undefined;
};

// THE KEY A RECORD IS A VERSION AT, derived from its data by its type's rule, or undefined for a one-off. Every writer,
// index and reader derives it the same way, so no envelope has to carry it and none can claim another. A DeleteAction's
// is the key its `object` names, which is its own author's wherever `checkRecord` passed it.
export const keyOf = (record: NetworkRecord): string | undefined => {
    const type = record["@type"];
    switch (keyRuleOf(type)) {
        case "self":
            return recordKey(type, SELF);
        case "target": {
            const target = fieldRef(record, "object").ref;
            return target === undefined ? undefined : recordKey(type, targetRkey(target.uri));
        }
        case "deleted": {
            const deletion = deletionOf(record);
            return deletion?.kind === "record" ? deletion.key : undefined;
        }
        case "identifier": {
            const identifier = RkeySchema.safeParse(record["identifier"]).data;
            return identifier === undefined ? undefined : recordKey(type, identifier);
        }
    }
};

// Whether `record` fits its type's profile, whoever signs it and wherever it is filed: its size, its base shape, the
// profile's fields when the type has one, and its references readable.
export const checkProfile = (record: NetworkRecord): Verdict<NetworkRecord> => {
    if (canonicalBytes(record).length > RECORD_MAX_BYTES) {
        return fail(`the record is over ${RECORD_MAX_BYTES / 1024} KB`);
    }
    const base = RecordSchema.safeParse(record);
    if (!base.success) {
        return fail(`the record is not a schema.org record: ${base.error.issues[0]?.message ?? "malformed"}`);
    }
    const type = record["@type"];
    const profile = profileOf(type);
    if (profile === undefined) {
        return pass(record);
    }
    const parsed = profile.schema.safeParse(record);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return fail(`the ${type} does not fit its profile: ${issue?.path.join(".") ?? ""} ${issue?.message ?? "malformed"}`.trim());
    }
    const refs = refsProblem(record, profile);
    return refs === undefined ? pass(record) : fail(`the ${type} is malformed: ${refs}`);
};

// Why `author` may not sign `record` under its type's key rule, or undefined. A DeleteAction names a record by key or an
// envelope, and one of its own author's. Any other profiled type derives a key, which for an authored work means it
// carries its `identifier`. A type without a profile may be a one-off.
const keyProblem = (record: NetworkRecord, author: string): string | undefined => {
    const type = record["@type"];
    if (isDeleteAction(record)) {
        const deletion = deletionOf(record);
        if (deletion === undefined) {
            return "the DeleteAction is malformed: its object is not a record by key or an envelope";
        }
        return deletion.author === author ? undefined : `it deletes content of ${deletion.author}, and an author deletes only its own`;
    }
    return profileOf(type) !== undefined && keyOf(record) === undefined ? `the ${type} carries no identifier, which is the rkey of its key` : undefined;
};

// Whether `author` may sign `record` in an envelope: it fits its profile, and its data derives the key its type's rule
// asks for, so every reader files it at the same place.
export const checkRecord = (record: NetworkRecord, author: string): Verdict<NetworkRecord> => {
    const profiled = checkProfile(record);
    if (!profiled.ok) {
        return profiled;
    }
    const problem = keyProblem(record, author);
    return problem === undefined ? pass(record) : fail(problem);
};
