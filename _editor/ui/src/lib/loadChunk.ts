// The one answer to a lazy chunk that will not load. A dead chunk means a redeploy (or Vite re-optimizing deps under a
// live tab) happened: this window's asset names are gone, and the fix is the reload the reader would do by hand.
// Matched on message wording across runtimes, not error class, since a coding bug also throws TypeError, or on a stack
// that shows the page running two generations of the dev server's dependency bundle (below). One reload per destination
// per few minutes: a chunk that is still missing after the reload (an edge that cached its 404, 2026-10-27) then fails
// where the reader can see it instead of reloading the page every second, and a redeploy minutes later still gets its own
// reload. Other chunks loading says nothing about the one that failed, so it never re-arms the reload: that is what
// turned one cached 404 into an endless loop on /sandbox, the shell's chunk loading fine before every failed preload.
// The reload also asks the server again, past the browser's cache, for every file this page was refused: a 404 the
// browser kept (served "immutable" for a year, as that one was) would otherwise answer the reload too, however fixed the
// server is by then.

import { regionWaits } from "../components/feedback/regionsOut";
import { noteReload } from "./reloadReason";

const CHUNK_RELOADED_KEY = `intentic.chunkReloaded`;
// How long a destination's reload stays spent. Longer than any reload takes to come back and fail again; shorter than the
// gap between two deploys a reader would sit through on the same page.
const RELOAD_SPENT_MS = 5 * 60_000;
const STALE_CHUNK_MESSAGE =
    /error loading dynamically imported module|failed to fetch dynamically imported module|importing a module script failed|unable to preload css/i;

// One pre-bundled dependency as the dev server names it: its file under `.vite/deps` and the optimizer generation it
// belongs to.
const DEP_GENERATION = /\/\.vite\/deps\/([^?\s:)]+)\?v=([0-9a-f]+)/g;

// The same failure that did not fail to load. Vite re-bundling its dependencies under a live dev tab moves them to a new
// `?v=` hash; a module this tab first imports afterwards loads fine, against the NEW bundle, while everything already
// running holds the old one. The page then runs two copies of a dependency (two Vues: a component from one rendered by
// the other finds no current instance and throws on its first slot), and the error's stack is the only place both show:
// one file under two hashes. Never true in a production build, whose chunks carry no `?v=`.
const mixesDepGenerations = (stack: string): boolean => {
    const seen = new Map<string, string>();
    for (const [, file, generation] of stack.matchAll(DEP_GENERATION)) {
        if (file === undefined || generation === undefined) {
            continue;
        }
        const known = seen.get(file);
        if (known !== undefined && known !== generation) {
            return true;
        }
        seen.set(file, generation);
    }
    return false;
};

export const isStaleChunkError = (error: unknown): boolean =>
    STALE_CHUNK_MESSAGE.test(String(error)) || (error instanceof Error && error.stack !== undefined && mixesDepGenerations(error.stack));

const here = (): string => `${location.pathname}${location.search}`;

// The longest a reload waits on the refetches below; past it the page reloads with whatever they managed.
const REFETCH_WAIT_MS = 3_000;
const BUILD_FILE = /\.(?:m?js|css)(?:\?|$)/;
const ERROR_URL = /https?:\/\/[^\s"'()]+/;

/** What Resource Timing says about the build asset whose load just failed. */
export interface ChunkAssetStatus {
    /** A same-origin script/stylesheet returned 404 or 410 (origin answered, chunk hash is gone). */
    readonly hasMissingAsset: boolean;
    /** A same-origin script/stylesheet failed at the network (0) or with an outage status (500, 502–599). */
    readonly hasOutageAsset: boolean;
}

/** What `loadChunk` should do after a chunk fetch failed. */
export type ChunkReloadDecision = `reload` | `retry` | `skip`;

/**
 * Origin-aware guard registered by the app so an outage on the editor's host never triggers pointless reloads into the
 * same cached shell. Without one (tests, standalone kit consumers), a stale-chunk error reloads as before unless the
 * browser itself reports offline.
 */
export interface ChunkReloadGuard {
    /** Synchronous fast-path check for sync callers (`vite:preloadError`, `recoverStaleChunk`). */
    readonly allowSync?: () => boolean;
    /** Async check for `loadChunk` / `recoverStaleChunkChecked` before replacing the page. */
    readonly check?: (status: ChunkAssetStatus) => Promise<ChunkReloadDecision>;
}

// one chunk-recovery guard per document, registered at boot by the host app
let reloadGuard: ChunkReloadGuard | undefined;

/** Registers (or clears) the origin-health guard consulted before a failed chunk reloads the window. */
export const setChunkReloadGuard = (guard: ChunkReloadGuard | undefined): void => {
    reloadGuard = guard;
};

const isOutageHttpStatus = (status: number): boolean => status === 0 || status === 500 || (status >= 502 && status <= 599);

const errorAssetUrl = (error: unknown): string | undefined => {
    if (error === undefined) {
        return undefined;
    }
    const match = ERROR_URL.exec(String(error));
    return match?.[0].replace(/[.,;)]+$/, ``);
};

// Inspects Resource Timing for the failed asset (named in the error when available, else the latest non-2xx/3xx build
// file on this origin). Engines without `responseStatus` (Firefox) answer both false so an async guard can probe.
const assetStatusOf = (error?: unknown): ChunkAssetStatus => {
    try {
        const originPrefix = `${location.origin}/`;
        const entries = performance.getEntriesByType(`resource`).filter((entry) => entry.name.startsWith(originPrefix) && BUILD_FILE.test(entry.name));
        const named = errorAssetUrl(error);
        const target =
            named !== undefined && named.startsWith(originPrefix) && BUILD_FILE.test(named)
                ? entries.findLast((entry) => entry.name === named)
                : entries.findLast((entry) => {
                      // SAFETY: entries of type `resource` are PerformanceResourceTiming; `responseStatus` is still read as optional.
                      const status = (entry as PerformanceResourceTiming).responseStatus as number | undefined;
                      return status !== undefined && (status === 0 || status >= 400);
                  });
        // SAFETY: as above.
        const status = (target as PerformanceResourceTiming | undefined)?.responseStatus as number | undefined;
        if (status === undefined) {
            return { hasMissingAsset: false, hasOutageAsset: false };
        }
        return { hasMissingAsset: status === 404 || status === 410, hasOutageAsset: isOutageHttpStatus(status) };
    } catch {
        // no Resource Timing means no status evidence; the guard decides without it
        return { hasMissingAsset: false, hasOutageAsset: false };
    }
};

// This origin's scripts and stylesheets the page was refused, as Resource Timing saw them: it reports a refusal the
// browser answered from its own cache too, and it names the dependency that failed, where an import's error names only
// the chunk that was asked for. Engines without `responseStatus` (Firefox) report nothing here and just reload.
const refusedFiles = (): readonly string[] => {
    try {
        const urls = performance.getEntriesByType(`resource`).flatMap((entry) => {
            // SAFETY: entries of type `resource` are PerformanceResourceTiming; `responseStatus` is still read as optional.
            const status = (entry as PerformanceResourceTiming).responseStatus as number | undefined;
            return status !== undefined && status >= 400 && entry.name.startsWith(`${location.origin}/`) && BUILD_FILE.test(entry.name)
                ? [entry.name]
                : [];
        });
        return [...new Set(urls)];
    } catch {
        // no Resource Timing means nothing to refetch, and the reload goes ahead as it would have
        return [];
    }
};

// `cache: reload` goes to the server and stores what it answers, replacing the refusal the browser kept.
const refetch = (urls: readonly string[]): Promise<void> => {
    const asked = Promise.all(
        urls.map((url) =>
            fetch(url, { cache: `reload` }).then(
                () => undefined,
                () => undefined,
            ),
        ),
    );
    return Promise.race([asked.then(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, REFETCH_WAIT_MS))]);
};

// Whether this destination's reload started within RELOAD_SPENT_MS; the note is `<at>\n<target>`.
const reloadedRecently = (target: string): boolean => {
    const note = sessionStorage.getItem(CHUNK_RELOADED_KEY);
    if (note === null) {
        return false;
    }
    const split = note.indexOf(`\n`);
    const at = Number(note.slice(0, split));
    return split !== -1 && note.slice(split + 1) === target && Date.now() - at < RELOAD_SPENT_MS;
};

// How much of the refused list a report carries: enough for the handful a broken deploy leaves.
const REFUSED_REPORT_CHARS = 1_000;

const executeReload = (target: string): boolean => {
    try {
        if (reloadedRecently(target)) {
            return false;
        }
        sessionStorage.setItem(CHUNK_RELOADED_KEY, `${Date.now()}\n${target}`);
    } catch {
        // storage access may be blocked in sandboxed contexts or private windows
        return false;
    }
    const refused = refusedFiles();
    const details = refused.length === 0 ? { target } : { target, refused: refused.join(` `).slice(0, REFUSED_REPORT_CHARS) };
    if (!noteReload(`stale-chunk`, details)) {
        // No reload from here, but the one the reader makes by hand then finds fresh copies of what this page was refused.
        if (refused.length > 0) {
            void refetch(refused);
        }
        return false;
    }
    if (refused.length === 0) {
        location.assign(target);
    } else {
        void refetch(refused).then(() => location.assign(target));
    }
    return true;
};

/**
 * Reloads onto `target` (the page the reader is on by default), unless this browser is offline, the registered guard
 * says the origin is unreachable, this destination had its reload in the last few minutes, or the tab has spent its
 * budget of reloads nobody pressed for (reloadReason.ts).
 */
export const recoverStaleChunk = (target: string = here()): boolean => {
    if (globalThis.navigator?.onLine === false) {
        return false;
    }
    if (reloadGuard !== undefined) {
        if (reloadGuard.allowSync?.() === false) {
            return false;
        }
        const status = assetStatusOf();
        if (status.hasOutageAsset && !status.hasMissingAsset) {
            return false;
        }
    }
    return executeReload(target);
};

/**
 * Async counterpart of `recoverStaleChunk` for callers that can wait on the origin check (such as `router.onError`):
 * consults `reloadGuard.check` before reloading so an outage on the editor's host never reloads the tab into the same
 * cached shell.
 */
export const recoverStaleChunkChecked = async (target: string = here(), error?: unknown): Promise<boolean> => {
    if (globalThis.navigator?.onLine === false) {
        return false;
    }
    if (reloadGuard?.check !== undefined) {
        const verdict = await reloadGuard.check(assetStatusOf(error));
        return verdict === `reload` ? executeReload(target) : false;
    }
    return recoverStaleChunk(target);
};

// Lazy code asked for by something on screen and not here yet. Nothing need be drawn for it (an async component with no
// loading state draws nothing), so whoever must know the page is still arriving asks here (web's shell/agentPage.ts).
let loading = 0;

/** How many lazy chunks are on their way. */
export const chunksLoading = (): number => loading;

/**
 * Loads a lazy chunk. A dead one reloads the page once onto `target` (where the reader is, by default) and the promise
 * then never settles: the page is being replaced, so the caller keeps showing what it showed while loading instead of
 * flashing an error. When the browser is offline or the registered guard says the editor's origin is unreachable, no
 * reload is attempted and the error rejects cleanly so the view can show an offline notice instead. Any other failure,
 * or a dead chunk whose reload is spent or refused, rejects as it came. Never cache a rejected `loadChunk` for the life
 * of the tab: a later call is what retries.
 */
export const loadChunk = async <T>(load: () => Promise<T>, target?: string): Promise<T> => {
    loading += 1;
    // A turn onto the screen that asked for it is held for it (../motion/turn.ts).
    const code = {};
    regionWaits(code, true);
    try {
        return await load();
    } catch (error) {
        if (!isStaleChunkError(error) || globalThis.navigator?.onLine === false) {
            throw error;
        }
        if (reloadGuard?.check !== undefined) {
            const verdict = await reloadGuard.check(assetStatusOf(error));
            if (verdict === `skip`) {
                throw error;
            }
            if (verdict === `retry`) {
                return await load();
            }
            if (executeReload(target ?? here())) {
                return new Promise<T>(() => undefined);
            }
            throw error;
        }
        if (recoverStaleChunk(target)) {
            return new Promise<T>(() => undefined);
        }
        throw error;
    } finally {
        loading -= 1;
        regionWaits(code, false);
    }
};

/**
 * The safety net under every import no caller wrapped: Vite reports a failed preload of a dynamic import's
 * dependencies as `vite:preloadError` on `window`. Answered with the same one reload per destination; when that reload
 * goes ahead the event is cancelled, so the import does not also throw into a page that is leaving.
 */
export const installChunkRecovery = (target: Window = window): void => {
    target.addEventListener(`vite:preloadError`, (event) => {
        if (recoverStaleChunk()) {
            event.preventDefault();
        }
    });
};
