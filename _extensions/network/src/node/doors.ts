import type { PublicRouteHandler, PublicRouteVerification } from "@intentic/extension-api";
import {
    type Bundle,
    type Checkpoint,
    ConsistencyQuerySchema,
    consistencyProof,
    CountsQuerySchema,
    DOORS,
    type EdgeRel,
    ENTRIES_PAGE_MAX,
    EntriesQuerySchema,
    formatRef,
    InclusionQuerySchema,
    inclusionProof,
    INDEX_PAGE_MAX,
    NotifySchema,
    parseRef,
    RecordQuerySchema,
    RefsQuerySchema,
    SearchQuerySchema,
    type ServedEntry,
    toBase64,
} from "@intentic/network-protocol";
import type { z } from "zod";
import { afterOf, bundlerFor, pageOf } from "./bundles.js";
import type { IntakeOutcome } from "./intake.js";
import type { NodeStore } from "./node-store.js";

/* THE NODE'S PUBLIC DOORS, every door of the protocol's `DOORS` under `v2/` (`contributes.publicRoutes`, served at
   /door/intentic.network/v2/<door> to anyone, behind the sandbox's own per-minute window): the log's checkpoint, its
   entries, inclusion and consistency proofs, the stream of new checkpoints, one record with its proof, the notify door,
   and the index over what references this node's records (refs, counts, search). Every query is read with the
   protocol's own schema and every answer is in its shape; nothing here writes but notify, which verifies before it
   stores anything (intake.ts). */

const V2 = `v2`;

export interface DoorDeps {
    readonly store: NodeStore;
    readonly ownAddresses: () => Promise<readonly string[]>;
    readonly stream: () => Response;
    readonly notify: (notify: z.infer<typeof NotifySchema>, verified: PublicRouteVerification) => Promise<IntakeOutcome | { readonly ok: false; readonly status: number; readonly error: string }>;
}

const CORS = { "access-control-allow-origin": `*` };
// A checkpoint changes with every append, so it is never kept; a page of entries can change once (an erasure); a proof
// for a given size never does.
// Everything a door answers, in the protocol's shapes (node-wire.ts).
type DoorAnswer =
    | Checkpoint
    | Bundle
    | { readonly entries: readonly ServedEntry[] }
    | { readonly proof: readonly string[] }
    | { readonly items: readonly Bundle[]; readonly cursor?: string }
    | { readonly target: string; readonly counts: Partial<Record<EdgeRel, number>> }
    | { readonly accepted: true; readonly stored: boolean }
    | { readonly error: string };
const json = (body: DoorAnswer, status = 200, maxAge = 0): Response =>
    Response.json(body, { status, headers: { ...CORS, "cache-control": status === 200 && maxAge > 0 ? `public, max-age=${maxAge}` : `no-store` } });
const problem = (status: number, error: string): Response => json({ error }, status);

// A query read with its schema; a parameter sent empty is one left out.
const queryOf = <T>(request: Request, schema: z.ZodType<T>): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly response: Response } => {
    const params = Object.fromEntries([...new URL(request.url).searchParams].filter(([, value]) => value !== ``));
    const parsed = schema.safeParse(params);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, response: problem(400, parsed.error.issues[0]?.message ?? `not a query this door reads`) };
};

// The one spelling an index keys a target by (refs.ts formatRef), or the text as given when it is no reference.
const targetKey = (target: string): string => {
    const ref = parseRef(target);
    return ref === undefined ? target : formatRef(ref);
};

type Door = (request: Request, verified: PublicRouteVerification) => Promise<Response> | Response;

const logDoors = (deps: DoorDeps) =>
    ({
    [`GET ${DOORS.checkpoint}`]: () => {
        const checkpoint = deps.store.checkpoint();
        return checkpoint === undefined ? problem(404, `this log has no entries yet`) : json(checkpoint);
    },
    [`GET ${DOORS.entries}`]: (request) => {
        const query = queryOf(request, EntriesQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const size = deps.store.size();
        if (query.value.start >= size) {
            return problem(404, `this log holds ${size} entries`);
        }
        return json({ entries: deps.store.served(query.value.start, Math.min(query.value.end, size, query.value.start + ENTRIES_PAGE_MAX)) }, 200, 30);
    },
    [`GET ${DOORS.inclusion}`]: (request) => {
        const query = queryOf(request, InclusionQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const { index, size } = query.value;
        if (index >= size || size > deps.store.size()) {
            return problem(400, `ask for index < size <= the log's ${deps.store.size()}`);
        }
        return json({ proof: inclusionProof(index, deps.store.leaves(size)).map((hash) => toBase64(hash)) }, 200, 3600);
    },
    [`GET ${DOORS.consistency}`]: (request) => {
        const query = queryOf(request, ConsistencyQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const { from, to } = query.value;
        if (from > to || to > deps.store.size()) {
            return problem(400, `ask for from <= to <= the log's ${deps.store.size()}`);
        }
        return json({ proof: consistencyProof(from, deps.store.leaves(to)).map((hash) => toBase64(hash)) }, 200, 3600);
    },
    [`GET ${DOORS.stream}`]: () => deps.stream(),
    [`GET ${DOORS.record}`]: async (request) => {
        const query = queryOf(request, RecordQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const own = await deps.ownAddresses();
        const current = deps.store.current(query.value.key);
        const bundle = current === undefined ? undefined : bundlerFor(deps.store, own)(own[0] ?? ``, current.seq);
        return bundle === undefined ? problem(404, `no record is at ${query.value.key}`) : json(bundle);
    },
    [`POST ${DOORS.notify}`]: async (request, verified) => {
        // allow(silent-catch): a body that is not JSON is no notify, which the schema refuses
        const notify = NotifySchema.safeParse(await request.json().catch(() => undefined));
        if (!notify.success) {
            return problem(400, `a notify is { from, seq, leaf }: ${notify.error.issues[0]?.message ?? `malformed`}`);
        }
        const outcome = await deps.notify(notify.data, verified);
        return outcome.ok ? json({ accepted: true, stored: outcome.stored }, 202) : problem(outcome.status, outcome.error);
    },
    }) satisfies Record<string, Door>;

const indexDoors = (deps: DoorDeps) =>
    ({
    [`GET ${DOORS.refs}`]: async (request) => {
        const query = queryOf(request, RefsQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const { target, rel, cursor, limit } = query.value;
        const rows = deps.store.refs(targetKey(target), rel, afterOf(cursor), Math.min(limit, INDEX_PAGE_MAX) + 1);
        return json(pageOf(rows, limit, bundlerFor(deps.store, await deps.ownAddresses())));
    },
    [`GET ${DOORS.counts}`]: (request) => {
        const query = queryOf(request, CountsQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const target = targetKey(query.value.target);
        return json({ target, counts: deps.store.counts(target) });
    },
    [`GET ${DOORS.search}`]: async (request) => {
        const query = queryOf(request, SearchQuerySchema);
        if (!query.ok) {
            return query.response;
        }
        const { q, type, lang, cursor, limit } = query.value;
        const rows = deps.store.search(q, { type, lang }, afterOf(cursor), Math.min(limit, INDEX_PAGE_MAX) + 1);
        return json(pageOf(rows, limit, bundlerFor(deps.store, await deps.ownAddresses())));
    },
    }) satisfies Record<string, Door>;

export const nodeDoorOf = (deps: DoorDeps): PublicRouteHandler => {
    const doors = new Map(Object.entries({ ...logDoors(deps), ...indexDoors(deps) }));
    return async (request, verified) => {
        const path = new URL(request.url).pathname.replace(/^\/+/u, ``);
        if (!path.startsWith(`${V2}/`)) {
            return undefined;
        }
        const door = doors.get(`${request.method} ${path.slice(V2.length + 1)}`);
        return door === undefined ? undefined : door(request, verified);
    };
};
