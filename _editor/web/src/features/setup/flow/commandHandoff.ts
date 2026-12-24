import type { SetupReport } from "@intentic/api-contract";

// Where the install command is on its way to a machine, and when a quiet wait needs a word.

// `locked` no command yet; `yours` shown, nothing in flight; `handed` copied or
// given to the app, waiting on the reader's machine; `claimed` a machine redeemed the code, so the wait is earned.
export type Handoff = `locked` | `yours` | `handed` | `claimed`;

export interface HandoffInput {
    readonly commandReady: boolean;
    readonly claimedAt: string | null;
    readonly report: SetupReport | null;
    readonly copied: boolean;
    readonly launched: boolean;
}

export const handoffOf = ({ commandReady, claimedAt, report, copied, launched }: HandoffInput): Handoff => {
    if (!commandReady) {
        return `locked`;
    }
    // A report is proof like the claim stamp, and can arrive first (a preflight failure before redemption).
    if (claimedAt !== null || report !== null) {
        return `claimed`;
    }
    return copied || launched ? `handed` : `yours`;
};

// Once the wait reads as a misunderstanding (ms): a long fuse wherever the command is not the path (compose, a phone,
// an installer), a short one beside a command to paste.
export const nudgeAfterMs = (roundabout: boolean): number => (roundabout ? 3 * 60_000 : 40_000);
// Past this (ms), the correction stops assuming the command never ran and helps a terminal that errored instead.
export const STALLED_MS = 3 * 60_000;
// Claimed with no report yet (ms): only an ic older than reports (a desktop app's pinned one) is silent this long, and
// through the app it stays silent for a whole image pull, so the wait holds its word while the app reports the run.
export const SLOW_BUILD_MS = 6 * 60_000;

// When the wait started (ms): the command becoming runnable, or the reader's last visible act where that is later.
export const waitedFrom = (armedAt: number | undefined, actedAt: number | undefined): number | undefined =>
    actedAt !== undefined && armedAt !== undefined ? Math.max(actedAt, armedAt) : armedAt;

export type NudgeVariant = `emailed` | `terminal` | `downloaded` | `install` | `phone` | `app` | `pcSetup` | `button`;

export interface NudgeReader {
    readonly mobile: boolean;
    // A link back to this screen went to the reader's inbox: their next move is on a laptop, not in a terminal.
    readonly emailed: boolean;
    readonly commandVisible: boolean;
    // The browser offered an installer: nothing was meant to be pasted, and the app's own button does not exist yet.
    readonly installing: boolean;
    readonly downloaded: boolean;
    readonly launched: boolean;
    // The app's last word on the setup it was handed: parked behind this PC's own setup, which it runs first.
    readonly pcSetup?: boolean;
}

// Which reader the correction addresses (SetupNudge draws it).
export const nudgeVariantOf = (reader: NudgeReader): NudgeVariant => {
    if (reader.mobile && reader.emailed) {
        return `emailed`;
    }
    if (reader.commandVisible) {
        return `terminal`;
    }
    if (reader.installing) {
        // Once downloaded, the correction must move on too, or it reads as not noticing the reader's own action.
        return reader.downloaded ? `downloaded` : `install`;
    }
    if (reader.mobile) {
        return `phone`;
    }
    if (!reader.launched) {
        return `button`;
    }
    return reader.pcSetup === true ? `pcSetup` : `app`;
};
