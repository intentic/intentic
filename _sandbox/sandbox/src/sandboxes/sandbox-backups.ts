import { errorMessage } from "@intentic/base/errors";
import {
    type BackupAccepted,
    BackupAcceptedSchema,
    type BackupCheckedAnswer,
    BackupCheckedAnswerSchema,
    type BackupDeleted,
    BackupDeletedSchema,
    type BackupGeneration,
    BackupGenerationSchema,
    type BackupHolds,
    BackupHoldsSchema,
    type DeviceSandboxBackup,
    type DriveBackupFound,
    DriveBackupFoundSchema,
    DriveBackupProgressSchema,
    DriveBackupResultSchema,
    jsonOf,
    lineOf,
    type RecoveryKitOpened,
    RecoveryKitOpenedSchema,
    RecoveryKitSchema,
    RestoreStepSchema,
    type SandboxBackupGenerationsAsk,
    type SandboxBackupHoldsAsk,
    type SandboxBackupKit,
    type SandboxBackupLine,
    type SandboxBackupOutside,
    SandboxBackupOutsideAnswerSchema,
    type SandboxBackupOutsideNow,
    type SandboxBackupRestore,
    type SandboxBackupRestoreFiles,
    type SandboxBackupRestoreInto,
    type SandboxBackupToFolder,
} from "@intentic/sandbox-contract/schemas/device-backups";
import type { Device, DeviceFlowLine, DeviceSandbox, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { opt } from "../opt.js";
import { backgroundLines } from "./editor-move.js";

/* A COMPUTER'S BACKUPS FROM THE EDITOR (2026-12-15, sandboxBackups.*): each route is one or more backup ops on that
computer's agent (its tools/backup/sandbox-backup.ts, ic's sandbox/backup_drive.blood and backup_kit.blood), whose ic lines
are read here with the contract's schemas (schemas/device-backups.ts) into the lines a page shows. The person's press is
the consent; the agent's "Manage sandboxes" switch and its features are its own gate (refuseUnsupported). Two things are
this daemon's own:

- A backup of several sandboxes runs them one after another, and runs to its end whether or not the page still reads
  (backgroundLines): a closed tab never leaves half a drive written.
- A restore over a sandbox stops it, which may be this one: the computer's agent carries it to its end by itself, and
  nothing here is left to say so.
- A restore that makes a sandbox is refused while that sandbox answers anywhere else, as a connected computer's listing
  or the platform's last sighting says, so two copies never answer as one. */

export interface BackupDeps {
    /** The linked computers as the readings already held describe them (heldHostDevices). */
    readonly devices: () => Promise<readonly Device[]>;
    readonly runFlow: (id: string, flow: DeviceSandboxFlow) => AsyncGenerator<DeviceFlowLine>;
    /** When the platform last heard from the sandbox with this platform id, if it says (the account's sandbox list). */
    readonly lastSeen: (platformId: string) => Promise<number | undefined>;
}

// A sandbox the platform heard from this recently is running somewhere: its announce comes every few minutes.
const SEEN_RECENTLY_MS = 10 * 60 * 1000;

const computerOf = async (deps: BackupDeps, hostId: string): Promise<Device> => {
    const device = (await deps.devices()).find((each) => each.hostId === hostId);
    if (device === undefined) {
        throw new ORPCError("NOT_FOUND", { message: `No connected computer is "${hostId}".` });
    }
    return device;
};

/** The sandboxes a backup of the whole computer takes: a person's, kept by this side. Pure. */
export const ownSandboxes = (boxes: readonly DeviceSandbox[]): string[] =>
    boxes.filter((box) => box.keptElsewhere === undefined && (box.runnerOf ?? undefined) === undefined && !box.slug.startsWith("runner-")).map((box) => box.slug);

/** One flow to its end: its narrated lines, and its result or its error. A refusal before it starts is an error. */
const finished = async (lines: AsyncGenerator<DeviceFlowLine>, onLine: (text: string) => void = () => undefined) => {
    let result: string | undefined;
    let error: string | undefined;
    try {
        for await (const line of lines) {
            if (line.kind === "line") {
                onLine(line.text);
            } else if (line.kind === "result") {
                result = line.message;
            } else {
                error = line.message;
            }
        }
    } catch (thrown) {
        error = errorMessage(thrown);
    }
    return error === undefined && result === undefined ? { error: "the computer ended the run without saying how it went" } : { result, error };
};

/** The result message, or the computer's error as the route's own. */
const answerOf = async (lines: AsyncGenerator<DeviceFlowLine>): Promise<string> => {
    const { result, error } = await finished(lines);
    if (error !== undefined || result === undefined) {
        throw new ORPCError("CONFLICT", { message: error ?? "no answer" });
    }
    return result;
};

/** The line a backup's ic line is for the page, if any. Pure. */
const backupLineOf = (text: string): SandboxBackupLine | undefined => {
    const progress = lineOf(text, DriveBackupProgressSchema);
    if (progress !== undefined) {
        return { kind: "progress", ...progress };
    }
    const step = lineOf(text, RestoreStepSchema);
    return step === undefined ? undefined : { kind: "progress", slug: step.slug, phase: step.phase };
};

/** How one sandbox's flow ended, as the page's line. Pure. */
const sandboxLineOf = (slug: string, outcome: { readonly result?: string | undefined; readonly error?: string | undefined }): SandboxBackupLine => {
    if (outcome.error !== undefined) {
        return { kind: "sandbox", slug, result: "failed", reason: outcome.error };
    }
    const said = lineOf(outcome.result ?? "", DriveBackupResultSchema);
    return said === undefined ? { kind: "sandbox", slug, result: "done" } : { kind: "sandbox", ...said, slug };
};

type Push = (line: SandboxBackupLine) => void;

/** One sandbox's backup or restore to its end: its progress as it comes, then how it ended. */
const runOne = async (deps: BackupDeps, hostId: string, flow: DeviceSandboxFlow, push: Push): Promise<SandboxBackupLine> => {
    const outcome = await finished(deps.runFlow(hostId, flow), (text) => {
        const line = backupLineOf(text);
        if (line !== undefined) {
            push(line);
        }
    });
    const line = sandboxLineOf(flow.slug, outcome);
    push(line);
    return line;
};

/** Several sandboxes of a computer, one after another, then a summary: `slugs`, or every one of a person's it keeps. */
const runEach = (deps: BackupDeps, hostId: string, given: readonly string[] | undefined, flowOf: (slug: string) => DeviceSandboxFlow): AsyncGenerator<SandboxBackupLine> =>
    backgroundLines<SandboxBackupLine>(
        async (push) => {
            const device = await computerOf(deps, hostId);
            const slugs = given ?? (device.sandboxes === undefined ? undefined : ownSandboxes(device.sandboxes));
            if (slugs === undefined) {
                push({ kind: "error", message: `${device.label} has not said which sandboxes it keeps${device.sandboxesUnread === undefined ? "" : `: ${device.sandboxesUnread}`}.` });
                return;
            }
            let ok = 0;
            let failed = 0;
            for (const slug of slugs) {
                // one at a time: two backups at once double the computer's worst moment
                const line = await runOne(deps, hostId, flowOf(slug), push);
                if (line.kind === "sandbox" && line.result === "done") {
                    ok += 1;
                } else if (line.kind === "sandbox" && line.result === "failed") {
                    failed += 1;
                }
            }
            push({ kind: "done", ok, failed });
        },
        (message) => ({ kind: "error", message }),
    );

/** `sandboxBackups.toFolder`: each sandbox backed up into the folder, one after another, then a summary. */
export const backupToFolder = (deps: BackupDeps, input: SandboxBackupToFolder): AsyncGenerator<SandboxBackupLine> =>
    runEach(deps, input.hostId, input.slugs, (slug) => ({ op: "backup-to", slug, backup: { folder: input.folder } }));

/** `sandboxBackups.copyOutside`: the same into the computer's place outside itself. */
export const copyOutside = (deps: BackupDeps, input: SandboxBackupOutsideNow): AsyncGenerator<SandboxBackupLine> =>
    runEach(deps, input.hostId, input.slugs, (slug) => ({ op: "backup-outside", slug }));

/** `sandboxBackups.inFolder`: what the folder holds. */
export const backupsInFolder = async (deps: BackupDeps, hostId: string, folder: string): Promise<DriveBackupFound[]> => {
    await computerOf(deps, hostId);
    const answer = await answerOf(deps.runFlow(hostId, { op: "backups-in", slug: "*", backup: { folder } }));
    const read = jsonOf(answer, z.array(DriveBackupFoundSchema));
    if (read === undefined) {
        throw new ORPCError("BAD_GATEWAY", { message: "The computer's list of backups did not read." });
    }
    return read;
};

/** The kit's file name: the computer and its UTC day, in what a file name holds anywhere. Pure. */
const kitFileName = (label: string, at: number): string => {
    const computer =
        label
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "") || "computer";
    return `intentic-recovery-kit-${computer}-${utcDayOf(at)}.ickit`;
};

/** `sandboxBackups.kit`: the sealed kit, to save. */
export const makeKit = async (deps: BackupDeps, hostId: string, passphrase: string): Promise<SandboxBackupKit> => {
    const device = await computerOf(deps, hostId);
    const content = await answerOf(deps.runFlow(hostId, { op: "backup-kit", slug: "*", backup: { passphrase } }));
    if (lineOf(content, RecoveryKitSchema) === undefined) {
        throw new ORPCError("BAD_GATEWAY", { message: "The computer answered with something that is not a recovery kit." });
    }
    return { fileName: kitFileName(device.label, Date.now()), content: `${content}\n` };
};

/** `sandboxBackups.openKit`: its keys written on the computer. */
export const openKit = async (deps: BackupDeps, hostId: string, content: string, passphrase: string): Promise<RecoveryKitOpened> => {
    await computerOf(deps, hostId);
    if (lineOf(content, RecoveryKitSchema) === undefined) {
        throw new ORPCError("BAD_REQUEST", { message: "That file is not an Intentic recovery kit." });
    }
    const answer = await answerOf(deps.runFlow(hostId, { op: "backup-kit-open", slug: "*", backup: { passphrase, kit: content.trim() } }));
    const opened = lineOf(answer, RecoveryKitOpenedSchema);
    if (opened === undefined) {
        throw new ORPCError("BAD_GATEWAY", { message: "The computer's answer did not read." });
    }
    return opened;
};

/** Where the sandbox answers now, said for the refusal, if anywhere. */
const answersElsewhere = async (deps: BackupDeps, found: DriveBackupFound, hostId: string): Promise<string | undefined> => {
    const devices = await deps.devices();
    const running = devices.find(
        (device) =>
            device.hostId !== hostId &&
            (device.sandboxes ?? []).some((box) => box.running && (box.slug === found.slug || (found.platformId !== null && box.platformId === found.platformId))),
    );
    if (running !== undefined) {
        return `it is running on ${running.label}`;
    }
    if (found.platformId === null) {
        return undefined;
    }
    const seen = await deps.lastSeen(found.platformId);
    const now = Date.now();
    if (seen !== undefined && now - seen < SEEN_RECENTLY_MS) {
        return `it answered the platform ${Math.max(1, Math.round((now - seen) / 60_000))} minute(s) ago, so it is running somewhere`;
    }
    return undefined;
};

/** `sandboxBackups.restore`: the sandbox made on the computer from its backup in the folder, as itself. */
export const restoreFromFolder = (deps: BackupDeps, input: SandboxBackupRestore): AsyncGenerator<SandboxBackupLine> =>
    backgroundLines<SandboxBackupLine>(
        async (push) => {
            const device = await computerOf(deps, input.hostId);
            const found = (await backupsInFolder(deps, input.hostId, input.folder)).find((each) => each.slug === input.slug);
            const name = found?.name ?? input.slug;
            if (found === undefined) {
                push({ kind: "error", message: `${input.folder} on ${device.label} holds no backup of ${input.slug}.` });
                return;
            }
            if (found.sandboxHere) {
                push({ kind: "error", message: `${name} is already on ${device.label}: nothing was made.` });
                return;
            }
            if (!found.keyHere) {
                push({ kind: "error", message: `${device.label} holds no key that opens ${name}'s backup. Open the recovery kit it was saved in first.` });
                return;
            }
            const elsewhere = await answersElsewhere(deps, found, input.hostId);
            if (elsewhere !== undefined) {
                push({ kind: "error", message: `${name} was not restored: ${elsewhere}, and two copies must never answer as one. Stop it there first.` });
                return;
            }
            const backup: DeviceSandboxBackup = { folder: input.folder };
            if (input.snapshot !== undefined) {
                backup.snapshot = input.snapshot;
            }
            await runOne(deps, input.hostId, { op: "restore-create", slug: input.slug, backup }, push);
        },
        (message) => ({ kind: "error", message }),
    );

/** `sandboxBackups.daily`: the computer's daily round on or off. */
export const setDaily = async (deps: BackupDeps, hostId: string, on: boolean): Promise<{ message: string }> => {
    await computerOf(deps, hostId);
    return { message: await answerOf(deps.runFlow(hostId, { op: "set-daily-backups", slug: "*", backup: { on } })) };
};

/** One flow's answer, read by its schema. */
const askComputer = async <T>(deps: BackupDeps, hostId: string, flow: DeviceSandboxFlow, schema: z.ZodType<T>): Promise<T> => {
    await computerOf(deps, hostId);
    const answer = jsonOf(await answerOf(deps.runFlow(hostId, flow)), schema);
    if (answer === undefined) {
        throw new ORPCError("BAD_GATEWAY", { message: "The computer's answer did not read." });
    }
    return answer;
};

/** `sandboxBackups.deleteHere`: the backups the computer keeps of a sandbox on its own disk, deleted. The slug may be of a
 * sandbox gone from there, whose backups stayed behind. */
export const deleteBackupHere = async (deps: BackupDeps, hostId: string, slug: string): Promise<BackupDeleted> =>
    await askComputer(deps, hostId, { op: "backup-delete", slug }, BackupDeletedSchema);

/** The place an ask names, as the op carries it. Pure. */
const placeOf = ({ from, folder }: Pick<SandboxBackupGenerationsAsk, "from" | "folder">): DeviceSandboxBackup => ({
    ...opt("from", folder === undefined ? from : undefined),
    ...opt("folder", folder),
});

/** `sandboxBackups.generations`: the backups one place holds of a sandbox, newest first. */
export const generationsIn = async (deps: BackupDeps, ask: SandboxBackupGenerationsAsk): Promise<BackupGeneration[]> => {
    const listed = await askComputer(deps, ask.hostId, { op: "backup-look", slug: ask.slug, backup: placeOf(ask) }, z.array(BackupGenerationSchema));
    return listed.toSorted((a, b) => b.at - a.at);
};

/** `sandboxBackups.holds`: what one of them holds. */
export const holdsOf = async (deps: BackupDeps, ask: SandboxBackupHoldsAsk): Promise<BackupHolds> =>
    await askComputer(deps, ask.hostId, { op: "backup-look", slug: ask.slug, backup: { ...placeOf(ask), snapshot: ask.snapshot } }, BackupHoldsSchema);

/** One restore as a stream, which goes on to its end whether or not it is read. */
const restoring = (deps: BackupDeps, hostId: string, flow: DeviceSandboxFlow): AsyncGenerator<SandboxBackupLine> =>
    backgroundLines<SandboxBackupLine>(
        async (push) => {
            await computerOf(deps, hostId);
            await runOne(deps, hostId, flow, push);
        },
        (message) => ({ kind: "error", message }),
    );

/** `sandboxBackups.restoreFiles`: one backup's files into a new folder under the one named. */
export const restoreFiles = (deps: BackupDeps, input: SandboxBackupRestoreFiles): AsyncGenerator<SandboxBackupLine> =>
    restoring(deps, input.hostId, { op: "restore-files", slug: input.slug, backup: { ...placeOf(input), snapshot: input.snapshot, to: input.to } });

/** `sandboxBackups.restoreInto`: one backup's files over the sandbox they were taken of. */
export const restoreInto = (deps: BackupDeps, input: SandboxBackupRestoreInto): AsyncGenerator<SandboxBackupLine> =>
    restoring(deps, input.hostId, { op: "restore-into", slug: input.slug, backup: { ...placeOf(input), snapshot: input.snapshot } });

/** `sandboxBackups.setOutside`: where the computer's copy outside itself goes, as it spells it back. */
export const setOutside = async (deps: BackupDeps, { hostId, place, synced }: SandboxBackupOutside): Promise<{ place: string | null }> =>
    await askComputer(deps, hostId, { op: "set-outside-backups", slug: "*", backup: { place, ...opt("synced", synced) } }, SandboxBackupOutsideAnswerSchema);

/** `sandboxBackups.accept`: the newest backup is right, though far smaller than the one before it. */
export const acceptNewest = async (deps: BackupDeps, hostId: string, slug: string): Promise<BackupAccepted> =>
    await askComputer(deps, hostId, { op: "backup-accept", slug }, BackupAcceptedSchema);

/** `sandboxBackups.check`: a part read back and a sample restored now. */
export const checkNow = async (deps: BackupDeps, hostId: string, slug: string): Promise<BackupCheckedAnswer> =>
    await askComputer(deps, hostId, { op: "backup-check", slug }, BackupCheckedAnswerSchema);
