import { oneLine } from "@intentic/base/one-line";
import type { TranscriptJobNews, TranscriptRow } from "../transcript.js";
import { readAsNotice } from "./notice-row.js";

// HOW A BACKGROUND JOB IS GOING, said to the agent while the turn that filed it runs: how long it has run and what it
// printed since the last time (the daemon's subagents/waiting/job-news.ts says when). The record keeps each as the prompt
// it was; a reader draws it on the job's own row (`asJobNews`). From 2026-12-03 to 2026-12-29 no reader knew these words,
// so a long build drew "From the sandbox · [sandbox: background job a982c301-…" at every update.
// Composing and recognising stay one piece of knowledge here: keep the opening line, up to its `;`, and the lines below it
// unchanged across releases, or news already in a record reads as raw words again. `golden/job-news.json` holds the phone's
// reader (mobile-core) to the same answers.

const OPENS = "[sandbox: background job ";
const RUNNING = ") still running after ";
const NOTHING_NEW = "(no new output)";
const WAITING_OPENS = "(waiting for input: ";
const WAITING_SAYS = " is blocked reading its terminal";

/** What one piece of news says. */
export interface JobNewsFields {
    readonly job: string;
    readonly label: string;
    readonly elapsed: string;
    // What it printed since the last news; absent where the job's capture cannot be read.
    readonly printed?: {
        readonly lines: readonly string[];
        // New lines before `lines` that are left out, and the file that holds them.
        readonly skipped: number;
        readonly file: string;
    };
    // The program blocked reading its terminal, if the job sits at a prompt.
    readonly waiting?: string | undefined;
}

const printedWords = ({ lines, skipped, file }: NonNullable<JobNewsFields["printed"]>): readonly string[] =>
    lines.length === 0 && skipped === 0 ? [NOTHING_NEW] : [...(skipped > 0 ? [`… ${String(skipped)} earlier new lines in ${file}`] : []), ...lines];

/** The news as the agent reads it. */
export const jobNewsPrompt = ({ job, label, elapsed, printed, waiting }: JobNewsFields): string =>
    [
        `${OPENS}${job} ("${oneLine(label)}"${RUNNING}${elapsed}; automatic progress, not the user's words]`,
        ...(printed === undefined ? [] : printedWords(printed)),
        ...(waiting === undefined ? [] : [`${WAITING_OPENS}${waiting}${WAITING_SAYS}, and nothing in your turn can type into it)`]),
    ].join("\n");

const SKIPPED = /^… (\d+) earlier new lines in \S/u;

/** Which job's news a stored prompt is; undefined for every other prompt. */
export const jobNewsOf = (prompt: string): TranscriptJobNews | undefined => {
    const [first = "", ...body] = prompt.trimEnd().split("\n");
    // The label is a command where the agent gave the job no name, so it may hold quotes and brackets: read from both ends.
    const named = first.indexOf(` ("`);
    const said = first.lastIndexOf(`"${RUNNING}`);
    const ends = first.indexOf(";", said);
    if (!first.startsWith(OPENS) || named === -1 || said < named + 3 || ends === -1) {
        return undefined;
    }
    const news: TranscriptJobNews = {
        job: first.slice(OPENS.length, named),
        label: first.slice(named + 3, said),
        elapsed: first.slice(said + 1 + RUNNING.length, ends),
        sent: prompt,
    };
    const last = body.at(-1) ?? "";
    const waits = last.startsWith(WAITING_OPENS) ? last.indexOf(WAITING_SAYS) : -1;
    if (waits !== -1) {
        news.waiting = last.slice(WAITING_OPENS.length, waits);
        body.pop();
    }
    const skipped = SKIPPED.exec(body[0] ?? "")?.[1];
    if (skipped !== undefined) {
        news.skipped = Number(skipped);
        body.shift();
    }
    const output = body.join("\n");
    if (output !== "" && output !== NOTHING_NEW) {
        news.output = output;
    }
    return news;
};

/** A row the record holds as the prompt it was, read as the news it is, keeping its place and its moment. A row anyone but
 *  the sandbox spoke (a person quoting such a line), and every other row, comes back as it was, the same object. */
export const asJobNews = (row: TranscriptRow): TranscriptRow => {
    if (row.role !== "user" || row.speaker?.kind !== "sandbox") {
        return row;
    }
    const jobNews = jobNewsOf(row.text);
    if (jobNews === undefined) {
        return row;
    }
    // Said into a running turn, so there is no point above it to go back to.
    const { checkpointId: _checkpoint, rewindIndex: _rewind, ...told } = row;
    return readAsNotice(told, { role: "notice", text: `Background job "${jobNews.label}" was still running after ${jobNews.elapsed}.`, jobNews });
};
