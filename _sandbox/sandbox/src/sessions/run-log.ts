import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { parseJsonOr } from "@intentic/base/json";
import {
    type TranscriptPatch,
    TranscriptPatchSchema,
    type TranscriptRow,
    TranscriptRowSchema,
    TranscriptSubagentSchema,
    type TranscriptTool,
} from "@intentic/sandbox-contract/events/transcript";
import { applyTranscriptPatch } from "@intentic/sandbox-contract/transcript-fold";
import { within } from "@intentic/base/async";
import { z } from "zod";

// A RUNNING TURN'S ROWS, ON DISK AS THEY ARE DRAWN. The record (transcript-record.ts) takes a turn once it settles; until
// then its rows were the live fold's alone, so a daemon that died mid-turn left a Codex, Cursor or Gemini turn's record
// with nothing but its prompt, and a Claude one with what the CLI's own session happened to hold (2026-10-19). This log
// is the run's opening rows, then every patch it published, one JSON line each, in the conversation's own unit on the
// history volume: a boot folds it back into the rows any window was showing (applyTranscriptPatch, the clients' own
// reducer), whatever runtime ran the turn. One file per run, not per conversation: a re-run starts once the turn before
// it is over, which is ahead of that turn's record, and the earlier run closing the one shared file took the new run's log
// with it, so a restart had nothing to record that run from (2026-12-24).
//
// - Written in batches, a second apart and at once when a card parks the turn, each batch synced before the next.
// - A card still running is logged without its output: a streaming command would otherwise write its whole output again
//   every second. The output it settles with is logged whole.
// - Removed once the settled turn is on the record. A record that could not be written keeps the log under its run's
//   name (`unrecorded-<run>.jsonl`), recorded by whatever next writes this conversation's record, ahead of its own rows.
// - A write that fails costs the log, never the turn: it is said once and the run goes on unlogged.
// - The log of a turn whose agent is held outside the daemon (agent/run/held) also says how far into the agent's own
//   output its rows go: a mark closing each batch, written only where the rows are exactly what came out up to there. A
//   daemon that takes the agent over reads the rows as they stood at the last mark and handles the output after it. A mark
//   is written as a patch that changes nothing, so a build that knows nothing of marks reads the same rows.

const RUNNING = "running-";
// The one file a build before 2026-12-24 wrote every run of a conversation to, still read at the boot that follows it.
const SHARED_LOG = "running.jsonl";

export const runLogPath = (dir: string, run: string): string => join(dir, `${RUNNING}${run}.jsonl`);
const UNRECORDED = "unrecorded-";

/** How long a run's patches wait before they are written, unless a card parks the turn first. */
const RUN_LOG_FLUSH_MS = 1_000;

// What the log opens with: the run it is, when it started, and the rows it opened on.
const HeadSchema = z.object({ run: z.string(), startedAt: z.number(), rows: z.array(TranscriptRowSchema) });
export type RunLogHead = z.infer<typeof HeadSchema>;
const HeadLineSchema = z.object({ head: HeadSchema });

// Where a held agent's turn stood when a batch was written: how much of the agent's output its rows hold, and what the
// daemon knew of the turn that neither the rows nor that output say.
export const RunMarkSchema = z.object({
    // The byte of the agent's output everything before which is in the rows.
    at: z.number().int().nonnegative(),
    // How many rows that is, so a log that does not add up is not gone on from.
    rows: z.number().int().nonnegative(),
    standing: z.object({
        bubble: z.number().int().nonnegative().optional(),
        writing: z.boolean(),
        steerRows: z.array(z.number().int()),
        steeredRows: z.array(z.number().int()),
        unplaced: z.array(z.tuple([z.string(), TranscriptSubagentSchema])),
    }),
    // The permission mode the turn was in, which an approval moves without the agent saying so.
    mode: z.string().optional(),
    // What first brought outside content into the turn (guard/turn-taint.ts).
    tainted: z.string().optional(),
    // How many messages were said into the turn, and the last of them the agent had not been handed yet.
    said: z.object({ count: z.number().int().nonnegative(), waiting: z.array(z.string()) }),
});
export type RunMark = z.infer<typeof RunMarkSchema>;
const MarkLineSchema = z.object({ mark: RunMarkSchema });

export interface RunLog {
    // What the run just drew, written within the flush interval.
    readonly append: (patches: readonly TranscriptPatch[]) => void;
    // Everything queued, written and synced now.
    readonly flush: () => Promise<void>;
    // From now on batches close on the mark `now` answers, which is undefined while the rows are ahead of what it can name.
    readonly marked: (now: () => RunMark | undefined) => void;
    // The mark moved: it is written with the next batch, or at once where a batch is still waiting for one.
    readonly moved: () => void;
    // Everything drawn so far is on disk under a mark, or `withinMs` is over.
    readonly settled: (withinMs: number) => Promise<void>;
    // The run is over: the log goes once its rows are on the record, or is kept for the next writer if they are not.
    readonly close: (recorded: boolean) => Promise<void>;
}

/** A run that keeps no log: one whose conversation has nowhere on disk to keep it. */
export const NO_RUN_LOG: RunLog = {
    append: () => undefined,
    flush: async () => undefined,
    marked: () => undefined,
    moved: () => undefined,
    settled: async () => undefined,
    close: async () => undefined,
};

const TERMINAL: ReadonlySet<TranscriptTool["status"]> = new Set(["completed", "failed"]);

// A batch as it is written: a card's updates folded into its latest, a row's prose and reasoning into one piece each,
// and a card still running without its output.
const compacted = (patches: readonly TranscriptPatch[]): TranscriptPatch[] => {
    const out: TranscriptPatch[] = [];
    for (const patch of patches) {
        const last = out.at(-1);
        if (patch.op === "tool") {
            const { content: _output, ...running } = patch.tool;
            const lean: TranscriptPatch = TERMINAL.has(patch.tool.status) ? patch : { ...patch, tool: running };
            const sameCard = last?.op === "tool" && last.index === patch.index && last.tool.id === patch.tool.id && last.parent === patch.parent;
            if (sameCard) {
                out[out.length - 1] = lean;
            } else {
                out.push(lean);
            }
            continue;
        }
        if ((patch.op === "text" || patch.op === "thinking") && last?.op === patch.op && last.index === patch.index) {
            out[out.length - 1] = { ...last, text: `${last.text}${patch.text}` };
            continue;
        }
        out.push(patch);
    }
    return out;
};

const lineOf = (value: { readonly head: RunLogHead } | TranscriptPatch): string => `${JSON.stringify(value)}\n`;

const markLine = (mark: RunMark): string => `${JSON.stringify({ op: "text", index: 0, text: "", mark })}\n`;

/**
 * Opens a run's log in `dir` (its conversation's unit), beside that of an earlier run still being recorded.
 * `warn` hears the first write that failed, after which the run goes on unlogged, and a log that could not be cleared.
 */
export const openRunLog = (
    dir: string,
    head: RunLogHead,
    warn: (message: string, error: Error) => void,
    flushMs: number = RUN_LOG_FLUSH_MS,
    // The mark `head`'s rows stand at, for a run a daemon goes on with: the log being replaced is the only other copy of
    // them, so the new one takes its place whole or not at all.
    from?: RunMark,
): RunLog => {
    const path = runLogPath(dir, head.run);
    let failed = false;
    const fail = (error: Error): void => {
        if (!failed) {
            failed = true;
            warn("run log: a write failed, the rest of this run goes unlogged", error);
        }
    };
    let queued: TranscriptPatch[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Whether the file was ever made: one that never was has nothing to take away or keep.
    let opened = false;
    let now: (() => RunMark | undefined) | undefined;
    // Rows on disk past the last mark, and a mark that moved with no row to carry it.
    let owed = false;
    let ahead = false;
    const waiting: (() => void)[] = [];
    // Each write opens the file, appends, syncs and closes it again: a run parked on a card for days holds no handle.
    const put = async (text: string): Promise<void> => {
        if (!opened) {
            await mkdir(dir, { recursive: true });
        }
        const whole = !opened && from !== undefined ? `${path}.next` : path;
        const file = await open(whole, opened ? "a" : "w");
        try {
            await file.writeFile(text);
            await file.datasync();
        } finally {
            await file.close();
        }
        if (whole !== path) {
            await rename(whole, path);
        }
        opened = true;
    };
    // One write after another, so the file is one sequence of lines and never two interleaved.
    let chain: Promise<void> = Promise.resolve();
    const step = (text: string): Promise<void> => {
        const run = async (): Promise<void> => {
            if (failed) {
                return;
            }
            try {
                await put(text);
            } catch (error) {
                fail(error instanceof Error ? error : new Error(String(error)));
            }
        };
        chain = chain.then(run);
        return chain;
    };
    void step(`${lineOf({ head })}${from === undefined ? "" : markLine(from)}`);
    const write = async (): Promise<void> => {
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
        const batch = compacted(queued);
        queued = [];
        const mark = now?.();
        if (now !== undefined) {
            owed = mark === undefined && (owed || batch.length > 0);
        }
        const closing = mark !== undefined && (batch.length > 0 || ahead) ? markLine(mark) : "";
        ahead &&= mark === undefined;
        const told = mark === undefined ? [] : waiting.splice(0);
        await (batch.length === 0 && closing === "" ? chain : step(`${batch.map(lineOf).join("")}${closing}`));
        for (const resolve of told) {
            resolve();
        }
    };
    const soon = (): void => {
        if (timer === undefined) {
            timer = setTimeout(() => void write(), flushMs);
            timer.unref();
        }
    };
    return {
        append: (patches) => {
            if (failed || patches.length === 0) {
                return;
            }
            queued.push(...patches);
            soon();
        },
        flush: write,
        marked: (source) => {
            now = source;
            // The rows drawn before anybody marked them are on disk with none to close them.
            owed = true;
            ahead = true;
        },
        moved: () => {
            if (failed) {
                return;
            }
            ahead = true;
            if (owed) {
                void write();
            } else {
                soon();
            }
        },
        settled: async (withinMs) => {
            await write();
            if (owed && !failed) {
                await within(new Promise<void>((resolve) => waiting.push(resolve)), withinMs, undefined);
            }
            // The mark may have come while that write was under way, with a write of its own.
            await chain;
        },
        close: async (recorded) => {
            await write();
            // A log cut short by a failed write holds part of the run: taken away with the rest, never kept as its record.
            if (!opened || (failed && !recorded)) {
                return;
            }
            await (recorded ? rm(path, { force: true }) : rename(path, join(dir, `${UNRECORDED}${head.run}.jsonl`))).catch((error: Error) =>
                warn(recorded ? "run log: not removed after the record took the turn" : "run log: not kept for the record that failed", error),
            );
        },
    };
};

// One log read back: its head, then every patch until the first line that does not read, which is where a crash cut it
// mid-write. Undefined when there is no log, or its head does not read.
const readLog = async (path: string): Promise<RunLogHead | undefined> => {
    return (await readLogWithMark(path))?.head;
};

// The same, with the rows as they stood at the log's last mark beside it, where it has one that adds up.
const readLogWithMark = async (path: string): Promise<{ readonly head: RunLogHead; readonly marked?: { readonly rows: TranscriptRow[]; readonly mark: RunMark } } | undefined> => {
    const text = await readFile(path, "utf8").catch(undefinedIfMissing);
    if (text === undefined) {
        return undefined;
    }
    const [first, ...lines] = text.split("\n");
    // A line that does not parse reads as undefined: the empty last line, or one a crash cut mid-write.
    const head = HeadLineSchema.safeParse(parseJsonOr(first ?? "", undefined));
    if (!head.success) {
        return undefined;
    }
    let rows: readonly TranscriptRow[] = head.data.head.rows;
    let marked: { readonly rows: TranscriptRow[]; readonly mark: RunMark } | undefined;
    for (const line of lines) {
        const value = parseJsonOr(line, undefined);
        const patch = TranscriptPatchSchema.safeParse(value);
        if (!patch.success) {
            break;
        }
        rows = applyTranscriptPatch(rows, patch.data);
        const read = MarkLineSchema.safeParse(value);
        if (read.success) {
            marked = read.data.mark.rows === rows.length ? { rows: [...rows], mark: read.data.mark } : undefined;
        }
    }
    return { head: { ...head.data.head, rows: [...rows] }, ...(marked === undefined ? {} : { marked }) };
};

/** The rows run `run` of this conversation had drawn, by its log: what a boot records of a cut turn. */
export const readRunLog = async (dir: string, run: string | undefined): Promise<RunLogHead | undefined> => {
    if (run === undefined) {
        return undefined;
    }
    const read = (await readLog(runLogPath(dir, run))) ?? (await readLog(join(dir, SHARED_LOG)));
    return read?.run === run ? read : undefined;
};

/** The rows run `run` had drawn as its log's last mark has them, and that mark: what a daemon taking its agent over goes on from. */
export const readMarkedRunLog = async (dir: string, run: string): Promise<{ readonly rows: TranscriptRow[]; readonly mark: RunMark } | undefined> => {
    const read = await readLogWithMark(runLogPath(dir, run));
    return read?.head.run === run ? read.marked : undefined;
};

/** Takes run `run`'s log away, once what it held is on the record. */
export const removeRunLog = async (dir: string, run: string | undefined): Promise<void> => {
    if (run === undefined) {
        return;
    }
    await rm(runLogPath(dir, run), { force: true });
    if ((await readLog(join(dir, SHARED_LOG)))?.run === run) {
        await rm(join(dir, SHARED_LOG), { force: true });
    }
};

/** Keeps run `run`'s log for whatever next writes this conversation's record, where a boot could not write it there. */
export const keepRunLog = async (dir: string, run: string): Promise<void> => {
    await rename(runLogPath(dir, run), join(dir, `${UNRECORDED}${run}.jsonl`)).catch(undefinedIfMissing);
};

/** Every run of this conversation whose settled rows never reached the record, oldest first, with what each drew. */
export const unrecordedRuns = async (dir: string): Promise<{ readonly head: RunLogHead; readonly remove: () => Promise<void> }[]> => {
    const names = ((await readdir(dir).catch(undefinedIfMissing)) ?? []).filter((name) => name.startsWith(UNRECORDED) && name.endsWith(".jsonl"));
    const read = await Promise.all(names.map(async (name) => ({ name, head: await readLog(join(dir, name)) })));
    return read
        .flatMap(({ name, head }) => (head === undefined ? [] : [{ head, remove: () => rm(join(dir, name), { force: true }) }]))
        // Runs started in one millisecond fall back to their names, not readdir's filesystem-dependent order.
        .toSorted((left, right) => left.head.startedAt - right.head.startedAt || left.head.run.localeCompare(right.head.run));
};
