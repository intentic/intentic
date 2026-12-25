import { readFileSync } from "node:fs";
import { pidsOf, procFile, sessionOf } from "../../seams/session-processes.js";

/* HOW MUCH MEMORY ONE OFFLOADED LINE HELD (RunnerCommand frames' `peakMemoryMb`). The line runs in a session of its own
   (runner-command.ts), so everything it started, however deep (rustc under cargo, a linker under rustc), shares that
   session id: the resident memory of every process in it, summed and sampled, is what the line held. The peak is what
   the parent plans the next run of the same line by (system/resources/queue/command-peaks.ts), so a workspace-wide build that took
   14 GiB is never again sent to a machine with 8 free. Linux only; elsewhere nothing is measured. */

const SAMPLE_MS = 1_000;

// The kernel's page size, read once from what this very process reports both ways; the common sizes only.
let pageBytes: number | undefined;
const pageSize = (): number => {
    if (pageBytes !== undefined) {
        return pageBytes;
    }
    try {
        const pages = Number(readFileSync("/proc/self/statm", "utf8").split(" ")[1]);
        const ratio = process.memoryUsage.rss() / pages;
        pageBytes = [4096, 16_384, 65_536].reduce((best, size) => (Math.abs(size - ratio) < Math.abs(best - ratio) ? size : best));
    } catch {
        // allow(silent-catch): no procfs means nothing is measured anyway; the usual page size keeps the arithmetic sane
        pageBytes = 4096;
    }
    return pageBytes;
};

// Resident pages in /proc/<pid>/stat, counted after the command name, which may itself hold spaces and parentheses.
const RSS_FIELD = 21;

// The resident bytes of every process in session `sid`; 0 where /proc cannot be read.
const sessionRssBytes = async (sid: number): Promise<number> => {
    let pages = 0;
    for (const pid of await pidsOf("/proc")) {
        const stat = await procFile(`/proc/${String(pid)}/stat`);
        if (sessionOf(stat) === sid) {
            pages += Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[RSS_FIELD]) || 0;
        }
    }
    return pages * pageSize();
};

export interface SessionPeak {
    // Stops sampling and answers the peak in MiB, or undefined if nothing was read.
    readonly stop: () => number | undefined;
}

/** Samples a session's memory until stopped. */
export const watchSessionPeak = (sid: number): SessionPeak => {
    let peak = 0;
    let reading = false;
    const sample = (): void => {
        if (reading) {
            return;
        }
        reading = true;
        void sessionRssBytes(sid)
            .then((bytes) => {
                peak = Math.max(peak, bytes);
            })
            // allow(silent-catch): a sample that cannot be read leaves the peak to the others
            .catch(() => undefined)
            .finally(() => {
                reading = false;
            });
    };
    sample();
    // allow(product-polling): a session's resident memory has no push; sampled only while its offloaded command runs.
    const timer = setInterval(sample, SAMPLE_MS);
    timer.unref();
    return {
        stop: () => {
            clearInterval(timer);
            return peak === 0 ? undefined : Math.round(peak / 1_048_576);
        },
    };
};
