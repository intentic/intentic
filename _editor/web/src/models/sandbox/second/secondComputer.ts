import type { SandboxSummary, SecondHost } from "@intentic/api-contract";
import { t } from "@intentic/ui/i18n";
import { timeAgo } from "@intentic/ui/format";

/* THE COMPUTER THAT WOULD TAKE A SANDBOX OVER (2026-12-31; api-contract second-schemas.ts), as its owner reads it: named on
 * the sandbox's page while all is well, pressed for in the recovery panel once the sandbox is lost. Pure. */

/** What a press comes to now. */
export type TakeOverStand =
    // Pressed, and that computer has not begun; or it restores the backup.
    | { readonly kind: `asked` | `taking` }
    | { readonly kind: `ready`; readonly backupAt: number }
    // It was not heard lately: switched on, it can.
    | { readonly kind: `off` }
    | { readonly kind: `cannot`; readonly why: string };

export const takeOverStand = (second: SecondHost): TakeOverStand => {
    if (second.takingSince !== undefined) {
        return { kind: `taking` };
    }
    if (second.askedAt !== undefined) {
        return { kind: `asked` };
    }
    if (!second.here) {
        return { kind: `off` };
    }
    const backupAt = second.backupAt === undefined ? Number.NaN : Date.parse(second.backupAt);
    return Number.isNaN(backupAt) ? { kind: `cannot`, why: second.problem ?? t(`sandbox.second.noBackup`) } : { kind: `ready`, backupAt };
};

export const backupAge = (at: number, now: number = Date.now()): string => timeAgo(at, { now, days: true });

// Its owner is told once a computer is given up on; without that word (messages switched off, a computer that is off at
// times) the way over is offered once the silence is long past a restart's.
const OFFERED_AFTER_MS = 5 * 60_000;

/** Whether the way over is offered to the reader of a sandbox that does not answer. */
export const takeOverOffered = (sandbox: Pick<SandboxSummary, `tier` | `hosted` | `secondHost` | `silence`> | undefined, outageMs: number): boolean => {
    const second = sandbox?.secondHost ?? undefined;
    if (sandbox === undefined || second === undefined || sandbox.tier !== `owner` || (sandbox.hosted ?? null) !== null) {
        return false;
    }
    return (sandbox.silence ?? undefined) !== undefined || second.takingSince !== undefined || second.askedAt !== undefined || outageMs >= OFFERED_AFTER_MS;
};
