import { type BackupStanding, type BackupTrouble, type BackupTroubleKind, BackupTroubleKindSchema, backupTroubleIn } from "@intentic/sandbox-contract/schemas/backup-trouble";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { type HostSummary, parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import type { Logger } from "pino";
import { opt } from "../../opt.js";

/* WHETHER THIS SANDBOX'S BACKUPS CAN BE RELIED ON (2026-12-31). The computer running it keeps several, reads a part of
   them back and restores a sample every week, and says all of it on the sandbox's row in its listing. This watch reads
   that row and tells the owner what nobody would otherwise find out before they need a backup: one that would not restore,
   one that lost the workspace, and no copy outside that computer for over a week, where git is not one already. Each sandbox
   answers for itself alone, so a computer that keeps ten says it once of each and never ten times of one.

   - What is wrong is judged in the contract (schemas/backup-trouble.ts), as a page judges the same row.
   - Told once, when it becomes something worse, and once a week while it stands, since what it stands on is looked at once
     a week. With no copy outside at all nothing is sent: that is an offer, and the editor makes it.
   - Told only of what the computer says now. One that is away is the away watch's (hosts/away/computer-away.ts), and what
     was told stays as it was. */

const MINUTE = 60_000;
export const BACKUP_CARE_EVERY_MS = 30 * MINUTE;
// Once the computers have said at their connecting what they hold.
export const BACKUP_CARE_WARMUP_MS = 5 * MINUTE;
const TOLD_AGAIN_MS = 7 * 24 * 60 * MINUTE;

const rank = (kind: BackupTroubleKind): number => BackupTroubleKindSchema.options.indexOf(kind);

export interface BackupCareRecord {
    // The card of the computer it is about.
    readonly id: string;
    readonly trouble?: BackupTrouble;
    readonly told?: { readonly at: number; readonly kind: BackupTroubleKind };
    // Since when that computer has had no copy of it outside, by this watch: a place nothing arrives in goes stale from
    // here, having no last copy to count from.
    readonly bareSince?: number;
}

export interface BackupCareStore {
    readonly read: () => Promise<BackupCareRecord | undefined>;
    readonly write: (record: BackupCareRecord) => Promise<void>;
}

export type BackupCareNotice = { readonly kind: "trouble"; readonly id: string; readonly trouble: BackupTrouble } | { readonly kind: "over"; readonly id: string };

/** What the computer running this sandbox says of its backups: that computer's card, and the row's own words. */
export interface OwnBackups extends BackupStanding {
    readonly id: string;
}

export interface BackupCareDeps {
    readonly store: BackupCareStore;
    readonly tell: (notice: BackupCareNotice) => Promise<void>;
    // Undefined while no connected computer lists this sandbox.
    readonly own: () => Promise<OwnBackups | undefined>;
    // The roster's answer moved: the editor reads it again.
    readonly changed: () => void;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now: () => number;
}

export interface BackupCare {
    // Reads what the last run kept; resolves once it has.
    readonly restore: () => Promise<void>;
    readonly round: () => Promise<void>;
    // What the roster says of a computer: the trouble of the one that runs this sandbox.
    readonly trouble: (id: string) => BackupTrouble | undefined;
}

/** This sandbox's row among what the computers list, from the side that keeps it: on a PC with WSL both sides list every
 *  sandbox, and only the one that made it takes its backups. Pure. */
export const ownBackupsIn = (devices: readonly Device[], slug: string | undefined): OwnBackups | undefined => {
    const rows = devices.flatMap((device) =>
        device.hostId === undefined || device.online !== true
            ? []
            : (device.sandboxes ?? []).filter((box) => box.slug === slug && box.keptElsewhere === undefined).map((box) => ({ hostId: device.hostId ?? "", facts: device.facts, box })),
    );
    const own = rows.find(({ box }) => box.backups !== undefined) ?? rows[0];
    return own === undefined ? undefined : { id: parseHostConnection(own.hostId).card, backups: own.box.backups, lastBackup: own.box.lastBackup, daily: own.facts?.sandboxBackups };
};

const bare = ({ backups }: BackupStanding): boolean => backups?.outside?.at === undefined;

/** Whether the owner is told now: never of an offer; else it is news, worse than what they were told, or a week old. Pure. */
const toTell = ({ kind }: BackupTrouble, told: BackupCareRecord["told"], now: number): boolean =>
    kind !== "outsideNone" && (told === undefined || rank(kind) > rank(told.kind) || now - told.at >= TOLD_AGAIN_MS);

export const createBackupCare = (deps: BackupCareDeps): BackupCare => {
    let record: BackupCareRecord | undefined;

    const say = async (notice: BackupCareNotice): Promise<void> => {
        try {
            await deps.tell(notice);
        } catch (err) {
            deps.logger.warn({ err, id: notice.id }, "backup care: could not tell the owner about this sandbox's backups");
        }
    };

    const judge = async (own: OwnBackups, now: number): Promise<BackupCareRecord> => {
        const { id } = own;
        const before = record?.id === id ? record : undefined;
        const bareSince = bare(own) ? (before?.bareSince ?? now) : undefined;
        const trouble = backupTroubleIn(own, now, bareSince);
        if (trouble === undefined) {
            if (before?.told !== undefined) {
                deps.logger.info({ id, was: before.told.kind }, "backup care: this sandbox's backups are in order again");
                await say({ kind: "over", id });
            }
            return { id, ...opt("bareSince", bareSince) };
        }
        const news = toTell(trouble, before?.told, now);
        if (news) {
            deps.logger.warn({ id, ...trouble }, "backup care: something is wrong with this sandbox's backups; telling the owner");
            await say({ kind: "trouble", id, trouble });
        }
        return { id, trouble, ...opt("told", news ? { at: now, kind: trouble.kind } : before?.told), ...opt("bareSince", bareSince) };
    };

    return {
        restore: async () => {
            try {
                record = await deps.store.read();
            } catch (err) {
                deps.logger.warn({ err }, "backup care: could not read what was told of this sandbox's backups; it starts over");
            }
        },
        round: async () => {
            const own = await deps.own();
            // An ic from before generations says nothing of them, and nothing is known.
            if (own?.backups === undefined) {
                return;
            }
            const before = record;
            const after = await judge(own, deps.now());
            if (JSON.stringify(after) === JSON.stringify(before)) {
                return;
            }
            record = after;
            if (JSON.stringify(after.trouble) !== JSON.stringify(before?.trouble)) {
                deps.changed();
            }
            try {
                await deps.store.write(after);
            } catch (err) {
                deps.logger.warn({ err }, "backup care: could not keep what was told of this sandbox's backups");
            }
        },
        trouble: (id) => (record?.id === id ? record.trouble : undefined),
    };
};

// The roster as the editor reads it (GET /system/hosts), with what is wrong with the backups of this sandbox.
export const backupsOnRoster = (summaries: readonly HostSummary[], care: Pick<BackupCare, "trouble">): HostSummary[] =>
    summaries.map((summary) => ({ ...summary, ...opt("backups", care.trouble(summary.id)) }));
