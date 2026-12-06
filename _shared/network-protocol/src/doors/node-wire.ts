import { z } from "zod";
import { HEX32 } from "../bytes.js";
import { AuthorIdSchema, KeyIdSchema } from "../author-id.js";
import { SignedCatalogPageSchema, SignedLabelSchema } from "./catalog.js";
import { EnvelopeIdSchema, EnvelopeSchema, ServedEnvelopeSchema } from "../envelope.js";
import { AuthorHeadsSchema } from "../heads.js";
import { KEY_PATH_MAX, KeyStatementSchema } from "../key-log.js";
import { REL } from "../record-edges.js";
import { RecordKeySchema, TYPE_NAME } from "../record-key.js";
import { PowBitsSchema, PowSchema, SignedRequestSchema } from "./request.js";

/* THE DOORS (intentic-network/4), relative to where a host mounts them: a sandbox mounts them at DOOR_MOUNT. Every
   holder (an author's own node, a shelter, a registry, a guide) serves the same read doors over what it holds, so a
   reader asks any of them the same way and verifies every answer itself:
   - the author's key set, envelopes by key and count range or by id (whole, or as husks where the holder dropped their
     content), heads, a live stream, a record by key, blobs;
   - the index doors (what references a target, counts, search) over the authors and types it holds;
   - its signed catalog, and the labels it chose to publish.
   Writes: `push` (an author's device to its shelter, a signed request), `deliver` (anyone into an author's inbox at its
   shelter, behind proof of work), `inbox` (the author pulls its deliveries, a signed request); and a guide's
   `guide/search` and `guide/announce`.

   Every query and body has a schema here with its limits. A host refuses a body over its door's byte limit before it
   parses it, and may set lower limits of its own, never higher ones. A refusal is a status with `RefusalSchema`'s body. */

export const DOOR_MOUNT = "/door/intentic.network/v4/";

export const DOORS = {
    keys: "keys",
    envelopes: "envelopes",
    envelopesById: "envelopes/ids",
    heads: "heads",
    stream: "stream",
    record: "record",
    blob: "blob",
    refs: "index/refs",
    counts: "index/counts",
    search: "index/search",
    catalog: "catalog",
    labels: "labels",
    push: "push",
    deliver: "deliver",
    inbox: "inbox",
    guideSearch: "guide/search",
    announce: "guide/announce",
} as const;

export const ENVELOPES_PAGE_MAX = 256;
export const IDS_MAX = 64;
export const AUTHORS_MAX = 64;
export const INDEX_PAGE_MAX = 100;
export const PUSH_MAX = 64;
// A push, a delivery or an inbox item carries at most the statements that verify one key from nothing (keys/key-set.ts
// `ancestryOf`): about 20 KB each. A page of `keys` holds twice as many.
export const STATEMENTS_CARRIED_MAX = KEY_PATH_MAX;
export const KEYS_PAGE_MAX = 64;
export const INBOX_PAGE_MAX = 100;
export const ACK_MAX = 256;
export const GUIDE_PAGE_MAX = 50;
export const LABELS_MAX = 100;
// The most bytes a write door reads before it refuses.
export const BODY_MAX_BYTES = { push: 8 * 1024 * 1024, deliver: 1024 * 1024, inbox: 64 * 1024, announce: 16 * 1024 } as const;

const QueryCount = z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const Cursor = z.string().min(1).max(256);
const limit = (max: number) => z.coerce.number().int().min(1).max(max).default(Math.min(50, max));
// A comma-separated list in a query, each item checked, none twice.
const listOf = (item: z.ZodType<string, string>, max: number) =>
    z
        .string()
        .max(max * 80)
        .transform((text) => text.split(","))
        .pipe(
            z
                .array(item)
                .min(1)
                .max(max)
                .refine((items) => new Set(items).size === items.length, { message: "each item once" }),
        );
const isHttpsBase = (value: string): boolean => URL.canParse(value) && new URL(value).protocol === "https:" && value.endsWith("/");
const HttpsBase = z.string().max(2048).refine(isHttpsBase, { message: "an https address ending in /" });

// A refusal from any door: why, a label when the holder chose to sign one, and the work a door wanted when that was it.
export const RefusalSchema = z.object({ error: z.string().min(1).max(1000), label: SignedLabelSchema.exactOptional(), pow: PowBitsSchema.exactOptional() });

// GET keys?author=&cursor= : the author's key set as this holder has it, a page at a time: the inception first, then
// each statement after the ones it rests on (`checkKeySet`'s `used`), then the ones the holder keeps though its reading
// voids them. A `cursor` in the answer means there is more; a reader pages to the end, from as many holders as it
// likes, and reads the union.
export const KeysQuerySchema = z.object({ author: AuthorIdSchema, cursor: Cursor.optional() });
export const KeysAnswerSchema = z.object({ author: AuthorIdSchema, statements: z.array(KeyStatementSchema).max(KEYS_PAGE_MAX), cursor: Cursor.exactOptional() });

// GET envelopes?author=&key=&from=&to=&lane= : what it holds of one key's counts from..to (inclusive), each as the
// envelope or, where it dropped the content, its husk; a count it lacks is simply absent. Two envelopes at one count are
// both served.
export const EnvelopesQuerySchema = z
    .object({ author: AuthorIdSchema, key: KeyIdSchema, from: QueryCount, to: QueryCount, lane: z.enum(["public", "sealed"]).default("public") })
    .refine(({ from, to }) => to >= from && to - from < ENVELOPES_PAGE_MAX, { message: `to is at or after from, fewer than ${ENVELOPES_PAGE_MAX} apart` });
export const EnvelopesPageSchema = z.object({ envelopes: z.array(ServedEnvelopeSchema).max(ENVELOPES_PAGE_MAX * 2) });

// GET envelopes/ids?ids=a,b : envelopes by id, whatever their author, each whole or as its husk, which has the same id.
export const EnvelopesByIdQuerySchema = z.object({ ids: listOf(EnvelopeIdSchema, IDS_MAX) });

// GET heads?authors=a,b : per author and key, the highest count it knows and the counts it holds.
export const HeadsQuerySchema = z.object({ authors: listOf(AuthorIdSchema, AUTHORS_MAX) });
export const HeadsAnswerSchema = z.object({ heads: z.array(AuthorHeadsSchema).max(AUTHORS_MAX) });

// GET stream?authors= : server-sent events as it takes them: `envelope` (an envelope, or a husk) and `keys` (a statement).
export const StreamQuerySchema = z.object({ authors: listOf(AuthorIdSchema, AUTHORS_MAX).optional() });
export const STREAM_EVENTS = { envelope: "envelope", keys: "keys" } as const;
export const STREAM_EVENT = STREAM_EVENTS.envelope;
export const StreamKeysEventSchema = z.object({ author: AuthorIdSchema, statement: KeyStatementSchema });

// GET record?author=&key= : the latest version at a record key, the key being the one each record derives from its data
// (envelope-state.ts): the envelope of a record, or of the DeleteAction that took it down; 404 when it holds none.
export const RecordQuerySchema = z.object({ author: AuthorIdSchema, key: RecordKeySchema });
export const RecordAnswerSchema = z.object({ envelope: EnvelopeSchema });

// GET blob?sha256=<hex> : the bytes whose SHA-256 that is; the reader hashes what it gets.
export const BlobQuerySchema = z.object({ sha256: z.string().regex(HEX32) });

const Rel = z.string().regex(REL, "a relation is <Type>.<property>, e.g. Comment.parentItem");

// GET index/refs?target=&rel=&cursor=&limit= : the envelopes of the records that stand and reference a target.
export const RefsQuerySchema = z.object({ target: z.string().min(1).max(2048), rel: Rel.optional(), cursor: Cursor.optional(), limit: limit(INDEX_PAGE_MAX) });
export const IndexPageSchema = z.object({ items: z.array(EnvelopeSchema).max(INDEX_PAGE_MAX), cursor: Cursor.exactOptional() });

// GET index/counts?target= : per relation, how many records that stand point at the target. The holder's claim, which a
// reader checks by paging index/refs.
export const CountsQuerySchema = z.object({ target: z.string().min(1).max(2048) });
export const CountsSchema = z.object({ target: z.string().max(2048), counts: z.record(Rel, z.number().int().min(0)) });

// GET index/search?q=&type=&lang=&author=&cursor=&limit=
export const SearchQuerySchema = z.object({
    q: z.string().min(1).max(256),
    type: z.string().regex(TYPE_NAME).optional(),
    lang: z.string().min(2).max(35).optional(),
    author: AuthorIdSchema.optional(),
    cursor: Cursor.optional(),
    limit: limit(INDEX_PAGE_MAX),
});

// GET catalog?cursor= : a page of its signed catalog; `author=` asks for the page that lists one author.
export const CatalogQuerySchema = z.object({ cursor: Cursor.optional(), author: AuthorIdSchema.optional() });
export const CatalogAnswerSchema = z.object({ page: SignedCatalogPageSchema });

// GET labels?subject= : the labels it published about a reference.
export const LabelsQuerySchema = z.object({ subject: z.string().min(1).max(2048) });
export const LabelsAnswerSchema = z.object({ labels: z.array(SignedLabelSchema).max(LABELS_MAX) });

// POST push : an author's device sends its own envelopes, and statements of its key set, to its shelter: the new ones,
// and for a shelter that may hold none, the inception and the signing key's way in (`ancestryOf`), which alone verify
// the key. The request is signed for path `push`, over the rest of the body.
export const PushBodySchema = z
    .object({
        request: SignedRequestSchema,
        envelopes: z.array(EnvelopeSchema).max(PUSH_MAX),
        statements: z.array(KeyStatementSchema).max(STATEMENTS_CARRIED_MAX).exactOptional(),
    })
    .refine(({ envelopes, statements }) => envelopes.length + (statements?.length ?? 0) > 0, { message: "a push carries an envelope or a statement" });
const RefusedSchema = z.object({ id: z.string().regex(HEX32), reason: z.string().min(1).max(500), label: SignedLabelSchema.exactOptional() });
// Ids of what it took (envelopes and statements), and why it refused the rest.
export const PushAnswerSchema = z.object({ accepted: z.array(z.string().regex(HEX32)).max(PUSH_MAX + STATEMENTS_CARRIED_MAX), refused: z.array(RefusedSchema).max(PUSH_MAX + STATEMENTS_CARRIED_MAX) });

// POST deliver : anyone sends an envelope for an author into its inbox at its shelter: one that references the author
// or is sealed to it. With its own author's inception and its signing key's way in (`ancestryOf`), so the shelter
// verifies it without a fetch, and the work the shelter's catalog asks for over `deliverySubject({ holder, to, id })`.
export const DeliverBodySchema = z.object({
    to: AuthorIdSchema,
    envelope: EnvelopeSchema,
    statements: z.array(KeyStatementSchema).max(STATEMENTS_CARRIED_MAX).exactOptional(),
    pow: PowSchema,
});
export const DeliverAnswerSchema = z.object({ id: EnvelopeIdSchema });

// POST inbox : the author pulls its deliveries, oldest first, and acknowledges the ones it has, which the shelter may
// then drop. The request is signed for path `inbox`, over the rest of the body.
export const InboxBodySchema = z.object({
    request: SignedRequestSchema,
    cursor: Cursor.exactOptional(),
    limit: z.number().int().min(1).max(INBOX_PAGE_MAX).default(50),
    ack: z.array(EnvelopeIdSchema).max(ACK_MAX).exactOptional(),
});
export const DeliverySchema = z.object({
    id: EnvelopeIdSchema,
    received: z.iso.datetime(),
    envelope: EnvelopeSchema,
    statements: z.array(KeyStatementSchema).max(STATEMENTS_CARRIED_MAX).exactOptional(),
});
export const InboxAnswerSchema = z.object({ items: z.array(DeliverySchema).max(INBOX_PAGE_MAX), cursor: Cursor.exactOptional() });

// GET guide/search?author=&type=&lang=&q=&cursor=&limit= : which registries hold what was asked, as the registries' own
// signed catalog pages, best coverage first. A reader checks each against its registry's key set.
export const GuideSearchQuerySchema = z
    .object({
        author: AuthorIdSchema.optional(),
        type: z.string().regex(TYPE_NAME).optional(),
        lang: z.string().min(2).max(35).optional(),
        q: z.string().min(1).max(256).optional(),
        cursor: Cursor.optional(),
        limit: limit(GUIDE_PAGE_MAX),
    })
    .refine(({ author, type, q }) => author !== undefined || type !== undefined || q !== undefined, { message: "a guide search names an author, a type or words" });
export const GuideSearchAnswerSchema = z.object({ pages: z.array(SignedCatalogPageSchema).max(GUIDE_PAGE_MAX), cursor: Cursor.exactOptional() });

// POST guide/announce : "my catalog is at this address". The guide fetches and verifies it itself, so the announcement
// carries no trust, only the work the guide asks for over `announceSubject({ holder, url })`.
export const AnnounceBodySchema = z.object({ url: HttpsBase, pow: PowSchema });
export const AnnounceAnswerSchema = z.object({ ok: z.literal(true) });
