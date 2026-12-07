// app-state: restore points of the sandbox's app state (browser profiles, app settings and data), taken before agent
// turns so a turn that wrecks a profile can be undone. The daemon's app-state/ module implements them.
import { z } from "zod";

export const AppStateTriggerSchema = z
    .enum(["turn", "manual", "restore", "schedule"])
    .describe(
        "What took it: `turn` before an agent turn, `manual` on request, `restore` just before a restore replaced the state (so the restore can be undone too), `schedule` the periodic one that also catches the owner's own changes between turns.",
    );
export type AppStateTrigger = z.infer<typeof AppStateTriggerSchema>;

export const AppStateRootSchema = z.object({
    id: z.string().describe("The root's name, as `--only` and `roots` take it."),
    path: z.string().describe("Where it lives in the sandbox."),
    about: z.string().describe("What it holds, in a few words."),
});
export type AppStateRoot = z.infer<typeof AppStateRootSchema>;

export const AppStateRootCountSchema = z.object({
    id: z.string().describe("Which root."),
    files: z.number().int().nonnegative().describe("How many files it held."),
    bytes: z.number().int().nonnegative().describe("Their total size in bytes."),
});

export const AppStateSnapshotSchema = z.object({
    id: z.string().describe("The snapshot's id, sortable by time."),
    takenAt: z.number().int().describe("When it was taken, epoch milliseconds."),
    trigger: AppStateTriggerSchema,
    conversationId: z.string().optional().describe("The conversation whose turn it was taken before, for a `turn` snapshot."),
    note: z.string().optional().describe("What the person or agent who took it wrote about it."),
    roots: z.array(AppStateRootCountSchema).describe("What it holds of each root."),
    wrote: z
        .number()
        .int()
        .nonnegative()
        .describe("Bytes it copied. Files unchanged since the snapshot before it are shared with that one and cost nothing."),
    unsettled: z
        .array(z.string())
        .describe("Files that kept changing while they were copied (`<root>/<path>`), so their copy may be torn. Usually empty."),
});
export type AppStateSnapshot = z.infer<typeof AppStateSnapshotSchema>;

export const AppStateListSchema = z.object({
    snapshots: z.array(AppStateSnapshotSchema).describe("Every snapshot kept, newest first."),
    roots: z.array(AppStateRootSchema).describe("What a snapshot takes."),
    storeBytes: z.number().int().nonnegative().describe("The disk the kept snapshots use together, each file counted once however many share it."),
    maxBytes: z.number().int().positive().describe("The most they may use; the oldest go first past it."),
    lastFailure: z
        .object({
            at: z.number().int().describe("When, epoch milliseconds."),
            message: z.string().describe("What went wrong."),
        })
        .optional()
        .describe("The last snapshot that could not be taken, while no later one has been."),
});
export type AppStateList = z.infer<typeof AppStateListSchema>;

export const AppStateTakeInputSchema = z.object({
    note: z.string().max(200).optional().describe("A few words saying why, shown beside it."),
});

export const AppStateTakeResultSchema = z.object({
    snapshot: AppStateSnapshotSchema,
    fresh: z.boolean().describe("False when nothing had changed since `snapshot`, which already holds the state as it is."),
});
export type AppStateTakeResult = z.infer<typeof AppStateTakeResultSchema>;

export const AppStateRestoreInputSchema = z.object({
    id: z.string().min(1).describe("Which snapshot to go back to."),
    roots: z.array(z.string().min(1)).optional().describe("Only these roots, by id. Absent: every root the snapshot holds."),
    dryRun: z.boolean().optional().describe("Say what would change and what holds it open, without changing anything."),
});

export const AppStateRootChangeSchema = z.object({
    root: z.string().describe("Which root."),
    write: z.number().int().nonnegative().describe("Files and links put back as they were."),
    remove: z.number().int().nonnegative().describe("Files and folders made since, removed."),
    unchanged: z.number().int().nonnegative().describe("Entries already as they were."),
    sample: z.array(z.string()).describe("The first paths that change, `+` put back and `-` removed, at most 20."),
});
export type AppStateRootChange = z.infer<typeof AppStateRootChangeSchema>;

export const AppStateHolderSchema = z.object({
    pid: z.number().int().describe("The process."),
    command: z.string().describe("Its name."),
    path: z.string().describe("One file it holds open under a root being restored."),
});
export type AppStateHolder = z.infer<typeof AppStateHolderSchema>;

export const AppStateRestoreResultSchema = z.discriminatedUnion("outcome", [
    z.object({
        outcome: z.literal("restored").describe("The state is back as the snapshot holds it."),
        changes: z.array(AppStateRootChangeSchema).describe("What changed, per root."),
        safety: z.string().describe("The snapshot of the state the restore replaced: restoring it undoes this restore."),
    }),
    z.object({
        outcome: z.literal("planned").describe("A dry run: nothing changed."),
        changes: z.array(AppStateRootChangeSchema).describe("What a restore would change, per root."),
        holders: z.array(AppStateHolderSchema).describe("Processes that would block it now."),
    }),
    z.object({
        outcome: z.literal("blocked").describe("Nothing changed: an app still has the state open."),
        holders: z.array(AppStateHolderSchema).describe("The processes holding files under the roots open. Close them and try again."),
    }),
]);
export type AppStateRestoreResult = z.infer<typeof AppStateRestoreResultSchema>;
