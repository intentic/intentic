import { posix, win32 } from "node:path";
import {
    type DEVICE_BACKUP_GENERATION_OP_NAMES,
    type DEVICE_BACKUP_OP_NAMES,
    BackupAcceptedSchema,
    BackupCheckedAnswerSchema,
    BackupDeletedSchema,
    BackupGenerationSchema,
    BackupHoldsSchema,
    DriveBackupFoundSchema,
    DriveBackupResultSchema,
    jsonOf,
    lineOf,
    RecoveryKitOpenedSchema,
    RecoveryKitSchema,
    SandboxBackupOutsideAnswerSchema,
    type DeviceSandboxBackup,
} from "@intentic/sandbox-contract/schemas/device-backups";
import type { DeviceSandboxFlow, DeviceSandboxOp } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { z } from "zod";
import { withSwitches } from "../../../environments/commands.js";
import { updateMachineConfig } from "../../../environments/machine.js";
import { assertScope } from "../../policy.js";
import { jsonLines, lastJsonLine } from "../json-lines.js";
import { runIc } from "../ic-run.js";
import { fleet, findIn, icFlow } from "../sandboxes.js";

/* BACKUPS ONTO A DRIVE AND BACK (2026-12-15, the editor's Backups section on a computer's page). Each op is one `ic` run
(ic's sandbox/backup_drive.blood, backup_kit.blood, device_move/from_backup.blood) whose `--json` lines this agent passes on as
they come; the daemon reads the progress out of them (sandbox-backups.ts there). The passphrase and the kit reach ic on
its stdin only, never its argv, which anyone on the machine can read, nor a line of this agent's log. All behind the
"Manage sandboxes" switch: a backup reads every file a sandbox holds, the kit carries every key that opens them, and a
restore makes a sandbox. `set-daily-backups` writes the same machine.json switch `intentic-machine updates --backups`
does, which the daily round (sandbox-rounds/auto-backup.ts) reads.

(2026-12-31) Several generations are kept: one is looked into and restored from where it is, the daily repository, the
copy outside this device or a drive's folder. A restore into a folder makes a new one there, so it never lands on files
somebody has. One over the sandbox runs to its end whether or not the daemon that asked still listens, as it does not
when it is the sandbox being restored. */

type BackupOp = (typeof DEVICE_BACKUP_OP_NAMES)[number] | (typeof DEVICE_BACKUP_GENERATION_OP_NAMES)[number];

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MACHINE_SLUG = "*";

// Where a drive backup of `slug` keeps its repository under `folder`, spelled as this machine spells paths. Pure.
const driveRepo = (folder: string, slug: string, platform: NodeJS.Platform = process.platform): string =>
    (platform === "win32" ? win32 : posix).join(folder, "intentic-backups", slug, "repo");

// Which repository an op reads, as ic's `--repo` takes it: the daily one unsaid.
const placeArgs = (slug: string, { folder, from }: DeviceSandboxBackup, platform?: NodeJS.Platform): string[] => {
    if (folder !== undefined) {
        return ["--repo", driveRepo(folder, slug, platform)];
    }
    return from === "outside" ? ["--repo", "outside"] : [];
};

// The new folder one generation's files go into, under the one that was named. Pure.
const restoredFolder = (slug: string, { to = "", snapshot = "latest" }: DeviceSandboxBackup, platform: NodeJS.Platform = process.platform): string =>
    (platform === "win32" ? win32 : posix).join(to, `${slug}-${snapshot}`);

// The ic argv each op runs, the one place they are spelled. Pure, so the argv is asserted without an ic. Never a secret.
export const icBackupArgs = (op: Exclude<BackupOp, "set-daily-backups">, slug: string, backup: DeviceSandboxBackup, platform?: NodeJS.Platform): string[] => {
    const folder = backup.folder ?? "";
    const snapshot = backup.snapshot ?? "latest";
    switch (op) {
        case "backup-to":
            return ["sandbox", "backup", slug, "--to", folder, "--json"];
        case "backups-in":
            return ["sandbox", "backups-in", folder, "--json"];
        case "backup-kit":
            return ["sandbox", "backup-kit", "--out", "-", "--passphrase-stdin"];
        case "backup-kit-open":
            return ["sandbox", "backup-kit-open", "-", "--passphrase-stdin", "--json"];
        case "backup-delete":
            return ["sandbox", "backup-delete", slug, "--json"];
        case "restore-create":
            return ["sandbox", "backup-restore", slug, "--snapshot", snapshot, "--repo", driveRepo(folder, slug, platform), "--create", "-y", "--json"];
        case "set-outside-backups":
            return ["sandbox", "backup-outside", backup.place === "" ? "none" : (backup.place ?? ""), ...(backup.synced === true ? ["--synced"] : []), "--json"];
        case "backup-outside":
            return ["sandbox", "backup", slug, "--outside", "--json"];
        case "backup-look":
            return [
                "sandbox",
                "backups",
                slug,
                ...(backup.snapshot === undefined ? [] : ["--snapshot", backup.snapshot]),
                ...placeArgs(slug, backup, platform),
                "--json",
            ];
        case "restore-files":
            return ["sandbox", "backup-restore", slug, "--snapshot", snapshot, "--to", restoredFolder(slug, backup, platform), ...placeArgs(slug, backup, platform), "-y", "--json"];
        case "restore-into":
            return ["sandbox", "backup-restore", slug, "--snapshot", snapshot, "--into", slug, ...placeArgs(slug, backup, platform), "-y", "--json"];
        case "backup-accept":
            return ["sandbox", "backup-accept", slug, "--json"];
        case "backup-check":
            return ["sandbox", "backup-check", slug, "--json"];
    }
};

type BackupField = keyof DeviceSandboxBackup;

// The fields each op reads, and of them the ones it needs; one sent with any other op is refused, as every field this
// agent does not expect is.
const FIELDS = {
    "backup-to": { reads: ["folder"], needs: ["folder"] },
    "backups-in": { reads: ["folder"], needs: ["folder"] },
    "backup-kit": { reads: ["passphrase"], needs: ["passphrase"] },
    "backup-kit-open": { reads: ["passphrase", "kit"], needs: ["passphrase", "kit"] },
    "set-daily-backups": { reads: ["on"], needs: ["on"] },
    "restore-create": { reads: ["folder", "snapshot"], needs: ["folder"] },
    "backup-delete": { reads: [], needs: [] },
    "set-outside-backups": { reads: ["place", "synced"], needs: ["place"] },
    "backup-outside": { reads: [], needs: [] },
    "backup-look": { reads: ["snapshot", "from", "folder"], needs: [] },
    "restore-files": { reads: ["snapshot", "from", "folder", "to"], needs: ["snapshot", "to"] },
    "restore-into": { reads: ["snapshot", "from", "folder"], needs: ["snapshot"] },
    "backup-accept": { reads: [], needs: [] },
    "backup-check": { reads: [], needs: [] },
} as const satisfies Record<BackupOp, { readonly reads: readonly BackupField[]; readonly needs: readonly BackupField[] }>;

const BACKUP_FIELDS: readonly BackupField[] = ["folder", "snapshot", "passphrase", "kit", "on", "place", "synced", "from", "to"];
const MACHINE_WIDE: ReadonlySet<BackupOp> = new Set(["backups-in", "backup-kit", "backup-kit-open", "set-daily-backups", "set-outside-backups"]);

// Why an order cannot run as sent, or undefined. Pure.
export const backupRefusal = (op: BackupOp, slug: string, backup: DeviceSandboxBackup | undefined): string | undefined => {
    const given = backup ?? {};
    const machineWide = MACHINE_WIDE.has(op);
    if (machineWide && slug !== MACHINE_SLUG) {
        return `${op} acts on the whole device, so its slug is "*".`;
    }
    if (!machineWide && !SLUG.test(slug)) {
        return `"${slug}" is not a sandbox name.`;
    }
    const reads: readonly BackupField[] = FIELDS[op].reads;
    const needs: readonly BackupField[] = FIELDS[op].needs;
    const stray = BACKUP_FIELDS.filter((field) => given[field] !== undefined && !reads.includes(field));
    if (stray.length > 0) {
        return `${op} does not take ${stray.join(", ")}.`;
    }
    const lacking = needs.filter((field) => given[field] === undefined);
    if (lacking.length > 0) {
        return `${op} needs ${lacking.join(" and ")}.`;
    }
    // On ic's command line it would be read as a flag, and no path or address starts so.
    return given.place?.startsWith("-") === true ? `"${given.place}" is neither a folder nor an address.` : undefined;
};

// How ic said a sandbox ended, if it said. Pure.
const resultOf = (output: string) => lastJsonLine(output, DriveBackupResultSchema);

// The reason ic gave, else its last words. Pure.
const failureOf = (output: string): string => {
    const said = resultOf(output)?.reason;
    if (said !== undefined && said !== "") {
        return said;
    }
    return (
        output
            .split(/\r?\n/)
            .filter((line) => line.trim() !== "")
            .slice(-6)
            .join("\n") || "ic said nothing"
    );
};

// A restore's or a copy's outcome, or its failure as `failed` says it. Pure.
const doneOr = (failed: string, run: { readonly code: number; readonly output: string }) => {
    const result = resultOf(run.output);
    if (run.code !== 0 || result?.result === "failed" || result === undefined) {
        throw new Error(`${failed}: ${failureOf(run.output)}`);
    }
    return result;
};

// The list `ic sandbox backups --json` answers with, on its last line.
const GenerationsSchema = z.array(BackupGenerationSchema);
const generationsIn = (output: string) => {
    const line = output.split(/\r?\n/).findLast((each) => each.trimStart().startsWith("["));
    return line === undefined ? undefined : jsonOf(line, GenerationsSchema);
};

const quiet = (): void => undefined;

type Run = (slug: string, given: DeviceSandboxBackup, onLine: (line: string) => void) => Promise<string>;

// What each op does once its order is checked, one function each.
const RUNS: Readonly<Record<BackupOp, Run>> = {
    "set-daily-backups": async (_slug, given) => {
        const on = given.on === true;
        await updateMachineConfig((config) => withSwitches(config, { backups: on ? "on" : "off" }));
        return on
            ? "Daily backups are on: each sandbox here is backed up once a day, a stopped one once after it ran, keeping seven days and four weeks as far as the disk has room."
            : "Daily backups are off on this device. The backups already here stay until deleted; backups onto a drive still work.";
    },
    "backup-to": async (slug, given, onLine) => {
        findIn(await fleet({ fresh: true }), slug);
        const run = await icFlow(slug, icBackupArgs("backup-to", slug, given), onLine, { moves: false });
        const result = resultOf(run.output);
        if (run.code !== 0 || result?.result === "failed") {
            throw new Error(`${slug} was not backed up: ${failureOf(run.output)}`);
        }
        return JSON.stringify(result ?? { slug, result: "done" });
    },
    "backups-in": async (slug, given) => {
        const run = await runIc(icBackupArgs("backups-in", slug, given), quiet);
        if (run.code !== 0) {
            throw new Error(`The backups in ${given.folder ?? "that folder"} could not be read: ${failureOf(run.output)}`);
        }
        return JSON.stringify(jsonLines(run.output, DriveBackupFoundSchema));
    },
    "backup-kit": async (slug, given) => {
        // The passphrase on stdin; the kit comes back as the answer alone, never as a narrated line.
        const run = await runIc(icBackupArgs("backup-kit", slug, given), quiet, {}, { input: `${given.passphrase ?? ""}\n` });
        // The kit's own line, as ic wrote it: the file the person saves is what ic opens.
        const kit = run.output.split(/\r?\n/).findLast((line) => lineOf(line, RecoveryKitSchema) !== undefined);
        if (run.code !== 0 || kit === undefined) {
            throw new Error(`The recovery kit was not made: ${failureOf(run.output)}`);
        }
        return kit.trim();
    },
    "backup-kit-open": async (slug, given) => {
        const run = await runIc(icBackupArgs("backup-kit-open", slug, given), quiet, {}, { input: `${given.passphrase ?? ""}\n${given.kit ?? ""}` });
        const answer = lastJsonLine(run.output, RecoveryKitOpenedSchema);
        if (run.code !== 0 || answer === undefined) {
            throw new Error(`The recovery kit was not opened: ${failureOf(run.output)}`);
        }
        return JSON.stringify(answer);
    },
    // The backups this device keeps of a sandbox on its own disk; the slug may be of a sandbox gone from here.
    "backup-delete": async (slug, given) => {
        const run = await runIc(icBackupArgs("backup-delete", slug, given), quiet);
        const answer = lastJsonLine(run.output, BackupDeletedSchema);
        if (run.code !== 0 || answer === undefined) {
            throw new Error(`${slug}'s backup was not deleted: ${failureOf(run.output)}`);
        }
        return JSON.stringify(answer);
    },
    "restore-create": async (slug, given, onLine) => {
        // Fresh: a sandbox of that name made here since the last listing is one the restore would collide with.
        if ((await fleet({ fresh: true })).some((box) => box.slug === slug)) {
            throw new Error(`A sandbox "${slug}" is already on this device, so it is not made again from its backup. Nothing was changed.`);
        }
        // It makes a container and starts it: marked as moving one, so this agent never restarts under it.
        const run = await icFlow(slug, icBackupArgs("restore-create", slug, given), onLine, { moves: true });
        const result = resultOf(run.output);
        if (run.code !== 0 || result?.result !== "done") {
            throw new Error(`${slug} was not restored: ${failureOf(run.output)}`);
        }
        return JSON.stringify(result);
    },
    "set-outside-backups": async (slug, given) => {
        const run = await runIc(icBackupArgs("set-outside-backups", slug, given), quiet);
        const answer = lastJsonLine(run.output, SandboxBackupOutsideAnswerSchema);
        if (run.code !== 0 || answer === undefined) {
            throw new Error(`Where the copy outside this device goes was not changed: ${failureOf(run.output)}`);
        }
        return JSON.stringify(answer);
    },
    "backup-outside": async (slug, given, onLine) => {
        findIn(await fleet({ fresh: true }), slug);
        const run = await icFlow(slug, icBackupArgs("backup-outside", slug, given), onLine, { moves: false });
        return JSON.stringify(doneOr(`${slug} was not copied outside this device`, run));
    },
    "backup-look": async (slug, given) => {
        const run = await runIc(icBackupArgs("backup-look", slug, given), quiet);
        const answer = given.snapshot === undefined ? generationsIn(run.output) : lastJsonLine(run.output, BackupHoldsSchema);
        if (run.code !== 0 || answer === undefined) {
            throw new Error(`${slug}'s backups could not be read: ${failureOf(run.output)}`);
        }
        return JSON.stringify(answer);
    },
    "restore-files": async (slug, given, onLine) => {
        const run = await runIc(icBackupArgs("restore-files", slug, given), onLine);
        return JSON.stringify({ ...doneOr(`${slug}'s files were not restored`, run), folder: restoredFolder(slug, given) });
    },
    "restore-into": async (slug, given, onLine) => {
        findIn(await fleet({ fresh: true }), slug);
        // It stops the sandbox and starts it again: marked as moving one, so this agent never restarts under it.
        const run = await icFlow(slug, icBackupArgs("restore-into", slug, given), onLine, { moves: true });
        return JSON.stringify(doneOr(`${slug} was not restored`, run));
    },
    "backup-accept": async (slug, given) => {
        const run = await runIc(icBackupArgs("backup-accept", slug, given), quiet);
        const answer = lastJsonLine(run.output, BackupAcceptedSchema);
        if (run.code !== 0 || answer === undefined) {
            throw new Error(failureOf(run.output));
        }
        return JSON.stringify(answer);
    },
    // Not marked in flight: a daily backup due meanwhile goes first, and ic makes the check give way to it.
    "backup-check": async (slug, given) => {
        findIn(await fleet({ fresh: true }), slug);
        const run = await runIc(icBackupArgs("backup-check", slug, given), quiet);
        const answer = lastJsonLine(run.output, BackupCheckedAnswerSchema);
        if (answer === undefined) {
            throw new Error(`${slug}'s backups were not checked: ${failureOf(run.output)}`);
        }
        return JSON.stringify(answer);
    },
};

export const backupFlow = async (
    op: BackupOp,
    { slug, backup }: Pick<DeviceSandboxFlow, "slug" | "backup">,
    scopes: DeviceScopes,
    onLine: (line: string) => void,
): Promise<string> => {
    assertScope(scopes, "sandboxes");
    const refusal = backupRefusal(op, slug, backup);
    if (refusal !== undefined) {
        throw new Error(`Nothing was changed: ${refusal}`);
    }
    return await RUNS[op](slug, backup ?? {}, onLine);
};

export const isBackupOp = (op: DeviceSandboxOp): op is BackupOp => Object.hasOwn(FIELDS, op);
