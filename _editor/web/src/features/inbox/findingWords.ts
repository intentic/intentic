import type { InboxFinding } from "@intentic/extension-api";
import { deriveTitle } from "@intentic/sandbox-contract/text/title";
import { fixStanceLook } from "@intentic/ui";
import type { TitleWords } from "../../models/agent-status/titleWords";

/* WHAT A FINDING SAYS IN A LIST (2027-01-01): the board's card, its panel of what can wait, the Inbox's page and the Android
   app all draw these words. A row is two lines, named as a session is on the same board: what it is about strong and what is
   wrong with it quiet, where its source gave it a short form, then where it is and what is next. Until then a row was its
   source's whole sentence over the paragraph its last agent had closed with, and a card of three findings was read, not
   scanned. Pure: no store, no Vue. */

export interface FindingWords {
    /** What its title is drawn as; undefined for one drawn whole. */
    readonly short: TitleWords | undefined;
    /** The whole title, as a hover says it: with the detail beside it where its source's title is the subject alone. */
    readonly title: string;
    /** Where it is, and its handle. */
    readonly place: string;
    /** How the agent on it stands, and the ink that says so. */
    readonly agent: { readonly label: string; readonly ink: string } | undefined;
    /** What is owed in its source's words; undefined where an agent has said more (`left`). */
    readonly owes: string | undefined;
    /** What its last agent left: the step that is the reader's, or why it is still here. */
    readonly left: FindingLeft | undefined;
}

export interface FindingLeft {
    /** What it opens with, for a row's one line. */
    readonly line: string;
    /** The whole of it. */
    readonly whole: string;
    /** Why the step is needed; undefined where the reason is all there is. */
    readonly why: string | undefined;
    readonly kind: `step` | `why`;
}

/** What a step or a reason opens with: its first sentence, less what it says in brackets, an address by its last part. */
export const openingOf = (text: string): string => deriveTitle(text.replaceAll(/\s*\([^()]*\)/gu, ``));

const leftOf = ({ outcome }: InboxFinding): FindingLeft | undefined => {
    const { step, why } = outcome ?? {};
    const whole = step ?? why;
    return whole === undefined || whole === `` ? undefined : { line: openingOf(whole), whole, why: step === undefined ? undefined : why, kind: step === undefined ? `why` : `step` };
};

const joined = (parts: readonly (string | undefined)[]): string | undefined => parts.filter((part) => part !== undefined && part !== ``).join(` · `) || undefined;

/** `whole` while the board is searched: its title is drawn as it stands and nothing under it is left out, since the match may be there. */
export const findingWords = (finding: InboxFinding, whole = false): FindingWords => {
    const { where, ref, owes, agent } = finding;
    const short = whole ? undefined : finding.short;
    const named = short === undefined ? `` : ` ${short.subject} ${short.detail ?? ``} `;
    // What the short form says is not said again under it.
    const fresh = (part: string | undefined): string | undefined => (part !== undefined && named.includes(` ${part} `) ? undefined : part);
    // A reason is not searched, and would stand where what matched was said.
    const found = leftOf(finding);
    const left = whole && found?.kind === `why` ? undefined : found;
    return {
        short: short === undefined ? undefined : { subject: short.subject, ...(short.detail === undefined ? {} : { detail: short.detail }) },
        title: finding.title === finding.short?.subject && finding.short.detail !== undefined ? `${finding.title}: ${finding.short.detail}` : finding.title,
        place: joined([fresh(where), fresh(ref)]) ?? ``,
        agent: agent === undefined ? undefined : { label: agent.label, ink: fixStanceLook(agent.stance).ink },
        owes: finding.outcome?.step === undefined ? joined([fresh(owes)]) : undefined,
        left,
    };
};

/** The second line of a row in one piece, for a list that draws it in one ink. A step says where it is taken. */
export const findingLine = ({ place, agent, owes, left }: FindingWords): string => joined([left?.kind === `step` ? undefined : place, agent?.label, left?.line ?? owes]) ?? ``;
