import type { PublicRouteHandler } from "@intentic/extension-api";
import {
    CatalogQuerySchema,
    CountsQuerySchema,
    DeliverBodySchema,
    DOORS,
    type Envelope,
    EnvelopesByIdQuerySchema,
    EnvelopesQuerySchema,
    formatReference,
    HeadsQuerySchema,
    INDEX_PAGE_MAX,
    KEYS_PAGE_MAX,
    KeysQuerySchema,
    LabelsQuerySchema,
    parseReference,
    RecordQuerySchema,
    RefsQuerySchema,
    SearchQuerySchema,
    StreamQuerySchema,
} from "@intentic/network-protocol";
import { z } from "zod";
import type { Catalog } from "./catalog.js";
import type { DeliverBody, DeliverOutcome } from "./deliver.js";
import type { After, IndexRow, NodeStore } from "./node-store.js";
import type { RoleDoors } from "./roles/roles.js";
import type { DoorAnswer } from "./roles/shelter.js";

/* THE NODE'S PUBLIC DOORS, every read door of the protocol's `DOORS` and `deliver`, under `v4/`
   (`contributes.publicRoutes`, served at /door/intentic.network/v4/<door> to anyone, behind the sandbox's own window):
   key sets a page at a time, envelopes by count range and by id (each whole, or its husk where this node dropped its
   content), heads, the live stream, the latest version at a record key, the index over what references a target
   (refs, counts, search), the signed catalog and the labels it publishes about what the owner refused. They
   answer over every author this node holds, its own and those it followed or was delivered, so it is a holder like any
   other. Every query is read with the protocol's own schema and every answer is in its shape. The roles add `push` and
   `inbox` (a shelter's, roles/shelter.ts) and `guide/search` and `guide/announce` (a guide's, roles/guide.ts), each
   refusing with 404 while its role is off. What writes verifies before it keeps anything. `blob` is not served yet. */

const V4 = `v4`;
const CORS = { "access-control-allow-origin": `*` };

export interface DoorDeps {
    readonly store: NodeStore;
    readonly catalog: Catalog;
    readonly stream: (authors: ReadonlySet<string> | undefined) => Response;
    readonly deliver: (body: DeliverBody) => Promise<DeliverOutcome>;
    // The roles' doors; left out, those doors answer that this node plays no such role.
    readonly roles?: RoleDoors | undefined;
}

type Json = z.core.util.JSONType;
const asJson = <T>(value: T): Json => z.json().parse(JSON.parse(JSON.stringify(value)));
const json = (body: Json, status = 200, maxAge = 0, headers: Readonly<Record<string, string>> = {}): Response =>
    Response.json(body, { status, headers: { ...CORS, ...headers, "cache-control": status === 200 && maxAge > 0 ? `public, max-age=${maxAge}` : `no-store` } });
const problem = (status: number, error: string, extra: Readonly<Record<string, string>> = {}): Response => json({ error }, status, 0, extra);

// A query read with its schema; a parameter sent empty is one left out.
const queryOf = <T>(request: Request, schema: z.ZodType<T>): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly response: Response } => {
    const params = Object.fromEntries([...new URL(request.url).searchParams].filter(([, value]) => value !== ``));
    const parsed = schema.safeParse(params);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, response: problem(400, parsed.error.issues[0]?.message ?? `not a query this door reads`) };
};

// The one spelling an index keys a target by (refs.ts formatReference), or the text as given when it is no reference.
const targetKey = (target: string): string => {
    const ref = parseReference(target);
    return ref === undefined ? target : formatReference(ref);
};

// A page cursor: the last row's time and id.
const AfterSchema = z.object({ at: z.string().min(1).max(64), id: z.coerce.number().int().min(0) });
const afterOf = (cursor: string | undefined): After | undefined => {
    const split = cursor?.lastIndexOf(`_`) ?? -1;
    return cursor === undefined || split < 0 ? undefined : AfterSchema.safeParse({ at: cursor.slice(0, split), id: cursor.slice(split + 1) }).data;
};
// A page of index rows as the envelopes they name, with the cursor after the last when more were found.
const pageOf = (store: NodeStore, rows: readonly IndexRow[], limit: number): Json => {
    const shown = rows.slice(0, limit);
    const items = shown.flatMap((row): Envelope[] => {
        const envelope = store.held(row.envelope)?.envelope;
        return envelope === undefined ? [] : [envelope];
    });
    const last = shown.at(-1);
    return asJson(rows.length > limit && last !== undefined ? { items, cursor: `${last.at}_${last.id}` } : { items });
};

type Door = (request: Request) => Promise<Response> | Response;

const answered = (answer: DoorAnswer): Response => json(answer.body, answer.status, 0, answer.headers);
// A JSON body for a role's door; a body that is not JSON is handed on as null, which the door's schema refuses.
const bodyOf = async (request: Request): Promise<Json> =>
    // allow(silent-catch): a body that is not JSON is no push, pull or announcement, which the door's schema refuses
    z.json().catch(null).parse(await request.json().catch(() => null));

const roleDoors = (roles: RoleDoors | undefined) =>
    ({
    [`POST ${DOORS.push}`]: async (request) => (roles === undefined ? problem(404, `this node is not a shelter`) : answered(await roles.push(await bodyOf(request)))),
    [`POST ${DOORS.inbox}`]: async (request) => (roles === undefined ? problem(404, `this node is not a shelter`) : answered(await roles.inbox(await bodyOf(request)))),
    [`GET ${DOORS.guideSearch}`]: async (request) => (roles === undefined ? problem(404, `this node is not a guide`) : answered(await roles.guideSearch(request))),
    [`POST ${DOORS.announce}`]: async (request) => (roles === undefined ? problem(404, `this node is not a guide`) : answered(await roles.announce(await bodyOf(request)))),
    }) satisfies Record<string, Door>;

const holderDoors = (deps: DoorDeps) =>
    ({
    [`GET ${DOORS.keys}`]: (request) => {
        const query = queryOf(request, KeysQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const { author, cursor } = query.value;
        const statements = deps.store.statements(author);
        const from = cursor === undefined ? 0 : Number.parseInt(cursor, 10);
        if (statements.length === 0) {
            return problem(404, `this node holds no key set of ${author}`);
        }
        if (!Number.isSafeInteger(from) || from < 0 || from >= statements.length) {
            return problem(400, `no such page of ${author}'s key set`);
        }
        const to = from + KEYS_PAGE_MAX;
        const page = { author, statements: statements.slice(from, to) };
        return json(asJson(to < statements.length ? { ...page, cursor: String(to) } : page), 200, 30);
    },
    [`GET ${DOORS.envelopes}`]: (request) => {
        const query = queryOf(request, EnvelopesQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const { author, key, lane, from, to } = query.value;
        return json(asJson({ envelopes: deps.store.served(author, key, lane, from, to) }), 200, 30);
    },
    [`GET ${DOORS.envelopesById}`]: (request) => {
        const query = queryOf(request, EnvelopesByIdQuerySchema);
        return query.ok ? json(asJson({ envelopes: deps.store.byIds(query.value.ids) }), 200, 30) : query.response;
    },
    [`GET ${DOORS.heads}`]: (request) => {
        const query = queryOf(request, HeadsQuerySchema);
        return query.ok ? json(asJson({ heads: query.value.authors.map((author) => deps.store.heads(author)) })) : query.response;
    },
    [`GET ${DOORS.stream}`]: (request) => {
        const query = queryOf(request, StreamQuerySchema);
        return query.ok ? deps.stream(query.value.authors === undefined ? undefined : new Set(query.value.authors)) : query.response;
    },
    [`GET ${DOORS.record}`]: (request) => {
        const query = queryOf(request, RecordQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const envelope = deps.store.current(query.value.author, query.value.key)?.envelope;
        return envelope === undefined ? problem(404, `no record is at ${query.value.key}`) : json(asJson({ envelope }));
    },
    [`GET ${DOORS.blob}`]: () => problem(404, `this node keeps no blobs yet`),
    [`GET ${DOORS.catalog}`]: async (request) => {
        const query = queryOf(request, CatalogQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const page = await deps.catalog.page(query.value.cursor, query.value.author).catch((error: Error) => error);
        if (page instanceof Error) {
            return problem(503, `this node cannot sign its catalog now: ${page.message}`);
        }
        return page === undefined ? problem(404, `no such catalog page`) : json(asJson({ page }), 200, 60);
    },
    [`GET ${DOORS.labels}`]: async (request) => {
        const query = queryOf(request, LabelsQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const labels = (await deps.roles?.labels(query.value.subject).catch((error: Error) => error)) ?? [];
        return labels instanceof Error ? problem(503, `this node cannot sign its labels now: ${labels.message}`) : json(asJson({ labels }), 200, 300);
    },
    [`POST ${DOORS.deliver}`]: async (request) => {
        // allow(silent-catch): a body that is not JSON is no delivery, which the schema refuses
        const body = DeliverBodySchema.safeParse(await request.json().catch(() => undefined));
        if (!body.success) {
            return problem(400, `a delivery is { to, envelope, statements?, pow }: ${body.error.issues[0]?.message ?? `malformed`}`);
        }
        const outcome = await deps.deliver(body.data);
        if (outcome.ok) {
            return json({ id: outcome.id });
        }
        const refusal = asJson(outcome.pow === undefined ? { error: outcome.error } : { error: outcome.error, pow: outcome.pow });
        return json(refusal, outcome.status, 0, outcome.retryAfterS === undefined ? {} : { "retry-after": String(outcome.retryAfterS) });
    },
    }) satisfies Record<string, Door>;

const indexDoors = (deps: DoorDeps) =>
    ({
    [`GET ${DOORS.refs}`]: (request) => {
        const query = queryOf(request, RefsQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const { target, rel, cursor, limit } = query.value;
        const capped = Math.min(limit, INDEX_PAGE_MAX);
        return json(pageOf(deps.store, deps.store.refs(targetKey(target), rel, afterOf(cursor), capped + 1), capped));
    },
    [`GET ${DOORS.counts}`]: (request) => {
        const query = queryOf(request, CountsQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const target = targetKey(query.value.target);
        return json(asJson({ target, counts: deps.store.counts(target) }));
    },
    [`GET ${DOORS.search}`]: (request) => {
        const query = queryOf(request, SearchQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const { q, type, lang, author, cursor, limit } = query.value;
        const capped = Math.min(limit, INDEX_PAGE_MAX);
        return json(pageOf(deps.store, deps.store.search(q, { type, lang, author }, afterOf(cursor), capped + 1), capped));
    },
    }) satisfies Record<string, Door>;

export const nodeDoorOf = (deps: DoorDeps): PublicRouteHandler => {
    const doors = new Map(Object.entries({ ...holderDoors(deps), ...indexDoors(deps), ...roleDoors(deps.roles) }));
    return async (request) => {
        const path = new URL(request.url).pathname.replace(/^\/+/u, ``);
        if (!path.startsWith(`${V4}/`)) {
            return undefined;
        }
        const door = doors.get(`${request.method} ${path.slice(V4.length + 1)}`);
        return door === undefined ? undefined : door(request);
    };
};
