import { Hono } from "hono";
import type { Logger } from "pino";
import type { Auth } from "../auth.js";
import type { Config } from "../config.js";
import { adminUpstreamRoutes } from "./admin-upstream.routes.js";
import type { PrismaClient } from "@intentic/prisma";

// The lane's whole security story: off unless both halves are configured, gated on this deployment's own allowlist,
// reads only, and nothing of the upstream's session ever reaching the browser that asked.

const ADMIN = `radarsu@gmail.com`;
const COOKIE = `better-auth.session_token=tok.sig`;

const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as Logger;

const configWith = (overrides: Record<string, unknown>): Config =>
    ({
        // `any`: how an admin proves their address is requireAdmin's suite's; here the allowlist is what is under test.
        admin: { emails: ADMIN, mutations: false, signIn: `any`, upstreamUrl: `https://api.intentic.dev`, upstreamCookie: COOKIE, ...overrides },
    }) as unknown as Config;

// Better Auth's one call buildOrpcContext makes, answered with whoever the case is signed in as.
const authAs = (email: string | null): Auth =>
    ({
        api: {
            getSession: async () => ({
                response: email === null ? null : { user: { id: `u1`, email, name: `x`, image: null, emailVerified: true } },
                headers: new Headers(),
            }),
        },
    }) as unknown as Auth;

interface Call {
    readonly url: string;
    readonly headers: Record<string, string>;
}

const serve = (options: {
    as?: string | null;
    config?: Record<string, unknown>;
    upstream?: (call: Call) => Response | Promise<Response>;
    calls?: Call[];
}) => {
    const app = new Hono<{ Variables: { logger: Logger } }>();
    app.use(`*`, async (c, next) => {
        c.set(`logger`, logger);
        await next();
    });
    app.route(
        `/upstream`,
        adminUpstreamRoutes({
            config: configWith(options.config ?? {}),
            prisma: {} as unknown as PrismaClient,
            auth: authAs(options.as === undefined ? ADMIN : options.as),
            fetchUpstream: (async (url: string, init?: RequestInit) => {
                const call = { url: String(url), headers: (init?.headers ?? {}) as Record<string, string> };
                options.calls?.push(call);
                return options.upstream === undefined
                    ? new Response(`{"ok":true}`, { headers: { "content-type": `application/json` } })
                    : options.upstream(call);
            }) as unknown as typeof fetch,
        }),
    );
    return app;
};

const read = (options: Parameters<typeof serve>[0], path = `/admin/overview`, init?: RequestInit) => serve(options).request(`https://localhost:6480/upstream${path}`, init);

describe(`the admin upstream read lane`, () => {
    it.each<[string, Parameters<typeof serve>[0], string, RequestInit | undefined, number]>([
        [`with no upstream configured`, { config: { upstreamUrl: `` } }, `/admin/overview`, undefined, 404],
        // A configured URL with no cookie must not be tried anonymously: that reads a refusal, not the figures.
        [`with no cookie to replay`, { config: { upstreamCookie: `` } }, `/admin/overview`, undefined, 404],
        [`to a caller with no session`, { as: null }, `/admin/overview`, undefined, 401],
        [`to an account this deployment's allowlist does not name`, { as: `visitor@example.com` }, `/admin/overview`, undefined, 403],
        [`to a write`, {}, `/admin/user/delete`, { method: `POST`, body: `{}` }, 405],
        [`to a read outside /me and /admin`, {}, `/sandbox/list`, undefined, 404],
    ])(`refuses %s without reaching the upstream`, async (_what, options, path, init, status) => {
        const calls: Call[] = [];
        expect((await read({ ...options, calls }, path, init)).status).toBe(status);
        expect(calls).toEqual([]);
    });

    it(`forwards a read with the stored cookie and nothing of the caller's, and hands back the answer without its cookies`, async () => {
        const calls: Call[] = [];
        const upstream = () =>
            new Response(`{"message":"not on ADMIN_EMAILS"}`, { status: 403, headers: { "content-type": `application/json`, "set-cookie": `better-auth.session_token=upstream` } });
        const response = await read({ calls, upstream }, `/admin/users?limit=2&query=radar`, {
            headers: { cookie: `better-auth.session_token=the-callers-own`, authorization: `Bearer nope` },
        });
        expect(calls).toEqual([{ url: `https://api.intentic.dev/rpc/admin/users?limit=2&query=radar`, headers: { accept: `application/json`, cookie: COOKIE } }]);
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ message: `not on ADMIN_EMAILS` });
        expect(response.headers.getSetCookie()).toEqual([]);
    });

    it.each<[string, () => Response]>([
        [
            `does not answer`,
            () => {
                throw new Error(`ECONNREFUSED`);
            },
        ],
        [`fails while its body is being read`, () => new Response(new ReadableStream({ start: (controller) => controller.error(new Error(`connection reset`)) }))],
    ])(`answers 502 when the upstream %s`, async (_what, upstream) => {
        expect((await read({ upstream })).status).toBe(502);
    });

    it(`preserves a bodyless upstream answer`, async () => {
        const response = await read({ upstream: () => new Response(null, { status: 304 }) });
        expect([response.status, response.body]).toEqual([304, null]);
    });
});
