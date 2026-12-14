import type { Env, Hono } from "hono";
import type { ShareDeps } from "./share-context.js";
import { shareHostApp } from "./share-host.js";
import { shareHostOf } from "./share-rules.js";
import { shareSandboxRoutes } from "./share-sandbox.routes.js";

/* SHARED LINKS ON THE API'S APP (docs/architecture/platform.md "Shared links"), mounted ahead of its own middleware:
 * - the share origin is another site this process serves: a request for its host is the share app's alone (share-host.ts),
 *   before CORS, cookies, the body limit or any route of the api's, and none of its routes answers on another host;
 * - the sandbox's routes (/sandbox/shares, PLATFORM_INGRESS) take no cookie and no CORS, and count a blob's bytes as they
 *   stream to the store rather than under the api's 1 MiB limit, which would hold a chunked body whole.
 * Both are apps of their own, handed the request whole, never `app.route`d in: their paths would join the api's router,
 * and `/sandbox/shares/list` beside `/sandbox/shares/:id/commit` there turns Hono's SmartRouter from its RegExpRouter to
 * its TrieRouter, under which app.ts's `/api/auth/**` matches nothing (every sign-in 404s; app.test.ts holds it). */
export const mountShares = <E extends Env>(app: Hono<E>, deps: ShareDeps): void => {
    const shareHost = shareHostOf(deps.config);
    if (shareHost !== undefined) {
        const shareApp = shareHostApp(deps);
        app.use(`*`, async (c, next) => (new URL(c.req.url).host.toLowerCase() === shareHost ? shareApp.fetch(c.req.raw) : next()));
    }
    const sandboxApp = shareSandboxRoutes(deps);
    app.all(`/sandbox/shares`, (c) => sandboxApp.fetch(c.req.raw));
    app.all(`/sandbox/shares/*`, (c) => sandboxApp.fetch(c.req.raw));
};
