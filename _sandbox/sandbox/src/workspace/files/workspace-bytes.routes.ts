import { ORPCError } from "@orpc/server";
import type { Context } from "hono";
import type { Services } from "../../composition.js";
import { type AppEnv, actorOfRequest } from "../../app-env.js";
import { extractTarToWorkspace, PathEscapeError } from "./archive/workspace-archive.js";
import { computeUploadSkip, type UploadManifestEntry } from "./workspace-diff.js";
import { sha256Text } from "./workspace-files.js";
import { contentTypeForPath, openWorkspaceFileRange, parseByteRange } from "./workspace-files-download.js";
import { resolveWorkspacePath } from "./workspace-files-paths.js";
import { planEntries, planOfBinding } from "./download/workspace-download.js";
import { type ZipEntry, zipChunks, zipLength } from "./download/workspace-zip.js";
import { Readable } from "node:stream";
import { webStream } from "@intentic/base/web-stream";
import { MAX_UPLOAD_BYTES, UploadTooLargeError } from "./workspace-files-upload.js";
import { isRendition, isVideo, thumbnailable, videoToolsPresent, workspaceThumbnail } from "./workspace-thumbnail.js";
import { insideArchive, scopedTarget, workspaceWriteRootFor } from "../layout/workspace-scope.js";
import { fenceOpens, refuseFenced } from "../layout/workspace-fence.js";
import type { Fence } from "@intentic/sandbox-contract/policy/fence-paths";
import { provenanceOf, refuseUnlessListed } from "../../auth/fleet-scope.js";
import { callerEditFence, callerFence } from "../../auth/caller-fence.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { decodedBody } from "../../http/request-body.js";
import { createPreviewRoute, heldTag } from "./workspace-preview.js";
import { mediaSourceFor } from "./media/workspace-playable.js";

// Byte routes that stay off oRPC because their bodies are streamed: raw file read, ranged media read, and file/diff/tar
// uploads. Registered before the oRPC catch-all, like /health.

type WorkspaceBytesRoutesDeps = Pick<
    Services,
    "workspaceScope" | "files" | "auth" | "mediaTickets" | "workspace" | "history" | "agents"
>;

// What each refusal the scope and fence checks throw answers here; every other ORPCError is a path that is not there.
const REFUSED = new Map<string, 400 | 403 | 412>([
    ["BAD_REQUEST", 400],
    ["FORBIDDEN", 403],
    ["PRECONDITION_FAILED", 412],
]);
const scopeOf = (c: Context<AppEnv>) => ({ agent: c.req.query("agent"), branch: c.req.query("branch"), repo: c.req.query("repo") });
const refusal = (error: unknown): { error: string; status: 400 | 403 | 404 | 412 } => {
    if (!(error instanceof ORPCError)) {
        throw error;
    }
    return { error: error.message, status: REFUSED.get(error.code) ?? 404 };
};

type FileTarget = { target: string } | { error: string; status: 400 | 403 | 404 | 412 };

// Where a path is on disk in the copy its scope names, whoever asks. The scope rides the query string here (`agent`, or
// `branch` with `repo`), read as the typed routes read their input. An ORPCError is translated into this route's status
// shape; anything else propagates.
const placedFileTarget = async (services: Pick<Services, "workspaceScope">, path: string, c: Context<AppEnv>, fence?: Fence): Promise<FileTarget> => {
    try {
        return { target: (await scopedTarget(services.workspaceScope, scopeOf(c), path, fence)).target };
    } catch (error) {
        return refusal(error);
    }
};

// The same, for the caller behind the request: the two questions the oRPC reads ask first — whose copy, and whether this
// caller may look there — since these routes carry the bytes and would otherwise be the way around the fence the typed
// routes apply.
export const scopedFileTarget = async (services: Pick<Services, "workspaceScope" | "agents">, path: string, c: Context<AppEnv>): Promise<FileTarget> => {
    const { agent } = scopeOf(c);
    const caller = actorOfRequest(c).reach;
    const fence = callerFence(caller);
    try {
        const entry = agent === undefined ? undefined : services.agents.entry(agent);
        if (entry !== undefined) {
            refuseUnlessListed(caller, provenanceOf(entry));
        }
        refuseFenced(fence, path);
    } catch (error) {
        return refusal(error);
    }
    return await placedFileTarget(services, path, c, fence);
};

// Where an upload is written, or why it can't be: the sandbox's own state is never writable through the generic
// upload, an archive is browsable rather than writable, and nobody writes outside their own folders. Each is asked of
// the path as spelled and as it lands on disk, since a symlinked folder would otherwise carry the write out of /work,
// into .intentic/, or out of the caller's fence.
// The attachment exemption `fenceOpens` carries is what keeps a fenced member able to put a file in front of the
// agent they are allowed to talk to, which is the only write their tier has.
const uploadTarget = async (
    root: string,
    fence: Fence,
    relPath: string | undefined,
): Promise<{ target: string } | { error: string; status: 400 | 403 | 404 }> => {
    const resolved = relPath === undefined ? ({ kind: "outside" } as const) : await resolveWorkspacePath(root, relPath);
    if (resolved.kind === "outside") {
        return { error: "invalid path", status: 400 };
    }
    if (resolved.kind === "controlPlane") {
        return { error: "not found", status: 404 };
    }
    if (await insideArchive(root, relPath ?? "")) {
        return { error: "an archive's contents are read-only; extract it to change them", status: 400 };
    }
    if (!fenceOpens(fence, relPath ?? "") || !fenceOpens(fence, resolved.realRel)) {
        return { error: "outside your access to this workspace", status: 403 };
    }
    return { target: resolved.path };
};

// ?offset positions this part of a chunked upload; the write lands in place instead of truncating. A 400 for an offset
// that is no position, a 413 for a part that declares it would end past the cap.
const partOffset = (c: Context<AppEnv>): number | Response => {
    const offset = Number(c.req.query("offset") ?? 0);
    if (!Number.isInteger(offset) || offset < 0) {
        return c.json({ error: "invalid offset" }, 400);
    }
    // The declared length only refuses early. The cap itself is writeStream's, which counts the bytes as they reach
    // disk, so a chunked body (no Content-Length) is held to it too and never buffered whole, and so is an encoded one,
    // whose declared length is what it inflates from.
    // allow(primitive-tiers): an early refusal only; the streamed write is the cap.
    const declared = Number(c.req.header("content-length"));
    return Number.isFinite(declared) && offset + declared > MAX_UPLOAD_BYTES ? c.json({ error: "file too large" }, 413) : offset;
};

// x-intentic-base-hash pins the sha256 the browser last read; true when the file has moved on since, which refuses
// the write with 409.
const movedOnFrom = async (files: WorkspaceBytesRoutesDeps["files"], target: string, baseHash: string | undefined): Promise<boolean> => {
    if (baseHash === undefined) {
        return false;
    }
    const current = await files.read(target);
    return current === undefined || sha256Text(current) !== baseHash;
};

// An upload's body as the routes write it: decoded as it streams when the browser encoded it (http/request-body.ts), or
// the 415 a coding the daemon does not decode is answered with.
const uploadBody = (c: Context<AppEnv>): { readonly body: ReadableStream<Uint8Array> | null } | Response => {
    const decoded = decodedBody(c.req.raw.body, c.req.header("content-encoding"));
    return "unsupported" in decoded ? c.json({ error: `an upload cannot be sent in the ${decoded.unsupported} coding` }, 415) : decoded;
};

const uploadRoot = async (services: WorkspaceBytesRoutesDeps, c: Context<AppEnv>): Promise<string | Response> => {
    const scope = scopeOf(c);
    try {
        const entry = scope.agent === undefined ? undefined : services.workspaceScope.entry(scope.agent);
        if (entry !== undefined) {
            refuseUnlessListed(actorOfRequest(c).reach, provenanceOf(entry));
        }
        return await workspaceWriteRootFor(services.workspaceScope, scope, c.req.query("path") ?? "");
    } catch (thrown) {
        const { error, status } = refusal(thrown);
        return c.json({ error }, status);
    }
};

const uploadFileTarget = async (services: WorkspaceBytesRoutesDeps, c: Context<AppEnv>): Promise<{ root: string; target: string } | Response> => {
    const root = await uploadRoot(services, c);
    if (root instanceof Response) {
        return root;
    }
    const resolved = await uploadTarget(root, callerEditFence(actorOfRequest(c).reach), c.req.query("path"));
    return "error" in resolved ? c.json({ error: resolved.error }, resolved.status) : { root, target: resolved.target };
};

const createWorkspaceBytesRoutes = (services: WorkspaceBytesRoutesDeps) => ({
    // GET /workspace/raw: raw bytes for any file under /work, typed by extension; the text route utf8-decodes and would
    // corrupt these. Same guard order as workspace.file: 400/404. No byte cap: the body streams off disk, so a large file
    // costs the daemon one read buffer, and how much a reader can hold is the reader's to judge (the editor's openFile.ts).
    raw: async (c: Context<AppEnv>): Promise<Response> => {
        const path = c.req.query("path");
        if (path === undefined) {
            return c.json({ error: "invalid path" }, 400);
        }
        // Shared with the oRPC file route so an image previews from the same scope its text reads from.
        const scoped = await scopedFileTarget(services, path, c);
        if ("error" in scoped) {
            return c.json({ error: scoped.error }, scoped.status);
        }
        const target = scoped.target;
        const file = await services.files.open(target);
        if (file === undefined) {
            return c.json({ error: "not found" }, 404);
        }
        // Kept and revalidated: a file read again unchanged costs a 304, not its bytes over the tunnel a second time.
        const headers = { "Content-Type": contentTypeForPath(target), ETag: file.tag, "Cache-Control": "private, no-cache" };
        if (heldTag(c, file.tag)) {
            return c.body(null, 304, headers);
        }
        // Streamed off disk rather than read whole first: the first bytes leave at once, and no copy sits on the heap.
        return c.body(file.body(), 200, { ...headers, "Content-Length": String(file.size) });
    },

    // GET /workspace/thumb: a picture re-encoded for how it is drawn (`size`: tile, gallery, strip or view), never the
    // original, and a video as the frame its tile shows. The guest asks for one per visible picture, so answering with
    // the file (what /workspace/raw does) moved a gigabyte for a folder of screenshots and seconds per picture on a slow
    // link. Not an error route: a file with nothing to draw answers 404 and the guest keeps the glyph it was already
    // showing.
    thumb: async (c: Context<AppEnv>): Promise<Response> => {
        const path = c.req.query("path");
        if (path === undefined) {
            return c.json({ error: "invalid path" }, 400);
        }
        const size = c.req.query("size") ?? "tile";
        if (!isRendition(size)) {
            return c.json({ error: "unknown size" }, 400);
        }
        // Shared with the raw route, so a tile and the file it opens are read from the same scope.
        const scoped = await scopedFileTarget(services, path, c);
        if ("error" in scoped) {
            return c.json({ error: scoped.error }, scoped.status);
        }
        // A video is drawn from one frame of it where ffmpeg is here to cut one; without it the guest seeks a player.
        if (!thumbnailable(scoped.target) && !(isVideo(scoped.target) && (await videoToolsPresent()))) {
            return c.json({ error: "not a picture this can draw" }, 415);
        }
        // The reader says what it decodes; a reader that names no AVIF gets WebP, which every engine draws.
        const readsAvif = (c.req.header("accept") ?? "").includes("image/avif");
        const thumbnail = await workspaceThumbnail(services.workspace.root, scoped.target, size, readsAvif);
        if (thumbnail === undefined) {
            return c.json({ error: "not found" }, 404);
        }
        // One URL answers AVIF or WebP by Accept, so a cache must key on it too.
        const vary = { Vary: "Accept" };
        // The tag is the source's own version, so a reload revalidates into a 304 rather than moving the bytes again.
        if (heldTag(c, `"${thumbnail.etag}"`)) {
            return c.body(null, 304, { ETag: `"${thumbnail.etag}"`, ...vary });
        }
        return c.body(new Uint8Array(thumbnail.bytes), 200, {
            "Content-Type": thumbnail.type,
            "Content-Length": String(thumbnail.bytes.byteLength),
            ETag: `"${thumbnail.etag}"`,
            // Revalidate rather than reuse blind: the URL names a path, and the file at a path can change.
            "Cache-Control": "private, no-cache",
            ...vary,
        });
    },

    // GET /workspace/media: range-streamed reads for a `<video>`, unlike /workspace/raw's whole-file answer; no byte
    // cap since nothing is buffered. `playable` streams a rendition instead, made once per version of the file
    // (workspace-playable.ts): a recording or video the browser couldn't decode as an MP4 nearly every engine plays, or
    // with `playable=free` as a WebM for one that carries no licensed codec (ffmpeg), a
    // HEIC or TIFF picture only Safari draws as a WebP every engine draws (ImageMagick, or sharp for a TIFF without it);
    // 415 where there is no such rendition to make, 503 with Retry-After while it is still being made.
    // Auth is a query-string ticket (minted via workspace.mediaTicket, bound to one path) since a media element can't
    // send a bearer; loopback has none.
    media: async (c: Context<AppEnv>): Promise<Response> => {
        const path = c.req.query("path");
        if (path === undefined) {
            return c.json({ error: "invalid path" }, 400);
        }
        // The ticket is who asks: whoever minted it was held to their folders then (workspace.mediaTicket), and a request
        // that carries only a ticket is nobody by itself (auth/actor.ts).
        const scoped = await placedFileTarget(services, path, c);
        if ("error" in scoped) {
            return c.json({ error: scoped.error }, scoped.status);
        }
        const target = scoped.target;
        // Checked against the resolved path, so a ticket for one scope's copy can't be replayed against another's.
        const ticket = c.req.query("ticket") ?? "";
        if (services.auth !== undefined && !services.mediaTickets.valid(ticket, target)) {
            return c.json({ error: "unauthorized" }, 401);
        }
        // Their folders are asked again of where the path leads now: a link made since the ticket was may lead elsewhere.
        const landed = await placedFileTarget(services, path, c, services.mediaTickets.workspaceTicket(ticket)?.fence);
        if ("error" in landed) {
            return c.json({ error: landed.error }, landed.status);
        }
        const asked = c.req.query("playable");
        const playable = asked === undefined ? undefined : asked === "free" ? "free" : "licensed";
        const source = await mediaSourceFor(services.workspace.root, target, playable, (file) => services.files.size(file));
        if ("error" in source) {
            return c.json({ error: source.error }, source.status, source.headers);
        }
        const size = source.size;
        const range = parseByteRange(c.req.header("range"), size);
        if (range === "unsatisfiable") {
            // Must report the real size, or the element retries the same window forever.
            return c.body(null, 416, { "Content-Range": `bytes */${size}` });
        }
        const length = size === 0 ? 0 : range.end - range.start + 1;
        const headers: Record<string, string> = {
            "Content-Type": source.type,
            "Content-Length": String(length),
            // Without this the element downloads linearly instead of issuing Range requests.
            "Accept-Ranges": "bytes",
            // A cached window of a file rewritten since is corrupt, not stale.
            "Cache-Control": "no-store",
        };
        if (range.partial) {
            headers["Content-Range"] = `bytes ${range.start}-${range.end}/${size}`;
        }
        // Cross-origin `download` attributes are ignored; this header drives it instead, filename RFC 5987-encoded.
        if (c.req.query("download") !== undefined) {
            headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(path.slice(path.lastIndexOf("/") + 1))}`;
        }
        // An empty file has no range to open; createReadStream(start: 0, end: -1) would throw.
        if (length === 0) {
            return c.body(null, 200, headers);
        }
        return c.body(openWorkspaceFileRange(source.path, range.start, range.end), range.partial ? 206 : 200, headers);
    },

    // GET /workspace/download: several files and folders as one ZIP, streamed as it is read so the browser's download
    // manager writes it to disk while the daemon holds one read buffer. Navigated to, so no header: the ticket is the
    // credential AND the selection, resolved and guarded when workspace.downloadTicket minted it.
    download: async (c: Context<AppEnv>): Promise<Response> => {
        const plan = planOfBinding(services.mediaTickets.bound(c.req.query("ticket") ?? ""));
        if (plan === undefined) {
            return c.json({ error: "this download link has expired; start the download again" }, 401);
        }
        let entries: ZipEntry[];
        try {
            entries = await planEntries(plan);
        } catch {
            return c.json({ error: "something selected is not there any more" }, 404);
        }
        // Known up front only when nothing deflates; then the browser shows real progress and time left.
        const length = zipLength(entries);
        const headers: Record<string, string> = {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(plan.filename)}`,
            "Cache-Control": "no-store",
            ...(length === undefined ? {} : { "Content-Length": String(length) }),
        };
        const chunks = zipChunks(entries, length !== undefined);
        return c.body(webStream<Uint8Array>(Readable.toWeb(Readable.from(chunks, { objectMode: false }))), 200, headers);
    },

    // POST /workspace/upload: writes one file under /work; drag-drop and the editor's save both post here.
    // Streams straight to disk (parent dirs auto-created); 400 on escape, 413 on oversize.
    upload: async (c: Context<AppEnv>): Promise<Response> => {
        const resolved = await uploadFileTarget(services, c);
        if (resolved instanceof Response) { return resolved; }
        const { root, target } = resolved;
        const offset = partOffset(c);
        if (offset instanceof Response) {
            return offset;
        }
        if (await movedOnFrom(services.files, target, c.req.header("x-intentic-base-hash"))) {
            return c.json({ error: "the file changed on disk since it was read" }, 409);
        }
        // `offset` counts decoded bytes: each part of an encoded upload is encoded on its own.
        const decoded = uploadBody(c);
        if (decoded instanceof Response) {
            return decoded;
        }
        const body = decoded.body;
        // An empty body writes only at offset 0; a later empty part must not erase what's already written.
        if (body === null) {
            if (offset === 0) {
                await services.files.write(target, "");
            }
        } else {
            try {
                await services.files.writeStream(target, body, MAX_UPLOAD_BYTES, offset);
            } catch (error) {
                if (error instanceof UploadTooLargeError) {
                    return c.json({ error: "file too large" }, 413);
                }
                throw error;
            }
        }
        // ?mtime is the dropped file's source mtime for upload-diff; editor saves omit it, keeping the write-time
        // mtime.
        const mtime = Number(c.req.query("mtime"));
        if (Number.isFinite(mtime)) {
            await services.files.setMtime(target, mtime);
        }
        if (root === services.workspace.root) {
            services.history.notifyUserWrite();
        }
        return c.json({ ok: true });
    },

    // POST /workspace/upload-diff: given a manifest of path+size+mtime, answers which are already identical on disk
    // (size + whole-second mtime).
    // Live-stats /work including `.git`, no entry cap; read-only, never writes.
    // Answers about paths the caller named, so a fenced one is told only about their own folders: "already on disk"
    // is a fact about a file, and a fenced caller learning it for `finance/payroll.csv` has learnt that it is there.
    uploadDiff: async (c: Context<AppEnv>): Promise<Response> => {
        const { files } = await c.req.json<{ files?: UploadManifestEntry[] }>();
        const fence = callerFence(actorOfRequest(c).reach);
        const asked = (files ?? []).filter((entry) => fenceOpens(fence, entry.path));
        return c.json({ skip: await computeUploadSkip(services.workspace.root, asked) });
    },

    // POST /workspace/upload-archive: extracts one streamed tar of a dropped tree into /work, entry-by-entry, streamed
    // both ways.
    // Same guards as single upload (400 escape, skip control-plane paths, 413 over cap); `.git` is written, keeping a
    // dropped repo's remote.
    uploadArchive: async (c: Context<AppEnv>): Promise<Response> => {
        const decoded = uploadBody(c);
        if (decoded instanceof Response) {
            return decoded;
        }
        const body = decoded.body;
        if (body === null) {
            return c.json({ error: "empty body" }, 400);
        }
        // Refused outright rather than filtered entry by entry: a dropped tree lands where its own paths say, and a
        // half-extracted archive is a worse answer to a fenced caller than a refusal they can act on.
        // Where they may edit, not where they may look: seeing everything is not changing everything.
        if (callerEditFence(actorOfRequest(c).reach) !== undefined) {
            return c.json({ error: "dropping a whole tree needs access to the whole workspace" }, 403);
        }
        try {
            await extractTarToWorkspace(services.workspace.root, body, MAX_UPLOAD_BYTES);
        } catch (error) {
            if (error instanceof PathEscapeError) {
                return c.json({ error: "invalid path" }, 400);
            }
            if (error instanceof UploadTooLargeError) {
                return c.json({ error: "file too large" }, 413);
            }
            throw error;
        }
        services.history.notifyUserWrite();
        return c.json({ ok: true });
    },
});

// The workspace's byte routes: raw file read, the ranged media read a <video> talks to, the ZIP download of a selection,
// a previewed web page's files, and the three upload doors.
// Off oRPC since their bodies are streamed bytes.
export const workspaceBytesRawRoutes = defineRawRoutes((services: WorkspaceBytesRoutesDeps) => {
    const workspaceBytes = createWorkspaceBytesRoutes(services);
    return {
        "GET /workspace/raw": workspaceBytes.raw,
        "GET /workspace/thumb": workspaceBytes.thumb,
        "GET /workspace/media": workspaceBytes.media,
        "GET /workspace/download": workspaceBytes.download,
        // A previewed web page and the files beside it, under a ticket workspace.previewTicket minted (workspace-preview.ts).
        "GET /workspace/preview/{ticket}/*": createPreviewRoute(services.mediaTickets),
        "POST /workspace/upload": workspaceBytes.upload,
        "POST /workspace/upload-diff": workspaceBytes.uploadDiff,
        "POST /workspace/upload-archive": workspaceBytes.uploadArchive,
    };
});
