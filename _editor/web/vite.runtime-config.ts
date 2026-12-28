import { fileURLToPath } from "node:url";
import { errorMessage } from "@intentic/base/errors";
import type { Plugin } from "vite";

// THE RUNTIME CONFIG, made where it is asked for (2026-12-01). index.html loads `window.env` from /assets/js/env.js as a
// classic script, before any module runs. The dev script used to have esbuild write it into public/assets/js/env.js,
// and that file was committed. It inlines what the environment files import (the route table, the constants), so a
// change to those left the committed copy stale until the next `pnpm dev`, in whichever checkout ran it, rewrote it
// there, as a change no conversation had made. Nothing here writes into the source tree: the dev server bundles
// environment.local.ts on each request, and a build emits environment.deployment.ts into its bundle, whose placeholders
// entrypoint.sh fills when the container starts.

/** Where the page asks for it. nginx.conf, entrypoint.sh, public/sw.js and vite.offline.ts name the same path. */
export const RUNTIME_CONFIG_PATH = `/assets/js/env.js`;

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const LOCAL = here(`./src/app/environments/environment.local.ts`);
const DEPLOYMENT = here(`./src/app/environments/environment.deployment.ts`);

/** The api a dev page calls: $API_URL when it is set and not empty, else the api's dev origin. It must stay https (environment.local.ts). */
export const devApiUrl = (env: NodeJS.ProcessEnv = process.env): string => env[`API_URL`] || `https://localhost:6480`;

/** One environment file as the classic script index.html loads: bundled, with what it imports inlined. */
export const bundleRuntimeConfig = async (entry: string, options: { readonly minify?: boolean; readonly define?: Record<string, string> } = {}): Promise<string> => {
    // Loaded on use: a Vite config pays for it only when env.js is asked for, and a suite under the DOM preload, where
    // esbuild's API refuses to load (its Uint8Array is the window's), can still import this file.
    const { build } = await import(`esbuild`);
    const result = await build({ entryPoints: [entry], bundle: true, write: false, format: `iife`, target: `es2024`, logLevel: `silent`, ...options });
    const [output] = result.outputFiles;
    if (output === undefined) {
        throw new Error(`esbuild wrote nothing for ${entry}`);
    }
    return output.text;
};

/** The dev page's config: environment.local.ts with the api it calls (`devApiUrl`). */
export const devRuntimeConfig = (env: NodeJS.ProcessEnv = process.env): Promise<string> =>
    bundleRuntimeConfig(LOCAL, { define: { __API_URL__: JSON.stringify(devApiUrl(env)) } });

/** A build's config: environment.deployment.ts, minified, its `$API_URL`-style placeholders left for entrypoint.sh. */
export const deploymentRuntimeConfig = (): Promise<string> => bundleRuntimeConfig(DEPLOYMENT, { minify: true });

const MARKER = `<!-- intentic:runtime-config -->`;

export const runtimeConfig = (): Plugin => ({
    name: `intentic-runtime-config`,
    // Written after Vite has read the page's scripts: it warns about a classic script it finds no file for, and this one
    // is made on request. entrypoint.sh looks for exactly this tag, so `vite-ignore`, which leaves a space, won't do.
    transformIndexHtml: { order: `post`, handler: (html) => html.replace(MARKER, `<script src="${RUNTIME_CONFIG_PATH}"></script>`) },
    configureServer(server) {
        // Bundled per request rather than once at start, so a reload picks up a rebuilt contract or constants package.
        server.middlewares.use(RUNTIME_CONFIG_PATH, (_request, response) => {
            response.setHeader(`content-type`, `text/javascript; charset=utf-8`);
            response.setHeader(`cache-control`, `no-store`);
            void (async () => {
                try {
                    response.end(await devRuntimeConfig());
                } catch (error) {
                    // Most often a workspace package the environment imports has never been built (its dist is missing).
                    const reason = `${RUNTIME_CONFIG_PATH}: ${errorMessage(error)}`;
                    server.config.logger.error(reason);
                    response.statusCode = 500;
                    response.end(`throw new Error(${JSON.stringify(reason)});`);
                }
            })();
        });
    },
    // Emitted into the bundle, so plugins after this one (vite.offline.ts) see it among the build's files.
    async generateBundle() {
        this.emitFile({ type: `asset`, fileName: RUNTIME_CONFIG_PATH.slice(1), source: await deploymentRuntimeConfig() });
    },
});
