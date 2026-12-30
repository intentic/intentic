import { readFile, realpath, stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { insideRel } from "@intentic/base/contained";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { Context } from "hono";

// GET /editor and /editor/* (contract raw-routes.ts): the editor's own copy, baked into the image
// (_tools/scripts/image/prepare-image-trees.sh, from the desktop app's `build:copy`) and served on this sandbox's own
// address, so a person whose platform is down can still open it: app.intentic.dev and its API answering 530 must not
// leave every sandbox unreachable from a browser (2026-12-18). The page talks to this daemon on its own origin and holds
// nothing until a session is handed to it (`ic sandbox open`, or the carry-over link on the app's outage screen).
//
// Every request is answered from the copy's folder alone:
// 1. The resolved realpath must stay inside the folder; a hidden segment (`.`, `..`, `.git`) is refused before that.
// 2. No listing: a path that names no file answers the page itself, which routes it, unless it names a file by its
//    extension (a script, a style): a stale asset answering as HTML would only break later and less clearly.
// 3. `nosniff`, no framing, no referrer. Hashed assets are immutable; the page is revalidated on every load.
// A folder that is absent or unset (an image built before the copy, a local daemon) answers 404 everywhere.

export const EDITOR_COPY_PATH = "/editor/";
const ENTRY = "copy.html";
const ASSETS = "assets/";

// What a built editor holds, by extension; anything else is bytes a browser is told not to guess at.
const TYPES: Readonly<Record<string, string>> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".wasm": "application/wasm",
};
const typeOf = (rel: string): string => TYPES[extname(rel).toLowerCase()] ?? "application/octet-stream";

const IMMUTABLE = "public, max-age=31536000, immutable";
const REVALIDATE = "no-cache";

// One file of the copy, ready to answer with.
interface CopyFile {
    readonly absPath: string;
    readonly rel: string;
    readonly size: number;
    readonly mtimeMs: number;
}

// The copy-relative path a request names, percent-decoded; undefined for bad encoding, a NUL, or any hidden segment,
// which covers `..` as well.
const relOf = (pathname: string): string | undefined => {
    const rest = pathname.startsWith(EDITOR_COPY_PATH) ? pathname.slice(EDITOR_COPY_PATH.length) : "";
    let decoded: string;
    try {
        decoded = decodeURIComponent(rest);
    } catch {
        // a path that does not decode names no file of the copy
        return undefined;
    }
    const segments = decoded.split("/").filter((segment) => segment !== "");
    return decoded.includes("\0") || segments.some((segment) => segment.startsWith(".")) ? undefined : segments.join("/");
};

// The file `rel` names under the copy's real root, links followed; undefined unless it is a file inside it.
const fileUnder = async (realRoot: string, rel: string): Promise<CopyFile | undefined> => {
    const real = await realpath(resolve(realRoot, rel)).catch(undefinedIfMissing);
    const realRel = real === undefined ? undefined : insideRel(realRoot, real);
    if (real === undefined || realRel === undefined || realRel === "") {
        return undefined;
    }
    const stats = await stat(real).catch(undefinedIfMissing);
    return stats?.isFile() === true ? { absPath: real, rel: realRel, size: stats.size, mtimeMs: stats.mtimeMs } : undefined;
};

// What one request under /editor/ answers with; undefined is a 404.
export const resolveCopyFile = async (dir: string, pathname: string): Promise<CopyFile | undefined> => {
    const rel = relOf(pathname);
    const realRoot = rel === undefined || dir === "" ? undefined : await realpath(dir).catch(undefinedIfMissing);
    if (rel === undefined || realRoot === undefined) {
        return undefined;
    }
    if (rel !== "") {
        const file = await fileUnder(realRoot, rel);
        const extension = extname(rel).toLowerCase();
        if (file !== undefined || (extension !== "" && extension !== ".html")) {
            return file;
        }
    }
    return fileUnder(realRoot, ENTRY);
};

// Whether this image carries a copy to fall back to: its page is there.
export const editorCopyReady = async (dir: string): Promise<boolean> => {
    const realRoot = dir === "" ? undefined : await realpath(dir).catch(undefinedIfMissing);
    return realRoot !== undefined && (await fileUnder(realRoot, ENTRY)) !== undefined;
};

const etagOf = (file: CopyFile): string => `W/"${file.size}-${Math.floor(file.mtimeMs)}"`;

export const serveEditorCopy = async (dir: string, c: Context): Promise<Response> => {
    const file = await resolveCopyFile(dir, c.req.path);
    if (file === undefined) {
        return c.json({ error: "not_found" }, 404);
    }
    const etag = etagOf(file);
    const headers = {
        "Content-Type": typeOf(file.rel),
        "Cache-Control": file.rel.startsWith(ASSETS) ? IMMUTABLE : REVALIDATE,
        ETag: etag,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "frame-ancestors 'none'",
    };
    if (c.req.header("if-none-match") === etag) {
        return c.body(null, 304, headers);
    }
    return c.body(await readFile(file.absPath), 200, headers);
};

// GET /editor answers from /editor/, so the page's relative addresses resolve under it.
export const toEditorCopy = (c: Context): Response => c.redirect(EDITOR_COPY_PATH, 302);
