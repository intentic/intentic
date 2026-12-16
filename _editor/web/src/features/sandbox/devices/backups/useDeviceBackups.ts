import type { DriveBackupFound, RecoveryKitOpened, SandboxBackupLine } from "@intentic/sandbox-contract/schemas/device-backups";
import type { NoticeModel } from "@intentic/ui";
import { messageOr, noticeFrom } from "@intentic/ui/async";
import { formatBinaryBytes } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, reactive } from "vue";
import { backupFolderKey, storedValue, storeValue } from "../../../../app/storage/browserStorage";
import { type SandboxScope, useSandboxScope } from "../../../../client/sandbox/scope/useSandboxScope";
import { queryClient } from "../../../../lib/queryPersistence";
import { acquireStreamSlot } from "../../../../lib/streamBudget";
import { type BackupDoor, backupDoorOf, type BackupRun, foldRunLine, runCounts, startRun } from "../../../../models/sandbox/devices/backups/deviceBackups";
import type { MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import { beginDeviceWork } from "../../../../models/sandbox/devices/deviceWork";
import { type OperationReport, type OperationView, useOperation, useOperations } from "../../../../workbench/operations/operations";

// A COMPUTER'S BACKUPS, PRESSED FROM ITS PAGE (2026-12-15): each act is one route of `sandboxBackups`, sent through the
// side whose agent backs up (deviceBackups.ts `backupDoorOf`). A backup onto a folder and a run of restores take minutes
// to hours, so each is the operations ledger's (as a runner's build is), its stream folded into the run's progress
// (deviceBackups.ts `foldRunLine`): leaving the page and coming back finds it still moving, and a receipt says how it
// ended when nobody was there. The daemon runs them to their end whether or not a page reads (backgroundLines). The
// switch and deleting one sandbox's backup on that disk are one call each, and ledger runs too (`backups/daily`,
// `backups/delete/<slug>`): the page that pressed may be gone when the computer answers, and a second window must hold
// the same switch and the same Delete. The kit is the reader's own question, answered in its dialog.

/** A sandbox to back up or restore, by its slug and the name the reader knows it by. */
export interface RunEntry {
    readonly slug: string;
    readonly name: string;
}

export type BackupRunView = OperationView<BackupRun, NoticeModel, BackupRun>;

// The daily round's switch as last pressed here, until the computer's facts say the same: the agent re-describes itself
// on its own clock, and a switch that sprang back until then would read as refused.
// allow(module-state): a press outliving the page that made it, until the computer's own reading catches up
const dailyAsked = reactive(new Map<string, boolean>());

const refreshDevices = (scope: SandboxScope): Promise<void> => queryClient.invalidateQueries({ queryKey: scope.key(`system.devices`) });

/** The kit as a file the browser saves: sealed under the passphrase, so safe to hand it. */
const saveFile = (fileName: string, content: string): void => {
    const url = URL.createObjectURL(new Blob([content], { type: `application/json` }));
    const link = document.createElement(`a`);
    link.href = url;
    link.download = fileName;
    link.click();
    // Held past the click: a browser that starts the download a beat later would otherwise find the bytes gone.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

/** One sandbox's backup on the computer's own disk, as the reader picked it to delete. */
export interface DeleteAsk {
    readonly slug: string;
    readonly name: string;
}

/** The deletes on one computer: whether one is out, the newest one's refusal under its row, and what the newest gave back. */
export interface BackupDeletes {
    readonly busy: ComputedRef<boolean>;
    readonly failure: ComputedRef<{ readonly slug: string; readonly notice: NoticeModel } | undefined>;
    readonly said: ComputedRef<string | undefined>;
}

export interface DeviceBackups {
    readonly door: ComputedRef<BackupDoor | undefined>;
    /** The daily round on or off, as last pressed here or as the computer says; undefined where it did not say. */
    readonly daily: ComputedRef<boolean | undefined>;
    /** Turns the daily round on or off, as one run per computer; a press while one is out is refused. */
    readonly setDaily: (on: boolean) => Promise<void>;
    readonly dailyRun: OperationView<void, NoticeModel>;
    readonly backups: BackupRunView;
    readonly restores: BackupRunView;
    readonly toFolder: (folder: string, sandboxes: readonly RunEntry[]) => void;
    readonly restore: (folder: string, sandboxes: readonly RunEntry[]) => void;
    readonly inFolder: (folder: string) => Promise<readonly DriveBackupFound[]>;
    /** Seals the kit and saves it; answers the file name it was saved as. */
    readonly saveKit: (passphrase: string) => Promise<string>;
    readonly openKit: (content: string, passphrase: string) => Promise<RecoveryKitOpened>;
    /** Deletes the one backup the computer keeps of the sandbox on its own disk, then reads the computer again. */
    readonly deleteHere: (ask: DeleteAsk) => Promise<void>;
    readonly deletes: BackupDeletes;
    /** The folder last used on this computer from this browser, for the next backup or the restore after a reinstall. */
    readonly lastFolder: ComputedRef<string | undefined>;
}

/** What one run of backups or restores goes by: the computer, the side it is sent through, the folder and its sandboxes. */
interface RunAsk {
    readonly scope: SandboxScope;
    readonly machine: MachineRow;
    readonly hostId: () => string;
    readonly folder: string;
    readonly sandboxes: readonly RunEntry[];
}

// One stream to its end, each line folded into the run and reported; an `error` line is the route's refusal.
const follow = async (lines: AsyncIterable<SandboxBackupLine>, report: OperationReport<BackupRun>, run: { current: BackupRun }): Promise<void> => {
    for await (const line of lines) {
        run.current = foldRunLine(run.current, line);
        report.progress(run.current);
        if (line.kind === `error`) {
            throw new Error(line.message);
        }
    }
};

// Every chosen sandbox onto the folder, as one stream the computer runs one after another.
const backUp = async (ask: RunAsk, report: OperationReport<BackupRun>, started: BackupRun): Promise<BackupRun> => {
    const slugs = ask.sandboxes.map((sandbox) => sandbox.slug);
    const end = beginDeviceWork({
        machine: ask.machine.key,
        sandboxes: slugs,
        doing: t(`sandbox.deviceBackups.run.doing`),
        what: t(`sandbox.deviceBackups.run.backingUp`, { name: ask.machine.label }),
    });
    const run = { current: started };
    const slot = await acquireStreamSlot(`attach`);
    try {
        await follow(await ask.scope.rpc.sandboxBackups.toFolder({ hostId: ask.hostId(), folder: ask.folder, slugs }), report, run);
    } finally {
        slot?.();
        end();
        // Each sandbox's newest backup is on its row: read again, whatever became of the run.
        void refreshDevices(ask.scope);
    }
    return run.current;
};

// The chosen ones one after another, each its own stream: one that fails does not stop the rest.
const restoreAll = async (ask: RunAsk, report: OperationReport<BackupRun>, started: BackupRun): Promise<BackupRun> => {
    const end = beginDeviceWork({
        machine: ask.machine.key,
        doing: t(`sandbox.deviceBackups.run.restoringHere`),
        what: t(`sandbox.deviceBackups.run.restoring`, { name: ask.machine.label }),
    });
    const run = { current: started };
    const slot = await acquireStreamSlot(`attach`);
    try {
        for (const sandbox of ask.sandboxes) {
            try {
                await follow(await ask.scope.rpc.sandboxBackups.restore({ hostId: ask.hostId(), folder: ask.folder, slug: sandbox.slug }), report, run);
            } catch (error) {
                // Said on its own line; the run goes on to the next.
                run.current = foldRunLine(
                    { ...run.current, error: undefined },
                    { kind: `sandbox`, slug: sandbox.slug, result: `failed`, reason: messageOr(error, t(`sandbox.deviceBackups.run.lost`)) },
                );
                report.progress(run.current);
            }
            // A restored sandbox is a new row on this computer: read it in as each one lands.
            void refreshDevices(ask.scope);
        }
    } finally {
        slot?.();
        end();
    }
    return run.current;
};

interface DailySwitch {
    readonly daily: ComputedRef<boolean | undefined>;
    readonly setDaily: (on: boolean) => Promise<void>;
    readonly dailyRun: OperationView<void, NoticeModel>;
}

// The daily round's switch: what was last pressed here until the computer's facts agree, then the facts. The press is a
// run of its own per computer, so a page closed before the computer answers still has the answer said, and a press
// from another window while it is out is refused rather than sent beside it.
const useDailySwitch = (scope: SandboxScope, machine: () => MachineRow, door: ComputedRef<BackupDoor | undefined>, hostId: () => string): DailySwitch => {
    const said = (): boolean | undefined => door.value?.device.facts?.sandboxBackups;
    const daily = computed(() => dailyAsked.get(machine().key) ?? said());
    const dailyRun = useOperation<void>(() => `devices/${machine().key}/backups/daily`);
    const setDaily = async (on: boolean): Promise<void> => {
        const { key, label } = machine();
        await dailyRun.run({
            what: on ? t(`sandbox.deviceBackups.daily.turningOn`, { name: label }) : t(`sandbox.deviceBackups.daily.turningOff`, { name: label }),
            // The switch says where it stands; only a refusal is worth a receipt.
            quietWhen: () => true,
            failed: (error) => noticeFrom(error, t(`sandbox.deviceBackups.daily.failed`, { name: label })),
            task: async () => {
                dailyAsked.set(key, on);
                try {
                    await scope.rpc.sandboxBackups.daily({ hostId: hostId(), on });
                    await refreshDevices(scope);
                    // Once the computer says what was asked, its own reading speaks again.
                    if (dailyAsked.get(key) === said()) {
                        dailyAsked.delete(key);
                    }
                } catch (error) {
                    dailyAsked.delete(key);
                    throw error;
                }
            },
        });
    };
    return { daily, setDaily, dailyRun };
};

// Deleting one sandbox's backup on the computer's disk, a run per sandbox under the computer: the dialog that asked may
// be closed and the page left by the time the computer answers.
const useBackupDeletes = (scope: SandboxScope, machine: () => MachineRow, hostId: () => string): { deleteHere: (ask: DeleteAsk) => Promise<void>; deletes: BackupDeletes } => {
    const under = (): string => `devices/${machine().key}/backups/delete`;
    const runs = useOperations<string | undefined>(under);
    const newest = computed(() => runs.all.value.at(-1));
    const deletes: BackupDeletes = {
        busy: runs.busy,
        failure: computed(() => {
            const run = newest.value;
            return run?.state === `failed` && run.failure !== undefined ? { slug: run.key.slice(under().length + 1), notice: run.failure } : undefined;
        }),
        said: computed(() => (newest.value?.state === `done` ? newest.value.value : undefined)),
    };
    const deleteHere = async ({ slug, name }: DeleteAsk): Promise<void> => {
        const label = machine().label;
        await runs.run(slug, {
            what: t(`sandbox.deviceBackups.delete.deleting`, { name, machine: label }),
            failed: (error) => noticeFrom(error, t(`sandbox.deviceBackups.delete.failed`, { name })),
            done: (sentence) => sentence,
            task: async () => {
                try {
                    const answer = await scope.rpc.sandboxBackups.deleteHere({ hostId: hostId(), slug });
                    return answer.result === `deleted` ? t(`sandbox.deviceBackups.delete.done`, { name, size: formatBinaryBytes(answer.bytes) }) : undefined;
                } finally {
                    // Its row says what is left there either way: a refusal may still have taken part of it.
                    await refreshDevices(scope);
                }
            },
        });
    };
    return { deleteHere, deletes };
};

export function useDeviceBackups(machine: () => MachineRow): DeviceBackups {
    const scope = useSandboxScope();
    const door = computed(() => backupDoorOf(machine()));
    const backups = useOperation<BackupRun, NoticeModel, BackupRun>(() => `devices/${machine().key}/backups`);
    const restores = useOperation<BackupRun, NoticeModel, BackupRun>(() => `devices/${machine().key}/restores`);

    const hostId = (): string => {
        const at = door.value;
        if (at === undefined) {
            throw new Error(t(`sandbox.deviceBackups.noDoor`, { name: machine().label }));
        }
        return at.hostId;
    };
    // Kept here as well as in storage, which nothing watches, so a dialog opened next starts from it.
    const remembered = reactive(new Map<string, string>());
    const remember = (folder: string): void => {
        remembered.set(machine().key, folder);
        storeValue(backupFolderKey(machine().key), folder);
    };
    const lastFolder = computed(() => remembered.get(machine().key) ?? storedValue(backupFolderKey(machine().key)));
    const askOf = (folder: string, sandboxes: readonly RunEntry[]): RunAsk => {
        remember(folder);
        return { scope, machine: machine(), hostId, folder, sandboxes };
    };

    const toFolder = (folder: string, sandboxes: readonly RunEntry[]): void => {
        const ask = askOf(folder, sandboxes);
        const started = startRun(folder, sandboxes);
        void backups.run({
            what: t(`sandbox.deviceBackups.run.backingUp`, { name: ask.machine.label }),
            progress: started,
            failed: (error) => noticeFrom(error, t(`sandbox.deviceBackups.run.backupFailed`, { name: ask.machine.label })),
            done: (run) => t(`sandbox.deviceBackups.run.backedUp`, { done: runCounts(run).done, total: runCounts(run).total, folder: run.folder }),
            task: (report) => backUp(ask, report, started),
        });
    };

    const restore = (folder: string, sandboxes: readonly RunEntry[]): void => {
        const ask = askOf(folder, sandboxes);
        const started = startRun(folder, sandboxes);
        void restores.run({
            what: t(`sandbox.deviceBackups.run.restoring`, { name: ask.machine.label }),
            progress: started,
            failed: (error) => noticeFrom(error, t(`sandbox.deviceBackups.run.restoreFailed`, { name: ask.machine.label })),
            done: (run) => t(`sandbox.deviceBackups.run.restored`, { done: runCounts(run).done, total: runCounts(run).total, name: ask.machine.label }),
            task: (report) => restoreAll(ask, report, started),
        });
    };

    return {
        door,
        ...useDailySwitch(scope, machine, door, hostId),
        backups,
        restores,
        toFolder,
        restore,
        inFolder: async (folder) => {
            remember(folder);
            return (await scope.rpc.sandboxBackups.inFolder({ hostId: hostId(), folder })).backups;
        },
        saveKit: async (passphrase) => {
            const kit = await scope.rpc.sandboxBackups.kit({ hostId: hostId(), passphrase });
            saveFile(kit.fileName, kit.content);
            return kit.fileName;
        },
        openKit: (content, passphrase) => scope.rpc.sandboxBackups.openKit({ hostId: hostId(), content, passphrase }),
        ...useBackupDeletes(scope, machine, hostId),
        lastFolder,
    };
}
