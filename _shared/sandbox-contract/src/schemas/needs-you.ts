import { z } from "zod";
import { BackupTroubleSchema } from "./backup-trouble.js";
import { CiDiskTroubleSchema } from "./ci-disk.js";
import { RepoBackupSchema } from "./git/backup.js";
import { HostAwaySchema } from "./hosts.js";
import { DiskPressureSchema } from "./metrics.js";

/* WHAT THE SANDBOX NEEDS FROM ITS PERSON (GET /system/needs-you), judged by the daemon (models/needs-you/needs-rule.ts) and drawn as
   answered by the editor's getting-started ring and Menu and by the phone's More, each in its reader's language. Worst
   first. Until 2026-12-24 the editor and the phone each worked the list out of a dozen reads by rules of their own, and
   the phone's had no row for a missing AI account, a full CI disk or work with nowhere to go. */

const rowFields = {
    // Whether somebody owes it: what a surface may badge. False is only worth knowing (a build under way, an update).
    owed: z.boolean().describe("Whether somebody has to do something about it, which is what may be badged. False is only worth knowing."),
};
const row = <Kind extends string, Shape extends z.ZodRawShape>(kind: Kind, shape: Shape) => z.object({ kind: z.literal(kind), ...rowFields, ...shape });
const count = z.number().int().positive();

export const NeedsYouRowSchema = z.discriminatedUnion("kind", [
    // The history volume under 10% free: what is left, what was removed to make room, what holds the most.
    row("disk", { pressure: DiskPressureSchema }),
    // GPU work paused after the computer this sandbox runs on reported a GPU reset; only a person's resume lifts it.
    row("gpu", {}),
    // One of the owner's computers is gone, with what it said as it went.
    row("away", { device: z.string(), ...HostAwaySchema.shape }),
    // A computer whose CI disk nothing keeps, or that cannot be kept.
    row("ciDisk", { device: z.string(), trouble: CiDiskTroubleSchema }),
    // This sandbox's own backups on the computer that runs it: one that would not restore, one nobody should trust yet, or
    // no recent copy outside that computer. `notOnGit`: with no copy outside, the repositories git does not have either.
    row("hostBackup", {
        device: z.string(),
        trouble: BackupTroubleSchema,
        notOnGit: z.array(z.string()).min(1).optional().describe("With no copy outside that computer: the repositories git does not have either, `root` being the workspace itself."),
    }),
    // A repository whose saved work did not reach its remote, with the problem that stopped it.
    row("backup", { repo: RepoBackupSchema }),
    // Nothing here can run a turn: no AI account, API key, local model or installed agent.
    row("noAccount", {}),
    // An approved environment waits: for a rebuild, or to be applied into the running sandbox where it can go in live.
    row("rebuild", {}),
    row("apply", {}),
    // The same environment while it is being built or applied.
    row("building", {}),
    // An agent proposed a change to the environment.
    row("proposal", {}),
    // An extension this sandbox used that moved to its own repository, and why it is offered there.
    row("movedExtension", { reason: z.string() }),
    // Workspace extensions waiting for a maintainer's approval of their powers.
    row("extensions", { count }),
    // Desktop sync stopped on these computers.
    row("sync", { devices: z.array(z.string()).min(1) }),
    // A hosted sandbox whose files neither git nor a computer of the owner's holds. Its remedy is on a computer, so only an
    // app running on one says it.
    row("noCopy", {}),
    // Work somebody made here, and no repository of it has a remote.
    row("noRemote", {}),
    // Ports another sandbox on the same computer took.
    row("ports", { count }),
    // A newer version of the sandbox: offered, or already downloaded and a restart away. `environment`: an approved
    // environment waits too and this one restart brings both, so neither `rebuild` nor `apply` is listed beside it.
    row("update", { staged: z.boolean(), environment: z.literal(true).optional() }),
    // People asking the owner for access.
    row("access", { count }),
    // Message threads from other sandboxes with something unread, and sandboxes asking to be a contact.
    row("unread", { count }),
    row("contacts", { count }),
]);
export type NeedsYouRow = z.infer<typeof NeedsYouRowSchema>;
export type NeedsYouKind = NeedsYouRow["kind"];

export const NeedsYouSchema = z.object({
    rows: z.array(NeedsYouRowSchema).describe("What needs the reader, worst first; a kind this build does not know is a newer sandbox's, to leave out."),
});
export type NeedsYou = z.infer<typeof NeedsYouSchema>;
