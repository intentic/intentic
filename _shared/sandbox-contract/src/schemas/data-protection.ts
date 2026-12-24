// data-protection: what a sandbox needs to run under a data protection officer's rules (GDPR/RODO, Poland's KRI, the
// AI Act): how long what it keeps is kept, what its audit trail records and for how long, whether the product's own
// analytics may watch it, and the notice its members read about working with an AI. Defaults preserve the earlier
// behaviour except for the copies that only grow on disk: restore points, converted documents and raw command output.
// Thirty days still covers recovering a deleted file, and what the other two hold is made again or was read already
// (a converted document from its source, a command's full output beside the trimmed version the agent read); zero
// remains available for people who want every copy. The public-office preset sets the rest.
import { z } from "zod";

export const AgentRetentionDaysSchema = z
    .number()
    .min(0)
    .max(365)
    .default(3)
    .describe(
        "How many days a finished conversation stays on the board before being put away. Zero means never. Defaults on because each card left behind is a real working copy on disk, not just a row.",
    );

export const HeldCheckoutDaysSchema = z
    .number()
    .int()
    .min(0)
    .max(365)
    .default(7)
    .describe(
        "How many quiet days a held conversation keeps its checkout and dependency overlay. Each held card is a real working copy on disk. After that its work is committed to its branch and the working copy is freed; the conversation stays, and its next turn brings the copy back. Zero means never.",
    );

export const RETENTION_DAYS_MAX = 3650;
const retentionDays = () => z.number().int().min(0).max(RETENTION_DAYS_MAX).default(0);

// Restore points' own default, and what an earlier release's stored zero becomes (settings-history.ts): that copy grows
// without bound on disk, and thirty days still covers recovering a deleted file.
export const RESTORE_POINT_KEEP_DAYS_DEFAULT = 30;
// Converted documents and raw command output (2026-12-19): both grew without bound too, and neither is anybody's work.
// Also what an earlier release's stored zero for either becomes (2026-12-20, settings-history.ts), as for restore points.
export const CACHE_KEEP_DAYS_DEFAULT = 30;
export const RAW_OUTPUT_KEEP_DAYS_DEFAULT = 14;
// What the sandbox kept for a fixed time before it was asked for here (2026-12-24): the browser's screenshots, recordings
// of its windows and of what a computer played, and what a camera saw. The activity record was cut by size alone; each
// entry holds the head of what somebody typed, so it goes by age too.
export const SCREENSHOT_KEEP_DAYS_DEFAULT = 30;
export const RECORDING_KEEP_DAYS_DEFAULT = 7;
export const CAMERA_FRAME_KEEP_DAYS_DEFAULT = 7;
export const ACTIVITY_KEEP_DAYS_DEFAULT = 90;

// One field per kind of copy the sandbox keeps of what people and agents wrote. Zero keeps that kind forever, which is
// what every sandbox did before this block existed, except for the kinds with a default above. A positive value DELETES
// (it does not archive) once the copy is older than that many days, so a person's data asked to be forgotten is gone from
// every place it sat.
// (2026-10-18) `restorePointKeepDays` was `restorePointDays`, whose stored zero meant the old default as often as a
// choice, since the settings page saves every field: renamed so a zero stored from now on is the owner's own.
// (2026-12-20) `cacheKeepDays` and `rawOutputKeepDays` were `cacheDays` and `rawOutputDays`, renamed for the same reason.
export const RetentionSettingsSchema = z.object({
    transcriptDays: retentionDays().describe(
        "How many days a conversation's transcript is kept after its last message, and a listening session's transcript after it stopped. After that the transcript and its backups are deleted for good, not archived. Zero keeps them forever.",
    ),
    restorePointKeepDays: retentionDays()
        .default(RESTORE_POINT_KEEP_DAYS_DEFAULT)
        .describe(
            "How many days the workspace's restore points are kept. These are the snapshots taken every minute while agents work, so files deleted from the workspace stay recoverable until then. Zero keeps every restore point.",
        ),
    privacyVaultDays: retentionDays().describe(
        "How many days the privacy shield remembers a personal value after it last saw it. After that the value and its token are deleted, and the value is matched as new if it comes back. Zero remembers them forever.",
    ),
    cacheKeepDays: retentionDays()
        .default(CACHE_KEEP_DAYS_DEFAULT)
        .describe(
            "How many days converted copies of documents are kept: text read out of PDFs and office files, and the results of reading scans and images. They are made again from the document when read next. Zero keeps them until the cache needs the room.",
        ),
    rawOutputKeepDays: retentionDays()
        .default(RAW_OUTPUT_KEEP_DAYS_DEFAULT)
        .describe(
            "How many days the full, untrimmed output of commands is kept beside the trimmed version the agent read. After that only the trimmed version is left. Zero keeps it until the space is needed.",
        ),
    activityKeepDays: retentionDays()
        .default(ACTIVITY_KEEP_DAYS_DEFAULT)
        .describe(
            "How many days the activity record keeps an entry: a turn starting or ending, a message a chat bot received or sent. Only the newest are kept once the record is large. Deleting a conversation takes its words out of the entries at once. Zero keeps them until the record is large.",
        ),
    screenshotKeepDays: retentionDays()
        .default(SCREENSHOT_KEEP_DAYS_DEFAULT)
        .describe(
            "How many days the agents' browser screenshots are kept. One that a conversation's message shows stays as long as that conversation. Zero keeps them forever.",
        ),
    recordingKeepDays: retentionDays()
        .default(RECORDING_KEEP_DAYS_DEFAULT)
        .describe(
            "How many days recordings are kept: of what agents did in the browser, and the sound of a listening session after it stopped, whose transcript follows `transcriptDays`. Zero keeps them until the space is needed.",
        ),
    cameraFrameKeepDays: retentionDays()
        .default(CAMERA_FRAME_KEEP_DAYS_DEFAULT)
        .describe("How many days camera snapshots are kept, and a watching session's frames after it stopped. Zero keeps them forever."),
});
export type RetentionSettings = z.infer<typeof RetentionSettingsSchema>;

export const AUDIT_RETENTION_DAYS_MIN = 30;
export const AUDIT_RETENTION_DAYS_DEFAULT = 365;
// Poland's KRI regulation (Dz.U. 2024 poz. 773, §20) keeps a public system's logs for two years; the preset uses this.
export const AUDIT_RETENTION_DAYS_PUBLIC_OFFICE = 730;

// The audit trail: who changed a policy, a member, a secret's gate or a setting, and (when asked) who read what. It is
// separate from the activity log, which records the messages team-chat bots send and receive. It is hash-chained, so a
// changed or removed record shows, and it is written by the daemon alone, outside the agent's workspace.
export const AuditSettingsSchema = z.object({
    retentionDays: z
        .number()
        .int()
        .min(AUDIT_RETENTION_DAYS_MIN)
        .max(RETENTION_DAYS_MAX)
        .default(AUDIT_RETENTION_DAYS_DEFAULT)
        .describe(
            "How many days audit records are kept before the oldest are deleted. Public bodies in Poland keep system logs for two years (730 days).",
        ),
    recordReads: z
        .boolean()
        .default(false)
        .describe(
            "Also record who opened which conversation, transcript, file or log, not only who changed something. Off by default because it writes a record on every page someone opens.",
        ),
    forwardUrl: z
        .union([z.literal(""), z.url({ protocol: /^https$/ })])
        .default("")
        .describe(
            "An HTTPS address each audit record is also sent to as it is written, such as your organisation's log collector (SIEM). A copy kept outside the sandbox is the one nobody inside it can change. Empty sends nothing.",
        ),
    forwardSecret: z
        .string()
        .max(200)
        .default("")
        .describe(
            "The name of a stored secret sent as a bearer token with each forwarded record. Empty sends none.",
        ),
});
export type AuditSettings = z.infer<typeof AuditSettingsSchema>;

// Every outward action the guardrails answer for one by one (`outward.actions:<key>`) is declared by the extension that performs it, as
// `<card id>.<action>` (a cli card's `broker.actions` and `commandActions`, extension-manifest capability-broker.ts), and
// the daemon serves the enabled extensions' union (`GET /settings/outward-actions`) to the Guardrails page and the
// public-office preset. Writes only: a rule on `messages.read` would hold a bot reading its own channel.
// (2026-11-25) Until then this file listed every service's keys (Discord, Slack, Telegram and WhatsApp, which the
// daemon's outbound sniffer matched; IMAP and Microsoft 365, whose CLIs consult them; e-urzad's office acts), and the
// list drifted from what the gates consulted.

export const OutwardActionSchema = z.object({
    key: z.string().min(1).describe("The guardrail item that answers for it: `<card id>.<action>`, such as `slack.message.send`."),
    extension: z.string().min(1).describe("The enabled extension that declares it (`publisher.name`)."),
    unruled: z
        .literal("hold")
        .optional()
        .describe("The extension declares that it should wait for the owner. The guardrails decide; this no longer does."),
});
export type OutwardAction = z.infer<typeof OutwardActionSchema>;

export const OutwardActionsSchema = z.object({
    actions: z
        .array(OutwardActionSchema)
        .describe("Every outward action the enabled extensions declare that is more than a read, once each. Starting a subagent is the sandbox's own, and not among them."),
});
export type OutwardActions = z.infer<typeof OutwardActionsSchema>;

// The service an action key belongs to: its first segment, the card id (`discord`, `imap`).
export const outwardActionService = (key: string): string => key.split(".")[0] ?? key;

export const AI_NOTICE_TEXT_MAX = 4000;

// The AI Act's literacy duty (Art. 4) falls on whoever puts staff in front of an AI system. This is the card that tells
// them, once, what they are working with. Off by default: a developer does not need to be told, and the preset turns
// it on.
export const AiNoticeSchema = z.object({
    show: z
        .boolean()
        .default(false)
        .describe(
            "Show members a short notice the first time they open this sandbox: that they are working with an AI, that it makes mistakes, what to check before acting on its answers, and what not to paste into it. They confirm it once, and the confirmation is recorded.",
        ),
    text: z
        .string()
        .max(AI_NOTICE_TEXT_MAX)
        .default("")
        .describe(
            "Your own wording for that notice, such as your office's rules for using AI. Empty shows the built-in text in the reader's language.",
        ),
});
export type AiNotice = z.infer<typeof AiNoticeSchema>;

// Where the key that encrypts the sandbox's stores at rest (secrets, the credential vault, the privacy shield's vault)
// is read from: a file path in the daemon's environment, normally a secret mounted from outside the sandbox's volumes.
// Unset, those stores stay plain files readable only by their owner, as they always were.
export const AT_REST_KEY_FILE_ENV = "INTENTIC_AT_REST_KEY_FILE";
