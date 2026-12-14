import { join, normalize, sep } from "node:path";
import {
    ShareEmailCodeBodySchema,
    ShareEmailVerifyBodySchema,
    ShareGoogleBodySchema,
    ShareReportBodySchema,
    ShareUnlockBodySchema,
    SHARE_VIEWER_PATHS,
} from "@intentic/api-contract/ingress";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod";
import { clientIp } from "../client-ip.js";
import type { ShareDeps } from "./share-context.js";
import { bearerOf } from "./share-pass.js";
import { serveBlob } from "./share-blob.js";
import { blobGate, googleSignIn, mailCode, report, unlock, verifyCode, type ViewerOutcome, type ViewerRefusal, type ViewerRequest, viewerStatus } from "./share-viewer.js";

/* THE SHARE ORIGIN (SHARE_ORIGIN, a host of its own): the viewer's page for a link, its built assets, the frame content
 * is drawn in, and the viewer's API. Nothing else answers on it: no cookie is ever set, no `/rpc`, no sign-in, no editor
 * route, and none of these answers on the api's own host (app.ts routes by Host). Every answer but the frame carries
 * the page's CSP; the frame carries its own, which lets a shared page run as it was written, inside a frame only this
 * origin may embed. */

type ShareHostEnv = { Variables: Record<string, never> };

export const SHARE_PAGE_CSP =
    // 'wasm-unsafe-eval' lets pdf.js compile its JPEG 2000 and JBIG2 decoders; it allows WebAssembly, never a string as code.
    `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://accounts.google.com/gsi/client; ` +
    `style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style; img-src 'self' blob: data:; media-src 'self' blob:; ` +
    `connect-src 'self' https://accounts.google.com/gsi/; frame-src 'self' https://accounts.google.com/gsi/; worker-src 'self' blob:; ` +
    `object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
export const SHARE_FRAME_CSP = `default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'`;

const FRAME_PATH = `/frame.html`;
const ASSETS = `/assets/`;
const IMMUTABLE = `public, max-age=31536000, immutable`;
// A file the build names by its content (`index-C_drkijS.js`) never changes; anything else in assets/ (scheme.js, which
// public/ copies as it is) is asked again each time, so a new release reaches a browser that already has it.
const HASHED = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/u;
const assetCache = (path: string): string => (HASHED.test(path) ? IMMUTABLE : `no-cache`);
// The viewer's JSON bodies: a Google credential (8 KiB) is the largest.
const API_BODY_LIMIT = 32 * 1024;
const PAGE_ID = /^[A-Za-z0-9_-]{16,64}$/u;

const hono = (path: string): string => path.replace(/\{(\w+)\}/gu, `:$1`);

const withHeaders = (response: Response, headers: Record<string, string>): void => {
    for (const [name, value] of Object.entries(headers)) {
        response.headers.set(name, value);
    }
};

// One of the viewer's own files, or 503 while the platform holds no build of it.
const viewerFile = async (deps: ShareDeps, relative: string, cache: string): Promise<Response> => {
    const dist = deps.viewerDist();
    if (dist === undefined) {
        return new Response(`the viewer is not built on this platform`, { status: 503, headers: { "content-type": `text/plain; charset=utf-8`, "cache-control": `no-store` } });
    }
    const file = Bun.file(join(dist, relative));
    if (!(await file.exists())) {
        return new Response(`not found`, { status: 404, headers: { "content-type": `text/plain; charset=utf-8` } });
    }
    return new Response(file, { headers: { "content-type": file.type, "cache-control": cache } });
};

// A built asset's path inside `assets/`, or undefined for anything that would step outside it.
const assetPath = (path: string): string | undefined => {
    let relative: string;
    try {
        relative = decodeURIComponent(path.slice(ASSETS.length));
    } catch {
        // allow(silent-catch): a path that does not decode names no asset.
        return undefined;
    }
    const clean = normalize(join(`assets`, relative));
    return relative === `` || relative.includes(`\0`) || !clean.startsWith(`assets${sep}`) ? undefined : clean;
};

const requestOf = (deps: ShareDeps, c: Context): ViewerRequest => ({
    ip: clientIp(c.req.raw.headers, deps.config),
    userAgent: c.req.header(`user-agent`),
});

const refusal = (c: Context, refused: ViewerRefusal): Response => {
    c.header(`cache-control`, `no-store`);
    if (refused.body.retryAfter !== undefined) {
        c.header(`retry-after`, String(refused.body.retryAfter));
    }
    return c.json(refused.body, refused.status);
};

const answer = <T>(c: Context, outcome: ViewerOutcome<T>, ok: (value: T) => object): Response => {
    if (!(`ok` in outcome)) {
        return refusal(c, outcome);
    }
    c.header(`cache-control`, `no-store`);
    return c.json(ok(outcome.ok), 200);
};
const asIs = <T extends object>(value: T): T => value;

// A JSON body as `schema` reads it, or undefined.
const bodyOf = async <S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S> | undefined> => {
    // allow(silent-catch): a body that is not JSON is a bad request, answered by the caller.
    const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
    return parsed.success ? parsed.data : undefined;
};

const BAD_REQUEST = { status: 400, body: { error: `bad-request` } } as const;

// The viewer's API: what a share needs, its gates, its blobs, a report.
const viewerApi = (app: Hono<ShareHostEnv>, deps: ShareDeps): void => {
    app.use(`/v1/*`, bodyLimit({ maxSize: API_BODY_LIMIT, onError: (c) => c.json({ error: `bad-request` }, 413) }));
    app.get(hono(SHARE_VIEWER_PATHS.status), async (c) => c.json(await viewerStatus(deps, c.req.param(`id`) ?? ``), 200, { "cache-control": `no-store` }));
    app.post(hono(SHARE_VIEWER_PATHS.unlock), async (c) => {
        const body = await bodyOf(c, ShareUnlockBodySchema);
        return answer(c, body === undefined ? BAD_REQUEST : await unlock(deps, c.req.param(`id`) ?? ``, body.check, requestOf(deps, c)), asIs);
    });
    app.post(hono(SHARE_VIEWER_PATHS.emailCode), async (c) => {
        const body = await bodyOf(c, ShareEmailCodeBodySchema);
        return answer(c, body === undefined ? BAD_REQUEST : await mailCode(deps, c.req.param(`id`) ?? ``, body.email), () => ({ ok: true }));
    });
    app.post(hono(SHARE_VIEWER_PATHS.emailVerify), async (c) => {
        const body = await bodyOf(c, ShareEmailVerifyBodySchema);
        return answer(c, body === undefined ? BAD_REQUEST : await verifyCode(deps, c.req.param(`id`) ?? ``, body.email, body.code, requestOf(deps, c)), asIs);
    });
    app.post(hono(SHARE_VIEWER_PATHS.google), async (c) => {
        const body = await bodyOf(c, ShareGoogleBodySchema);
        return answer(c, body === undefined ? BAD_REQUEST : await googleSignIn(deps, c.req.param(`id`) ?? ``, body.credential, requestOf(deps, c)), asIs);
    });
    app.post(hono(SHARE_VIEWER_PATHS.report), async (c) => {
        const body = await bodyOf(c, ShareReportBodySchema);
        return answer(c, body === undefined ? BAD_REQUEST : await report(deps, c.req.param(`id`) ?? ``, body, requestOf(deps, c)), () => ({ ok: true }));
    });
    app.get(hono(SHARE_VIEWER_PATHS.blob), async (c) => {
        const gate = await blobGate(deps, c.req.param(`id`) ?? ``, bearerOf(c.req.header(`authorization`)));
        if (!(`ok` in gate)) {
            return refusal(c, gate);
        }
        const served = await serveBlob(deps, gate.ok, c.req.param(`blobId`) ?? ``, { range: c.req.header(`range`), ...requestOf(deps, c) });
        return `ok` in served ? served.ok : refusal(c, served);
    });
};

export const shareHostApp = (deps: ShareDeps): Hono<ShareHostEnv> => {
    const app = new Hono<ShareHostEnv>();

    // Every answer: never indexed, never a referrer; the page's CSP on all but the frame, which has its own.
    app.use(`*`, async (c, next) => {
        await next();
        const frame = c.req.path === FRAME_PATH;
        withHeaders(c.res, {
            "content-security-policy": frame ? SHARE_FRAME_CSP : SHARE_PAGE_CSP,
            "referrer-policy": `no-referrer`,
            "x-robots-tag": `noindex`,
        });
        if (!frame) {
            c.res.headers.set(`x-content-type-options`, `nosniff`);
        }
    });

    app.get(hono(SHARE_VIEWER_PATHS.page), async (c) =>
        PAGE_ID.test(c.req.param(`id`) ?? ``) ? viewerFile(deps, `index.html`, `no-store`) : c.text(`not found`, 404),
    );
    app.get(FRAME_PATH, () => viewerFile(deps, `frame.html`, `no-store`));
    app.get(`${ASSETS}*`, async (c) => {
        const path = assetPath(c.req.path);
        return path === undefined ? c.text(`not found`, 404) : viewerFile(deps, path, assetCache(path));
    });
    viewerApi(app, deps);
    app.notFound((c) => (c.req.path.startsWith(`/v1/`) ? c.json({ error: `not-found` }, 404) : c.text(`not found`, 404)));
    return app;
};
