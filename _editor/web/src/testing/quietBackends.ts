import { ACCOUNT_HEADER, apiContract, type SandboxSummary, type User } from "@intentic/api-contract";
import { isContractProcedure } from "@orpc/contract";
import { ROUTE_ADDRESSES, SANDBOX_ROUTE_NAMES, sandboxContract, sandboxRouteFor } from "@intentic/sandbox-contract";
import type { SystemEvent } from "@intentic/sandbox-contract/events/system-events";
import { RAW_JSON_ROUTES } from "@intentic/sandbox-contract/protocol/raw/raw-json-routes";
import { DaemonHealthSchema } from "@intentic/sandbox-contract/schemas/system";
import { FRAME } from "@intentic/sandbox-contract/protocol/stream-of";
import { RUNTIME_DOMAIN_BINDINGS } from "@intentic/sandbox-contract/state/runtime-state";
import { sandboxIdOfToken } from "@intentic/sandbox-run/slug";
import { z } from "zod";
import { sampleAnswer, type Wire } from "./schemaSample";

// A platform and one sandbox daemon that are up and have nothing to say, behind `fetch`: every contract route answers its
// emptiest valid answer (schemaSample.ts) unless a suite scripts it, `/events` opens with the current daemon's hello and
// then beats every two seconds as the daemon does, and every request is recorded by the route it named. Any other
// origin is unreachable. For the suites that watch what an editor left alone does (App.idle.integration.test.ts).

export interface Heard {
    // `<backend> <route>`: `platform sandbox.list`, `daemon system.events`, `daemon GET /system/sync/changes`, `auth get-session`,
    // or `other GET <url>` for an origin neither backend is.
    readonly route: string;
    // The (fake) clock when it was asked.
    readonly at: number;
}

/** A scripted answer for one route, by its `Heard` name: a JSON body, or a whole response. */
export type Answer = (request: Request, url: URL) => Wire | Response | Promise<Wire | Response>;

export interface QuietBackendsOptions {
    readonly platformOrigin: string;
    readonly daemonOrigin: string;
    readonly user: User;
    readonly sandbox: SandboxSummary;
    // Over the sampled answer, and over the defaults below.
    readonly answers?: Readonly<Record<string, Answer>>;
}

// The daemon's /events heartbeat while nothing moves (system.routes.ts systemEvents): inside the editor's 10 s watchdog.
const DAEMON_HEARTBEAT_MS = 2_000;

export const json = (body: Wire, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": `application/json` } });

const answered = async (script: Answer, request: Request, url: URL): Promise<Response> => {
    const body = await script(request, url);
    return body instanceof Response ? body : json(body);
};

// A schema a contract declares, as zod: every answer schema is one; anything else (oRPC's bare stream validator, which
// streamOf wraps) is not sampled.
const asZod = <S>(schema: S): z.ZodType | undefined => (schema instanceof z.ZodType ? schema : undefined);

// A streamed procedure's frame schema (protocol/stream-of.ts), riding its output validator under FRAME.
const frameOf = (output: object | undefined): z.ZodType | undefined =>
    output === undefined ? undefined : asZod(Object.getOwnPropertyDescriptor(output, FRAME)?.value);

// One contract procedure as its router lists it: `<group>.<name>`, its route, and the schema it answers in, or, for a
// streamed one, the schema of each frame.
interface Listed {
    readonly name: string;
    readonly method: string;
    readonly path: string;
    readonly output: z.ZodType | undefined;
    readonly frame: z.ZodType | undefined;
}

// Both contracts are two levels, groups of procedures, each carrying its route and schemas at `~orpc`.
const listed = (contract: typeof apiContract | typeof sandboxContract): readonly Listed[] =>
    Object.entries(contract).flatMap(([group, procedures]) =>
        Object.entries(procedures).flatMap(([name, procedure]) => {
            if (!isContractProcedure(procedure)) {
                return [];
            }
            const { route, outputSchema } = procedure[`~orpc`];
            return [{ name: `${group}.${name}`, method: route.method ?? `POST`, path: route.path ?? ``, output: asZod(outputSchema), frame: frameOf(outputSchema) }];
        }),
    );

// Every platform procedure by `<METHOD> /rpc<path>` (none of its paths has a parameter), with the schema it answers in.
const PLATFORM_ROUTES = new Map(listed(apiContract).map((procedure) => [`${procedure.method} /rpc${procedure.path}`, procedure]));

// What a route answers in: whole, or a frame at a time.
type Answered = Pick<Listed, "output" | "frame">;
const NOTHING: Answered = { output: undefined, frame: undefined };

// Every daemon route by name, with what it answers in: a procedure's (`git.log`), or a raw JSON route's
// (`GET /system/sync/changes`), which declares it as `output` (raw-json-routes.ts).
const DAEMON_ANSWERS = new Map<string, Answered>([
    ...listed(sandboxContract).map((procedure) => [procedure.name, procedure] as const),
    ...Object.entries(RAW_JSON_ROUTES).map(([name, route]) => [name, { output: asZod(route.output), frame: undefined }] as const),
]);

// The hello the current daemon opens /events with (system.routes.ts helloFrame), less the prints: every route, every
// pushed runtime domain, booted; a checkout's build, which no version floor holds against.
const helloFrame = (): SystemEvent => ({
    kind: `hello`,
    workspaceId: `idle-workspace`,
    routes: [...SANDBOX_ROUTE_NAMES],
    rawRoutes: [...ROUTE_ADDRESSES],
    build: `0.0.0:1`,
    boot: { ready: true, startedAt: 0, steps: [] },
    recordsSwitches: true,
    pushes: RUNTIME_DOMAIN_BINDINGS.map((binding) => binding.domain),
});

/** One open /events stream, which a suite can push a frame into. */
export interface EventStream {
    readonly emit: (frame: SystemEvent) => void;
    readonly closed: () => boolean;
}

// oRPC's event-iterator wire format, one value per `message`.
const sseMessage = (frame: Wire | SystemEvent): string => `event: message\ndata: ${JSON.stringify(frame)}\n\n`;

// A streamed answer held open until the asker lets go: `first` sent at once, then whatever `opened` is handed to emit,
// with `stopped` told when it ends.
const heldStream = <F extends Wire | SystemEvent>(request: Request, first: readonly F[], opened: (emit: (frame: F) => void, closed: () => boolean) => () => void): Response => {
    const encoder = new TextEncoder();
    let closed = false;
    let stopped: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
            const emit = (frame: F): void => {
                if (!closed) {
                    controller.enqueue(encoder.encode(sseMessage(frame)));
                }
            };
            for (const frame of first) {
                emit(frame);
            }
            stopped = opened(emit, () => closed);
            request.signal.addEventListener(
                `abort`,
                () => {
                    if (!closed) {
                        closed = true;
                        stopped();
                        controller.close();
                    }
                },
                { once: true },
            );
        },
        cancel: () => {
            closed = true;
            stopped();
        },
    });
    return new Response(body, { status: 200, headers: { "content-type": `text/event-stream` } });
};

// The /events answer: the hello, the empty roster and presence, then a heartbeat every DAEMON_HEARTBEAT_MS until the
// asker lets go. The beat's timer is this file's, never the editor's.
const eventStream = (request: Request, opened: (stream: EventStream) => void): Response =>
    heldStream<SystemEvent>(request, [helloFrame(), { kind: `agents`, agents: [], rev: 0 }, { kind: `presence`, users: [] }], (emit, closed) => {
        // allow(primitive-tiers): the stand-in daemon's own heartbeat, which beats whether or not a window is seen, as the daemon's does; no editor wait
        const beat = setInterval(() => emit({ kind: `heartbeat`, rev: 0 }), DAEMON_HEARTBEAT_MS);
        opened({ emit, closed });
        return () => clearInterval(beat);
    });

export interface QuietBackends {
    readonly fetch: typeof fetch;
    readonly heard: readonly Heard[];
    // Routes whose sampled answer its own schema refused, for a suite to script.
    readonly unparsed: ReadonlySet<string>;
    readonly streams: readonly EventStream[];
}

const MONTH_MS = 30 * 86_400_000;

// What the backends answer where a suite scripts nothing and a sample would not do: a platform session and a daemon
// session that outlive the run, the one sandbox listed, and a /health naming it by the id its connect token derives,
// as a daemon names itself (which the editor checks a candidate address by).
const defaults = ({ user, sandbox }: QuietBackendsOptions): ReadonlyMap<string, Answer> => {
    const session = { id: `idle-session`, userId: user.id, expiresAt: new Date(Date.now() + MONTH_MS).toISOString() };
    // SAFETY: DaemonHealthSchema is an object schema, and the sampler answers an object schema with an object.
    const health = sampleAnswer(DaemonHealthSchema).value as { readonly [key: string]: Wire };
    return new Map<string, Answer>([
        [`auth get-session`, () => ({ session, user })],
        [`auth multi-session/list-device-sessions`, () => [{ session: { ...session, token: `idle-session-token` }, user }]],
        [`platform sandbox.list`, () => ({ sandboxes: [sandbox] })],
        [`daemon system.session`, () => ({ token: `idle-daemon-session`, expiresAt: Date.now() + MONTH_MS, email: user.email })],
        [
            `daemon GET /health`,
            async () => ({
                ...health,
                ok: true,
                sandboxId: (await sandboxIdOfToken(sandbox.token ?? ``)) ?? sandbox.id,
                boot: { ready: true, startedAt: 0, steps: [] },
            }),
        ],
    ]);
};

export const quietBackends = (options: QuietBackendsOptions): QuietBackends => {
    const heard: Heard[] = [];
    const unparsed = new Set<string>();
    const streams: EventStream[] = [];
    const scripted = new Map([...defaults(options), ...Object.entries(options.answers ?? {})]);

    const sampled = (route: string, schema: z.ZodType): Wire => {
        const { value, parses } = sampleAnswer(schema);
        if (!parses) {
            unparsed.add(route);
        }
        return value;
    };

    // A scripted answer; else a streamed route held open after one sampled frame, as a watch sends what is there first;
    // else the sampled answer.
    const answer = (route: string, request: Request, url: URL, { output, frame }: Answered): Response | Promise<Response> => {
        const script = scripted.get(route);
        if (script !== undefined) {
            return answered(script, request, url);
        }
        if (frame !== undefined) {
            return heldStream(request, [sampled(route, frame)], () => () => undefined);
        }
        return json(output === undefined ? {} : sampled(route, output));
    };

    const platform = async (request: Request, url: URL): Promise<Response> => {
        if (url.pathname.startsWith(`/api/auth/`)) {
            const route = `auth ${url.pathname.slice(`/api/auth/`.length)}`;
            heard.push({ route, at: Date.now() });
            // Anything Better Auth asks that is not scripted must not 404, or it reads as signed out.
            const script = scripted.get(route);
            return script === undefined ? json({ ok: true }) : answered(script, request, url);
        }
        const found = PLATFORM_ROUTES.get(`${request.method} ${url.pathname}`);
        const route = `platform ${found?.name ?? `${request.method} ${url.pathname}`}`;
        heard.push({ route, at: Date.now() });
        if (found === undefined && !scripted.has(route)) {
            return json({ message: `no platform route ${request.method} ${url.pathname}` }, 404);
        }
        const response = await answer(route, request, url, found ?? NOTHING);
        // Whose answer it is, as the platform says on every /rpc answer to a session (client/sandbox/useSandbox.ts reads it).
        response.headers.set(ACCOUNT_HEADER, options.user.id);
        return response;
    };

    const daemon = (request: Request, url: URL): Response | Promise<Response> => {
        const name = sandboxRouteFor(request.method, url.pathname)?.name;
        const route = `daemon ${name ?? `${request.method} ${url.pathname}`}`;
        heard.push({ route, at: Date.now() });
        if (route === `daemon system.events`) {
            return eventStream(request, (stream) => streams.push(stream));
        }
        const answers = (name === undefined ? undefined : DAEMON_ANSWERS.get(name)) ?? NOTHING;
        if (answers.output === undefined && answers.frame === undefined && !scripted.has(route)) {
            return json({ error: `no answer here for ${request.method} ${url.pathname}` }, 404);
        }
        return answer(route, request, url, answers);
    };

    const fetchStub = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        if (url.origin === options.platformOrigin) {
            return platform(request, url);
        }
        if (url.origin === options.daemonOrigin) {
            return daemon(request, url);
        }
        heard.push({ route: `other ${request.method} ${url.origin}${url.pathname}`, at: Date.now() });
        throw new TypeError(`Failed to fetch: nothing answers at ${url.origin}`);
    };

    // SAFETY: the stub answers every call `fetch` can be given; `preconnect` is the one member it lacks, which nothing here calls.
    return { fetch: fetchStub as typeof fetch, heard, unparsed, streams };
};
