import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { writeFileAtomic } from "@intentic/base/fs";
import { CopyJobItemSchema, CopyJobSchema } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { z } from "zod";
import { nativeAead } from "../../../s2s/native-cipher.js";
import { statePath } from "../../../state-paths.js";
import { defineDocument } from "../../../store/evolution/documents.js";
import { openDirectory } from "../../../store/open-document.js";
import type { Volume } from "./bring.js";
import { LinkSchema } from "./link.js";

/* A COPY ON THE DISK, so it goes on after a restart where it was:
 *   /history/copies/jobs/<job>.json          the job and where each item stands
 *   /history/copies/items/<job>/<n>/         item n on the history volume: `stage/`, `keep/` (what it replaced), `parts`,
 *                                            and its two notes, `document` and `undo`
 *   .intentic/local/copies/<job>/<n>/        the same on the workspace volume, so what is staged there is renamed into place
 * The notes hold what a kind says to itself, which for a secret or a connection is its value: they are sealed under a key
 * of their own in the auth root, and nothing of them is ever in the job file, a log line or an error. */

const JobItemSchema = CopyJobItemSchema.pick({
    id: true,
    kind: true,
    label: true,
    mark: true,
    phase: true,
    error: true,
    next: true,
    undoable: true,
    app: true,
}).extend({
    // The expandable item it was found inside.
    of: z.string().optional(),
    // What is here under its name goes, as whoever started it said.
    replaces: z.boolean().optional(),
    // It brings steps to the image, as the plan said to whoever started it.
    buildSteps: z.boolean().optional(),
    // What the source said it weighs, until its index says it exactly.
    bytes: z.number().optional(),
    // Where it stands beyond its phase, for the run after a restart: everything is here (`staged`), and being put back.
    staged: z.boolean().optional(),
    trees: z.array(z.object({ name: z.string(), onto: z.enum(["workspace", "history"]) })).optional(),
    undoing: z.boolean().optional(),
    // In which order the items went in, which undoing goes back through.
    order: z.number().optional(),
    // It could not be put in place and is tried once more after the others: how many had gone in by then.
    again: z.number().optional(),
});
export type StoredItem = z.infer<typeof JobItemSchema>;

const StoredJobSchema = CopyJobSchema.pick({ from: true, phase: true, note: true, startedAt: true, updatedAt: true, endedAt: true }).extend({
    link: LinkSchema,
    credentials: z.boolean(),
    // Whether the source knows of it (`begin` was answered), and that it was told it ended.
    begun: z.boolean().optional(),
    told: z.boolean().optional(),
    // Kinds whose shared step still has to run (`settle`).
    unsettled: z.array(z.string()).optional(),
    items: z.array(JobItemSchema),
});
export type StoredJob = z.infer<typeof StoredJobSchema>;

export const copyJobsDocument = defineDocument({
    root: "history",
    path: "copies/jobs/",
    // A copy under way belongs to the sandbox it lands in; what it brought travels as itself.
    portability: "derived",
    directory: true,
    schema: StoredJobSchema,
});

export type NoteName = "document" | "undo";

export interface JobStore {
    readonly list: () => Promise<readonly (StoredJob & { readonly id: string })[]>;
    readonly write: (id: string, job: StoredJob) => Promise<void>;
    // The job with everything it staged and kept.
    readonly remove: (id: string) => Promise<void>;
    readonly folder: (job: string, item: number, volume: Volume) => string;
    readonly note: (job: string, item: number, name: NoteName, value: unknown) => Promise<void>;
    readonly readNote: (job: string, item: number, name: NoteName) => Promise<unknown>;
    // What an item staged: gone once it is in place or given up.
    readonly dropStage: (job: string, item: number) => Promise<void>;
}

export interface JobStoreDeps {
    readonly historyRoot: string;
    readonly workspaceRoot: string;
    readonly key: () => Promise<Uint8Array>;
}

const NONCE_BYTES = 12;

export const openJobStore = ({ historyRoot, workspaceRoot, key }: JobStoreDeps): JobStore => {
    const jobs = openDirectory(copyJobsDocument, join(historyRoot, copyJobsDocument.path));
    const roots = { history: join(historyRoot, "copies/items"), workspace: statePath(workspaceRoot, ".intentic/local/copies/") } as const;
    const folder: JobStore["folder"] = (job, item, volume) => join(roots[volume], job, String(item));
    // The place is in the seal, so one item's note never reads as another's.
    const about = (job: string, item: number, name: NoteName): Uint8Array => Buffer.from(`intentic-copy/1 note\0${job}\0${item}\0${name}`);
    return {
        folder,
        list: async () => (await jobs.list()).entries,
        write: async (id, job) => jobs.write(id, job),
        remove: async (id) => {
            // The files first: a job without them is put away again, files without their job are nobody's.
            await Promise.all(Object.values(roots).map(async (root) => rm(join(root, id), { recursive: true, force: true })));
            await jobs.remove(id);
        },
        note: async (job, item, name, value) => {
            const nonce = randomBytes(NONCE_BYTES);
            const sealed = nativeAead(await key(), nonce, about(job, item, name)).encrypt(Buffer.from(JSON.stringify(value ?? null)));
            const at = folder(job, item, "history");
            await mkdir(at, { recursive: true, mode: 0o700 });
            await writeFileAtomic(join(at, name), Buffer.concat([nonce, sealed]), 0o600);
        },
        readNote: async (job, item, name) => {
            const bytes = await readFile(join(folder(job, item, "history"), name)).catch(undefinedIfMissing);
            if (bytes === undefined) {
                return undefined;
            }
            const plain = nativeAead(await key(), bytes.subarray(0, NONCE_BYTES), about(job, item, name)).decrypt(bytes.subarray(NONCE_BYTES));
            return JSON.parse(Buffer.from(plain).toString("utf8"));
        },
        dropStage: async (job, item) => {
            await rm(join(folder(job, item, "workspace"), "stage"), { recursive: true, force: true });
            await rm(join(folder(job, item, "workspace"), "parts"), { force: true });
            await rm(join(folder(job, item, "history"), "stage"), { recursive: true, force: true });
            await rm(join(folder(job, item, "history"), "parts"), { force: true });
            await rm(join(folder(job, item, "history"), "document"), { force: true });
        },
    };
};
