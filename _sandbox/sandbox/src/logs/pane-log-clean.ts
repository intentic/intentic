#!/usr/bin/env -S node --max-semi-space-size=1 --optimize-for-size
import { createRequire } from "node:module";
import { StringDecoder } from "node:string_decoder";
import { existsSync } from "node:fs";
import { open } from "node:fs/promises";
import { undefinedIfMissing } from "@intentic/base/errors";
import { writeFileAtomic } from "@intentic/base/fs";
import type { IBuffer, IMarker, Terminal as TerminalType } from "@xterm/headless";
import { Delayer } from "@intentic/base/async";

// Pane output (piped by log-files.ts's pipe-pane hooks) is a live terminal stream, not text: redraws and cursor moves
// would concatenate into garbage if escapes were merely stripped. One process per pane replays it through a headless VT
// emulator and persists the rendered screen.
//
// The shebang's V8 flags exist because there is one of these per open pane: a dozen at a time with seven sessions
// running, 186 MB between them, most of it young-generation headroom a renderer of a 10k-line screen never needs.
// Replaying 20 MB of coloured output (measured 2026-10-08) peaked at 191 MB resident with Node's defaults and 84 MB
// with these, rendering about 60% slower (1.0 s to 1.7 s): a log file a few hundred milliseconds behind costs nobody
// anything, while the memory is held for the life of the pane.

// @xterm/headless is CommonJS; ESM named-export detection fails, so it loads via require, typed via import.
const { Terminal } = createRequire(import.meta.url)("@xterm/headless") as typeof import("@xterm/headless");

const DEFAULT_COLS = 200;
const DEFAULT_ROWS = 50;
const SCROLLBACK = 10_000;
const FLUSH_DEBOUNCE_MS = 300;
const FLUSH_MAX_MS = 2_000;
// How long after its last output a pane is first looked at, doubled up to the maximum while it stays quiet.
const PANE_CHECK_MS = 1_000;
const PANE_CHECK_MAX_MS = 30_000;

// Strips the ESC k <title> ST/BEL sequence oh-my-zsh uses for the tmux tab title; xterm.js doesn't recognize it and
// renders it as text. Stateful: a title or a lone trailing ESC can straddle a chunk boundary. Text between two escapes is
// taken as one slice, so coloured output costs a search per escape rather than an append per character.
class TitleStripper {
    #inTitle = false;
    #pendingEsc = false;

    feed(text: string): string {
        let out = "";
        let at = 0;
        while (at < text.length) {
            if (this.#pendingEsc) {
                this.#pendingEsc = false;
                if (this.#inTitle) {
                    // ESC \ (ST) ends the title; the held ESC and this char are dropped either way.
                    this.#inTitle = text[at] !== "\\";
                    at++;
                    continue;
                }
                if (text[at] === "k") {
                    this.#inTitle = true;
                    at++;
                    continue;
                }
                out += "\x1b"; // a real ESC, kept; the char after it is handled below
            }
            const esc = text.indexOf("\x1b", at);
            const end = esc === -1 ? text.length : esc;
            if (this.#inTitle) {
                const bell = text.slice(at, end).indexOf("\x07");
                if (bell !== -1) {
                    this.#inTitle = false; // BEL also ends the title
                    at += bell + 1;
                    continue;
                }
            } else {
                out += text.slice(at, end);
            }
            this.#pendingEsc = esc !== -1;
            at = end + 1;
        }
        return out;
    }
}

// The buffer's lines from `first` on as plain text, trailing blank lines trimmed. Not addon-serialize, which re-emits
// SGR color escapes.
const linesFrom = (buffer: IBuffer, first: number): string[] => {
    const lines: string[] = [];
    for (let y = first; y < buffer.length; y++) {
        lines.push(buffer.getLine(y)?.translateToString(true) ?? "");
    }
    while (lines.length > 0 && lines.at(-1) === "") {
        lines.pop();
    }
    return lines;
};

const textOf = (lines: readonly string[]): string => (lines.length === 0 ? "" : `${lines.join("\n")}\n`);

/** What makes the log current again: keep its first `keep` bytes and put `text` after them. */
export interface PaneUpdate {
    readonly keep: number;
    readonly text: string;
}

// The settled part of the log: every line up to and including the marker's, `bytes` long in the file. A line in the
// scrollback cannot be written to again, so those bytes stand until the emulator drops the lines themselves.
interface Settled {
    readonly marker: IMarker;
    readonly bytes: number;
    readonly lines: number;
}

// Testable core: bytes in, rendered plain text out. `write` resolves once xterm has parsed the chunk.
//
// `update` renders only what may have changed since the update before it: the lines that scrolled off since, and the
// screen. Rendering the whole scrollback at every flush (until 2026-12-22) made a log's cost grow with its history: 400
// short lines, one every 50 ms, wrote 0.5 MB after 100 lines of history and 13.9 MB after 9,500, for as long as the
// pane printed.
export const createPaneRenderer = ({ cols, rows, scrollback }: { cols: number; rows: number; scrollback: number }) => {
    const term: TerminalType = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
    const stripper = new TitleStripper();
    const decoder = new StringDecoder("utf8");
    // Past this many settled lines the log is rendered whole again, which drops what scrolled out of the emulator: one full
    // rewrite per scrollback printed, and at most twice the scrollback on disk.
    const maxSettledLines = 2 * scrollback;
    let settled: Settled | undefined;

    const forget = (): void => {
        settled?.marker.dispose();
        settled = undefined;
    };
    // A full reset (RIS) empties the buffer and leaves markers standing on lines that are gone. The emulator's own handler
    // still runs. Clearing the scrollback (ED 3) needs no such care: it disposes the marker with the lines.
    term.parser.registerEscHandler({ final: "c" }, () => {
        forget();
        return false;
    });

    // Settles what scrolled off the screen since, given the lines just rendered from `first` on.
    const settle = (buffer: IBuffer, first: number, lines: readonly string[]): void => {
        const count = buffer.baseY - first;
        // Nothing new, or blank lines the render trimmed off the end, which later output makes part of the log again.
        if (count <= 0 || count > lines.length) {
            return;
        }
        const marker = term.registerMarker(-buffer.cursorY - 1);
        if (marker === undefined) {
            return;
        }
        const bytes = (settled?.bytes ?? 0) + Buffer.byteLength(textOf(lines.slice(0, count)));
        const before = settled?.lines ?? 0;
        forget();
        settled = { marker, bytes, lines: before + count };
    };

    const update = (): PaneUpdate => {
        const buffer = term.buffer.active;
        // The alternate screen (a full-screen program) replaces the log while it is up, and has no scrollback to settle.
        if (buffer.type === "alternate") {
            forget();
            return { keep: 0, text: textOf(linesFrom(buffer, 0)) };
        }
        if (settled !== undefined && !settled.marker.isDisposed && settled.lines <= maxSettledLines) {
            const { bytes, marker } = settled;
            const lines = linesFrom(buffer, marker.line + 1);
            // A blank screen trims into the settled lines, so only the whole render below says where the log ends.
            if (lines.length > 0) {
                settle(buffer, marker.line + 1, lines);
                return { keep: bytes, text: textOf(lines) };
            }
        }
        forget();
        const lines = linesFrom(buffer, 0);
        settle(buffer, 0, lines);
        return { keep: 0, text: textOf(lines) };
    };

    return {
        write: (chunk: Buffer): Promise<void> => new Promise((resolve) => term.write(stripper.feed(decoder.write(chunk)), resolve)),
        render: (): string => textOf(linesFrom(term.buffer.active, 0)),
        update,
        /** The file is not what the last update left: the next one renders everything. */
        forget,
    };
};

/**
 * The log on disk, brought up to each update. The settled bytes are left alone and the rest is written over in one
 * write; a file that is not the size this left it (the logs prune cut or removed it) is replaced whole, as the first
 * write is.
 */
export const createPaneLog = (file: string, renderer: Pick<ReturnType<typeof createPaneRenderer>, "update" | "forget">) => {
    let size = 0;

    const writeTail = async (keep: number, bytes: Buffer): Promise<boolean> => {
        const handle = await open(file, "r+").catch(undefinedIfMissing);
        if (handle === undefined) {
            return false;
        }
        try {
            if ((await handle.stat()).size !== size) {
                return false;
            }
            for (let offset = 0; offset < bytes.byteLength; ) {
                // each write resumes where the previous one stopped
                const { bytesWritten } = await handle.write(bytes, offset, bytes.byteLength - offset, keep + offset);
                offset += bytesWritten;
            }
            if (keep + bytes.byteLength < size) {
                await handle.truncate(keep + bytes.byteLength);
            }
            return true;
        } finally {
            await handle.close();
        }
    };

    const persist = async (): Promise<void> => {
        try {
            const { keep, text } = renderer.update();
            const bytes = Buffer.from(text);
            if (keep > 0 && (await writeTail(keep, bytes))) {
                size = keep + bytes.byteLength;
                return;
            }
            // Replaced whole, so a concurrent /logs tail never reads a half-written log; the staging name is one the logs
            // prune knows (log-files.ts isStaging).
            if (keep > 0) {
                renderer.forget();
            }
            const whole = keep > 0 ? Buffer.from(renderer.update().text) : bytes;
            await writeFileAtomic(file, whole);
            size = whole.byteLength;
        } catch (error) {
            renderer.forget(); // what reached the file is unknown
            throw error;
        }
    };
    return { persist };
};

/**
 * Whether a pane has ended: tmux ends one with the process it started, whatever that process left behind.
 *
 * tmux keeps the pipe of a pane it keeps (`remain-on-exit`, every agent command's), and refuses to close it once the
 * pane has exited, so end of input comes only when the window is pruned: 9 of 14 of these processes were serving finished
 * commands (2026-12-22). No answer (`undefined`) for a server whose hooks name no process.
 */
export const paneEnd = (pid: number): (() => boolean) | undefined =>
    Number.isInteger(pid) && pid > 1 ? () => !existsSync(`/proc/${String(pid)}`) : undefined;

const main = async (): Promise<void> => {
    const [file, width, height, pid] = process.argv.slice(2);
    if (file === undefined) {
        process.stderr.write("pane-log-clean: missing output file argument\n");
        process.exitCode = 1;
        return;
    }
    const renderer = createPaneRenderer({
        cols: Number(width) || DEFAULT_COLS,
        rows: Number(height) || DEFAULT_ROWS,
        scrollback: SCROLLBACK,
    });
    const { persist } = createPaneLog(file, renderer);

    let dirty = false;
    let draining: Promise<void> | undefined;
    // Coalescing, non-overlapping flusher: repeated triggers just re-arm `dirty`; the loop drains it.
    const drain = (): Promise<void> => {
        if (draining !== undefined) {
            return draining;
        }
        draining = (async () => {
            try {
                while (dirty) {
                    dirty = false;
                    await persist();
                }
            } catch (error) {
                process.stderr.write(`pane-log-clean: ${String(error)}\n`);
            } finally {
                draining = undefined;
            }
        })();
        return draining;
    };

    // Quiet for FLUSH_DEBOUNCE_MS, or FLUSH_MAX_MS into a burst that never pauses (a TUI redrawing every frame).
    const flushes = new Delayer<void>(FLUSH_DEBOUNCE_MS, { maxWaitMs: FLUSH_MAX_MS });
    const trigger = (): void => {
        dirty = true;
        void drain();
    };

    const ended = paneEnd(Number(pid));
    let finished = false;
    let check: NodeJS.Timeout | undefined;
    // Armed anew by every chunk, so the pane is only ever looked at once it has been quiet for the whole delay.
    const lookIn = (ms: number): void => {
        clearTimeout(check);
        if (ended === undefined) {
            return;
        }
        check = setTimeout(() => {
            if (ended()) {
                finished = true;
                process.stdin.destroy();
                return;
            }
            lookIn(Math.min(ms * 2, PANE_CHECK_MAX_MS));
        }, ms);
    };

    lookIn(PANE_CHECK_MS);
    try {
        for await (const chunk of process.stdin) {
            lookIn(PANE_CHECK_MS);
            await renderer.write(chunk as Buffer);
            void flushes.trigger(trigger);
        }
    } catch (error) {
        // Closing the input ourselves is how the loop ends for a finished pane.
        if (!finished) {
            throw error;
        }
    }

    clearTimeout(check);
    flushes.dispose();
    if (draining !== undefined) {
        await draining;
    } // let any in-flight flush settle, then write the final state
    await persist();
};

// Importable for tests; executable as the bin (symlinked to /usr/local/bin/pane-log-clean).
if (process.argv[1]?.endsWith("pane-log-clean") || process.argv[1]?.endsWith("pane-log-clean.js")) {
    main().catch((error) => {
        process.stderr.write(`pane-log-clean: ${String(error)}\n`);
        process.exitCode = 1;
    });
}
