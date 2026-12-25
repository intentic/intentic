import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, join, posix } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { errnoCode, errorMessage } from "@intentic/base/errors";
import { renameOver } from "@intentic/base/fs";
import type { DocsState, OpenRequest, OpenResult } from "../contract.js";
import { documentTypeOf, extensionOf, READ_ONLY_IN_BROWSER } from "../formats.js";
import type { EditorPageConfig } from "../protocol.js";
import type { BundleState, BundleStore } from "./bundle.js";
import { browserPage } from "./browser-page.js";
import { createBrowserRoutes, type BrowserRoutes, type FileWrite, type FileWritten, type OpenedFile } from "./browser-routes.js";
import { warmStatic, type StaticRoot } from "./static-files.js";
import type { FileStat, Session, Sessions } from "./sessions.js";

// The browser engine's half of the backend: the bundle the editor runs from, sessions opened on it, the page each one
// is framed with, and the one file each session reads and writes. Nothing here runs a document server: the editor
// converts and edits in the owner's browser, and the listener only serves files and takes saves.

export interface BrowserEngineDeps {
    readonly workspaceRoot: string;
    // Where this extension's editor page build is (dist/editor), absent in a checkout that was never built.
    readonly pageDir: string;
    readonly sessions: Sessions;
    readonly bundle: BundleStore;
    // A conversation's copy of a file, through the daemon.
    readonly scopedRaw: (path: string, agent: string) => Promise<Response>;
    // What the bytes of a document are right now: the stat of a shared-tree file, the digest of a copy.
    readonly identify: (path: string, agent: string | undefined) => Promise<{ stat?: FileStat; digest?: string } | undefined>;
    // Where the browser reaches the listener, or undefined while it has no address yet.
    readonly exposure: () => Promise<string | undefined>;
    readonly log: (line: string) => void;
    // Whether a root-relative path may be written, for a write beside the document (a copy); everything may when absent.
    readonly writable?: (path: string) => boolean;
    // Runs right before a write replaces the document at `path` (a save, or writing over a change), with the bytes it
    // replaces still on disk: the desktop app keeps the original there (local-office.ts).
    readonly beforeOverwrite?: (path: string) => Promise<void>;
    // Whether files dropped on a document are the browser's to open (protocol.ts).
    readonly leavesDroppedFiles?: boolean;
}

export interface BrowserEngine {
    readonly status: () => Promise<DocsState>;
    // Starts the bundle's one download if it has not happened, and answers where it stands.
    readonly prepare: () => Promise<DocsState>;
    readonly open: (request: OpenRequest) => Promise<{ readonly status: number; readonly body: OpenResult | DocsState | { error: string } }>;
    // The page a browser session's frame loads.
    readonly page: (session: Session) => Promise<string>;
    readonly routes: BrowserRoutes;
}

// The version a save names: size and modification time, which a write by anyone else moves.
export const versionOfStat = (found: FileStat): string => `${found.size}-${Math.trunc(found.mtimeMs)}`;

// What every scratch file a write leaves beside a document carries in its name, so a watcher can tell its own
// writes' debris from a change: `.brief.docx.onlyoffice-1a2b3c4d.tmp`.
export const SCRATCH_MARK = ".onlyoffice-";

// A fresh scratch name beside `target`, for bytes that replace it by rename once they are all there.
export const scratchBeside = (target: string): string => join(dirname(target), `.${basename(target)}${SCRATCH_MARK}${randomBytes(4).toString("hex")}.tmp`);

// Why a copy is not written beside a document opened on its own: the window may write that document and nothing else.
const NO_COPY_HERE = "Only the document itself can be saved from this window, so a copy can't be kept beside it.";

// How the listener serves the bundle, which can change while the pinned tree does not: each revision is a new URL, since
// every file goes out cacheable for a year. 2: translations filled from English (locale-fallback.ts), where the
// browser kept the files as they were under the pin's own segment.
const SERVED_REVISION = 2;

// The /bundle/<id>/ segment a pin's tree is served under.
export const servedIdOf = (pinId: string): string => `${pinId}.${SERVED_REVISION}`;

// Where a verified bundle's tree is served from, with its gzip copies kept beside the files inside it.
const staticRootOf = (dir: string): StaticRoot => ({ dir, gzipCache: join(dir, ".gz") });

// What every open of a document, a spreadsheet or a presentation fetches and is large: the editor's own scripts and the
// converter, a few MB to 16 MB each. Read from a first open of each (the gzip copies it left); fonts are left out, since
// which of them a document needs is the document's.
const EDITORS = [
    ["documenteditor", "word"],
    ["spreadsheeteditor", "cell"],
    ["presentationeditor", "slide"],
] as const;
const WARM_FILES: readonly string[] = [
    "web-apps/apps/api/documents/api.js",
    "web-apps/vendor/requirejs/require.js",
    "web-apps/vendor/xregexp/xregexp-all-min.js",
    "sdkjs/common/AllFonts.js",
    "sdkjs/common/Charts/ChartStyles.js",
    "sdkjs/common/libfont/engine/fonts.js",
    "sdkjs/common/libfont/engine/fonts.wasm",
    "sdkjs/common/spell/spell/spell.wasm",
    "sdkjs/common/wasm/x2t/x2t.js",
    "sdkjs/common/wasm/x2t/x2t_helper.js",
    "sdkjs/common/wasm/x2t/x2t.wasm.br",
    ...EDITORS.flatMap(([app, kind]) => [
        `web-apps/apps/${app}/main/index.html`,
        `web-apps/apps/${app}/main/app.js`,
        `web-apps/apps/${app}/main/code.js`,
        `web-apps/apps/${app}/main/resources/css/app.css`,
        `sdkjs/${kind}/sdk-all-min.js`,
        `sdkjs/${kind}/sdk-all.js`,
    ]),
];

// Warms what every open fetches, once the bundle is on disk (`warmStatic`); answers how many files it read, none while
// the bundle is not ready.
export const warmBundle = async (bundle: BundleStore): Promise<number> => {
    const state = bundle.state();
    return state.state === "ready" ? warmStatic(staticRootOf(state.dir), WARM_FILES) : 0;
};

const stateOfBundle = (bundle: BundleState): DocsState => {
    switch (bundle.state) {
        case "ready":
            return { state: "ready" };
        case "downloading":
            return { state: "pulling", percent: bundle.percent };
        case "unpacking":
            return { state: "pulling", percent: bundle.percent, unpacking: true };
        case "failed":
            return { state: "error", detail: bundle.detail };
        default:
            return { state: "not-started" };
    }
};

// The first free name beside `path` for a copy: "brief (copy).docx", then "brief (copy 2).docx" and on.
const copyNameFor = async (root: string, path: string): Promise<string> => {
    const extension = extname(path);
    const stem = posix.join(posix.dirname(path), basename(path, extension));
    for (let attempt = 1; ; attempt++) {
        const candidate = `${stem.startsWith("./") ? stem.slice(2) : stem} (copy${attempt === 1 ? "" : ` ${attempt}`})${extension}`;
        try {
            await stat(join(root, candidate));
        } catch (error) {
            if (errnoCode(error) === "ENOENT") {
                return candidate;
            }
            throw error;
        }
    }
};

// The app's language as the editor takes it: a short tag, or English.
const langOf = (lang: string | undefined): string => (lang !== undefined && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(lang) ? lang : "en");

// An origin the page may post to, or undefined for anything that is not one: a bare http(s) origin, or the desktop app's
// own `tauri://<host>`, where its windows live on Linux and macOS. The URL parser calls that scheme's origin opaque, but
// the webview gives the page it as scheme, host and port, and matches a message's target against exactly that; turned
// away here, the page had nowhere to post, and the viewer heard nothing (not a save, not an unsaved edit, not a conflict).
export const originOf = (origin: string | undefined): string | undefined => {
    if (origin === undefined) {
        return undefined;
    }
    try {
        const parsed = new URL(origin);
        if (parsed.protocol === "tauri:") {
            return parsed.host !== "" && origin === `tauri://${parsed.host}` ? origin : undefined;
        }
        return (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.origin === origin ? origin : undefined;
    } catch {
        // allow(silent-catch): a value that is not a URL is not an origin, which the undefined says.
        return undefined;
    }
};

export const createBrowserEngine = (deps: BrowserEngineDeps): BrowserEngine => {
    const { sessions, bundle, workspaceRoot } = deps;
    // The page build, by the hash of its content: its URL changes exactly when it does.
    let page: { readonly id: string } | undefined;
    const pageBuild = async (): Promise<{ readonly id: string } | undefined> => {
        if (page !== undefined) {
            return page;
        }
        try {
            const script = await readFile(join(deps.pageDir, "editor.js"));
            page = { id: createHash("sha256").update(script).digest("hex").slice(0, 16) };
        } catch (error) {
            deps.log(`the browser engine's editor page is not built: ${errorMessage(error)}`);
        }
        return page;
    };
    const readyBundle = (): { id: string; root: StaticRoot } | undefined => {
        const state = bundle.state();
        return state.state === "ready" ? { id: servedIdOf(bundle.pinId), root: staticRootOf(state.dir) } : undefined;
    };

    const currentVersion = async (file: string): Promise<string | undefined> => {
        try {
            return versionOfStat(await stat(file));
        } catch (error) {
            if (errnoCode(error) === "ENOENT") {
                return undefined;
            }
            throw error;
        }
    };

    const openFile = async (session: Session): Promise<OpenedFile | undefined> => {
        if (session.agent !== undefined) {
            const response = await deps.scopedRaw(session.path, session.agent);
            // SAFETY: fetch's body is a web ReadableStream of bytes; the DOM and node typings of it only disagree in name.
            return response.ok && response.body !== null ? { stream: Readable.fromWeb(response.body as never), version: undefined } : undefined;
        }
        const file = join(workspaceRoot, session.path);
        const version = await currentVersion(file);
        return version === undefined ? undefined : { stream: createReadStream(file), version };
    };

    // Streams the body beside the file first, so the file is only ever the old bytes or the new ones, and checks the
    // version it replaces at the last moment before the rename. A copy goes only where this window may write.
    const writeFile = async (session: Session, body: Readable, write: FileWrite): Promise<FileWritten> => {
        if (write.kind === "copy" && deps.writable !== undefined && !deps.writable(await copyNameFor(workspaceRoot, session.path))) {
            body.resume();
            return { refused: NO_COPY_HERE };
        }
        const target = join(workspaceRoot, session.path);
        const temporary = scratchBeside(target);
        try {
            // As private as the file it replaces, or is a copy of.
            const mode = await stat(target).then(
                (found) => found.mode & 0o777,
                () => undefined,
            );
            await pipeline(body, createWriteStream(temporary, mode === undefined ? {} : { mode }));
            if (write.kind === "save" && (await currentVersion(target)) !== write.expected) {
                await rm(temporary, { force: true });
                return { conflict: true };
            }
            const path = write.kind === "copy" ? await copyNameFor(workspaceRoot, session.path) : session.path;
            if (write.kind !== "copy") {
                await deps.beforeOverwrite?.(session.path);
            }
            await renameOver(temporary, join(workspaceRoot, path));
            const written = await stat(join(workspaceRoot, path));
            if (write.kind !== "copy") {
                // The kept editor holds these bytes now: the next open of them is still its session.
                sessions.saved(session.key, { size: written.size, mtimeMs: written.mtimeMs });
            }
            return { written: true, path, version: versionOfStat(written) };
        } catch (error) {
            await rm(temporary, { force: true });
            throw error;
        }
    };

    const routes = createBrowserRoutes({
        sessions,
        bundle: readyBundle,
        page: () => (page === undefined ? undefined : { id: page.id, root: { dir: deps.pageDir, gzipCache: undefined } }),
        openFile,
        writeFile,
        log: deps.log,
    });

    const prepare = async (): Promise<DocsState> => stateOfBundle(await bundle.ensure());

    const open = async (request: OpenRequest): Promise<{ status: number; body: OpenResult | DocsState | { error: string } }> => {
        const extension = extensionOf(request.path);
        const state = await prepare();
        if (state.state !== "ready") {
            return { status: 409, body: state };
        }
        const build = await pageBuild();
        if (build === undefined) {
            return { status: 409, body: { state: "error", detail: "The document editor isn't included in this copy of Intentic." } };
        }
        const identity = await deps.identify(request.path, request.agent);
        if (identity === undefined) {
            return { status: 404, body: { error: `no such file: ${request.path}` } };
        }
        const writable = request.agent === undefined && !READ_ONLY_IN_BROWSER.includes(extension);
        const input = {
            path: request.path,
            agent: request.agent,
            mode: writable ? request.mode : ("view" as const),
            theme: request.theme,
            stat: identity.stat,
            digest: identity.digest,
            engine: "browser" as const,
            lang: langOf(request.lang),
            origin: originOf(request.origin),
        };
        if (request.resume !== undefined && sessions.current(request.resume, input)) {
            return { status: 200, body: { resumed: true } };
        }
        const origin = await deps.exposure();
        if (origin === undefined) {
            return { status: 409, body: { state: "no-address" } };
        }
        const session = sessions.open(input);
        return { status: 200, body: { url: `${origin}/editor?s=${encodeURIComponent(session.token)}`, session: session.token, engine: "browser" } };
    };

    const renderPage = async (session: Session): Promise<string> => {
        const build = await pageBuild();
        const extension = extensionOf(session.path);
        const version = session.agent === undefined ? await currentVersion(join(workspaceRoot, session.path)) : undefined;
        const config: EditorPageConfig = {
            title: basename(session.path),
            fileType: extension,
            documentType: documentTypeOf(extension) ?? "word",
            mode: session.mode,
            theme: session.theme,
            lang: session.lang ?? "en",
            fileUrl: `/file?s=${encodeURIComponent(session.token)}`,
            version,
            // Fresh per page load, so the editor never serves a conversion it cached from other bytes under this name.
            key: `${session.key.slice(0, 43)}.${Date.now().toString(36)}${randomBytes(3).toString("hex")}`,
            saveable: session.mode === "edit" && session.agent === undefined && !READ_ONLY_IN_BROWSER.includes(extension),
            parentOrigin: session.origin,
            ...(deps.leavesDroppedFiles === true ? { leavesDroppedFiles: true } : {}),
        };
        return browserPage({ config, bundlePath: `/bundle/${servedIdOf(bundle.pinId)}/`, pagePath: `/page/${build?.id ?? "missing"}/` });
    };

    return {
        status: async () => stateOfBundle(await bundle.load()),
        prepare,
        open,
        page: renderPage,
        routes,
    };
};
