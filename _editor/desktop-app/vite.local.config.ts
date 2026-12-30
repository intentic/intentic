import { createHash } from "node:crypto";
import { join } from "node:path";
import { packageRoot, repoRoot } from "@intentic/constants/node";
import { defineConfig, type Plugin } from "vite";
import { shared } from "../web/vite.shared.ts";
import { withPlatformOrigin } from "./local/origin.ts";

// The local face: the editor built from the same source as the app (../web/vite.shared.ts), entered through
// local/main.ts, for the windows that show a folder of the user's own disk. It lands beside the launcher in the app's
// bundle as `dist/files/`, so a window opens it at `files/local`, which the app's asset protocol answers with
// `files/local.html`. `vite build` of the launcher empties `dist`, so this build runs after it (package.json).

const fromRoot = (path: string): string => join(repoRoot(import.meta.url), path);
const here = (path: string): string => join(packageRoot(import.meta.url), path);

// Every document request answers with the one page, as the app's asset protocol does in a built app: the sandbox face
// for `/files/sandbox`, the browser's own window for `/files/browser`, the folder face for everything else.
const PAGES = [`sandbox`, `browser`] as const;
const onePage = (): Plugin => ({
    name: `local-face-one-page`,
    configureServer: (server) => {
        const base = server.config.base;
        server.middlewares.use((request, _response, next) => {
            if (request.method === `GET` && request.headers.accept?.includes(`text/html`) === true) {
                request.url = `${base}${PAGES.find((page) => request.url?.startsWith(`${base}${page}`)) ?? `local`}.html`;
            }
            next();
        });
    },
});

// The platform stand-in's origin, written into the page's window.env (local/origin.ts). Served and built alike, and
// first: contentPolicy hashes the inline scripts afterwards, so the hash is of the script the window runs.
export const platformOrigin = (): Plugin => ({
    name: `local-face-platform-origin`,
    transformIndexHtml: { order: `pre`, handler: withPlatformOrigin },
});

// WHAT MAY RUN IN A WINDOW ON A FOLDER, and on the sandbox face. It shows whatever the folder holds (a stranger's
// markdown, a document from a mail), so its page says what it trusts: its own bundle, the inline scripts it was built
// with (by hash, so an injected one is not among them), the app's file server on loopback for data, documents and the
// office editor's frame, and images from the web as any markdown preview shows them. No script, frame or fetch from
// anywhere else; no eval.
// Built pages only: the dev server's client is itself scripts and a socket this would refuse.
const LOOPBACK = `http://127.0.0.1:*`;
// The app's own commands (the shell's places, This device): Tauri's IPC, which a platform serves at one of these two
// origins, and the analytics endpoint This device reports the app's own work to (src/analytics.ts).
const IPC = [`ipc:`, `http://ipc.localhost`];
const ANALYTICS = process.env.POSTHOG_HOST ?? `https://us.i.posthog.com`;
export const POLICY: Readonly<Record<string, readonly string[]>> = {
    "default-src": [`'self'`],
    // WebKit does not read `http:` as covering `ws:`: the socket a page's calls ride (local-files' window-socket.ts), and
    // on the sandbox face (sandbox.html) the editor's to the sandboxes on this computer.
    "connect-src": [`'self'`, LOOPBACK, `ws://127.0.0.1:*`, ...IPC, ANALYTICS],
    "img-src": [`'self'`, `data:`, `blob:`, LOOPBACK, `https:`],
    "media-src": [`'self'`, `data:`, `blob:`, LOOPBACK],
    "font-src": [`'self'`, `data:`],
    "style-src": [`'self'`, `'unsafe-inline'`],
    // The office editor, and a PDF printed through the browser's own viewer in a hidden frame (printRendered.ts).
    "frame-src": [`'self'`, `blob:`, LOOPBACK],
    "object-src": [`'self'`, `blob:`, LOOPBACK],
    "worker-src": [`'self'`, `blob:`],
    "base-uri": [`'self'`],
    "form-action": [`'none'`],
};

const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g;

export const contentPolicy = (policy: Readonly<Record<string, readonly string[]>> = POLICY): Plugin => ({
    name: `local-face-content-policy`,
    apply: `build`,
    transformIndexHtml: {
        order: `post`,
        handler: (html) => {
            const inline = [...html.matchAll(INLINE_SCRIPT)].map(([, body = ``]) => `'sha256-${createHash(`sha256`).update(body).digest(`base64`)}'`);
            // WebAssembly compiles under 'wasm-unsafe-eval' (the syntax highlighter's engine, the PDF reader's image
            // decoders), which is not eval.
            const directives = { ...policy, "script-src": [`'self'`, `'wasm-unsafe-eval'`, ...inline] };
            const content = Object.entries(directives)
                .map(([directive, sources]) => `${directive} ${sources.join(` `)}`)
                .join(`; `);
            // First in <head>: a policy governs only what the parser meets after it.
            return { html, tags: [{ tag: `meta`, attrs: { "http-equiv": `Content-Security-Policy`, content }, injectTo: `head-prepend` }] };
        },
    },
});

// The aliases both local faces and a sandbox's own copy share: the editor's entry and the seams the desktop shell owns.
export const LOCAL_ALIASES = {
    // The editor's entry and the one module of it the bootstrap reads, source-first.
    "@intentic/web/main": fromRoot(`_editor/web/src/main.ts`),
    "@intentic/web/local": fromRoot(`_editor/web/src/app/environments/local.ts`),
    // The seam this app's half of the shell is written against (src/host.ts).
    "@intentic/web/local-host": fromRoot(`_editor/web/src/app/environments/localHost.ts`),
    // Intentic Browser's own window (local/browser.ts).
    "@intentic/web/browser-window": fromRoot(`_editor/web/src/local/browser/browserWindow.ts`),
    // The reader's look on <html>, for a page drawn without the editor (src/copySignIn/open.ts, src/machineFace/open.ts).
    "@intentic/web/appearance": fromRoot(`_editor/web/src/features/settings/documentAppearance.ts`),
    // The sign-in's screen, which the pages this app draws in the editor's place stand on (src/copySignIn, src/machineFace).
    "@intentic/web/entry": fromRoot(`_editor/web/src/features/auth/entry/index.ts`),
    // The process list both faces draw (src/processes.ts).
    "@intentic/web/process-report": fromRoot(`_editor/web/src/app/environments/processes/processReport.ts`),
};

export default defineConfig({
    ...shared,
    // The analytics key This device reports the app's own work under (src/analytics.ts), baked in as the launcher's was.
    define: { ...shared.define, __POSTHOG_KEY__: JSON.stringify(process.env[`POSTHOG_KEY`] ?? ``), __POSTHOG_HOST__: JSON.stringify(ANALYTICS) },
    plugins: [...shared.plugins, platformOrigin(), onePage(), contentPolicy()],
    resolve: {
        // The shared resolve, its source-first conditions with it; only the aliases below are added.
        ...shared.resolve,
        alias: LOCAL_ALIASES,
    },
    base: `/files/`,
    // The editor's own public dir (fonts, icons, the extension shims).
    publicDir: fromRoot(`_editor/web/public`),
    // Proxied by the launcher's dev server (vite.config.ts), so `tauri dev` opens it at the launcher's address.
    server: { host: `127.0.0.1`, port: 47147, strictPort: true },
    build: {
        outDir: here(`dist/files`),
        emptyOutDir: true,
        target: `es2024`,
        // As the app's own build: no preload wait on the whole route graph, one stylesheet.
        modulePreload: false,
        cssCodeSplit: false,
        // The folder face, the sandbox face (local/sandbox.ts): this computer's sandboxes when the internet is out, and the
        // browser's own window (local/browser.ts).
        rolldownOptions: { input: { local: here(`local.html`), sandbox: here(`sandbox.html`), browser: here(`browser.html`) } },
    },
});
