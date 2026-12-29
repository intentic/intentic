import { briefDuration, sizeLabel } from "@intentic/base/format";

/* HOW FAR THE DOWNLOADS ON THIS RUNNER ARE, FOR EVERY SYNC THAT WAITS ON ONE. A turn's pull may wait on a repository
   another pull, or the background (main-line-follower.ts), is already bringing, so what git says of each is kept here by
   git dir and told to whoever watches it, never only to the call that started it. */

/** What a sync is doing right now, in words that end a sentence; empty when there is nothing to say. */
export type SyncNow = (doing: string) => void;

/** A span for a line of the log: a tenth of a second counts in a sync, until it is long. */
export const spanLabel = (ms: number): string => (ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : briefDuration(Math.round(ms / 1000)));

interface Download {
    readonly repo: string;
    readonly startedAt: number;
    stage: "downloading" | "unpacking";
    percent: number | undefined;
    // What the transfer under way has brought, and what those before it did: a first download is two (first-download.ts).
    bytes: number;
    earlier: number;
    bytesPerSecond: number;
}

// Nothing is said of a download over before this, which is nearly every one of a runner in use.
const SAID_AFTER_MS = 1_500;
// Nor more often than this: git speaks many times a second.
const SAID_EVERY_MS = 2_000;

const UNITS: Readonly<Record<string, number>> = { bytes: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 };
const bytesOf = (amount: string | undefined, unit: string | undefined): number => Number(amount ?? 0) * (UNITS[unit ?? ""] ?? 0);

// `Receiving objects:  45% (155/345), 34.21 MiB | 1.54 MiB/s`, then `Resolving deltas:  30% (12/40)`; a small one is
// unpacked as it comes, and says `Unpacking objects` alone.
const RECEIVING = /^(?:Receiving|Unpacking) objects:\s+(\d+)% \(\d+\/\d+\)(?:, ([\d.]+) (\w+) \| ([\d.]+) (\w+)\/s)?/;
const RESOLVING = /^Resolving deltas:\s+(\d+)%/;

const read = (download: Download, line: string): void => {
    const receiving = RECEIVING.exec(line);
    if (receiving !== null) {
        download.stage = "downloading";
        download.percent = Number(receiving[1]);
        if (receiving[2] !== undefined) {
            const bytes = bytesOf(receiving[2], receiving[3]);
            // Counted down only by the next transfer, which starts from nothing.
            download.earlier += bytes < download.bytes ? download.bytes : 0;
            download.bytes = bytes;
            download.bytesPerSecond = bytesOf(receiving[4], receiving[5]);
        }
        return;
    }
    const resolving = RESOLVING.exec(line);
    if (resolving !== null) {
        download.stage = "unpacking";
        download.percent = Number(resolving[1]);
        download.bytesPerSecond = 0;
    }
};

const named = ({ repo, percent }: Download): string => (percent === undefined ? repo : `${repo} ${percent}%`);

// `downloading intentic 45%, root 80%, 460.0 MB so far at 1.9 MB/s`.
const said = (downloads: readonly Download[]): string => {
    const coming = downloads.filter(({ stage }) => stage === "downloading");
    if (coming.length === 0) {
        return downloads.length === 0 ? "" : `unpacking ${downloads.map(named).join(", ")}`;
    }
    const total = (of: (download: Download) => number): number => coming.reduce((sum, download) => sum + of(download), 0);
    const bytes = total((download) => download.earlier + download.bytes);
    const rate = total((download) => download.bytesPerSecond);
    const far = bytes === 0 ? "" : `, ${sizeLabel(bytes)} so far${rate === 0 ? "" : ` at ${sizeLabel(rate)}/s`}`;
    return `downloading ${coming.map(named).join(", ")}${far}`;
};

// `Updating files:  45% (1201/2670)`, which git says of a checkout once it has taken two seconds.
const UPDATING = /Updating files:\s+(\d+)%/g;

/** How far a checkout is by what git just said, in percent; undefined when it said nothing of it. */
export const filesWritten = (chunk: string): number | undefined => {
    const last = [...chunk.matchAll(UPDATING)].at(-1);
    return last === undefined ? undefined : Number(last[1]);
};

/** `now`, at most every SAID_EVERY_MS and never the same twice; that there is nothing more to say goes at once. */
export const paced = (now: SyncNow): SyncNow => {
    let last = "";
    let saidAt = 0;
    return (doing) => {
        const at = Date.now();
        if (doing === last || (doing !== "" && at - saidAt < SAID_EVERY_MS)) {
            return;
        }
        last = doing;
        saidAt = at;
        now(doing);
    };
};

const downloads = new Map<string, Download>();
const watchers = new Set<() => void>();

const tell = (): void => {
    for (const watcher of watchers) {
        watcher();
    }
};

/** Files a download of `repo` into `gitDir` for whoever watches it: `heard` takes what git says of it, `over` answers how
 *  many bytes came. */
export const noteDownload = (gitDir: string, repo: string): { readonly heard: (chunk: string) => void; readonly over: () => number } => {
    const download: Download = { repo, startedAt: Date.now(), stage: "downloading", percent: undefined, bytes: 0, earlier: 0, bytesPerSecond: 0 };
    downloads.set(gitDir, download);
    return {
        // A line cut between two chunks is read as nothing, and the next one says it again.
        heard: (chunk) => {
            for (const line of chunk.split(/[\r\n]+/)) {
                read(download, line);
            }
            tell();
        },
        over: () => {
            if (downloads.get(gitDir) === download) {
                downloads.delete(gitDir);
            }
            tell();
            return download.earlier + download.bytes;
        },
    };
};

/** Tells `now` how far the downloads into any of `gitDirs` are until stopped, and that they are over if it told of one. */
export const watchDownloads = (gitDirs: readonly string[], now: SyncNow): (() => void) => {
    const say = paced(now);
    const look = (): void => {
        const waited = gitDirs.flatMap((dir) => downloads.get(dir) ?? []);
        say(waited.some(({ startedAt }) => Date.now() - startedAt >= SAID_AFTER_MS) ? said(waited) : "");
    };
    watchers.add(look);
    look();
    return () => {
        watchers.delete(look);
        say("");
    };
};
