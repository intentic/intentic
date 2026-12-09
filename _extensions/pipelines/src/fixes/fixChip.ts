import { t } from "../i18n.js";

/* THE FIX CHIP'S WORDS on a run row (PipelineRunRow.vue): the card its tooltips draw, the tone a fix's stance wears there,
   and the agent's age at chip width. Split out of the row (2026-12-09) when the verdict's card joined them. */

// v-tooltip's card (`Tip` in @intentic/ui), spelled out here: this extension reaches the kit only through extension-ui.
export type TipTone = "info" | "success" | "warning" | "danger";
export interface Tip {
    readonly title: string;
    readonly tone?: TipTone | undefined;
    readonly rows?: readonly { readonly label: string; readonly value: string | number; readonly tone?: TipTone | undefined }[];
    readonly note?: string;
}

// Agent's age at chip width: one short token, not `timeAgo`'s sentence-length reading (which stays in the tooltip).
export const compactAge = (at: number): string => {
    const minutes = Math.floor((Date.now() - at) / 60_000);
    if (minutes < 60) {
        // `<1m`, not `now`: 'Agent working now' reads redundant, 'Fix ready now' reads like an invitation.
        return minutes < 1 ? t(`pipelineRunRow.age.underMinute`) : t(`pipelineRunRow.age.minutes`, { n: minutes });
    }
    const hours = Math.floor(minutes / 60);
    return hours < 24 ? t(`pipelineRunRow.age.hours`, { n: hours }) : t(`pipelineRunRow.age.days`, { n: Math.floor(hours / 24) });
};

// The tone a fix's stance (fixStance.ts) wears on its chip's card.
export const stanceTone = (kind: string): TipTone | undefined => {
    switch (kind) {
        case `working`:
        case `ready`:
            return `info`;
        case `needs-you`:
        case `ended`:
            return `warning`;
        case `landed`:
            return `success`;
        default:
            return undefined;
    }
};

/** Why nothing in the code failed (useRunVerdict), as the card on the row's chip and its two buttons: each reason a row,
 *  then the move. */
export const notCodeTipOf = (reasons: readonly string[]): Tip => ({
    title: t(`pipelineRunRow.notCodeTitle`),
    tone: `warning`,
    rows: reasons.map((reason) => ({ label: t(`tip.why`), value: reason })),
    note: t(`pipelineRunRow.notCodeNote`),
});
