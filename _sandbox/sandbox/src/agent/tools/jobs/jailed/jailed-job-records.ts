import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { defineDocument } from "../../../../store/evolution/documents.js";
import { openDirectory } from "../../../../store/open-document.js";
import { JobFileSchema } from "../job-file-schema.js";
import { renameRunFile, writeRunFile } from "../run-files.js";
import { JobJailSchema } from "./jail.js";

/* A JAILED JOB'S RECORD, KEPT WHERE ITS JAIL CANNOT WRITE (2026-12-29). A job says what it is in its own dir, and a job in a
   jail has that dir in the jail, the agent's to rewrite: taken back from there after a restart, a job could name another
   conversation to wake, another's session or somebody else's process. So the daemon keeps its own copy of each one beside
   the history volume, with the jail it was started in, and takes jailed jobs back from these alone (jailed-jobs.ts). */

const JailedJobSchema = JobFileSchema.extend({ dir: z.string(), jail: JobJailSchema });
export type JailedJob = z.infer<typeof JailedJobSchema>;

export const jailedJobRecordsDocument = defineDocument({
    root: "history",
    path: "jailed-jobs/",
    // A running command and the processes around it, which no other machine has.
    portability: "derived",
    directory: true,
    schema: JailedJobSchema,
});
const recordsDir = (historyRoot: string): string => join(historyRoot, jailedJobRecordsDocument.path);

/** Writes down a jailed job as it stands; throws when it cannot, as the job's own file does. */
export const rememberJailedJob = (historyRoot: string, job: JailedJob): void => {
    const dir = recordsDir(historyRoot);
    // allow(daemon-sync-io): written with the job's own file and before the tool that filed it answers, a few times per job
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = `${job.id}.json`;
    writeRunFile(dir, `${file}.tmp`, JSON.stringify(job));
    renameRunFile(dir, `${file}.tmp`, file);
};

export const forgetJailedJob = (historyRoot: string, id: string): void => {
    try {
        // allow(daemon-sync-io): one small file, once per job, before anything can file it again
        rmSync(join(recordsDir(historyRoot), `${id}.json`), { force: true });
    } catch {
        // a record left behind names a job the next boot finds ended, and retires.
    }
};

/** Every jailed job on record; one that cannot be read is left out, so its jail is ended like any other left behind. */
export const jailedJobRecords = async (historyRoot: string): Promise<readonly JailedJob[]> =>
    (await openDirectory(jailedJobRecordsDocument, recordsDir(historyRoot)).list()).entries;
