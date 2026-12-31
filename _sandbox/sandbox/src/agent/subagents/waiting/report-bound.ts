import { parseJsonOr } from "@intentic/base/json";
import { isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { z } from "zod";
import { MCP_RESULT_CHARS, retainToolText, type McpOutputOptions } from "../../../guard/mcp-output.js";
import { opt } from "../../../opt.js";
import type { ResultValue } from "../child-result.js";

// How much of its children's reports a wait hands over whole, the rest kept behind a retrieval handle: each report on its
// own, and all of them together under what one tool result may carry.

// The longest report a wait hands over whole, and how much of a longer one it keeps, head and tail together.
export interface ReportBound {
    readonly whole: number;
    readonly kept: number;
}
const REPORT_BOUND: ReportBound = { whole: 12_000, kept: 11_000 };
// A home conversation keeps every report it reads in a session it means to keep small (long-lived/session-rollover.ts), and its
// policy reads the report and its verification to judge, not to rewrite it: the shape and the verdict fit in this.
export const HOME_REPORT_BOUND: ReportBound = { whole: 4_000, kept: 3_500 };

/** How much of a report a turn of this conversation is handed whole. */
export const reportBoundOf = (conversationId: string | undefined): ReportBound =>
    conversationId !== undefined && isHomeConversationId(conversationId) ? HOME_REPORT_BOUND : REPORT_BOUND;

// The share of what a cut report keeps that is its head.
const HEAD_SHARE = 4 / 11;

// A report's head and tail around the cut, and the handle to all of it. A tail of 0 keeps none (slice(-0) is the whole).
const cutReport = (report: string, path: string, head: number, tail: number): string =>
    `${report.slice(0, head)}\n… report middle omitted …\n${report.slice(report.length - tail)}\n--- ${report.length - head - tail} chars cut · full: retrieve-output ${path} [pattern]`;

/**
 * What a fan-out returned, as a wait on its run hands it over: whole up to what one report may be, and past that its text
 * cut like a report's, the whole kept behind a handle. `budget` is what the whole answer may carry.
 */
export const fitRunResult = (result: ResultValue, options: McpOutputOptions, bound: ReportBound = REPORT_BOUND, budget: number = MCP_RESULT_CHARS): ResultValue => {
    const text = typeof result === "string" ? result : JSON.stringify(result);
    // Half the answer's room, the rest its workers' and its log's.
    const keep = Math.min(bound.kept, Math.floor(budget / 2));
    const path = text.length <= Math.min(bound.whole, budget / 2) ? undefined : retainToolText(text, options);
    if (path === undefined) {
        return result;
    }
    const head = Math.floor(keep * HEAD_SHARE);
    return cutReport(text, path, head, keep - head);
};

// A wait's answer as plain JSON fields, in the order it was written: one child's report at the top (work-wait.ts
// workWaitAnswer), several children's each in its row of `agents` (childrenWaitAnswer).
const FieldsSchema = z.record(z.string(), z.json());
type Fields = z.infer<typeof FieldsSchema>;
type Field = Fields[string];
interface Answer {
    readonly fields: Fields;
    readonly rows: readonly Fields[] | undefined;
}

const answerOf = (text: string): Answer | undefined => {
    const fields = FieldsSchema.safeParse(parseJsonOr(text, undefined));
    if (!fields.success) {
        return undefined;
    }
    const rows = z.array(FieldsSchema).safeParse(fields.data["agents"]);
    return { fields: fields.data, rows: rows.success ? rows.data : undefined };
};

// The answer's or a row's report, where it has one.
const ReportSchema = z.looseObject({ report: z.string() });
const reportIn = (fields: Fields): string | undefined => ReportSchema.safeParse(fields).data?.report;

// Each report rewritten where it sits, every other field as it stands: `at` 0 is the answer's own, a row's is its index
// plus one.
const withReports = (answer: Answer, rewrite: (report: string, at: number) => string): Fields => {
    const rewritten = (fields: Fields, at: number): Fields => {
        const report = reportIn(fields);
        return report === undefined ? fields : { ...fields, report: rewrite(report, at) };
    };
    return { ...rewritten(answer.fields, 0), ...opt("agents", answer.rows?.map((row, at) => rewritten(row, at + 1))) };
};

// What a report costs in the answer's JSON, escapes included.
const costOf = (report: string): number => JSON.stringify(report).length - 2;

// The most any one report may cost so that all of them fit in `room`: a report under it is kept whole, and what the short
// ones leave is shared evenly among the long.
const evenShare = (costs: readonly number[], room: number): number => {
    const sorted = costs.toSorted((a, b) => a - b);
    let left = room;
    for (const [at, cost] of sorted.entries()) {
        const even = Math.floor(left / (sorted.length - at));
        if (cost > even) {
            return Math.max(0, even);
        }
        left -= cost;
    }
    return Number.POSITIVE_INFINITY;
};

// The marker and footer a cut report adds.
const CUT_ROOM = 250;
// A field a wait too long even without its reports keeps: anything this short in its JSON.
const SMALL_FIELD = 1_000;
// How many of the fields it left out such an answer names.
const NAMED_LEFT_OUT = 20;

// Fields with only their short ones, an object field (a row's verification, the answer's agent) reduced alike; the name
// of each left out goes on `left`.
const smallOf = (fields: Fields, at: string, left: string[]): Fields =>
    Object.fromEntries(
        Object.entries(fields).flatMap(([key, value]): [string, Field][] => {
            if (JSON.stringify(value).length <= SMALL_FIELD) {
                return [[key, value]];
            }
            const nested = FieldsSchema.safeParse(value);
            if (!nested.success) {
                left.push(`${at}${key}`);
                return [];
            }
            const reduced = smallOf(nested.data, `${at}${key}.`, left);
            return Object.keys(reduced).length === 0 ? [] : [[key, reduced]];
        }),
    );

// The answer with its short fields only, naming what it left out and where the whole of it is; the whole as it was where
// it could not be saved.
const skeletonOf = (text: string, answer: Answer, options: McpOutputOptions): string => {
    const path = retainToolText(text, options);
    if (path === undefined) {
        return text;
    }
    const left: string[] = [];
    const { agents: _rows, ...rest } = answer.fields;
    const fields = smallOf(answer.rows === undefined ? answer.fields : rest, "", left);
    const rows = answer.rows?.map((row, at) => smallOf(row, `agents[${at}].`, left));
    const named = left.length > NAMED_LEFT_OUT ? `${left.slice(0, NAMED_LEFT_OUT).join(", ")} and ${left.length - NAMED_LEFT_OUT} more` : left.join(", ");
    const cut = `This answer was ${text.length} characters, more than a tool result carries, so these are left out here: ${named}. The whole answer: retrieve-output ${path} [pattern]`;
    return JSON.stringify({ ...fields, ...opt("agents", rows), cut });
};

/**
 * A wait's answer, as the JSON text it is handed over in. Each report is bounded on its own (boundChildReport); where
 * they still overflow what one tool result may carry together (mcp-output.ts MCP_RESULT_CHARS: past it the Claude CLI
 * saves the answer to a file of its own, which on 2026-12-08 a wait on five children made 75,317 characters on one
 * line), the room every other field leaves is shared among them, each cut to its head and tail with the handle to its
 * whole. The fields are never cut: outcome, verification, landing and result stay as they are. An answer over the limit
 * even without its reports keeps its short fields and names what it left out and where the whole answer is, in `cut`.
 */
export const fitWaitAnswer = (text: string, options: McpOutputOptions, bound: ReportBound = REPORT_BOUND, budget: number | undefined = MCP_RESULT_CHARS): string => {
    // No report in an answer this short can be over its own bound.
    const answer = text.length <= Math.min(bound.whole, budget) ? undefined : answerOf(text);
    if (answer === undefined) {
        return text;
    }
    // Each long report's whole is saved once, however many cuts are tried on it.
    const saved = new Map<number, string | undefined>();
    const pathOf = (report: string, at: number): string | undefined => {
        if (!saved.has(at)) {
            saved.set(at, retainToolText(report, options));
        }
        return saved.get(at);
    };
    // A report kept to `keep` characters, unless it fits whole or its whole could not be saved, since a cut with no
    // handle would lose the rest for good.
    const kept = (report: string, at: number, keep: number): string => {
        const path = report.length <= keep ? undefined : pathOf(report, at);
        if (path === undefined) {
            return report;
        }
        const head = Math.floor(keep * HEAD_SHARE);
        return cutReport(report, path, head, Math.max(0, keep - head));
    };
    let fitted = JSON.stringify(withReports(answer, (report, at) => (report.length <= bound.whole ? report : kept(report, at, bound.kept))));
    if (fitted.length <= budget) {
        return fitted;
    }
    const costs = [answer.fields, ...(answer.rows ?? [])].flatMap((fields) => {
        const report = reportIn(fields);
        return report === undefined ? [] : [costOf(report)];
    });
    let room = budget - JSON.stringify(withReports(answer, () => "")).length;
    // A cut's escapes and footers make each try run a little over what it shared; the next shares that much less.
    for (let tries = 0; tries < 4 && room > 0; tries += 1) {
        const share = Math.min(evenShare(costs, room), bound.whole);
        fitted = JSON.stringify(
            withReports(answer, (report, at) =>
                costOf(report) <= share ? report : kept(report, at, Math.floor((Math.max(0, share - CUT_ROOM) * report.length) / costOf(report))),
            ),
        );
        if (fitted.length <= budget) {
            return fitted;
        }
        room -= fitted.length - budget;
    }
    return skeletonOf(text, answer, options);
};
