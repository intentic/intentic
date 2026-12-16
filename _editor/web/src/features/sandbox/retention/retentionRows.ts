import type { RetentionSettings } from "@intentic/sandbox-contract/schemas/data-protection";
import type { IconName } from "@intentic/ui";

// Retention's table, row by row: the page draws it with a box each (SandboxRetention.vue) and its outline with the box
// as a block (RetentionOutline.vue), from this one list so the two cannot differ. The audit trail's row is last on both.
export type RetentionKind = keyof RetentionSettings;

export const RETENTION_ROWS: readonly { readonly key: RetentionKind; readonly icon: IconName; readonly title: string; readonly note: string }[] = [
    { key: `transcriptDays`, icon: `comments`, title: `sandbox.retention.transcripts`, note: `sandbox.retention.transcriptsNote` },
    { key: `restorePointKeepDays`, icon: `history`, title: `sandbox.retention.restorePoints`, note: `sandbox.retention.restorePointsNote` },
    { key: `privacyVaultDays`, icon: `eye-slash`, title: `sandbox.retention.privacyVault`, note: `sandbox.retention.privacyVaultNote` },
    { key: `cacheDays`, icon: `image`, title: `sandbox.retention.caches`, note: `sandbox.retention.cachesNote` },
    { key: `rawOutputDays`, icon: `align-left`, title: `sandbox.retention.rawOutput`, note: `sandbox.retention.rawOutputNote` },
];

export const AUDIT_ROW = { icon: `list-check`, title: `sandbox.retention.audit`, note: `sandbox.retention.auditNote` } as const satisfies {
    readonly icon: IconName;
    readonly title: string;
    readonly note: string;
};

// The unit after each box. A fixed width, so "forever" on one row and "days" on the next leave the boxes in one column.
export const UNIT = `w-16 shrink-0 whitespace-nowrap text-xs text-muted`;
