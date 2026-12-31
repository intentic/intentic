import type { BackupCheckedAnswer, BackupFrom, BackupGeneration, BackupHolds, SandboxBackupLine } from "@intentic/sandbox-contract/schemas/device-backups";
import type { NoticeModel } from "@intentic/ui";
import { messageOr, noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { acquireStreamSlot } from "../../../../lib/streamBudget";
import { type BackupRun, foldRunLine, runCounts, startRun } from "../../../../models/sandbox/devices/backups/deviceBackups";
import type { MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import { type OperationReport, type Operations, type OperationView, useOperation, useOperations } from "../../../../workbench/operations/operations";
import { backUpAll, type BackupRunView, follow, refreshDevices, type RunEntry, RunRefused } from "./backupRuns";

// THE GENERATIONS A COMPUTER KEEPS, PRESSED FROM ITS PAGE (2026-12-31): one put back into a folder or over the sandbox
// itself, the place its copy outside goes to and that copy taken now, its backups looked at now, and a doubted one said to
// be right. The copies and the restores are the section's own runs (useDeviceBackups.ts), so one runs on a computer at a
// time and its page says it at the head of the section; the rest are one call each, a ledger run per subject, so a dialog
// closed before the computer answers still has the answer said.

/** One generation of a sandbox, as the reader picked it. */
export interface GenerationPick {
    readonly slug: string;
    /** What the reader knows the sandbox by. */
    readonly name: string;
    readonly from: BackupFrom;
    readonly generation: BackupGeneration;
    /** The generation said inside a sentence (backupGenerations.ts `generationMoment`). */
    readonly moment: string;
}

export interface Generations {
    /** What one holds, read off its repository. */
    readonly holds: (pick: GenerationPick) => Promise<BackupHolds>;
    /** Every backup a folder on that computer holds of one sandbox, newest first. */
    readonly inFolder: (folder: string, slug: string) => Promise<readonly BackupGeneration[]>;
    readonly intoFolder: (pick: GenerationPick, to: string) => void;
    /** Over the sandbox itself, which is stopped for it; `own` for the one serving this page, whose answer goes with it. */
    readonly intoSandbox: (pick: GenerationPick, own: boolean) => void;
    /** Where the copy outside goes, "" for nowhere; answers whether it was set. A refusal is `outsideRun`'s. */
    readonly setOutside: (place: string, synced: boolean) => Promise<boolean>;
    readonly outsideRun: OperationView<string | null, NoticeModel>;
    readonly copyOutside: (place: string, sandboxes: readonly RunEntry[]) => void;
    readonly check: (entry: RunEntry) => Promise<void>;
    readonly accept: (entry: RunEntry) => Promise<void>;
    /** The newest look or yes on one sandbox: whether it is out, what it came to, and why it did not. */
    readonly checks: LookRuns<BackupCheckedAnswer>;
    readonly accepts: LookRuns<void>;
}

/** Runs of one kind on a computer's sandboxes, by slug. */
export interface LookRuns<T> {
    readonly busy: (slug: string) => boolean;
    readonly value: (slug: string) => T | undefined;
    readonly failure: (slug: string) => NoticeModel | undefined;
}

interface Section {
    readonly machine: () => MachineRow;
    readonly hostId: () => string;
    readonly backups: BackupRunView;
    readonly restores: BackupRunView;
}

const fromOf = (pick: GenerationPick) => ({ slug: pick.slug, from: pick.from, snapshot: pick.generation.id });

// A run of one sandbox to its end. The sandbox serving this page is stopped for a restore over itself, and what it was
// saying ends there: once it had begun, that is the restore going on without this page rather than a failure.
const oneRun = async (open: () => Promise<AsyncIterable<SandboxBackupLine>>, slug: string, own: boolean, report: OperationReport<BackupRun>, started: BackupRun): Promise<BackupRun> => {
    const run = { current: started };
    const slot = await acquireStreamSlot(`attach`);
    try {
        await follow(await open(), report, run);
    } catch (error) {
        const state = run.current.states[slug];
        const begun = state?.phase !== undefined && state.result === undefined;
        run.current =
            own && begun && !(error instanceof RunRefused)
                ? { ...run.current, away: true }
                : foldRunLine({ ...run.current, error: undefined }, { kind: `sandbox`, slug, result: `failed`, reason: messageOr(error, t(`sandbox.deviceBackups.run.lost`)) });
        report.progress(run.current);
    } finally {
        slot?.();
        void refreshDevices();
    }
    return run.current;
};

const looksOf = <T>(runs: Operations<T, NoticeModel>): LookRuns<T> => ({
    busy: (slug) => runs.at(slug)?.state === `running`,
    value: (slug) => (runs.at(slug)?.state === `done` ? runs.at(slug)?.value : undefined),
    failure: (slug) => (runs.at(slug)?.state === `failed` ? runs.at(slug)?.failure : undefined),
});

export const useGenerations = ({ machine, hostId, backups, restores }: Section): Generations => {
    const under = (what: string): string => `devices/${machine().key}/backups/${what}`;
    const outsideRun = useOperation<string | null>(() => under(`outside`));
    const checkRuns = useOperations<BackupCheckedAnswer>(() => under(`check`));
    const acceptRuns = useOperations<void>(() => under(`accept`));

    const restoreOne = (pick: GenerationPick, own: boolean, said: NonNullable<BackupRun[`said`]>, open: () => Promise<AsyncIterable<SandboxBackupLine>>): void => {
        const { key } = machine();
        const started = startRun(``, [pick], said);
        const away = t(`sandbox.deviceBackups.back.away`, { name: pick.name });
        void restores.run({
            what: said.going,
            progress: started,
            machines: { on: [key], sandboxes: [pick.slug], doing: said.going },
            ...(own ? { endsInRestart: { quiet: { title: said.going, detail: away }, untilAnswered: true } } : {}),
            failed: (error) => noticeFrom(error, t(`sandbox.deviceBackups.back.failed`, { name: pick.name })),
            done: (run) => (run.away === true ? away : runCounts(run).done === 1 ? said.ended : t(`sandbox.deviceBackups.back.failed`, { name: pick.name })),
            task: (report) => oneRun(open, pick.slug, own, report, started),
        });
    };

    return {
        holds: (pick) => sandboxRpc.sandboxBackups.holds({ hostId: hostId(), ...fromOf(pick) }),
        inFolder: async (folder, slug) => (await sandboxRpc.sandboxBackups.generations({ hostId: hostId(), folder, slug })).generations,
        intoFolder: (pick, to) => {
            const words = { name: pick.name, moment: pick.moment, machine: machine().label };
            const said = { going: t(`sandbox.deviceBackups.back.toFolder`, words), ended: t(`sandbox.deviceBackups.back.inFolder`, words) };
            restoreOne(pick, false, said, () => sandboxRpc.sandboxBackups.restoreFiles({ hostId: hostId(), ...fromOf(pick), to }));
        },
        intoSandbox: (pick, own) => {
            const words = { name: pick.name, moment: pick.moment };
            const said = { going: t(`sandbox.deviceBackups.back.over`, words), ended: t(`sandbox.deviceBackups.back.restored`, words) };
            restoreOne(pick, own, said, () => sandboxRpc.sandboxBackups.restoreInto({ hostId: hostId(), ...fromOf(pick) }));
        },
        setOutside: async (place, synced) => {
            const { label } = machine();
            const run = await outsideRun.run({
                what: t(`sandbox.deviceBackups.outside.setting`, { name: label }),
                // Its row says where it stands; only a refusal is worth a receipt.
                quietWhen: () => true,
                failed: (error) => noticeFrom(error, t(`sandbox.deviceBackups.outside.failed`, { name: label })),
                task: async () => {
                    const answer = await sandboxRpc.sandboxBackups.setOutside({ hostId: hostId(), place, ...(synced ? { synced } : {}) });
                    await refreshDevices();
                    return answer.place;
                },
            });
            return run?.state === `done`;
        },
        outsideRun,
        copyOutside: (place, sandboxes) => {
            const { key, label } = machine();
            const started = startRun(place, sandboxes);
            void backups.run({
                what: t(`sandbox.deviceBackups.outside.copying`, { name: label }),
                progress: started,
                machines: { on: [key], sandboxes: sandboxes.map((sandbox) => sandbox.slug), doing: t(`sandbox.deviceBackups.run.doing`) },
                failed: (error) => noticeFrom(error, t(`sandbox.deviceBackups.run.backupFailed`, { name: label })),
                done: (run) => t(`sandbox.deviceBackups.run.backedUp`, { done: runCounts(run).done, total: runCounts(run).total, folder: run.folder }),
                task: (report) =>
                    backUpAll(() => sandboxRpc.sandboxBackups.copyOutside({ hostId: hostId(), slugs: sandboxes.map((sandbox) => sandbox.slug) }), report, started),
            });
        },
        check: async ({ slug, name }) => {
            await checkRuns.run(slug, {
                what: t(`sandbox.deviceBackups.look.checking`, { name }),
                failed: (error) => noticeFrom(error, t(`sandbox.deviceBackups.look.checkFailed`, { name })),
                done: (answer) => (answer.result === `damaged` ? t(`sandbox.deviceBackups.look.checkedBad`, { name }) : t(`sandbox.deviceBackups.look.checked`, { name })),
                task: async () => {
                    try {
                        return await sandboxRpc.sandboxBackups.check({ hostId: hostId(), slug });
                    } finally {
                        await refreshDevices();
                    }
                },
            });
        },
        accept: async ({ slug, name }) => {
            await acceptRuns.run(slug, {
                what: t(`sandbox.deviceBackups.look.accepting`, { name }),
                quietWhen: () => true,
                failed: (error) => noticeFrom(error, t(`sandbox.deviceBackups.look.acceptFailed`, { name })),
                task: async () => {
                    await sandboxRpc.sandboxBackups.accept({ hostId: hostId(), slug });
                    await refreshDevices();
                },
            });
        },
        checks: looksOf(checkRuns),
        accepts: looksOf(acceptRuns),
    };
};
