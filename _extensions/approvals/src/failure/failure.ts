import type { ApprovalFix, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { t } from "../i18n.js";

// WHAT A FAILURE SAYS AT A GLANCE, AND WHAT IS KEPT FOR WHOEVER PUTS IT RIGHT (2026-12-30). A run writes both: `error` for the
// owner and `report` for the next agent (policy/approvals-execution.ts). One that puts its whole investigation in `error`, as
// every run did while that was the only field, had it printed on the card: twenty lines of run ids and megabytes. Pure, so the
// rule is tested without a host.

// Two or three sentences. The daemon's own words for a failure all fit; a page of findings does not.
const GLANCE = 320;

export interface Told {
    /** The one thing read on the card. */
    readonly words: string;
    /** The rest, folded. */
    readonly report?: string | undefined;
}

/** What a try that came to nothing says of itself, whichever of its two fields it said it in. */
export const toldOf = ({ error, report }: Pick<ApprovalSummary, "error" | "report">): Told => {
    const said = error?.trim() ?? ``;
    if (said === ``) {
        return { words: t(`approvalsView.failedNoReason`), report };
    }
    return said.length <= GLANCE ? { words: said, report } : { words: t(`failure.inReport`), report: [said, report].filter((part) => part !== undefined).join(`\n\n`) };
};

/** How often it has been carried out, the last time included; undefined for once, which every failure is at least. */
export const triesOf = ({ earlier = [] }: Pick<ApprovalSummary, "earlier">): number | undefined => (earlier.length === 0 ? undefined : earlier.length + 1);

/** The step a failure's card asks for: an agent on the cause, or the same thing again. */
export type NextStep = "fix" | "retry";

// An agent that is through with it has done what one can, so what is left is trying again, whether it changed something or
// found nothing to change. One that was cut off or never started has not looked yet.
const LOOKED: ReadonlySet<string> = new Set([`unchanged`, `over`]);

/**
 * What to light on a failed item's card. `fix` is the agent that was on it, if any, and `offered` whether one can be put on it
 * at all. Retry alone carried the same instructions out at the same cause, and led the card until 2026-12-30.
 */
export const nextStepOf = (fix: ApprovalFix | undefined, offered: boolean): NextStep =>
    !offered || fix?.stance === `landed` || (fix?.stance === `ended` && LOOKED.has(fix.said ?? ``)) ? `retry` : `fix`;
