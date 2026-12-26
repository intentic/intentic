import type { RetentionSettings } from "@intentic/sandbox-contract/schemas/data-protection";
import type { IconName } from "@intentic/ui";

// Keeping's periods, row by row: the page draws them with a box each (SandboxRetention.vue, AuditKeeping.vue) and its
// outline with the box as a block (RetentionOutline.vue), from these lists so the two cannot differ. Every period the
// sandbox keeps anything for is here, whichever settings key holds it (2026-12-20): the copies of what people and agents
// wrote (`settings.retention`), how long a finished agent stays on the board and an idle one keeps its files
// (`agentRetentionDays`, `heldCheckoutDays`, Agent ▸ Finishing's rows until then), and the audit trail
// (`settings.audit.retentionDays`). The keys stay where they were; only where they are set moved.
export type RetentionKind = keyof RetentionSettings;
export type KeepingKey = RetentionKind | `agentRetentionDays` | `heldCheckoutDays`;

export interface KeepingRow {
    readonly key: KeepingKey;
    readonly icon: IconName;
    readonly title: string;
}

// Simple: the records an owner comes here about. What is kept of the conversations, how far back a lost file can be
// brought, and how long a finished agent stays on the board before it is archived.
export const RECORD_ROWS: readonly KeepingRow[] = [
    { key: `transcriptDays`, icon: `comments`, title: `sandbox.retention.transcripts` },
    { key: `restorePointKeepDays`, icon: `history`, title: `sandbox.retention.restorePoints` },
    { key: `agentRetentionDays`, icon: `archive`, title: `sandbox.retention.finishedAgents` },
];

// Advanced: what the sandbox keeps while agents work: an idle agent's files, the record of what agents did, then what
// nobody wrote and the engine mostly makes again.
export const WORKING_ROWS: readonly KeepingRow[] = [
    { key: `heldCheckoutDays`, icon: `folder`, title: `sandbox.retention.heldCheckouts` },
    { key: `activityKeepDays`, icon: `wave-pulse`, title: `sandbox.retention.activity` },
    { key: `screenshotKeepDays`, icon: `desktop`, title: `sandbox.retention.screenshots` },
    { key: `recordingKeepDays`, icon: `play`, title: `sandbox.retention.recordings` },
    { key: `cameraFrameKeepDays`, icon: `camera`, title: `sandbox.retention.cameraFrames` },
    { key: `privacyVaultDays`, icon: `eye-slash`, title: `sandbox.retention.privacyVault` },
    { key: `cacheKeepDays`, icon: `image`, title: `sandbox.retention.caches` },
    { key: `rawOutputKeepDays`, icon: `align-left`, title: `sandbox.retention.rawOutput` },
];

// The audit trail's period, first in how the audit trail is kept (AuditKeeping.vue). Never forever: a trail that could be
// switched off records nothing.
export const AUDIT_ROW = { icon: `list-check`, title: `sandbox.retention.audit` } as const satisfies {
    readonly icon: IconName;
    readonly title: string;
};

// The page's level is kept under this name (parts/sandbox/pageDetail.ts), which its outline reads too.
export const KEEPING_PAGE = `retention`;

// The cards only Advanced draws: landing on either opens Advanced for the visit.
export const KEEPING_ADVANCED = [`retention-working`, `retention-audit`];

// The unit after each box. A fixed width, so "forever" on one row and "days" on the next leave the boxes in one column.
export const UNIT = `w-16 shrink-0 whitespace-nowrap text-xs text-muted`;
