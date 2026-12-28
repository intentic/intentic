import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { within } from "@intentic/base/async";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import { statePath } from "../../state-paths.js";
import { untilReady, watchEntry } from "../events/until-ready.js";

/* PROTECTED VIDEO (Netflix, Spotify, most sites that rent films) is played by Google's decoder, Widevine, which is not ours
   to hand out. Playwright's browser has it inside. Our own build is to get it from Google, and like every "for testing" build
   it keeps its components as they are until it is told otherwise. What a profile fetches it plays only from its next start.
   So it is fetched once for the whole sandbox, by a browser without a window on a profile made for that, and every profile is
   told where it is before it starts. */

// Google's id for it.
const WIDEVINE = "oimompecagnajdejgnnjijobebaeigek";
// The file in a profile that says which folder has it, `{"Path": "/…/4.10.3112.0"}`; read as the browser starts.
const HINT = "WidevineCdm/latest-component-updated-widevine-cdm";
const VERSION = /^\d+(\.\d+)+$/;

// How long a copy is used before Google is asked for a newer one. Sites turn away a decoder that is years old.
const FRESH_MS = 30 * 24 * 3_600_000;
// It took 4 seconds (2026-12-28). A browser about to open waits this long for the sandbox's first copy, once.
const WAIT_MS = 10_000;
const FETCH_MS = 60_000;
// After a fetch that failed (no network, a Google that said no), before the next browser tries again.
const RETRY_MS = 3_600_000;

const HintSchema = z.object({ Path: z.string() });

type Warn = (fields: Record<string, unknown>, message: string) => void;
/** Fetches the decoder into a new folder `<version>` somewhere under `dir`, and answers that folder. */
export type FetchDecoder = (dir: string, executablePath: string) => Promise<string>;

// Beside the profiles, and dot-prefixed out of the account-id namespace like the fingerprint seed.
const copiesDir = (root: string): string => statePath(root, ".intentic/local/browser/", ".widevine");

const copiesIn = async (dir: string): Promise<string[]> =>
    ((await readdir(dir).catch(undefinedIfMissing)) ?? []).filter((name) => VERSION.test(name)).toSorted((a, b) => b.localeCompare(a, "en", { numeric: true }));

const fetchWithBrowser: FetchDecoder = async (dir, executablePath) => {
    const { chromium } = await import("playwright");
    const hint = join(dir, HINT);
    await mkdir(dirname(hint));
    await writeFile(join(dir, "Local State"), JSON.stringify({ component_updates: { component_updates_enabled: true } }));
    const browser = await chromium.launchPersistentContext(dir, { headless: true, executablePath, ignoreDefaultArgs: ["--disable-component-update"] });
    try {
        const page = browser.pages()[0] ?? (await browser.newPage());
        // Its own page of components, whose "Check for update" sends this.
        await page.goto("chrome://components");
        await page.evaluate(`chrome.send("checkUpdate", ["${WIDEVINE}"])`);
        const there = await untilReady({ check: () => pathExists(hint), watch: (changed) => watchEntry(hint, changed), timeoutMs: FETCH_MS });
        if (!there) {
            throw new Error("the browser did not get it from Google");
        }
    } finally {
        await browser.close();
    }
    const fetched = parseJsonWith(await readFile(hint, "utf8"), HintSchema)?.Path;
    if (fetched === undefined) {
        throw new Error("the browser did not say where it put it");
    }
    return fetched;
};

const fetchCopy = async (root: string, executablePath: string, fetcher: FetchDecoder): Promise<void> => {
    const copies = copiesDir(root);
    await mkdir(copies, { recursive: true });
    const scratch = await mkdtemp(join(copies, ".fetching-"));
    try {
        const fetched = await fetcher(scratch, executablePath);
        const version = basename(fetched);
        const copy = join(copies, version);
        if (!(await pathExists(copy))) {
            await rename(fetched, copy);
        }
        // When Google was last asked, whatever it answered.
        const now = new Date();
        await utimes(copy, now, now);
        // A browser still open has the older one loaded already.
        await Promise.all((await copiesIn(copies)).filter((name) => name !== version).map((name) => rm(join(copies, name), { recursive: true, force: true })));
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
};

// One fetch at a time and, after one that failed, none for a while. A sandbox has one root, and so one of each.
let fetching: Promise<void> | undefined;
let failedAt = Number.NEGATIVE_INFINITY;

const fetchOnce = (root: string, executablePath: string, fetcher: FetchDecoder, warn: Warn | undefined): Promise<void> => {
    if (fetching === undefined && Date.now() - failedAt > RETRY_MS) {
        fetching = fetchCopy(root, executablePath, fetcher)
            .catch((error: unknown) => {
                failedAt = Date.now();
                warn?.({ error: errorMessage(error) }, "protected video: could not fetch Google's decoder");
            })
            .finally(() => {
                fetching = undefined;
            });
    }
    return fetching ?? Promise.resolve();
};

/**
 * Tells the profile in `userDataDir`, whose browser is about to start, where the sandbox's copy of the decoder is, fetching
 * one first if there is none. Never a reason for a browser not to open: without a copy, protected video does not play.
 */
export const readyProtectedVideo = async (
    root: string,
    userDataDir: string,
    executablePath: string,
    { warn, fetcher = fetchWithBrowser }: { readonly warn?: Warn; readonly fetcher?: FetchDecoder } = {},
): Promise<void> => {
    if (await pathExists(join(dirname(executablePath), "WidevineCdm"))) {
        return;
    }
    try {
        const copies = copiesDir(root);
        let [version] = await copiesIn(copies);
        if (version === undefined) {
            await within(fetchOnce(root, executablePath, fetcher, warn), WAIT_MS, undefined);
            [version] = await copiesIn(copies);
        } else if (Date.now() - (await stat(join(copies, version))).mtimeMs > FRESH_MS) {
            void fetchOnce(root, executablePath, fetcher, warn);
        }
        if (version === undefined) {
            return;
        }
        const hint = join(userDataDir, HINT);
        await mkdir(dirname(hint), { recursive: true });
        await writeFile(hint, JSON.stringify({ Path: join(copies, version) }));
    } catch (error) {
        warn?.({ error: errorMessage(error) }, "protected video: could not tell a profile where the decoder is");
    }
};
