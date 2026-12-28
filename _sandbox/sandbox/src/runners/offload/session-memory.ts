import { listPids, procUnits } from "../../system/resources/process-scan.js";
import { readStats } from "../../system/resources/proc/proc-table.js";

/* HOW MUCH MEMORY ONE OFFLOADED LINE HELD (RunnerCommand frames' `peakMemoryMb`). The line runs in a session of its own
   (runner-command.ts), so everything it started, however deep (rustc under cargo, a linker under rustc), shares that
   session id: the resident memory of every process in it, summed and sampled, is what the line held. The peak is what
   the parent plans the next run of the same line by (system/resources/queue/command-peaks.ts), so a workspace-wide build that took
   14 GiB is never again sent to a machine with 8 free. Linux only; elsewhere nothing is measured. */

const SAMPLE_MS = 1_000;

const sessionRssBytes = async (sid: number): Promise<number> => {
    const stats = await readStats(await listPids());
    let pages = 0;
    for (const stat of stats.values()) {
        if (stat.session === sid) {
            pages += stat.rssPages ?? 0;
        }
    }
    return pages * (await procUnits()).pageBytes;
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
            // a sample that cannot be read leaves the peak to the others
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
