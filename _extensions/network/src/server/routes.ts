import type { ExtensionCaller } from "@intentic/extension-api";
import { AddSourceSchema, CuratePressSchema, type DiscoverHitView, type FeedPage, FeedQuerySchema, type Item, PublishRequestSchema, RefreshSchema, SheltersRequestSchema, type Snapshot, SourceToggleSchema } from "../wire.js";
import type { Filed } from "../node/publishing.js";
import { doorUrlOf } from "../node/roles/role-settings.js";
import type { NetworkService } from "./service.js";

/* THE VIEW'S DOORS, under /x/<id>: the snapshot, the feed's pages and one item whole are reads anyone who reaches the view
   may make, and the snapshot reads the sources already due by the owner's own interval (service.readDue); a feed page
   reads only what is stored. Adding, removing or switching a source, reading now, checking a signature again and starting
   the curator change what the sandbox fetches and spends, so they are held to a maintainer or the owner (or nobody signed
   in, on a sandbox that runs without sign-in). */

type Answer = Snapshot | FeedPage | Item | { readonly error: string } | { readonly conversationId: string } | { readonly approval: string } | { readonly hits: readonly DiscoverHitView[] };
const json = (body: Answer, status = 200): Response => Response.json(body, { status });

const mayWrite = (caller: ExtensionCaller | undefined): boolean =>
    caller !== undefined && (caller.kind === `local` || (caller.kind === `person` && (caller.tier === `maintainer` || caller.tier === `owner`)));

const FORBIDDEN = `changing what this sandbox reads from the network is for a maintainer of this sandbox`;

type Body = Record<string, string | number | boolean | null>;
const bodyOf = async (request: Request): Promise<Body> => {
    try {
        return await request.json();
    } catch {
        // a body that is not JSON is an empty request, which each schema refuses
        return {};
    }
};

interface Press {
    readonly request: Request;
    readonly id: string | undefined;
    readonly caller: ExtensionCaller | undefined;
}

// Each press a maintainer may make, by its path: `<head>` or `<head>/<id>/<verb>`, POST unless named.
type Handler = (press: Press) => Promise<Response>;
const pressesOf = (service: NetworkService) =>
    ({
    "POST refresh": async ({ request }) => {
        const input = RefreshSchema.safeParse(await bodyOf(request));
        if (!input.success) {
            return json({ error: `a refresh names at most one source` }, 400);
        }
        await service.refresh(input.data.source, request.signal);
        return json(await service.snapshot(true));
    },
    "POST sources": async ({ request }) => {
        const input = AddSourceSchema.safeParse(await bodyOf(request));
        if (!input.success) {
            return json({ error: input.error.issues[0]?.message ?? `not a source` }, 400);
        }
        await service.addSource(input.data);
        return json(await service.snapshot(true));
    },
    "POST sources/enable": async ({ request, id }) => {
        const input = SourceToggleSchema.safeParse(await bodyOf(request));
        if (!input.success || id === undefined) {
            return json({ error: `say { enabled: true | false }` }, 400);
        }
        service.enableSource(id, input.data.enabled);
        return json(await service.snapshot(true));
    },
    "DELETE sources/": async ({ id }) => {
        if (id !== undefined) {
            service.removeSource(id);
        }
        return json(await service.snapshot(true));
    },
    "POST starter": async () => {
        service.addStarter();
        service.readDue();
        return json(await service.snapshot(true));
    },
    "POST curate": async ({ request, caller }) => {
        const press = CuratePressSchema.safeParse(await bodyOf(request));
        if (!press.success) {
            return json({ error: press.error.issues[0]?.message ?? `not a model to run on` }, 400);
        }
        return json({ conversationId: await service.curateNow(caller, press.data) });
    },
        // Checks the item's signature again (server/verify/) and answers the envelope as stored after.
        "POST items/verify": async ({ request, id }) => {
            const item = id === undefined ? undefined : await service.verifyItem(id, request.signal);
            return item === undefined ? json({ error: `no item with that id` }, 404) : json(item);
        },
        // Files the draft of an intentic-network/4 envelope in the approvals queue and answers its id: the person approves it there.
        "POST publish": async ({ request }) => {
            const input = PublishRequestSchema.safeParse(await bodyOf(request));
            if (!input.success) {
                return json({ error: input.error.issues[0]?.message ?? `not a publication` }, 400);
            }
            return filedAnswer(await service.draftPublish(input.data));
        },
        // Files the withdrawal of one of this author's records, named by the envelope that holds it now, for a yes.
        "POST retract/": async ({ id }) =>
            id !== undefined && /^[0-9a-f]{64}$/u.test(id) ? filedAnswer(await service.draftRetract(id)) : json({ error: `name a record by its envelope's id` }, 400),
        // Files this author's `Person/self` naming the shelters given (first preferred), for a yes.
        "POST shelters": async ({ request }) => {
            const input = SheltersRequestSchema.safeParse(await bodyOf(request));
            const urls = input.success ? input.data.shelters.map(doorUrlOf) : [];
            if (!input.success || urls.some((url) => url === undefined)) {
                return json({ error: input.error?.issues[0]?.message ?? `name each shelter by its host or the https address of its doors` }, 400);
            }
            return filedAnswer(await service.setShelters(urls.flatMap((url) => url ?? [])));
        },
        // Runs the roles' work now and answers the snapshot after.
        "POST roles": async ({ request }) => {
            await service.syncRoles(request.signal);
            return json(await service.snapshot(true));
        },
        "POST peers/release": async ({ id }) => {
            if (id !== undefined) {
                service.releasePeer(id);
            }
            return json(await service.snapshot(true));
        },
        "POST withdraw/": async ({ id }) => {
            const seq = Number(id);
            return Number.isSafeInteger(seq) && seq >= 0 ? json({ approval: (await service.draftWithdraw(seq)).id }) : json({ error: `name an entry by its number` }, 400);
        },
    }) satisfies Record<string, Handler>;

// What filing a v2 entry came to, as the view hears it: the approval to look for, or why nothing was filed.
const filedAnswer = (filed: Filed): Response => {
    if (filed.kind === `filed`) {
        return json({ approval: filed.id });
    }
    return filed.kind === `written` ? json({ approval: `` }) : json({ error: filed.reason }, 409);
};

// The press's key: its method, its first segment, and its verb when an id sits between (`sources/<id>/enable`).
const keyOf = (method: string, segments: readonly string[]): string => {
    const [head = ``, , verb] = segments;
    if (segments.length === 1) {
        return `${method} ${head}`;
    }
    return segments.length === 2 ? `${method} ${head}/` : `${method} ${head}/${verb ?? ``}`;
};

// A feed page (`GET /feed?order=&scope=&q=&cursor=&limit=`), read from what is stored.
const feedPage = (service: NetworkService, request: Request): Response => {
    // A parameter sent empty (`cursor=`) is one left out.
    const query = FeedQuerySchema.safeParse(Object.fromEntries([...new URL(request.url).searchParams].filter(([, value]) => value !== ``)));
    if (!query.success) {
        return json({ error: query.error.issues[0]?.message ?? `not a feed query` }, 400);
    }
    try {
        return json(service.feedPage(query.data));
    } catch (error) {
        return json({ error: error instanceof Error ? error.message : `not a feed query` }, 400);
    }
};

// The reads anyone who reaches the view may make, by path; undefined for any other. Only the snapshot starts a read of the
// sources already due.
const readOf = async (service: NetworkService, request: Request, segments: readonly string[], canWrite: boolean): Promise<Response | undefined> => {
    const [head, id] = segments;
    if (segments.length === 2 && head === `items`) {
        // One envelope with its original.
        const item = service.item(id ?? ``);
        return item === undefined ? json({ error: `no item with that id` }, 404) : json(item);
    }
    if (segments.length !== 1) {
        return undefined;
    }
    if (head === `snapshot`) {
        service.readDue();
        return json(await service.snapshot(canWrite));
    }
    if (head === `feed`) {
        return feedPage(service, request);
    }
    if (head === `discover`) {
        const params = new URL(request.url).searchParams;
        return json({ hits: await service.discover({ type: params.get(`type`) ?? undefined, keyword: params.get(`keyword`) ?? undefined }, request.signal) });
    }
    return undefined;
};

export const routesOf = (service: NetworkService, callerOf: (request: Request) => ExtensionCaller | undefined) => {
    const presses = new Map<string, Handler>(Object.entries(pressesOf(service)));
    return async (request: Request): Promise<Response | undefined> => {
        let segments: string[];
        try {
            segments = new URL(request.url).pathname
                .split(`/`)
                .slice(1)
                .map((segment) => decodeURIComponent(segment));
        } catch {
            // a path that is not valid percent-encoding names nothing; the caller hears 400
            return json({ error: `the address is not valid percent-encoding` }, 400);
        }
        const caller = callerOf(request);
        const read = request.method === `GET` ? await readOf(service, request, segments, mayWrite(caller)) : undefined;
        if (read !== undefined) {
            return read;
        }
        const press = presses.get(keyOf(request.method, segments));
        if (press === undefined || segments.length > 3) {
            return undefined;
        }
        if (!mayWrite(caller)) {
            return json({ error: FORBIDDEN }, 403);
        }
        try {
            return await press({ request, id: segments[1], caller });
        } catch (error) {
            return json({ error: error instanceof Error ? error.message : `that did not work` }, 500);
        }
    };
};
