// THE DAEMON'S OWN TIMINGS: every hook callback, repository edit check and turn check, as ten-minute histograms
// (`<history>/logs/perf-rollups.jsonl*`, written by the sandbox's system/resources/rollups/perf-rollup.ts), and the
// memory peaks of the commands it queued (`<history>/command-peaks.json`). Neither names the conversation's check by its
// label, so a repository rule's id (`repo-check-<repo>-<n>`, its place in that repository's .intentic/checks.json) is
// read back to its label from that file's history at the time of the span.
import { readFileSync } from "node:fs";
import { missingAs, rowsOf } from "./read.mjs";

// perf-histogram.ts: quarter-octave buckets from 10 µs; a bucket reads as its geometric middle.
const BUCKETS = 120;
const HISTOGRAM_VERSION = 1;
export const bucketValue = (index) => (index <= 0 ? 0 : 0.01 * 2 ** ((index - 0.5) / 4));

const KEPT_OPS = /^(?:hook\.\w+|edit\.rule|turn\.check)$/u;
const RULE_SUBJECT = /^repo-check-(.+)-(\d+)(?: (\w+))?$/u;

/**
 * A repository rule's label at a moment, from its checks.json history: `history` is `[{ at, checks }]` oldest first,
 * `checks` the file's list then, and `when` the moment the rule runs at (`edit`, `turn`). The daemon reads the file as a
 * turn starts, so a span soon after a commit can still be the list before it: the newest list at or before `at` whose
 * `index`th check runs at `when` names it. Undefined when none does.
 */
export const labelAt = (history, index, at, when) => {
    const lists = history.filter((entry) => entry.at <= at).toReversed();
    const all = lists.length === 0 ? history : [...lists, ...history.filter((entry) => entry.at > at)];
    for (const { checks } of all) {
        const check = checks[index - 1];
        if (check !== undefined && (when === undefined || check.when === when)) {
            return check.label ?? check.run;
        }
    }
    return undefined;
};

// The row a span counts in: a hook by its event and tool, a rule by its label (and outcome, where the span says it).
const spanKey = (row, at, labels) => {
    if (row.op.startsWith("hook.")) {
        return `${row.op} · ${row.subject ?? "*"}`;
    }
    const rule = RULE_SUBJECT.exec(row.subject ?? "");
    if (rule === null) {
        return `${row.op} · ${row.subject ?? "?"}`;
    }
    const label = labels(rule[1], Number(rule[2]), at, row.op === "edit.rule" ? "edit" : "turn") ?? `repo-check-${rule[1]}-${rule[2]}`;
    return `${row.op} · ${label}${rule[3] === undefined ? "" : ` · ${rule[3]}`}`;
};

const emptyCell = () => ({ count: 0, totalMs: 0, minMs: Number.POSITIVE_INFINITY, maxMs: 0, buckets: new Float64Array(BUCKETS) });

const fold = (cells, key, row) => {
    const cell = cells.get(key) ?? emptyCell();
    cells.set(key, cell);
    cell.count += row.count;
    cell.totalMs += row.totalMs;
    cell.minMs = Math.min(cell.minMs, row.minMs ?? cell.minMs);
    cell.maxMs = Math.max(cell.maxMs, row.maxMs ?? 0);
    (row.b ?? []).forEach((count, offset) => {
        const index = (row.b0 ?? 0) + offset;
        if (index < BUCKETS) {
            cell.buckets[index] += count;
        }
    });
};

/**
 * The hook, edit-rule and turn-check spans of `files` between `since` and `until`, folded per row and era: a Map from
 * `<row>|<era>` (era `before` or `after` `cutover`, or `all`) to `{ count, totalMs, minMs, maxMs, buckets }`. A row seen
 * twice (a rotated file overlapping the live one) counts once.
 */
export const readRollups = async (files, { since, until, cutover, labels }) => {
    const cells = new Map();
    const seen = new Set();
    for (const file of files) {
        for await (const row of rowsOf(file, (line) => /"op":"(?:hook\.|edit\.rule|turn\.check)/u.test(line))) {
            const at = Date.parse(row.at ?? "");
            if (row.v !== HISTOGRAM_VERSION || !KEPT_OPS.test(row.op) || !(at >= since && at <= until)) {
                continue;
            }
            const identity = `${row.at}|${row.op}|${row.subject ?? ""}|${row.count}|${row.totalMs}`;
            if (seen.has(identity)) {
                continue;
            }
            seen.add(identity);
            const key = spanKey(row, at, labels);
            fold(cells, `${key}|${at < cutover ? "before" : "after"}`, row);
            fold(cells, `${key}|all`, row);
        }
    }
    return cells;
};

/** The value at fraction `q` of a cell's spans (nearest rank, as perf-histogram.ts reads it), within its min and max. */
export const quantile = (cell, q) => {
    if (cell.count <= 0) {
        return 0;
    }
    const rank = Math.min(cell.count, Math.max(1, Math.ceil(q * cell.count)));
    let seen = 0;
    for (let index = 0; index < BUCKETS; index += 1) {
        seen += cell.buckets[index];
        if (seen >= rank) {
            return Math.max(cell.minMs, Math.min(bucketValue(index), cell.maxMs));
        }
    }
    return cell.maxMs;
};

/**
 * The `n` longest spans of a cell as a cell of their own. A tool call fires several callbacks of one event (about three
 * for an edit, seven for a command), and the one that does the work is the long one; taking as many of the longest
 * spans as there were calls reads that callback's distribution out of the sum, an estimate.
 */
export const longest = (cell, n) => {
    const out = emptyCell();
    let left = Math.min(n, cell.count);
    for (let index = BUCKETS - 1; index >= 0 && left > 0; index -= 1) {
        const take = Math.min(left, cell.buckets[index]);
        if (take > 0) {
            out.buckets[index] = take;
            out.count += take;
            out.totalMs += take * (index === BUCKETS - 1 ? cell.maxMs : bucketValue(index));
            out.minMs = bucketValue(index);
            left -= take;
        }
    }
    out.maxMs = cell.maxMs;
    // The share of the cell's exact total the estimate covers cannot exceed the total.
    out.totalMs = Math.min(out.totalMs, cell.totalMs);
    return out;
};

/** A cell as the report prints it. */
export const summary = (cell) =>
    cell === undefined
        ? undefined
        : {
              count: cell.count,
              totalSeconds: Math.round(cell.totalMs / 1000),
              p50Seconds: quantile(cell, 0.5) / 1000,
              p90Seconds: quantile(cell, 0.9) / 1000,
              p99Seconds: quantile(cell, 0.99) / 1000,
              maxSeconds: cell.maxMs / 1000,
          };

const peakOf = (values, extra = {}) => {
    if (values.length === 0) {
        return undefined;
    }
    const sorted = values.toSorted((a, b) => a - b);
    return { samples: sorted.length, p50Mib: sorted[Math.floor((sorted.length - 1) / 2)], maxMib: sorted.at(-1), ...extra };
};

/**
 * Memory of the processes in the daemon's per-minute top list (`<history>/logs/resource-metrics.jsonl` and its archives, `files`) that `match`
 * (`{ program, name, owner, rssBytes }`), split by era: per minute the largest one's resident set, in MiB. Only the
 * top few processes of each minute are listed, so a short or small run is missed.
 */
export const processPeaks = async (files, match, { since, until, cutover }) => {
    const eras = { before: [], after: [] };
    for (const file of files) {
        for await (const row of rowsOf(file, (line) => line.includes('"top"'))) {
            const at = Date.parse(row.at ?? "");
            if (!(at >= since && at <= until)) {
                continue;
            }
            const matched = (row.processes?.top ?? []).filter(match).map((process) => process.rssBytes / 1_048_576);
            if (matched.length > 0) {
                eras[at < cutover ? "before" : "after"].push(Math.round(Math.max(...matched)));
            }
        }
    }
    return { before: peakOf(eras.before, { source: "per-minute top processes" }), after: peakOf(eras.after, { source: "per-minute top processes" }) };
};

/**
 * Peak memory of the queued commands whose key (`<queue label> @<scope>: <command>`) passes `match`, from
 * `<history>/command-peaks.json`, split by era: `{ before, after }`, each `{ samples, p50Mib, maxMib }`
 * or undefined. The file keeps only each command's last few samples, so this is a floor, not every run.
 */
export const commandPeaks = (path, match, { since, until, cutover }) => {
    let parsed;
    try {
        parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
        return missingAs(error, {});
    }
    const eras = { before: [], after: [] };
    for (const command of parsed.commands ?? []) {
        if (!match(String(command.key ?? ""))) {
            continue;
        }
        for (const sample of command.samples ?? []) {
            if (sample.at >= since && sample.at <= until) {
                eras[sample.at < cutover ? "before" : "after"].push(sample.mib);
            }
        }
    }
    return { before: peakOf(eras.before, { source: "queued command peaks" }), after: peakOf(eras.after, { source: "queued command peaks" }) };
};
