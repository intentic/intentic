import type { StorageReport } from "@intentic/sandbox-contract/schemas/metrics";
import { type Chore, DAY_MS, HOUR_MS } from "../../../chore-clock.js";
import type { DiskStorage } from "../disk-storage.js";

// THE DISK MEASURED WEEKLY (2026-12-22). A scan ran only when a person pressed for one, so what the disk-pressure warning
// named as using the disk, and what the Storage card opened on, was as old as the last press: seven weeks on the sandbox
// holding a third of rog's disk. Once a week, gently (disk-storage.ts GENTLE_PACE), unless a person's own scan already did
// it; never in a start's first hour, when a whole computer's sandboxes come up together after an update.

const WEEK_MS = 7 * DAY_MS;

const lastFinished = ({ scan }: StorageReport): number => scan?.finishedAt ?? 0;

export interface StorageScanChoreDeps {
    // The storage service the routes serve; undefined before they stand.
    readonly storage: () => DiskStorage | undefined;
    readonly now?: () => number;
    readonly upMs?: () => number;
}

export const storageScanChore = ({ storage, now = Date.now, upMs = () => process.uptime() * 1000 }: StorageScanChoreDeps): Chore => ({
    name: "storage-scan",
    // Asked daily, so a scan somebody pressed for moves the next one a week on from it.
    everyMs: DAY_MS,
    when: () => upMs() > HOUR_MS && storage() !== undefined,
    run: async () => {
        const service = storage();
        if (service !== undefined && now() - lastFinished(await service.report()) >= WEEK_MS) {
            await service.scan({ gentle: true });
        }
    },
});
