import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { ActivityStore } from "../../../activity/activity-store.js";
import { defineDocument } from "../../../store/evolution/documents.js";
import { openDirectory } from "../../../store/open-document.js";
import { LOST, STATUS_BYTES, STATUS_FILE } from "./job-files.js";
import { jobRunnerPids } from "./job-processes.js";
import { readRunFile, replaceRunFile } from "./run-files.js";

const KeptJobSchema = z.object({
    id: z.string().uuid(),
    conversationId: z.string(),
    label: z.string(),
    dir: z.string(),
    session: z.string(),
});
type KeptJob = z.infer<typeof KeptJobSchema>;

// A kept command cannot safely be replayed after a container loss. Keep enough outside /tmp to name its loss instead.
export const keptJobRecordsDocument = defineDocument({
    root: "history",
    path: "kept-jobs/",
    // Receipts name kept commands lost with container-local capture storage; never replay arbitrary commands.
    portability: "derived",
    directory: true,
    schema: KeptJobSchema,
});
const recordsDir = (historyRoot: string): string => join(historyRoot, keptJobRecordsDocument.path);

// The durable receipt is written before the `keep` tool acknowledges the decision (background-jobs.ts jobWritten).
export const rememberKeptJob = async (historyRoot: string | undefined, job: KeptJob): Promise<void> => {
    if (historyRoot === undefined) {
        return;
    }
    const dir = recordsDir(historyRoot);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = `${job.id}.json`;
    await replaceRunFile(dir, file, JSON.stringify(KeptJobSchema.parse(job)), `${file}.tmp`);
};

export const forgetKeptJob = async (historyRoot: string | undefined, id: string): Promise<void> => {
    if (historyRoot === undefined) {
        return;
    }
    try {
        await rm(join(recordsDir(historyRoot), `${id}.json`), { force: true });
    } catch {
        // a receipt left behind only costs one boot check, which retires it once its job has a status.
    }
};

/** Every kept command's receipt, read before the gate opens; throws for one that cannot be read, so none is retired blind. */
export const keptJobReceipts = async (historyRoot: string): Promise<readonly KeptJob[]> => {
    const { entries, invalid } = await openDirectory(keptJobRecordsDocument, recordsDir(historyRoot)).list();
    if (invalid.length > 0) {
        throw new Error(`kept job receipts could not be read: ${invalid.join(", ")}`);
    }
    return entries;
};

// Whether the command came to an end of its own: a status written for one the restart took down (job-files.ts) says it did
// not, and is all a jailed job leaves, whose capture storage is on the history volume and outlives the container.
const endedByItself = async (dir: string): Promise<boolean> => {
    try {
        return (await readRunFile(dir, STATUS_FILE, STATUS_BYTES)).text.trim() !== LOST;
    } catch {
        // no status, or no capture dir left to hold one.
        return false;
    }
};

/** Boot recovery reports each lost kept command in Activity before retiring its receipt. */
export const reportLostKeptJobs = async (historyRoot: string, left: readonly KeptJob[], activity: Pick<ActivityStore, "append">, procRoot = "/proc"): Promise<void> => {
    const store = openDirectory(keptJobRecordsDocument, recordsDir(historyRoot));
    const alive = await jobRunnerPids(left.map((job) => job.dir), procRoot);
    for (const job of left) {
        if (alive.has(job.dir)) {
            continue;
        }
        // A normal recorded exit is not a restart loss. Missing capture storage is, even though no status survived.
        if (!(await endedByItself(job.dir))) {
            await activity.append({
                direction: "system",
                type: "job.lost",
                conversationId: job.conversationId,
                content: `Kept job "${job.label}" did not survive the sandbox restart. Start it again if it is still needed.`,
            });
        }
        await store.remove(job.id);
    }
};
