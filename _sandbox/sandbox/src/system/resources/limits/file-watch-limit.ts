import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { startPeriodic } from "@intentic/base/async";
import type { Logger } from "pino";
import { type Activity, whileActive } from "../../../seams/gates/activity.js";

/* WHEN THE COMPUTER HAS NO FILE WATCHES LEFT (2026-12-31). The kernel counts them per user, and root in every sandbox of a
   computer is one user to it, so they share its limits: 128 inotify instances on a stock Linux, which a dozen sandboxes
   with their dev servers use up. What starts after that gets "too many open files", or never sees a file change, and
   nothing inside a sandbox can raise the limit. ic does on the computer (_hosts/ic/src/sandbox/file_watches.blood), and
   this says so to the owner when it has not. It is asked by opening one more and closing it, every ten minutes and only
   while somebody is served: a daemon at rest starts nothing that would want one. */

const EVERY_MS = 10 * 60_000;

const LIMITS = "/proc/sys/fs/inotify";

// The two ways out of watches, by the errno a new one is refused with, and what ic raises each to.
const SPENT = {
    EMFILE: { name: "max_user_instances", to: 8192, what: "programs watching files" },
    ENOSPC: { name: "max_user_watches", to: 1_048_576, what: "watched files and folders" },
} as const;

type Refusal = keyof typeof SPENT;

// A thread of its own, because one loop shares one instance among all its watches: the daemon's own loop opened its one
// at boot and would never be refused another. EMFILE is also what a process at its limit of open files gets, which has
// nothing to do with the computer's: one that cannot open a file either says nothing.
const PROBE = `
const { closeSync, openSync, watch } = require("node:fs");
let said = "";
try {
    watch("/", () => undefined).close();
} catch (error) {
    said = error.code;
    if (said === "EMFILE") {
        try { closeSync(openSync("/dev/null", "r")); } catch { said = ""; }
    }
}
require("node:worker_threads").parentPort.postMessage(said);
`;

/** What one more file watch is refused with, or `undefined` when it is not. */
export const probeFileWatch = async (): Promise<string | undefined> => {
    const worker = new Worker(PROBE, { eval: true, name: "file-watch-probe" });
    try {
        const [said] = (await once(worker, "message")) as [string];
        return said === "" ? undefined : said;
    } finally {
        await worker.terminate();
    }
};

export interface SpentWatches {
    readonly limit: string;
    readonly allowed: number | undefined;
    readonly said: string;
}

/** What the owner reads. Pure. */
const spentWatches = (refusal: Refusal, allowed: number | undefined): SpentWatches => {
    const { name, to, what } = SPENT[refusal];
    const limit = `fs.inotify.${name}`;
    const count = allowed === undefined ? "for" : `of ${allowed.toLocaleString("en-US")}`;
    return {
        limit,
        allowed,
        said: `The computer this sandbox runs on has reached its limit ${count} ${what} (${limit}), which all its sandboxes share. Dev servers and other programs started here now may fail, or not notice changed files. To raise it, run this on that computer: sudo sysctl -w ${limit}=${to}`,
    };
};

export interface FileWatchCheckDeps {
    readonly tell: (spent: SpentWatches) => Promise<void>;
    readonly logger: Pick<Logger, "warn">;
    /** Whether anything is being done here that could want a file watched (bootstrap/activity/daemon-activity.ts). */
    readonly busy: Activity;
    readonly now?: () => number;
    readonly probe?: () => Promise<string | undefined>;
    readonly read?: (path: string) => Promise<string>;
}

export interface FileWatchCheck {
    readonly look: () => Promise<void>;
    readonly stop: () => void;
}

const isRefusal = (code: string | undefined): code is Refusal => code !== undefined && Object.hasOwn(SPENT, code);

export const startFileWatchCheck = (deps: FileWatchCheckDeps): FileWatchCheck => {
    const read = deps.read ?? ((path) => readFile(path, "utf8"));
    // What was last told, so one shortage is said once: it is said again after watches were to be had in between.
    let told: Refusal | undefined;
    const now = deps.now ?? Date.now;
    let lookedAt = Number.NEGATIVE_INFINITY;

    const look = async (): Promise<void> => {
        lookedAt = now();
        try {
            const refused = await (deps.probe ?? probeFileWatch)();
            if (!isRefusal(refused)) {
                told = undefined;
                return;
            }
            if (told === refused) {
                return;
            }
            told = refused;
            const allowed = Number((await read(`${LIMITS}/${SPENT[refused].name}`).catch(() => "")).trim());
            await deps.tell(spentWatches(refused, Number.isInteger(allowed) && allowed > 0 ? allowed : undefined));
        } catch (error) {
            deps.logger.warn({ err: error }, "file watches: could not look whether the computer has any left");
        }
    };

    const stop = whileActive(deps.busy, () => {
        // The first look waits out what is left of the ten minutes: turns come and go far more often than a computer runs out.
        // allow(product-polling): the limit is counted across every sandbox of the computer, and nothing tells one of them when another takes the last; only while somebody is served.
        const looks = startPeriodic({ warmupMs: Math.max(0, lookedAt + EVERY_MS - now()), everyMs: EVERY_MS, run: look });
        return looks.dispose;
    });
    return { look, stop };
};
