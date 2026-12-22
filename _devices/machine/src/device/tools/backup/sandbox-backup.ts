import { posix, win32 } from "node:path";
import {
    BackupDeletedSchema,
    DriveBackupFoundSchema,
    DriveBackupResultSchema,
    lineOf,
    linesOf,
    RecoveryKitOpenedSchema,
    RecoveryKitSchema,
    type DeviceSandboxBackup,
} from "@intentic/sandbox-contract/schemas/device-backups";
import type { DeviceSandboxFlow, DeviceSandboxOp } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { withSwitches } from "../../../environments/commands.js";
import { updateMachineConfig } from "../../../environments/machine.js";
import { assertScope } from "../../policy.js";
import { runIc } from "../ic-run.js";
import { fleet, findIn, icFlow } from "../sandboxes.js";

/* BACKUPS ONTO A DRIVE AND BACK (2026-12-15, the editor's Backups section on a computer's page). Each op is one `ic` run
(ic's sandbox/backup_drive.rs, backup_kit.rs, device_move/from_backup.rs) whose `--json` lines this agent passes on as
they come; the daemon reads the progress out of them (sandbox-backups.ts there). The passphrase and the kit reach ic on
its stdin only, never its argv, which anyone on the machine can read, nor a line of this agent's log. All behind the
"Manage sandboxes" switch: a backup reads every file a sandbox holds, the kit carries every key that opens them, and a
restore makes a sandbox. `set-daily-backups` writes the same machine.json switch `intentic-machine updates --backups`
does, which the daily round (sandbox-rounds/auto-backup.ts) reads. */

export type BackupOp = "backup-to" | "backups-in" | "backup-kit" | "backup-kit-open" | "set-daily-backups" | "restore-create" | "backup-delete";

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MACHINE_SLUG = "*";

// Where a drive backup of `slug` keeps its repository under `folder`, spelled as this machine spells paths. Pure.
export const driveRepo = (folder: string, slug: string, platform: NodeJS.Platform = process.platform): string =>
    (platform === "win32" ? win32 : posix).join(folder, "intentic-backups", slug, "repo");

// The ic argv each op runs, the one place they are spelled. Pure, so the argv is asserted without an ic. Never a secret.
export const icBackupArgs = (op: Exclude<BackupOp, "set-daily-backups">, slug: string, backup: DeviceSandboxBackup, platform?: NodeJS.Platform): string[] => {
    const folder = backup.folder ?? "";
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
            return [
                "sandbox",
                "backup-restore",
                slug,
                "--snapshot",
                backup.snapshot ?? "latest",
                "--repo",
                driveRepo(folder, slug, platform),
                "--create",
                "-y",
                "--json",
            ];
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
} as const satisfies Record<BackupOp, { readonly reads: readonly BackupField[]; readonly needs: readonly BackupField[] }>;

const BACKUP_FIELDS: readonly BackupField[] = ["folder", "snapshot", "passphrase", "kit", "on"];
const MACHINE_WIDE: ReadonlySet<BackupOp> = new Set(["backups-in", "backup-kit", "backup-kit-open", "set-daily-backups"]);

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
    return lacking.length > 0 ? `${op} needs ${lacking.join(" and ")}.` : undefined;
};

// How ic said a sandbox ended, if it said. Pure.
const resultOf = (output: string) => linesOf(output, DriveBackupResultSchema).at(-1);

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

const quiet = (): void => undefined;

type Run = (slug: string, given: DeviceSandboxBackup, onLine: (line: string) => void) => Promise<string>;

// What each op does once its order is checked, one function each.
const RUNS: Readonly<Record<BackupOp, Run>> = {
    "set-daily-backups": async (_slug, given) => {
        const on = given.on === true;
        await updateMachineConfig((config) => withSwitches(config, { backups: on ? "on" : "off" }));
        return on
            ? "Daily backups are on: each sandbox here is backed up once a day, a stopped one once after it ran, keeping one backup of each."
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
        return JSON.stringify(linesOf(run.output, DriveBackupFoundSchema));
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
        const answer = linesOf(run.output, RecoveryKitOpenedSchema).at(-1);
        if (run.code !== 0 || answer === undefined) {
            throw new Error(`The recovery kit was not opened: ${failureOf(run.output)}`);
        }
        return JSON.stringify(answer);
    },
    // The one backup this device keeps of a sandbox on its own disk; the slug may be of a sandbox gone from here.
    "backup-delete": async (slug, given) => {
        const run = await runIc(icBackupArgs("backup-delete", slug, given), quiet);
        const answer = linesOf(run.output, BackupDeletedSchema).at(-1);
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

export const isBackupOp = (op: DeviceSandboxOp): op is BackupOp =>
    op === "backup-to" ||
    op === "backups-in" ||
    op === "backup-kit" ||
    op === "backup-kit-open" ||
    op === "set-daily-backups" ||
    op === "restore-create" ||
    op === "backup-delete";
