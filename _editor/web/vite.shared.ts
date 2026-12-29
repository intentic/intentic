import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statfsSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { repoRoot } from "@intentic/constants/node";
import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defaultClientConditions, type Plugin, type ResolvedConfig, searchForWorkspaceRoot, type ViteDevServer } from "vite";
// Vite loads this config before applying source aliases, so bring in the helper directly from source.
import { errnoCode } from "../../_tools/base/src/errors.ts";
import { shikiLangDeps } from "../../_tools/code-read/src/langs.ts";
import { appearance } from "./vite.appearance.ts";
import { fileSelectors } from "./vite.selectors.ts";

// Config shared between the app's own build (vite.config.ts) and the interactive demo's (@intentic/demo, via its
// ./vite-shared export); only entry, base, outDir and dev server differ. Its own module, not an export off
// vite.config.ts, so the demo importing it doesn't also pull in the dev-server's certificate reads.
// One fresh value per build; used for cache invalidation and build.json's staleness check, computed once only.
export const BUILD_ID = String(Date.now());
// The commit the build was made from, so a client report names the code the page ran and not only when it was built.
// Null where git cannot say (a build from an exported tree, no git on PATH); the report then goes without it.
export const BUILD_COMMIT = ((): string | null => {
    try {
        const sha = execFileSync(`git`, [`rev-parse`, `--short`, `HEAD`], {
            cwd: import.meta.dirname,
            encoding: `utf8`,
            stdio: [`ignore`, `pipe`, `ignore`],
        }).trim();
        return sha === `` ? null : sha;
    } catch {
        // no git on PATH, or a tree exported without one, is a build with no commit to name
        return null;
    }
})();

// The release this page belongs to, or null for a build of code no release holds (a checkout, a branch, main between
// releases). The repo keeps every package at 0.0.0 and only release.yml stamps the version (set-versions.sh), before
// it builds the hosted editor in the same job, so the contract package's version is the release whose sandbox speaks
// exactly this page's language. VersionDrift reads it: a sandbox older than an unreleased page has nothing to update to.
const RELEASE = ((): string | null => {
    const { version } = JSON.parse(readFileSync(join(repoRoot(import.meta.url), `_shared/sandbox-contract/package.json`), `utf8`)) as {
        version?: string;
    };
    return version === undefined || version === `0.0.0` ? null : version;
})();

// The only way a long-lived tab can learn it's stale: the desktop webview is hidden, not destroyed, and rarely reloads,
// and the bundle only knows what it's running. Beside the bundle, under the build's own base (the app's `/`, the demo's
// `/demo/`), which is where app/appUpdate.ts asks for it. Answered in dev too, so the poll there reads `dev` rather than
// a 404 the browser logs on every load.
//
// `leave` (urgent.json) names the last release whose pages are to be told of this build at once, whatever their reader
// chose: a fix that cannot wait until they are away is shipped with the version it fixes written there. The desktop app's
// own manifest carries the same word (build-desktop.sh).
const buildManifest = (): string => {
    const { leave } = JSON.parse(readFileSync(join(import.meta.dirname, `urgent.json`), `utf8`)) as { leave: string };
    return JSON.stringify({ buildId: BUILD_ID, leave });
};
export const buildStamp = (): Plugin => ({
    name: `intentic-build-stamp`,
    generateBundle() {
        this.emitFile({ type: `asset`, fileName: `build.json`, source: buildManifest() });
    },
    configureServer(server) {
        server.middlewares.use(`${server.config.base}build.json`, (_request, response) => {
            response.setHeader(`content-type`, `application/json`);
            response.end(buildManifest());
        });
    },
});

const DEV_STYLES = `virtual:intentic-dev-styles`;
const RESOLVED_DEV_STYLES = `\0${DEV_STYLES}`;
const EXTENSIONS = fileURLToPath(new URL(`../../_extensions`, import.meta.url));
// Each extension's delivery: a `registry` one is no part of this bundle, and brings its styles in its own.
const deliveries = JSON.parse(readFileSync(join(EXTENSIONS, `delivery.json`), `utf8`)) as Record<string, string>;
const sourceRoots = [
    fileURLToPath(new URL(`./src`, import.meta.url)),
    fileURLToPath(new URL(`../ui/src`, import.meta.url)),
    ...readdirSync(EXTENSIONS, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && deliveries[entry.name] !== `registry`)
        .map((entry) => join(EXTENSIONS, entry.name)),
];

const filesBelow = (root: string): string[] =>
    readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
        const path = resolve(root, entry.name);
        return entry.isDirectory() ? filesBelow(path) : [path];
    });

const devStyleSource = async (
    config: ResolvedConfig,
    resolveImport: (id: string, importer: string) => Promise<string | undefined>,
): Promise<string> => {
    const mainStyle = fileURLToPath(new URL(`./src/styles.css`, import.meta.url));
    const imports = new Map<string, string>([[mainStyle, mainStyle]]);
    const sourceFiles = sourceRoots.flatMap(filesBelow).filter((path) => !/\.(?:test|spec)\./.test(path));

    // Plain style imports (xterm, Vue Flow, markdown editor) aren't reachable from styles.css; pulled directly here.
    for (const path of sourceFiles.filter((candidate) => /\.(?:ts|vue)$/.test(candidate))) {
        const source = readFileSync(path, `utf8`);
        for (const match of source.matchAll(/\bimport\s*(?:\(\s*)?["'`]([^"'`]+\.css)["'`]/g)) {
            const specifier = match[1]!;
            imports.set(specifier.startsWith(`.`) ? resolve(dirname(path), specifier) : specifier, path);
        }
    }

    // Mirrors Vite's optimizer, which already flattens CSS reachable from a package entry (Monaco: ~100 styles).
    const optimized = resolve(config.cacheDir, `deps`);
    if (existsSync(optimized)) {
        for (const path of filesBelow(optimized).filter((candidate) => candidate.endsWith(`.js`))) {
            const source = readFileSync(path, `utf8`);
            for (const match of source.matchAll(/^\s*import\s*["']([^"']+\.css(?:\?[^"']*)?)["'];?/gm)) {
                imports.set(match[1]!, path);
            }
        }
    }

    const resolvedImports = await Promise.all(
        [...imports].map(async ([id, importer]) => (id.startsWith(`/`) ? id : ((await resolveImport(id, importer)) ?? id))),
    );
    const statements = resolvedImports.map((path) => `import ${JSON.stringify(path)};`);
    for (const path of sourceFiles.filter((candidate) => candidate.endsWith(`.vue`))) {
        const source = readFileSync(path, `utf8`);
        const normalized = relative(config.root, path).replaceAll(`\\`, `/`);
        const scope = createHash(`sha256`).update(normalized).digest(`hex`).slice(0, 8);
        let index = 0;
        // Anchored to line starts, so comment prose like "<style scoped>" can't be mistaken for a real block.
        for (const match of source.matchAll(/^<style\b([^>]*)>/gm)) {
            const attributes = match[1] ?? ``;
            const lang = /\blang=["']([^"']+)["']/.exec(attributes)?.[1] ?? `css`;
            const scoped = /(?:^|\s)scoped(?:\s|=|$)/.test(attributes) ? `&scoped=${scope}` : ``;
            statements.push(`import ${JSON.stringify(`${path}?vue&type=style&index=${index}${scoped}&lang.${lang}`)};`);
            index += 1;
        }
    }
    // Drops identical style rewrites Tailwind re-pushes on every save (lib/styleStability.ts).
    // By file, as the imports above: this module has no folder of its own, so a bare name would resolve from the app
    // serving it, and the demo names no @intentic/ui.
    statements.push(
        `import { stabilizeStyleWrites } from ${JSON.stringify(join(repoRoot(import.meta.url), `_editor/ui/src/lib/styleStability.ts`))};`,
    );
    statements.push(`export const installDevStyles = () => stabilizeStyleWrites("style[data-vite-dev-id]");`);
    return statements.join(`\n`);
};

// Dev normally appends one <style> per SFC on first visit to a lazy view, resetting DevTools' Styles editor; this
// serves a stable style-only manifest upfront instead, mirroring how a production build inlines lazy CSS.
const stableDevStyles = (): Plugin => {
    let config: ResolvedConfig;
    return {
        name: `intentic-stable-dev-styles`,
        configResolved(resolved) {
            config = resolved;
        },
        resolveId(id) {
            return id === DEV_STYLES ? RESOLVED_DEV_STYLES : undefined;
        },
        async load(id) {
            if (id !== RESOLVED_DEV_STYLES) {
                return undefined;
            }
            return config.command === `serve`
                ? devStyleSource(config, async (specifier, importer) => (await this.resolve(specifier, importer, { skipSelf: true }))?.id)
                : `export const installDevStyles = () => {};`;
        },
    };
};

// SERVE ONLY: which checkout this dev server serves, and which Intentic conversation started it. The editor mirrors the
// owner's own dev servers onto 47145 and 47146 inside the sandbox, so a page on those ports can be the owner's code
// rather than the worktree an agent just edited; the editor's `editor_build` agent tool (src/shell/agentDevTools.ts)
// reports this so the agent can tell. Every conversation sees its own worktree at the same path, so the path alone
// can't say whose it is: the branch and the starting conversation can. A production build never carries it.
const devSource = (): Plugin => ({
    name: `intentic-dev-source`,
    apply: `serve`,
    config: () => {
        const root = repoRoot(import.meta.url);
        let branch: string | null = null;
        try {
            branch =
                execFileSync(`git`, [`-C`, root, `branch`, `--show-current`], { encoding: `utf8`, stdio: [`ignore`, `pipe`, `ignore`] }).trim() ||
                null;
        } catch {
            // not a git checkout, or no git; the branch stays null, which the tool reports as unknown.
        }
        const source = { root, branch, startedBy: process.env[`INTENTIC_TURN_OWNER`] ?? null, startedAt: new Date().toISOString() };
        return { define: { "import.meta.env.DEV_SOURCE": JSON.stringify(source) } };
    },
});

// SERVE ONLY: the project's JSON as one compact `JSON.parse` with no sourcemap. Vite serves a JSON import as a module its
// own JSON plugin writes, last of all plugins, with no map, so the dev server then attaches a fallback map that carries
// the whole module again, base64 and token by token: the app's English catalog came to 3.3-5 MB per reload, most of it a
// map leading from a string back to the same text, which no debugger has any use for. Written here instead (`load`, as a
// JS module, with an explicitly empty map, which is what tells the server to attach none), it is 0.6 MB: the file
// minus its indentation. Explicitly watch the file: handling `load` skips Vite's filesystem loader, which would watch
// imports outside the app root (the UI and extension catalogs). Without it, new components see cached, older words. A
// query (`?raw`, `?url`, `?inline`) and anything under node_modules are left to Vite, and so is a file that does not
// parse, so its error reads as it always has.
const compactDevJson = (): Plugin => ({
    name: `intentic-compact-dev-json`,
    apply: `serve`,
    enforce: `pre`,
    load(id) {
        const file = /^([^?]+\.json)(?:\?import)?$/.exec(id)?.[1];
        if (file === undefined || file.includes(`/node_modules/`)) {
            return undefined;
        }
        let text: string;
        try {
            text = JSON.stringify(JSON.parse(readFileSync(file, `utf8`)));
        } catch {
            // Vite reads the file itself and reports the parse error in its own words.
            return undefined;
        }
        this.addWatchFile(file);
        return { code: `export default JSON.parse(${JSON.stringify(text)});`, moduleType: `js`, map: { mappings: `` } };
    },
});

// THE DEV SERVER BUNDLES (2026-12-27). Module by module, a page asked it for 5,000 scripts with a source map inside each, 63M
// characters the browser held and an open DevTools read through; bundled it asks for some 25, and a view's code when the
// view is opened. INTENTIC_DEV_UNBUNDLED=1 serves module by module again, for a doubt about which of the two is at fault.
const DEV_BUNDLED = process.env[`INTENTIC_DEV_UNBUNDLED`] !== `1`;

export const MONACO_WORKER = `monaco-editor-core/esm/vs/editor/editor.worker.start.js`;

// SHARED OPTIMIZER CACHE (2026-10-27). Only for a server that does not bundle: one that does pre-bundles nothing, and writes
// nothing here. Vite keeps its pre-bundled dependencies in `<root>/node_modules/.vite` by
// default, and in a sandbox every conversation's node_modules is an overlay of its own over the main tree's: each one
// started from the main tree's stale copy, optimized monaco, mermaid and shiki again, and kept a 57-67 MB copy (118
// overlays held 7.9 GB on 2026-10-26). The cache now lives outside the tree, in a directory named by what its contents
// depend on: the installed lockfile, the config files, the optimizeDeps list, the resolve map and whether Vite's process
// lock is on (`locked`). Two trees with the same inputs share one directory, and a change to any input names a new one,
// so there is no stale cache to clear.
// Every conversation sees its checkout at the same path (/work/intentic), so the absolute and cacheDir-relative paths
// Vite writes into `_metadata.json` and the bundles hold in all of them.
// - `/tmp`, not the home directory: every conversation's mount namespace and the daemon share it, and an agent domain's
//   HOME is its own. INTENTIC_VITE_CACHE moves it.
// - `<key>/node_modules/.vite`, so the URLs the deps are served under (`/@fs/…/node_modules/.vite/deps/x.js`) still
//   read as dependencies to everything that classifies them by path (loadChunk.ts, agentDevTools.ts, perf's coverage).
// - Two servers optimizing the same cold key at once: Vite already writes each run into a `deps_temp_*` directory of
//   its own and renames it into place, but two commits can interleave between its two renames. The first start of a
//   cold key holds a lock until its first commit lands, and a second start waits for it, then reuses what it wrote.
// - A key unused for two weeks is removed by the next start of the same app, or after a day where /tmp is RAM.
//   A running server touches its key every hour, so a key in use never reads as unused.
const CACHE_ROOT = process.env[`INTENTIC_VITE_CACHE`] ?? join(tmpdir(), `intentic-vite`);
const CACHE_UNUSED_MS = 14 * 86_400_000;
// A tmpfs /tmp (a dev PC's WSL distro) holds the cache in RAM, and each pull that moves the lockfile names a new
// 67 MB key: on 2026-11-26 the owner's PC held eleven keys, 728 MB, ten of them stale, after 2.5 days under the
// two-week bound. There a key nobody started or kept running for a day goes. The sandbox's /tmp is on disk.
const CACHE_UNUSED_RAM_MS = 86_400_000;
const TMPFS_MAGIC = 0x01_02_19_94;
const CACHE_TOUCH_MS = 3_600_000;
// How long a cold start may hold the priming lock before a waiter treats it as abandoned.
const PRIMING_STALE_MS = 5 * 60_000;
const PRIMING_POLL_MS = 1_000;

// The installed lockfile Vite itself hashes (pnpm's `node_modules/.pnpm/lock.yaml`: what is installed, not what is
// asked for), else the workspace's pnpm-lock.yaml.
const installedLockfile = (root: string): string => {
    for (const path of [join(root, `node_modules`, `.pnpm`, `lock.yaml`), join(root, `pnpm-lock.yaml`)]) {
        if (existsSync(path)) {
            return readFileSync(path, `utf8`);
        }
    }
    return ``;
};

interface CacheInputs {
    // The config modules whose text shapes the optimizer's output: the app's own config and this file, at least.
    readonly files: readonly string[];
    readonly optimizeDeps: { readonly include: readonly string[] };
    readonly resolve: { readonly alias?: unknown; readonly conditions: readonly string[] };
}

// Vite's CLI adds a plugin for its process lock unless told `--bypass-lock`, and Vite optimizes a cache again when the
// names of the plugins that wrote it differ from its own. Unkeyed, a server with the lock and one without each rebuilt the
// cache the other was serving from (2026-12-24).
const locked = (): boolean => !process.argv.includes(`--bypass-lock`);

/** The content key of a cache: 16 hex digits of a hash over everything listed in CacheInputs, and Vite's own lock. */
const cacheKey = (inputs: CacheInputs, lockfile = installedLockfile(repoRoot(import.meta.url))): string => {
    const hash = createHash(`sha256`).update(lockfile).update(`\0`);
    for (const file of inputs.files) {
        hash.update(file).update(`\0`).update(readFileSync(file, `utf8`)).update(`\0`);
    }
    hash.update(
        JSON.stringify({
            include: inputs.optimizeDeps.include,
            alias: inputs.resolve.alias,
            conditions: inputs.resolve.conditions,
            locked: locked(),
        }),
    );
    return hash.digest(`hex`).slice(0, 16);
};

/** Where an app's optimizer cache lives (`name` is the app: `web`, `demo`), and the root Vite must allow serving from. */
const sharedCache = (name: string, inputs: CacheInputs) => ({
    cacheDir: join(CACHE_ROOT, `${name}-${cacheKey(inputs)}`, `node_modules`, `.vite`),
    root: CACHE_ROOT,
});

// Whoever holds a lock directory, from the `owner` file in it: alive (a signal 0 reaches it) and younger than the stale
// bound, or abandoned.
const lockHeld = (lock: string): boolean => {
    try {
        const entry = lstatSync(lock);
        if (!entry.isDirectory() || Date.now() - entry.mtimeMs > PRIMING_STALE_MS) {
            return false;
        }
        let pid: number;
        try {
            pid = Number(readFileSync(join(lock, `owner`), `utf8`));
        } catch (error) {
            // mkdir claims the lock before its owner is written. A fresh ownerless directory is still being claimed.
            if (errnoCode(error) === "ENOENT") {
                return true;
            }
            throw error;
        }
        if (!Number.isSafeInteger(pid) || pid <= 0) {
            return false;
        }
        process.kill(pid, 0);
        return true;
    } catch {
        // a missing lock, unreadable owner or dead process is not a holder to wait for.
        return false;
    }
};

const takeLock = (lock: string): boolean => {
    try {
        mkdirSync(lock, { mode: 0o755 });
    } catch (error) {
        if (errnoCode(error) !== "EEXIST") {
            throw error;
        }
        if (lockHeld(lock)) {
            return false;
        }
        // Recreate an abandoned entry before writing; rm removes a symlink itself, never the directory it names.
        rmSync(lock, { recursive: true, force: true });
        try {
            mkdirSync(lock, { mode: 0o755 });
        } catch (claimError) {
            if (errnoCode(claimError) === "EEXIST") {
                return false;
            }
            throw claimError;
        }
    }
    try {
        // Other preview processes may read the PID; only its owner may write it.
        writeFileSync(join(lock, `owner`), String(process.pid), { flag: `wx`, mode: 0o644 });
        utimesSync(lock, new Date(), new Date());
        return true;
    } catch (error) {
        rmSync(lock, { recursive: true, force: true });
        throw error;
    }
};

// Keys of the same app nobody has started or kept running for the bound (CACHE_UNUSED_MS, CACHE_UNUSED_RAM_MS on a tmpfs);
// the key in use is touched first, so it is never one.
const pruneUnused = (cacheDir: string): void => {
    const keyDir = resolve(cacheDir, `..`, `..`);
    const prefix = `${keyDir.slice(keyDir.lastIndexOf(`/`) + 1).replace(/-[0-9a-f]+$/u, ``)}-`;
    const unusedMs = statfsSync(keyDir).type === TMPFS_MAGIC ? CACHE_UNUSED_RAM_MS : CACHE_UNUSED_MS;
    for (const entry of readdirSync(dirname(keyDir), { withFileTypes: true })) {
        const path = join(dirname(keyDir), entry.name);
        if (entry.isDirectory() && entry.name.startsWith(prefix) && path !== keyDir && Date.now() - statSync(path).mtimeMs > unusedMs) {
            rmSync(path, { recursive: true, force: true });
        }
    }
};

/**
 * SERVE ONLY, WHERE THE SERVER DOES NOT BUNDLE: the shared cache's housekeeping. A cold key (no `deps/_metadata.json` yet) is primed by one server at a
 * time: the first takes `<key>/priming` and lets go once its first commit lands (or it stops); a second waits for that,
 * at most PRIMING_STALE_MS, and then starts on the primed cache.
 */
const sharedCacheKeeper = (cacheDir: string): Plugin => {
    const metadata = join(cacheDir, `deps`, `_metadata.json`);
    const lock = resolve(cacheDir, `..`, `..`, `priming`);
    let holding = false;
    const release = (): void => {
        if (holding) {
            holding = false;
            rmSync(lock, { recursive: true, force: true });
        }
    };
    return {
        name: `intentic-shared-cache`,
        // Bundling, no server ever fills a key, and the second to start would wait out the first one's lock.
        apply: (_config, { command }) => command === `serve` && !DEV_BUNDLED,
        config: async () => {
            mkdirSync(cacheDir, { recursive: true });
            const keyDir = resolve(cacheDir, `..`, `..`);
            utimesSync(keyDir, new Date(), new Date());
            pruneUnused(cacheDir);
            const deadline = Date.now() + PRIMING_STALE_MS;
            while (!existsSync(metadata) && !(holding = takeLock(lock)) && Date.now() < deadline) {
                await delay(PRIMING_POLL_MS);
            }
            process.once(`exit`, release);
        },
        configureServer: (server) => {
            const keyDir = resolve(cacheDir, `..`, `..`);
            const touch = setInterval(() => {
                try {
                    utimesSync(keyDir, new Date(), new Date());
                } catch (error) {
                    // A key removed under a running server (by hand, or /tmp cleared) is recreated by its next start.
                    // Anything else is said once and the touching stops: thrown from a timer it would end the dev
                    // server, and an untouched key only risks being pruned a day later and optimized again.
                    if (errnoCode(error) !== "ENOENT") {
                        server.config.logger.warn(`intentic-vite: could not keep the optimizer cache marked in use: ${String(error)}`);
                        clearInterval(touch);
                    }
                }
            }, CACHE_TOUCH_MS);
            touch.unref();
            server.httpServer?.once(`close`, () => clearInterval(touch));
            if (!holding) {
                return;
            }
            const poll = setInterval(() => {
                if (existsSync(metadata)) {
                    clearInterval(poll);
                    release();
                }
            }, PRIMING_POLL_MS);
            poll.unref();
            server.httpServer?.once(`close`, () => {
                clearInterval(poll);
                release();
            });
        },
    };
};

/** The cache settings an app's config spreads in: where it lives, the housekeeping plugin, and serving access to it. */
export const sharedCacheConfig = (name: string, inputs: CacheInputs, appRoot: string) => {
    const cache = sharedCache(name, inputs);
    return {
        cacheDir: cache.cacheDir,
        plugin: sharedCacheKeeper(cache.cacheDir),
        // An explicit allow list replaces Vite's default (the workspace root), so that root is named again beside the cache.
        fsAllow: [searchForWorkspaceRoot(appRoot), cache.root],
    };
};

// SERVE ONLY, AND ONLY WHERE THE SERVER BUNDLES: an edit to a component reaches the page as it does module by module. The
// Vue plugin hears of one through Vite's hot-update hook, which bundled dev never calls. Without it a `<style>` edit
// changed nothing on the page (the block is a module of its own, and nothing said it came from that file), and a template
// edit started the component over instead of drawing it again with its state. So the plugin is told here, as Vite would.
const vueEdits = (sfc: Plugin): Plugin => {
    let server: ViteDevServer | undefined;
    const told = sfc.handleHotUpdate;
    const tell = typeof told === `object` ? told.handler : told;
    return {
        name: `intentic-vue-edits`,
        apply: (_config, { command }) => command === `serve` && DEV_BUNDLED,
        configureServer(started) {
            server = started;
        },
        async watchChange(file) {
            if (server !== undefined && file.endsWith(`.vue`) && existsSync(file)) {
                await tell?.call(this as never, { file, server, modules: [], timestamp: Date.now(), read: async () => readFile(file, `utf8`) });
            }
        },
        transform: {
            filter: { id: /\.vue\?vue&type=style&/ },
            handler(_code, id) {
                this.addWatchFile(id.slice(0, id.indexOf(`?`)));
            },
        },
    };
};

// Tailwind makes a source map only under `css.devSourcemap`, and otherwise leaves `map` out of what it returns, which the
// bundling dev server warns of. An empty map says there is none.
const tailwind = (): Plugin[] =>
    tailwindcss().map((plugin) => {
        const { transform } = plugin;
        if (plugin.apply !== `serve` || typeof transform !== `object`) {
            return plugin;
        }
        return {
            ...plugin,
            transform: {
                ...transform,
                async handler(...args) {
                    const result = await transform.handler.apply(this, args);
                    return typeof result === `object` && result !== null && result.map === undefined ? { ...result, map: { mappings: `` } } : result;
                },
            },
        };
    });

const sfc = vue();

export const shared = {
    experimental: { bundledDev: DEV_BUNDLED },
    plugins: [appearance(), sfc, vueEdits(sfc), tailwind(), fileSelectors(), stableDevStyles(), devSource(), compactDevJson()],
    // Every JSON import as one `JSON.parse` of a string, not an object literal with a named export per top-level key.
    // The app's English catalog is 0.75 MB: as 26 named exports it was a 3.25 MB module in dev (the literal plus an
    // inline sourcemap of it) on every reload, and an object literal is slower to parse than JSON in production too.
    // Nothing imports a JSON file's keys by name, which is all `namedExports: false` gives up; both flags are needed,
    // since Vite keeps the named exports (and the literal) while `namedExports` is on.
    json: { namedExports: false, stringify: true },
    // ES workers, since the code highlighter's worker (ui/src/markdown/highlightWorker.ts) loads each grammar as its
    // own chunk on first use, which an IIFE worker cannot split. ASCII for the reason the app's chunks are (vite.config.ts).
    worker: { format: `es` as const, rolldownOptions: { output: { charset: `ascii` as const } } },
    define: {
        "import.meta.env.BUILD_ID": JSON.stringify(BUILD_ID),
        "import.meta.env.BUILD_COMMIT": JSON.stringify(BUILD_COMMIT),
        "import.meta.env.RELEASE": JSON.stringify(RELEASE),
    },
    resolve: {
        // Every workspace package at the source its `@intentic/src` export condition names, as tsc reads it
        // (tsconfig.base.json's customConditions), `suites` runs tests (`--conditions`) and the site's build does: the
        // package's own `exports` is the one list of its subpaths. For @intentic/extension-ui this is no convenience: its
        // published dist is the host bridge, which would have the app ask itself for components it has not provided yet. Through a library's `dist` a build is only
        // as fresh as whatever last compiled it: CI's self-hosted runners keep `dist` between jobs, the desktop job
        // builds no library first, and run 38135375327 failed on exports _tools/constants/dist did not have yet.
        conditions: [`@intentic/src`, ...defaultClientConditions],
    },
    optimizeDeps: {
        // Pre-bundled since each loads via dynamic import from the source-linked ui lib, which the dep optimizer
        // otherwise leaves un-prebundled, so requests 404/504 and highlighting or diagrams silently fail.
        // - shiki/core, shiki/engine/javascript, @shikijs/themes/*, shikiLangDeps: useHighlighter, <Code>, Monaco.
        // - @xyflow/vue, @dagrejs/dagre: DagGraph, lazily imported by graph views.
        // - mermaid: MermaidDiagram, lazily imported on the first document with a diagram.
        // - monaco's editor.worker.start.js: the editor worker's own entry (editorWorker.ts), found only when the first
        //   editor spawns it, which re-optimised and reloaded the dev page under whoever opened a diff first. The demo
        //   names it through @intentic/web instead (MONACO_WORKER), having no monaco of its own.
        // Resolved from the consuming config's root, which is why the demo package repeats this list itself; pnpm
        // doesn't hoist, so its root can't see what it never asked for.
        include: [
            `shiki/core`,
            `shiki/engine/javascript`,
            `@shikijs/themes/light-plus`,
            `@shikijs/themes/dark-plus`,
            `@xyflow/vue`,
            `@dagrejs/dagre`,
            `mermaid`,
            MONACO_WORKER,
            ...shikiLangDeps,
        ],
    },
};
