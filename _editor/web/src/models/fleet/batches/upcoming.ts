import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import type { BacklogItem, BacklogSummary } from "@intentic/sandbox-contract/schemas/backlogs";
import type { WaitingFinding } from "@intentic/sandbox-contract/schemas/findings";

// WORK NOBODY HAS STARTED, as the board draws it (2026-12-31): one item a list takes next, one finding of tonight's, one run
// an automation has booked. Each is a draft somebody else wrote: it can be read, and there is nothing in it to edit. Until
// then a list of seven hundred items was one row with a time on it, and a booked run was on no board at all.

export interface UpcomingDraft {
    readonly id: string;
    readonly title: string;
    /** Where it comes from, after its title. */
    readonly from?: string | undefined;
    /** What its agent is given to go on, read by opening it. */
    readonly words?: { readonly text: string; readonly markdown: boolean } | undefined;
    /** The thing itself, at its source. */
    readonly url?: string | undefined;
}

/** How many of a kind stand on the board unopened; the rest are a press away. */
export const DRAFTS_AT_REST = 3;
/** How many more each press shows. */
export const DRAFTS_STEP = 20;

export const itemDraft = ({ id, title, group, url, detail }: Pick<BacklogItem, `id` | `title` | `group` | `url` | `detail`>): UpcomingDraft => ({
    id,
    title,
    from: group,
    words: detail === undefined ? undefined : { text: detail, markdown: false },
    url,
});

export const findingDraft = ({ id, title, url }: WaitingFinding): UpcomingDraft => ({ id, title, url });

export interface ScheduledRun extends UpcomingDraft {
    readonly at: number;
    /** It looks first, and runs only when its check passes. */
    readonly checks: boolean;
}

// A check that always passes is one written to satisfy a form.
const looksFirst = ({ guard, source }: Pick<AutomationSummary, `guard` | `source`>): boolean => source !== undefined || (guard !== undefined && guard.trim() !== `true`);

// One that only sends a notification, or wakes an extension's own code, is no agent's work.
const worksAnAgent = ({ target }: Pick<AutomationSummary, `target`>): boolean => target?.kind !== `notify` && target?.kind !== `extension`;

/** The runs that are booked for an agent, the soonest first. */
export const scheduledRuns = (automations: readonly AutomationSummary[]): ScheduledRun[] =>
    automations
        .flatMap((automation) =>
            automation.enabled && automation.nextRun !== undefined && worksAnAgent(automation)
                ? [
                      {
                          id: automation.id,
                          title: automation.id,
                          from: automation.note,
                          words: { text: automation.prompt, markdown: true },
                          at: automation.nextRun,
                          checks: looksFirst(automation),
                      },
                  ]
                : [],
        )
        .toSorted((left, right) => left.at - right.at || left.id.localeCompare(right.id));
