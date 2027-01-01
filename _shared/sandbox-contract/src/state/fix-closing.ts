import { oneLine } from "@intentic/base/one-line";
import { z } from "zod";
import { CI_OWNER_STEP_MARK } from "../schemas/ci-fix-closings.js";
import { utcDayOf } from "../time/zone.js";
import type { FixStanceKind } from "./fix-stance.js";

/* WHAT AN AGENT SENT AFTER A PROBLEM CAME BACK WITH, read off its closing message, for a problem no landed change speaks
   for (2026-12-30). Until then `Owner step:` was the one ending that was not a commit, read by each source for itself, and
   two problems sat in the Inbox after three agents had answered them. An agent sent after an outdated SDK found it already
   replaced and wrote "Owner step: No action is needed", which made waiting the owner's move. Another named the button that
   publishes the website, and the row said "Nothing changed". So there are two endings and a reason: a step that is the
   owner's, a problem that clears by itself, and why it is still there. */

const CLEARS_MARK = "Clears by itself:";

// As the board's own steps are cut (pipelines' owner-steps.ts): room for where, what to paste and what then; a paragraph
// past it is the transcript's.
const TEXT_MAX = 600;
const WHY_MAX = 400;

const FixClosingSchema = z.object({
    // What only the owner can do, and where.
    step: z.string().optional(),
    // Nobody owes anything: it is already fixed, or goes once a change ships. `by` is when it should be gone (ms).
    clears: z.object({ by: z.number().optional() }).optional(),
    // Why the problem is still there, the first thing the message says beside either.
    why: z.string().optional(),
});
export type FixClosing = z.infer<typeof FixClosingSchema>;
// As a source keeps it: with when the turn that said it ended, unknown for one kept as a bare step before 2026-12-30.
export const KeptFixClosingSchema = FixClosingSchema.extend({ at: z.number().optional() });
export type KeptFixClosing = z.infer<typeof KeptFixClosingSchema>;

/** The line of a brief that says which endings are read, and by whom (`Operations`). */
export const fixClosingLine = (reader: string): string =>
    `- ${reader} shows the owner how your final message begins. Something only the owner can do: \`${CI_OWNER_STEP_MARK} <what to do, in under ten words>. <exactly how, and where>\`. Nothing left for anybody, because it is already fixed or goes once your change ships: \`${CLEARS_MARK} <YYYY-MM-DD it should be gone by>, <why>\`. After that line, the cause in a sentence or two.`;

/** What the agent on a problem is told when the owner says yes to a step one left them. */
export const fixStepGrant = (step: string): string =>
    `The owner read this step, which an agent left them on this problem, and asks you to take it:\n\n${step}\n\nThat is their yes to this step, in production too, and to nothing beyond it. If nothing you have reaches it, it goes back to them with what is missing.`;

// Leading markdown a line is wrapped in: emphasis, a list bullet, a quote, a heading.
const DECORATION = /^[\s>*_#-]*/;
const bare = (line: string): string => line.replace(DECORATION, "");
const startsWith = (line: string, mark: string): boolean => bare(line).toLowerCase().startsWith(mark.toLowerCase());

// A paragraph as one line of plain words: no emphasis, no code marks, a link by its name.
const plain = (lines: readonly string[]): string =>
    lines
        .map((line) => line.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*|__|`/g, "").trim())
        .filter((line) => line !== "")
        .join(" ")
        .replace(/^[*_]+\s*/, "")
        .trim();

const paragraphsOf = (closing: string): string[][] =>
    closing
        .replaceAll(/^```.*?^```/gms, "")
        .split(/\n[ \t]*\n/)
        .map((paragraph) => paragraph.split("\n"));

// A heading, a table, a list, a rule or a picture: nothing that reads as a reason by itself.
const NOT_PROSE = /^\s*(?:#|\||[-*+]\s|\d+[.)]\s|-{3,}|!\[)/;
// "Cause:" before the cause.
const LABEL = /^(?:root cause|the cause|cause|why)\s*:\s*/i;

const reasonIn = (paragraphs: readonly (readonly string[])[]): string | undefined => {
    const prose = paragraphs.find((lines) => lines.some((line) => line.trim() !== "") && !NOT_PROSE.test(lines.find((line) => line.trim() !== "") ?? ""));
    const said = plain(prose ?? []);
    const reason = said.replace(LABEL, "");
    return reason === "" ? undefined : oneLine(reason === said ? said : `${reason.charAt(0).toUpperCase()}${reason.slice(1)}`, WHY_MAX);
};

// A step that says there is none, which an agent with only one line to end on wrote where it had nothing to ask.
const NO_STEP = /^(?:none|no (?:owner )?(?:action|step)s?|nothing(?: (?:for you |left )?to do)?)(?: (?:is|are))?(?: (?:needed|required|left))?\s*(?:[.,:;!—–-]\s*|$)/i;
// One that names only what the owner has already said yes to ("none beyond the deploy you approved").
const NO_MORE = /^none (?:beyond|besides|other than|except)\b/i;
const LEADING_DAY = /^\W*(\d{4}-\d{2}-\d{2})\b[\s.,:;)—–-]*/;

/** The end of the UTC day a line opens with, and the rest of it. */
const dayIn = (text: string): { readonly by?: number; readonly rest: string } => {
    const [whole, day] = LEADING_DAY.exec(text) ?? [];
    const by = day === undefined ? Number.NaN : Date.parse(`${day}T23:59:59Z`);
    return whole === undefined || Number.isNaN(by) ? { rest: text } : { by, rest: text.slice(whole.length) };
};

/** What a closing message says it came to; undefined when it says nothing at all. */
export const fixClosingOf = (closing: string): FixClosing | undefined => {
    const paragraphs = paragraphsOf(closing);
    const marks = [CI_OWNER_STEP_MARK, CLEARS_MARK];
    const at = paragraphs.findIndex((lines) => lines.some((line) => marks.some((mark) => startsWith(line, mark))));
    const lines = paragraphs[at] ?? [];
    const first = lines.findIndex((line) => marks.some((mark) => startsWith(line, mark)));
    const mark = marks.find((each) => startsWith(lines[first] ?? "", each));
    if (mark === undefined) {
        const why = reasonIn(paragraphs);
        return why === undefined ? undefined : { why };
    }
    const said = plain([bare(lines[first] ?? "").slice(mark.length), ...lines.slice(first + 1)]);
    // The reason follows the line; one written before it is the next best.
    const why = reasonIn(paragraphs.slice(at + 1)) ?? reasonIn([...paragraphs.slice(0, at), lines.slice(0, first)]);
    const clears = (text: string): FixClosing => {
        const { by, rest } = dayIn(text);
        return { clears: by === undefined ? {} : { by }, why: rest === "" ? why : oneLine(rest, WHY_MAX) };
    };
    if (mark === CLEARS_MARK) {
        return clears(said);
    }
    if (NO_MORE.test(said)) {
        return { clears: {}, why };
    }
    const none = NO_STEP.exec(said);
    if (none !== null) {
        return clears(said.slice(none[0].length));
    }
    return { step: said === "" ? undefined : oneLine(said, TEXT_MAX), why };
};

/** The bare steps a source kept by conversation before 2026-12-30, as the closings they were. */
export const closingsOfSteps = (steps: Readonly<Record<string, string>>): Record<string, KeptFixClosing> =>
    Object.fromEntries(Object.entries(steps).map(([conversationId, step]) => [conversationId, fixClosingOf(`${CI_OWNER_STEP_MARK} ${step}`) ?? {}]));

/** A closing in a line, for the next agent and the agents' tools. */
export const fixClosingWords = ({ step, clears, why }: FixClosing): string =>
    [
        step === undefined ? undefined : `left the owner a step: ${step}`,
        clears === undefined ? undefined : `said it clears by itself${clears.by === undefined ? "" : ` by ${utcDayOf(clears.by)}`}`,
        why === undefined ? undefined : `reason given: ${why}`,
    ]
        .filter((part) => part !== undefined)
        .join(" · ");

/* WHAT A SOURCE'S WIRE CARRIES OF IT, beside the agent's stance. */

export const fixCameToShape = {
    // What its last turn said only the owner can do.
    ownerStep: z.string().optional(),
    // Its last turn's word that nothing is left for anybody: when it said so, and when the problem should be gone, where it
    // is one that goes by itself.
    clears: z.object({ at: z.number(), by: z.number().optional() }).optional(),
    // Why it ended where it did, in its own words.
    why: z.string().optional(),
};
type FixCameTo = z.infer<z.ZodObject<typeof fixCameToShape>>;

// However far off a day an agent names: past it the problem is the owner's again.
const CLEARS_AT_MOST_MS = 31 * 24 * 60 * 60_000;

/** `endedAt` stands in for a closing kept without its time; `usualMs` is how long such a problem has to clear when its agent
 *  named no day, absent for one that never goes by itself. */
export const fixCameTo = (closing: KeptFixClosing | undefined, endedAt: number, usualMs: number | undefined): FixCameTo => {
    if (closing === undefined) {
        return {};
    }
    const at = closing.at ?? endedAt;
    const by = usualMs === undefined ? undefined : Math.min(closing.clears?.by ?? at + usualMs, at + CLEARS_AT_MOST_MS);
    return { ownerStep: closing.step, clears: closing.clears === undefined ? undefined : { at, by }, why: closing.why };
};

/** What there is to read of an agent that is done: its step and its reason. Nothing while it is still at it, nor of a fix
 *  that landed, which speaks for itself. */
export const fixOutcomeOf = (
    agent: (FixCameTo & { readonly stance: FixStanceKind; readonly failure?: string | undefined }) | undefined,
): { readonly step?: string | undefined; readonly why?: string | undefined } | undefined => {
    if (agent === undefined || !(agent.stance === "ended" || (agent.stance === "landed" && agent.ownerStep !== undefined))) {
        return undefined;
    }
    const { ownerStep: step, why = agent.failure } = agent;
    return step === undefined && why === undefined ? undefined : { step, why };
};
