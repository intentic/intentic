import { join, normalize, sep } from "node:path";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import {
    ShareEmailCodeBodySchema,
    ShareEmailVerifyBodySchema,
    ShareGoogleBodySchema,
    type SharePass,
    type ShareReportBody,
    ShareReportBodySchema,
    ShareUnlockBodySchema,
    SHARE_VIEWER_PATHS,
    type ShareViewerError,
    type ShareViewerStatus,
} from "../ingress/share-schemas.js";

/* THE SHARE ORIGIN, a host of its own wherever a share is kept (the platform's SHARE_ORIGIN, or the address a sandbox
 * serves its own from): the viewer's page for a link, its built assets, the frame content is drawn in, and the viewer's
 * API. Nothing else answers on it: no cookie is ever set, no `/rpc`, no sign-in, no editor route. Every answer but the
 * frame carries the page's CSP; the frame carries its own, which lets a shared page run as it was written, inside a frame
 * only this origin may embed. Every refusal is a code the page words (ShareViewerErrorSchema). */

export interface ViewerRefusal {
    readonly status: ContentfulStatusCode;
    readonly body: ShareViewerError;
}

export type ViewerOutcome<T> = { readonly ok: T } | ViewerRefusal;

export const refuse = (status: ContentfulStatusCode, error: ShareViewerError["error"], retryAfter?: number): ViewerRefusal => ({
    status,
    body: retryAfter === undefined ? { error } : { error, retryAfter },
});

// What a request brings besides its body.
export interface ViewerRequest {
    readonly ip: string | undefined;
    readonly userAgent: string | undefined;
}

export interface BlobRequest extends ViewerRequest {
    readonly range: string | undefined;
    readonly pass: string | undefined;
}

export interface ShareKeeper {
    // Where the viewer's build is, or undefined while there is none; and one file of it.
    readonly viewerDist: () => string | undefined;
    readonly viewerFile: (path: string) => Promise<{ readonly body: BodyInit; readonly type: string } | undefined>;
    readonly ipOf: (headers: Headers) => string | undefined;
    readonly status: (id: string) => Promise<ShareViewerStatus>;
    readonly unlock: (id: string, check: string, request: ViewerRequest) => Promise<ViewerOutcome<SharePass>>;
    readonly blob: (id: string, blobId: string, request: BlobRequest) => Promise<ViewerOutcome<Response>>;
    // A sign-in as an invited address, and a report to somebody: only where the keeper can mail and has people to read it.
    readonly people?: {
        readonly mailCode: (id: string, email: string) => Promise<ViewerOutcome<true>>;
        readonly verifyCode: (id: string, email: string, code: string, request: ViewerRequest) => Promise<ViewerOutcome<SharePass>>;
        readonly googleSignIn: (id: string, credential: string, request: ViewerRequest) => Promise<ViewerOutcome<SharePass>>;
        readonly report: (id: string, body: ShareReportBody, request: ViewerRequest) => Promise<ViewerOutcome<true>>;
    };
}

export const SHARE_PAGE_CSP =
    // 'wasm-unsafe-eval' lets pdf.js compile its JPEG 2000 and JBIG2 decoders; it allows WebAssembly, never a string as code.
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://accounts.google.com/gsi/client; " +
    "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style; img-src 'self' blob: data:; media-src 'self' blob:; " +
    "connect-src 'self' https://accounts.google.com/gsi/; frame-src 'self' https://accounts.google.com/gsi/; worker-src 'self' blob:; " +
    "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export const SHARE_FRAME_CSP = "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'";

const FRAME_PATH = "/frame.html";
const ASSETS = "/assets/";
const IMMUTABLE = "public, max-age=31536000, immutable";
// A file the build names by its content (`index-C_drkijS.js`) never changes; anything else in assets/ (scheme.js, which
// public/ copies as it is) is asked again each time, so a new release reaches a browser that already has it.
const HASHED = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/u;
const assetCache = (path: string): string => (HASHED.test(path) ? IMMUTABLE : "no-cache");
// The viewer's JSON bodies: a Google credential (8 KiB) is the largest.
const API_BODY_LIMIT = 32 * 1024;
export const SHARE_PAGE_ID = /^[A-Za-z0-9_-]{16,64}$/u;

const hono = (path: string): string => path.replace(/\{(\w+)\}/gu, ":$1");

const withHeaders = (response: Response, headers: Record<string, string>): void => {
    for (const [name, value] of Object.entries(headers)) {
        response.headers.set(name, value);
    }
};

const PLAIN = { "content-type": "text/plain; charset=utf-8" };

// One of the viewer's own files, or 503 while its keeper holds no build of it.
const viewerFile = async (keeper: ShareKeeper, relative: string, cache: string): Promise<Response> => {
    const dist = keeper.viewerDist();
    if (dist === undefined) {
        return new Response("the viewer is not built here", { status: 503, headers: { ...PLAIN, "cache-control": "no-store" } });
    }
    const file = await keeper.viewerFile(join(dist, relative));
    return file === undefined
        ? new Response("not found", { status: 404, headers: PLAIN })
        : new Response(file.body, { headers: { "content-type": file.type, "cache-control": cache } });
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
    const clean = normalize(join("assets", relative));
    return relative === "" || relative.includes("\0") || !clean.startsWith(`assets${sep}`) ? undefined : clean;
};

// The pass an `authorization: Bearer <pass>` header carries.
const bearerOf = (header: string | undefined): string | undefined => /^Bearer\s+(\S+)$/iu.exec(header?.trim() ?? "")?.[1];

const refusal = (c: Context, refused: ViewerRefusal): Response => {
    c.header("cache-control", "no-store");
    if (refused.body.retryAfter !== undefined) {
        c.header("retry-after", String(refused.body.retryAfter));
    }
    return c.json(refused.body, refused.status);
};

const BAD_REQUEST = refuse(400, "bad-request");

// A route taking a JSON body: read by its schema and answered with what `act` makes of it, a body it does not read refused.
// `done` stands for what an act that hands nothing back says.
const done = { ok: true } as const;
const acting =
    <S extends z.ZodType>(keeper: ShareKeeper, schema: S, act: (id: string, body: z.output<S>, request: ViewerRequest) => Promise<ViewerOutcome<object | true>> | undefined) =>
    async (c: Context): Promise<Response> => {
        // allow(silent-catch): a body that is not JSON is a bad request, answered below.
        const body = schema.safeParse(await c.req.json().catch(() => undefined));
        const outcome = (body.success ? await act(c.req.param("id") ?? "", body.data, requestOf(keeper, c)) : undefined) ?? BAD_REQUEST;
        if (!("ok" in outcome)) {
            return refusal(c, outcome);
        }
        c.header("cache-control", "no-store");
        return c.json(outcome.ok === true ? done : outcome.ok, 200);
    };

const requestOf = (keeper: ShareKeeper, c: Context): ViewerRequest => ({ ip: keeper.ipOf(c.req.raw.headers), userAgent: c.req.header("user-agent") });

// The viewer's API: what a share needs, its gates, its blobs, a report.
const viewerApi = (app: Hono, keeper: ShareKeeper): void => {
    const { people } = keeper;
    app.use("/v1/*", bodyLimit({ maxSize: API_BODY_LIMIT, onError: (c) => c.json({ error: "bad-request" }, 413) }));
    app.get(hono(SHARE_VIEWER_PATHS.status), async (c) => c.json(await keeper.status(c.req.param("id") ?? ""), 200, { "cache-control": "no-store" }));
    app.post(hono(SHARE_VIEWER_PATHS.unlock), acting(keeper, ShareUnlockBodySchema, (id, body, request) => keeper.unlock(id, body.check, request)));
    app.post(hono(SHARE_VIEWER_PATHS.emailCode), acting(keeper, ShareEmailCodeBodySchema, (id, body) => people?.mailCode(id, body.email)));
    app.post(hono(SHARE_VIEWER_PATHS.emailVerify), acting(keeper, ShareEmailVerifyBodySchema, (id, body, request) => people?.verifyCode(id, body.email, body.code, request)));
    app.post(hono(SHARE_VIEWER_PATHS.google), acting(keeper, ShareGoogleBodySchema, (id, body, request) => people?.googleSignIn(id, body.credential, request)));
    app.post(hono(SHARE_VIEWER_PATHS.report), acting(keeper, ShareReportBodySchema, (id, body, request) => people?.report(id, body, request)));
    app.get(hono(SHARE_VIEWER_PATHS.blob), async (c) => {
        const request = { ...requestOf(keeper, c), range: c.req.header("range"), pass: bearerOf(c.req.header("authorization")) };
        const served = await keeper.blob(c.req.param("id") ?? "", c.req.param("blobId") ?? "", request);
        return "ok" in served ? served.ok : refusal(c, served);
    });
};

export const shareHostApp = (keeper: ShareKeeper): Hono => {
    const app = new Hono();

    // Every answer: never indexed, never a referrer; the page's CSP on all but the frame, which has its own.
    app.use("*", async (c, next) => {
        await next();
        const frame = c.req.path === FRAME_PATH;
        withHeaders(c.res, {
            "content-security-policy": frame ? SHARE_FRAME_CSP : SHARE_PAGE_CSP,
            "referrer-policy": "no-referrer",
            "x-robots-tag": "noindex",
        });
        if (!frame) {
            c.res.headers.set("x-content-type-options", "nosniff");
        }
    });

    app.get(hono(SHARE_VIEWER_PATHS.page), async (c) =>
        SHARE_PAGE_ID.test(c.req.param("id") ?? "") ? viewerFile(keeper, "index.html", "no-store") : c.text("not found", 404),
    );
    app.get(FRAME_PATH, () => viewerFile(keeper, "frame.html", "no-store"));
    app.get(`${ASSETS}*`, async (c) => {
        const path = assetPath(c.req.path);
        return path === undefined ? c.text("not found", 404) : viewerFile(keeper, path, assetCache(path));
    });
    viewerApi(app, keeper);
    app.notFound((c) => (c.req.path.startsWith("/v1/") ? c.json({ error: "not-found" }, 404) : c.text("not found", 404)));
    return app;
};

/* A BLOB'S CIPHERTEXT, as a viewer reads it: whole, or the one range a chunk sits in (ishareChunkSpan), always
 * `application/octet-stream`. A link can become gated, held or removed without changing its blob URLs, so nothing of it
 * is kept by a browser: every read checks access at its keeper. */

interface ByteRange {
    readonly start: number;
    // One past the last byte.
    readonly end: number;
}

// What a Range header asks of a blob of `size` bytes: the whole (undefined, also for a header this does not read, as
// RFC 9110 lets a server do), one range, or one that lies outside it.
const rangeOf = (header: string | undefined, size: number): ByteRange | "unsatisfiable" | undefined => {
    const match = /^bytes=(\d*)-(\d*)$/u.exec(header?.trim() ?? "");
    if (match === null || (match[1] === "" && match[2] === "")) {
        return undefined;
    }
    const [, first = "", last = ""] = match;
    if (first === "") {
        const suffix = Number(last);
        return suffix === 0 || size === 0 ? "unsatisfiable" : { start: Math.max(0, size - suffix), end: size };
    }
    const start = Number(first);
    if (start >= size || (last !== "" && Number(last) < start)) {
        return "unsatisfiable";
    }
    return { start, end: last === "" ? size : Math.min(Number(last) + 1, size) };
};

const BLOB_CACHE = { "cache-control": "private, no-store" };

// The answer to a read of a blob of `size` bytes, its bytes read by `read`; undefined when they are not there.
export const blobAnswer = async (size: number, header: string | undefined, read: (range?: ByteRange) => Promise<BodyInit | undefined>): Promise<Response | undefined> => {
    const range = rangeOf(header, size);
    if (range === "unsatisfiable") {
        return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}`, ...BLOB_CACHE } });
    }
    const body = await read(range);
    if (body === undefined) {
        return undefined;
    }
    const headers = new Headers({ "content-type": "application/octet-stream", "accept-ranges": "bytes", ...BLOB_CACHE });
    const { start, end } = range ?? { start: 0, end: size };
    headers.set("content-length", String(end - start));
    if (range !== undefined) {
        headers.set("content-range", `bytes ${start}-${end - 1}/${size}`);
    }
    return new Response(body, { status: range === undefined ? 200 : 206, headers });
};
