// Wire contract for what a local agent shows: `plain` emits only the marker stream a pipe/CI parses, `rich` redraws for
// a terminal, `nested` folds into a parent's own checklist. The live line never wraps (width is unknown under curl|sh);
// anything else writing to stdout must be bracketed by suspend()/resume(). The shapes themselves are layout.ts, shared
// with ic's ui.blood; which shape a command draws is docs/ops/cli-output-protocol.md.

import {
    ASCII,
    CANCELLED,
    CYAN,
    DIM,
    fieldLines,
    footnoteLines,
    GREEN,
    headingLines,
    itemLines,
    liveLine,
    paint,
    planSummary,
    plainFieldLines,
    plainItemLines,
    plainRowLine,
    plainSectionLines,
    quietLine,
    RED,
    rowLines,
    sectionLines,
    settledLine,
    stopLines,
    UNICODE,
    verdictLines,
    wrap,
    YELLOW,
    type Footnote,
    type Item,
    type Pen,
    type Tone,
} from "./layout.js";

export { displayWidth, explain, truncate, wrap, type Footnote, type Item, type Tone } from "./layout.js";

/** How a run renders, chosen once from the environment (see createUi). */
export type UiMode = "rich" | "plain" | "nested";

/** One step of a flow: phase id, label, and a rough weight (seconds) used only to compare, for a time estimate rather than a step count. */
export interface PlanStep {
    readonly phase: string;
    readonly label: string;
    readonly weight: number;
}

/** A settled verdict about one thing; same vocabulary as ic's rows. */
export type RowOutcome = "pass" | "warn" | "fail" | "skip";

export interface Ui {
    readonly mode: UiMode;

    // Flow: several steps with a promise of scope and time.

    /** Banner plus one dim scope line (`scope`, or the plan's own size and time); no-op outside `rich`. */
    begin: (title: string, plan?: readonly PlanStep[], scope?: string) => void;
    /** One phase of the flow: a marker on the wire, a checklist row on screen. */
    step: (phase: string, message: string) => void;
    /** Replaces the running step's sub-detail; rich only, ignored in plain. */
    detail: (text: string) => void;
    /** A changing measurement (e.g. bytes downloaded); a pipe gets every reading, a screen only the newest. */
    progress: (text: string) => void;
    row: (outcome: RowOutcome, name: string, note?: string) => void;
    /** Narration under the running step; the `intentic: ` prefix is part of the plain contract, added here. */
    note: (text: string) => void;
    /** A caution, not a failure; goes to stderr in `plain`. */
    warn: (text: string) => void;
    /** End of a successful flow: one address, one instruction, then footnotes. */
    finished: (verdict: string, address: string | undefined, instruction: string, footnotes?: readonly Footnote[]) => void;

    // Action: one thing, one live line that settles in place.

    /** Starts the one live line, in the present tense ("Stopping sandbox-x"). */
    act: (label: string) => void;
    /** Settles it as a past-tense sentence ("Stopped sandbox-x."), with its time. */
    done: (verdict: string) => void;

    // Report: read-only, the same glyph column without timings.

    /** A report's header: title, version stamp, and an optional dim scope line. Nothing in `plain`. */
    report: (title: string, scope?: string) => void;
    items: (items: readonly Item[]) => void;
    section: (title: string) => void;
    /** Facts as key and value; `Key: value` lines in `plain`. */
    fields: (fields: readonly Footnote[]) => void;
    /** A neutral one-line outcome: an empty report, nothing to do. */
    quiet: (sentence: string) => void;
    /** The person said no: one line, nothing changed. */
    cancelled: () => void;
    /** The commands a reader will want later, after an action or a report. */
    later: (footnotes: readonly Footnote[]) => void;
    /** A line only a log reader gets; nothing on a screen. For plain sentences something downstream reads by name. */
    plain: (text: string) => void;

    // Stop.

    /** A stopped run: the running step settles as failed, then the stop block on stderr. Compose `message` with `explain`. */
    fail: (message: string) => void;

    /** Hands the terminal to a child process that writes its own output. */
    suspend: () => void;
    resume: () => void;
    /** Settles the running step and stops repainting; safe to call twice. */
    close: () => void;
}

// What the renderer needs from the outside.

/** Process seams this reads, as stricli injects `this.process` (its platform for unicodeSafe); a command passes its context, a test a fake. */
export interface UiProcess {
    readonly stdout: { write: (chunk: string) => unknown; isTTY?: boolean | undefined; columns?: number | undefined };
    readonly stderr: { write: (chunk: string) => unknown };
    readonly env?: Record<string, string | undefined> | undefined;
    readonly platform?: string | undefined;
}

/** What the caller knows that the environment does not. */
export interface UiOptions {
    /** Shown dim at the right of a header, e.g. `intentic-machine 1.4.0`. */
    readonly stamp?: string | undefined;
}

/** How often the spinner repaints: fast enough to read as motion, cheap enough to ignore. */
const TICK_MS = 110;
/** Below this, a countdown is more wrong than helpful on every repaint. */
const ESTIMATE_FLOOR_SECONDS = 20;

// Pure helpers, exported for their own tests.

/**
 * A duration as a person would say it: precise while that's interesting, rounded once it isn't. Counted in whole tenths
 * and minutes, half up, as ui.blood's human_duration counts them: floating point would round 150 ms one way here and the
 * other way there.
 */
export const humanDuration = (milliseconds: number): string => {
    const total = Math.max(0, Math.floor(milliseconds));
    const tenths = Math.floor((total + 50) / 100);
    if (tenths < 100) {
        return `${Math.floor(tenths / 10)}.${tenths % 10}s`;
    }
    // 9.95 s rounds up to ten, which is read in whole seconds.
    const seconds = Math.max(10, Math.floor(total / 1000));
    return seconds >= 90 ? `${Math.floor((seconds + 30) / 60)}m` : `${seconds}s`;
};

/** The narrowest line laid out: below it a budget would reach zero. The same floor and ceiling as ui.rs's width_from. */
const MIN_WIDTH = 20;
/** Past this a line is too long to read in one sweep, whatever the terminal could hold. */
const MAX_WIDTH = 120;

/**
 * The width to draw at: what the terminal reports, else `COLUMNS`, else 80; never inflated, so a real 30-column terminal
 * is drawn 30 wide and nothing wraps. The same rule as ui.rs's width_from.
 */
export const widthFrom = (reported: number | undefined, columns: string | undefined): number => {
    const named = columns?.trim() ?? "";
    const fallback = /^\d+$/u.test(named) && Number(named) > 0 ? Number(named) : 80;
    const width = reported !== undefined && Number.isFinite(reported) && reported > 0 ? Math.floor(reported) : fallback;
    return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width));
};

/**
 * Whether the console can draw the Unicode glyphs, decided by the locale and the console as ui.rs decides it, never by
 * colour (NO_COLOR asks for no colour, not for ASCII). The first of LC_ALL, LC_CTYPE and LANG that is set and not empty
 * names the encoding, as POSIX reads them; none at all is not evidence of anything (sudo and `curl | sh` drop them). On
 * Windows ui.rs asks whether the console took virtual-terminal processing; Node's console stream handles those sequences
 * itself, so the answer here is always yes.
 */
export const unicodeSafe = (env: Record<string, string | undefined>, platform: string): boolean => {
    if (platform === "win32") {
        return true;
    }
    const locale = [env["LC_ALL"], env["LC_CTYPE"], env["LANG"]].find((value) => value !== undefined && value !== "");
    return locale === undefined || /utf-?8/iu.test(locale);
};

/**
 * Time left, from remaining plan weight and this run's pace so far; clamped, since a swinging estimate is worse than a
 * stable rough one. Undefined below the floor or without enough evidence yet.
 */
export const estimate = (totalWeight: number, consumed: number, elapsedSeconds: number): string | undefined => {
    if (totalWeight <= 0 || consumed < 1) {
        return undefined;
    }
    const pace = Math.min(3, Math.max(0.5, elapsedSeconds / consumed));
    const left = Math.max(0, (totalWeight - consumed) * pace);
    return left < ESTIMATE_FLOOR_SECONDS ? undefined : humanDuration(left * 1000);
};

/** Sentence-cases a step's own prose, for phases the plan doesn't label; its trailing dots are scanned off, not regexed. */
export const asLabel = (message: string): string => {
    let end = message.length;
    while (end > 0) {
        const code = message.charCodeAt(end - 1);
        if (code !== 0x20 && code !== 0x2e && code !== 0x2026) {
            break;
        }
        end -= 1;
    }
    return end === 0 ? "" : `${message.charAt(0).toUpperCase()}${message.slice(1, end)}`;
};

/** A label as plain narration: lower-cased unless its first word is an acronym or a name ("ic", "Docker" stay). */
// The same names as ui.rs's as_narration, so the two tools narrate a shared step identically.
const NAMES = new Set(["Docker", "Intentic", "WSL", "Windows"]);
const asNarration = (label: string): string => {
    const space = label.indexOf(" ");
    const first = space === -1 ? label : label.slice(0, space);
    if (first.length <= 1) {
        return label;
    }
    // One astral code point is two UTF-16 units; treat it as length 1, matching `[...first].length > 1`.
    const c0 = first.charCodeAt(0);
    if (first.length === 2 && c0 >= 0xd800 && c0 <= 0xdbff) {
        const c1 = first.charCodeAt(1);
        if (c1 >= 0xdc00 && c1 <= 0xdfff) {
            return label;
        }
    }
    const rest = first.slice(1);
    const isWord = rest === rest.toLowerCase() && !NAMES.has(first);
    return isWord ? `${first.charAt(0).toLowerCase()}${label.slice(1)}` : label;
};

const toneOf = (outcome: RowOutcome): Tone => (outcome === "pass" ? "ok" : outcome);

// The renderer.

/**
 * INTENTIC_UI forces a mode outright (`ic` sets `nested` when it spawns one of these mid-install); otherwise isTTY
 * decides rich vs plain, so a pipe never reaches the redrawing path.
 */
const detectMode = (process: UiProcess): UiMode => {
    const forced = process.env?.["INTENTIC_UI"];
    if (forced === "plain" || forced === "rich" || forced === "nested") {
        return forced;
    }
    // Historical escape hatch ic also honours, kept spelled the same.
    if (process.env?.["INTENTIC_PLAIN"] === "1") {
        return "plain";
    }
    return process.stdout.isTTY === true ? "rich" : "plain";
};

export const createUi = (process: UiProcess, options: UiOptions = {}): Ui => {
    const mode = detectMode(process);
    const env = process.env ?? {};
    const colour = mode !== "plain" && (env["FORCE_COLOR"] !== undefined || env["NO_COLOR"] === undefined);
    const width = widthFrom(process.stdout.columns, env["COLUMNS"]);
    const pen: Pen = { colour, glyphs: unicodeSafe(env, process.platform ?? globalThis.process.platform) ? UNICODE : ASCII, width };

    const out = (text: string): void => void process.stdout.write(text);
    const lines = (all: readonly string[]): void => {
        if (all.length > 0) {
            out(`${all.join("\n")}\n`);
        }
    };
    // Spaces, not an erase-to-end escape: this must work on a console with no virtual-terminal processing. One short
    // of the width, as the live line is: a console that wraps on reaching the last column would push this a row down.
    const eraseSequence = `\r${" ".repeat(width - 1)}\r`;

    let plan: readonly PlanStep[] = [];
    let planWeight = 0;
    let index: number | undefined;
    let ordinal = 0;
    /** Whether the live line is a flow's numbered step or an action's single line. */
    let numbered = true;
    let label = "";
    let detailText = "";
    let started = Date.now();
    let stepStarted = Date.now();
    let frame = 0;
    let live = false;
    let suspended = false;
    let behind = 0;
    let ticker: ReturnType<typeof setInterval> | undefined;

    const erase = (): void => {
        if (!live) {
            return;
        }
        out(eraseSequence);
        live = false;
    };

    const renderLive = (): string | undefined => {
        if (mode !== "rich" || suspended || label === "") {
            return undefined;
        }
        const now = Date.now();
        const spinner = pen.glyphs.spinner[frame % pen.glyphs.spinner.length] ?? "";
        const stepElapsed = now - stepStarted;
        const elapsed = humanDuration(stepElapsed);
        let right = elapsed;
        if (index !== undefined && stepElapsed >= 5000) {
            const weight = plan[index]?.weight ?? 0;
            const fraction = weight <= 0 ? 0 : Math.min(0.9, stepElapsed / 1000 / weight);
            const left = estimate(planWeight, behind + weight * fraction, (now - started) / 1000);
            if (left !== undefined) {
                right = `${elapsed} · ~${left} left`;
            }
        }
        return `\r${liveLine(pen, spinner, numbered ? ordinal : undefined, label, detailText, right)}`;
    };

    const repaint = (): void => {
        const rendered = renderLive();
        if (rendered === undefined) {
            return;
        }
        out(rendered);
        live = true;
    };

    /** Prints a batch of lines above the live line in one write: erase once, print all, redraw once. */
    const aboveLines = (all: readonly string[]): void => {
        if (all.length === 0) {
            return;
        }
        const prefix = live ? eraseSequence : "";
        live = false;
        const rendered = renderLive();
        if (rendered !== undefined) {
            live = true;
            out(`${prefix}${all.join("\n")}\n${rendered}`);
        } else {
            out(`${prefix}${all.join("\n")}\n`);
        }
    };

    /** Prints one line above the live line: erase, write, redraw. */
    const above = (text: string): void => aboveLines([text]);

    /** Repaints on a timer so a wait isn't mistaken for a hang; unref'd so a spinner never blocks exit. */
    const startTicker = (): void => {
        if (mode !== "rich" || ticker !== undefined) {
            return;
        }
        // allow(product-polling): a spinner and elapsed time on an interactive terminal: a display of time passing, only while a step runs
        ticker = setInterval(() => {
            frame += 1;
            repaint();
        }, TICK_MS);
        ticker.unref();
    };

    const stopTicker = (): void => {
        clearInterval(ticker);
        ticker = undefined;
    };

    /**
     * Turns the running step into a settled line with its duration, so a slow step and a fast one still read
     * differently afterward. A failed step settles as failed, so the reader sees where the run stopped.
     */
    const settle = (tone: Tone = "ok", as?: string): void => {
        if (label === "") {
            return;
        }
        const prefix = live ? eraseSequence : "";
        live = false;
        if (index !== undefined) {
            behind += plan[index]?.weight ?? 0;
        }
        out(`${prefix}${settledLine(pen, tone, numbered ? ordinal : undefined, as ?? label, humanDuration(Date.now() - stepStarted))}\n`);
        label = "";
        detailText = "";
    };

    /** Indented dim narration: how everything reads in `nested`, and how detail reads in `rich`. */
    const formatNested = (text: string, marker?: string): string[] => {
        const wrapped = wrap(text, width - 10);
        const batch: string[] = [];
        for (let i = 0; i < wrapped.length; i += 1) {
            const lead = i === 0 && marker !== undefined ? `     ${marker}  ` : "        ";
            batch.push(`${lead}${paint(pen, wrapped[i]!, DIM)}`);
        }
        return batch;
    };

    const nestedLine = (text: string, marker?: string): void => aboveLines(formatNested(text, marker));

    const nestedMarker = (tone: Tone): string => (tone === "ok" ? pen.glyphs.ok : tone === "fail" ? pen.glyphs.fail : tone === "warn" ? pen.glyphs.warn : pen.glyphs.skip);

    return {
        mode,

        begin: (title, steps = [], scope) => {
            plan = steps;
            planWeight = steps.reduce((sum, step) => sum + step.weight, 0);
            started = Date.now();
            if (mode !== "rich") {
                return;
            }
            const promise = scope ?? (steps.length > 0 ? planSummary(steps.length, planWeight) : undefined);
            lines(headingLines(pen, title, options.stamp, promise));
            startTicker();
        },

        step: (phase, message) => {
            if (mode === "plain") {
                out(`intentic: [${phase}] ${message}\n`);
                return;
            }
            if (mode === "nested") {
                // Inside a parent's checklist, a step is detail under theirs, not a step of its own.
                nestedLine(asLabel(message));
                return;
            }
            settle();
            const found = plan.findIndex((planned) => planned.phase === phase);
            // Cursor only moves forward: a phase already passed is narration, not a step.
            const at = found >= 0 && (index === undefined || found >= index) ? found : undefined;
            index = at;
            numbered = true;
            label = at === undefined ? asLabel(message) : (plan[at]?.label ?? asLabel(message));
            detailText = "";
            ordinal += 1;
            stepStarted = Date.now();
            frame = 0;
            startTicker();
            repaint();
        },

        detail: (text) => {
            if (mode !== "rich" || detailText === text) {
                return;
            }
            detailText = text;
            repaint();
        },

        progress: (text) => {
            if (mode === "plain") {
                out(`      ${text}\n`);
                return;
            }
            if (mode === "nested") {
                nestedLine(text);
                return;
            }
            detailText = text;
            repaint();
        },

        row: (outcome, name, note = "") => {
            if (mode === "plain") {
                out(`${plainRowLine(toneOf(outcome), name, note)}\n`);
                return;
            }
            aboveLines(rowLines(pen, toneOf(outcome), name, note));
        },

        note: (text) => {
            if (mode === "plain") {
                out(`intentic: ${text}\n`);
                return;
            }
            const wrapped = wrap(text, width - 8);
            const batch: string[] = [];
            for (const part of wrapped) {
                batch.push(`        ${paint(pen, part, DIM)}`);
            }
            aboveLines(batch);
        },

        warn: (text) => {
            if (mode === "plain") {
                const parts = text.split("\n");
                const batch: string[] = [];
                for (let i = 0; i < parts.length; i += 1) {
                    batch.push(i === 0 ? `intentic: ${parts[i]!}` : `          ${parts[i]!}`);
                }
                process.stderr.write(`${batch.join("\n")}\n`);
                return;
            }
            const batch: string[] = [];
            let first = true;
            for (const paragraph of text.split("\n")) {
                for (const part of wrap(paragraph, width - 9)) {
                    batch.push(first ? `     ${paint(pen, pen.glyphs.warn, YELLOW)}  ${paint(pen, part, DIM)}` : `        ${paint(pen, part, DIM)}`);
                    first = false;
                }
            }
            aboveLines(batch);
        },

        finished: (verdict, address, instruction, footnotes = []) => {
            if (mode === "plain") {
                const batch = [verdict];
                if (address !== undefined) {
                    batch.push(address);
                }
                if (instruction !== "") {
                    batch.push(instruction);
                }
                for (const [what, command] of footnotes) {
                    batch.push(`${what}: ${command}`);
                }
                lines(batch);
                return;
            }
            if (mode === "nested") {
                // The parent owns the ending; this only carries up the one fact worth keeping.
                const batch = formatNested(verdict, paint(pen, pen.glyphs.ok, GREEN));
                if (address !== undefined) {
                    batch.push(...formatNested(address));
                }
                aboveLines(batch);
                return;
            }
            settle();
            stopTicker();
            const batch = verdictLines(pen, "ok", verdict, `took ${humanDuration(Date.now() - started)}`);
            if (address !== undefined) {
                batch.push("", `     ${paint(pen, address, CYAN)}`);
            }
            if (instruction !== "") {
                batch.push("");
                for (const part of wrap(instruction, width - 6)) {
                    batch.push(`     ${part}`);
                }
            }
            if (footnotes.length > 0) {
                batch.push("", ...footnoteLines(pen, footnotes));
            }
            batch.push("");
            lines(batch);
        },

        act: (text) => {
            if (mode === "plain") {
                out(`intentic: ${asNarration(text)}…\n`);
                return;
            }
            if (mode === "nested") {
                nestedLine(text);
                return;
            }
            settle();
            index = undefined;
            numbered = false;
            label = text;
            detailText = "";
            stepStarted = Date.now();
            frame = 0;
            startTicker();
            repaint();
        },

        done: (verdict) => {
            if (mode === "plain") {
                out(`intentic: ${verdict}\n`);
                return;
            }
            if (mode === "nested") {
                nestedLine(verdict, paint(pen, pen.glyphs.ok, GREEN));
                return;
            }
            if (label === "") {
                out(`${settledLine(pen, "ok", undefined, verdict, "")}\n`);
                return;
            }
            settle("ok", verdict);
        },

        report: (title, scope) => {
            if (mode !== "rich") {
                return;
            }
            settle();
            lines(headingLines(pen, title, options.stamp, scope));
        },

        items: (items) => {
            if (mode === "plain") {
                lines(plainItemLines(items));
                return;
            }
            if (mode === "nested") {
                const batch: string[] = [];
                for (const item of items) {
                    batch.push(
                        ...formatNested(
                            item.meta === undefined || item.meta === "" ? item.name : `${item.name} — ${item.meta}`,
                            nestedMarker(item.tone),
                        ),
                    );
                }
                aboveLines(batch);
                return;
            }
            aboveLines(itemLines(pen, items));
        },

        section: (title) => {
            if (mode === "plain") {
                lines(plainSectionLines(title));
                return;
            }
            if (mode === "nested") {
                nestedLine(title);
                return;
            }
            aboveLines(sectionLines(pen, title));
        },

        fields: (fields) => {
            if (mode === "plain") {
                lines(plainFieldLines(fields));
                return;
            }
            if (mode === "nested") {
                const batch: string[] = [];
                for (const [key, value] of fields) {
                    batch.push(...formatNested(`${key}: ${value}`));
                }
                aboveLines(batch);
                return;
            }
            aboveLines(fieldLines(pen, fields));
        },

        quiet: (sentence) => {
            if (mode === "plain") {
                out(`intentic: ${sentence}\n`);
                return;
            }
            if (mode === "nested") {
                nestedLine(sentence);
                return;
            }
            above(quietLine(pen, sentence));
        },

        cancelled: () => {
            if (mode === "plain") {
                out(`intentic: ${CANCELLED}\n`);
                return;
            }
            settle("skip");
            if (mode === "nested") {
                nestedLine(CANCELLED);
                return;
            }
            out(`${quietLine(pen, CANCELLED)}\n`);
        },

        later: (footnotes) => {
            if (mode !== "rich" || footnotes.length === 0) {
                return;
            }
            settle();
            lines(footnoteLines(pen, footnotes));
        },

        plain: (text) => {
            if (mode === "plain") {
                out(`${text}\n`);
            }
        },

        fail: (message) => {
            if (mode === "plain") {
                process.stderr.write(`error: ${message}\n`);
                return;
            }
            if (mode === "nested") {
                // Folded under the parent's step, but whole: the headline alone would leave the person with no why and
                // nothing to do, since the parent only reports that this child failed.
                erase();
                const [headline = "", ...rest] = message.split("\n");
                const batch: string[] = [];
                const headParts = wrap(headline, width - 10);
                for (let i = 0; i < headParts.length; i += 1) {
                    batch.push(`${i === 0 ? `     ${paint(pen, pen.glyphs.fail, RED)}  ` : "        "}${paint(pen, headParts[i]!, RED)}`);
                }
                for (const raw of rest) {
                    const body = raw.trim();
                    const split = body.indexOf(": ");
                    const field = split > 0 ? body.slice(0, split) : "";
                    if (field === "problem" || field === "fix") {
                        const padded = field === "problem" ? "problem: " : "fix:     ";
                        const wrapped = wrap(body.slice(split + 2), width - 9 - padded.length);
                        for (let i = 0; i < wrapped.length; i += 1) {
                            batch.push(`${i === 0 ? `        ${paint(pen, padded, DIM)}` : " ".repeat(8 + padded.length)}${wrapped[i]!}`);
                        }
                    } else if (body !== "") {
                        for (const part of wrap(body, width - 9)) {
                            batch.push(`        ${part}`);
                        }
                    }
                }
                if (batch.length > 0) {
                    process.stderr.write(`${batch.join("\n")}\n`);
                }
                return;
            }
            settle("fail");
            stopTicker();
            process.stderr.write(`${stopLines(pen, message).join("\n")}\n`);
        },

        suspend: () => {
            if (mode !== "rich") {
                return;
            }
            erase();
            suspended = true;
        },

        resume: () => {
            if (mode !== "rich") {
                return;
            }
            suspended = false;
            repaint();
        },

        close: () => {
            if (mode === "rich") {
                settle();
            }
            stopTicker();
        },
    };
};
