// Observe Bun output unchanged on CI, tracking reported files, failures and last output to detect hangs past the per-test timeout.
// If all files reported and the process tree is idle, or Bun printed its summary, kill the stuck exit while preserving the verdict.
// Otherwise silence past the hard limit fails the run and names missing files; a CPU-busy test is not an idle exit hang.
// Idle detection requires Linux /proc; without it only the hard limit applies.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { processTree } from "./memory-ceiling.mjs";

// A file's heading in bun's output: plain, a raw GitHub `::group::` command, or the runner's stored `##[group]` form.
const FILE_HEADING = /^(?:##\[group\]|::group::)?(\S+\.(?:test|spec)\.[cm]?[jt]sx?):\s*$/u;
const FAILED_TEST = /^\(fail\) /u;
const SUMMARY = /^Ran \d+ tests? across \d+ files?\./u;
// What fails a run without a `(fail)` line of its own: an error thrown outside any test (bun counts it as a failure and
// prints it under this heading), and a hook bun cannot name, which it reports as a test called `(unnamed)`.
const BETWEEN_TESTS = /^# Unhandled error between tests/u;
const ERROR_LINE = /^error: (.+)$/u;
const AT_LINE = /^\s+at (?:.*\()?(.+?:\d+:\d+)\)?$/u;
const UNNAMED_FAIL = /^\(fail\) \(unnamed\)/u;
const HOOK_TIMED_OUT = /hook timed out/u;
// bun colours its output on a terminal; the escapes are not part of a line
const ANSI = /\u001b\[[0-9;]*m/gu;

// Silence past the per-test timeout, with room for a slow teardown to print its last line.
const GRACE_PAD_MS = 30_000;
// Silence that ends a run whatever it has reported: ten minutes, or three per-test timeouts if that is longer.
const STALL_FLOOR_MS = 10 * 60_000;
// A live e2e job can have a cold image build longer than the normal silence limit. Its caller names that bound;
// per-test/hook timeouts still apply. Reject a typo rather than silently disabling the watchdog with NaN.
export const stallFloorMs = (value = process.env.SUITES_SILENCE_MS) => {
    if (value === undefined) {
        return STALL_FLOOR_MS;
    }
    const ms = Number(value);
    if (!Number.isFinite(ms) || ms <= 0) {
        throw new Error("SUITES_SILENCE_MS must be a positive number of milliseconds");
    }
    return ms;
};
// How often the watch looks, and the CPU a tree may burn in that time and still read as idle (in clock ticks, 100 a
// second on Linux: 50 is half a second of one core in ten).
const CHECK_MS = 10_000;
const IDLE_TICKS = 50;

const normal = (file) => file.replace(/^\.\//u, "");

export const createProgress = (expected, now = Date.now()) => ({
    expected: new Set([...expected].map(normal)),
    seen: new Set(),
    failures: 0,
    summary: false,
    lastOutputAt: now,
    // The file bun last named, which the lines below it belong to.
    file: undefined,
    // Errors thrown between tests: the file, the message and the place bun gave.
    between: [],
    // Files whose `(unnamed)` failure was a hook timing out.
    unnamedHooks: [],
    // What the line before said: inside a between-tests report, or right after an `(unnamed)` failure.
    reading: undefined,
});

// One line of bun's output, in order.
export const observe = (progress, rawLine, now = Date.now()) => {
    progress.lastOutputAt = now;
    const line = rawLine.replace(ANSI, "").trimEnd();
    const heading = FILE_HEADING.exec(line);
    const reading = progress.reading;
    progress.reading = undefined;
    if (heading) {
        progress.seen.add(normal(heading[1]));
        progress.file = normal(heading[1]);
    } else if (FAILED_TEST.test(line)) {
        progress.failures += 1;
        progress.reading = UNNAMED_FAIL.test(line) ? "unnamed" : undefined;
    } else if (SUMMARY.test(line)) {
        progress.summary = true;
    } else if (BETWEEN_TESTS.test(line)) {
        progress.between.push({ file: progress.file, error: undefined, at: undefined });
        progress.reading = "between";
    } else if (reading === "unnamed" && HOOK_TIMED_OUT.test(line) && progress.file !== undefined) {
        progress.unnamedHooks.push(progress.file);
    } else if (reading === "between") {
        // The report runs on until the error and its place are read: its code frame comes first.
        const report = progress.between.at(-1);
        report.error ??= ERROR_LINE.exec(line)?.[1];
        report.at ??= report.error === undefined ? undefined : AT_LINE.exec(line)?.[1];
        progress.reading = report.at === undefined ? "between" : undefined;
    }
};

export const unreported = (progress) => [...progress.expected].filter((file) => !progress.seen.has(file));

// What to do now: undefined to keep waiting, or the status to end the run with and why. `timeoutMs` is the run's
// per-test timeout; `idle` whether the tree burned (next to) no CPU since the last look. `padMs` and `floorMs` are the
// two allowances above, which only a test moves.
export const decide = (progress, { now = Date.now(), timeoutMs, idle, padMs = GRACE_PAD_MS, floorMs = STALL_FLOOR_MS }) => {
    const silent = now - progress.lastOutputAt;
    const status = progress.failures > 0 ? 1 : 0;
    const verdict = status === 0 ? "every test it reported passed" : `${String(progress.failures)} reported a failure`;
    const minutes = (ms) => `${(ms / 60_000).toFixed(1)} min`;
    if (progress.summary && silent >= timeoutMs + padMs) {
        return { status, why: `bun printed its summary ${minutes(silent)} ago and did not exit; ${verdict}` };
    }
    // Bun prints a heading before setup and tests run. An idle process after the last heading may still be waiting on I/O.
    if (silent >= Math.max(floorMs, 3 * timeoutMs)) {
        const missing = unreported(progress);
        const named =
            missing.length === 0
                ? "; every file was named, but bun did not print a summary"
                : `; never reported: ${missing.slice(0, 20).join(", ")}${missing.length > 20 ? `, and ${String(missing.length - 20)} more` : ""}`;
        return { status: 1, why: `bun printed nothing for ${minutes(silent)}${idle ? "" : " while still burning CPU"}${named}` };
    }
    return undefined;
};

// CPU ticks (user + system) the processes have used, from /proc/<pid>/stat; 0 where it cannot be read.
export const cpuTicks = (pids, procRoot = "/proc") => {
    let ticks = 0;
    for (const pid of pids) {
        try {
            const stat = readFileSync(join(procRoot, String(pid), "stat"), "utf8");
            const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
            // Fields 14 and 15 of stat(5), counted after the name: utime, stime.
            ticks += Number(fields[11]) + Number(fields[12]);
        } catch {
            // a process that exited between the listing and the read used nothing more
        }
    }
    return ticks;
};

const lines = (stream, sink, onLine) => {
    let rest = "";
    stream.on("data", (chunk) => {
        sink.write(chunk);
        rest += chunk.toString("utf8");
        const parts = rest.split("\n");
        rest = parts.pop() ?? "";
        for (const part of parts) {
            onLine(part);
        }
    });
};

// Passes a spawned bun's piped stdout and stderr through unchanged and watches them (above). When it decides, it says
// why on stderr, kills the whole tree, and remembers the status; `stop()` ends the watch and answers with that decision,
// or undefined when bun exited on its own. `stop.progress` is what was read, for explaining a run that failed with no
// failing test (explainExit).
export const watchProgress = (
    child,
    {
        expected,
        timeoutMs,
        checkMs = CHECK_MS,
        padMs,
        floorMs = stallFloorMs(),
        procRoot = "/proc",
        log = (text) => process.stderr.write(text),
        out = process.stdout,
        err = process.stderr,
        // false only reads the output, for a run whose stalls nobody ends (off CI): what it read still explains a failure.
        judge = true,
        // Handed every line as it is read, its colours removed.
        seen,
    },
) => {
    const progress = createProgress(expected);
    const onLine = (line) => {
        observe(progress, line);
        seen?.(line.replace(ANSI, "").trimEnd());
    };
    lines(child.stdout, out, onLine);
    lines(child.stderr, err, onLine);
    let decided;
    let lastTicks;
    if (!judge) {
        return Object.assign(() => undefined, { progress });
    }
    const timer = setInterval(() => {
        if (child.pid === undefined) {
            return;
        }
        const tree = processTree(child.pid, procRoot);
        const ticks = cpuTicks(tree, procRoot);
        const idle = lastTicks !== undefined && tree.length > 0 && ticks - lastTicks <= IDLE_TICKS;
        lastTicks = ticks;
        const decision = decide(progress, { timeoutMs, idle, padMs, floorMs });
        if (decision === undefined) {
            return;
        }
        decided = decision;
        clearInterval(timer);
        log(
            `\nsuites: ${decision.why}. Killed it rather than wait for the job's timeout, and the run ${decision.status === 0 ? "passes" : "fails"}.\n`,
        );
        for (const pid of tree.toReversed()) {
            try {
                process.kill(pid, "SIGKILL");
            } catch {
                // a process already gone is the outcome the kill was for
            }
        }
    }, checkMs);
    timer.unref();
    const stop = () => {
        clearInterval(timer);
        return decided;
    };
    return Object.assign(stop, { progress });
};

const SIGNAL_CAUSES = {
    SIGKILL: "the memory ceiling, the kernel's OOM killer or a stop from outside",
    SIGABRT: "an abort, which is how V8 ends a process whose heap ran out",
    SIGSEGV: "a crash",
    SIGTERM: "a stop from outside",
};

// The beforeAll/afterAll hooks of a test file, as `file:line`: bun calls a timed-out hook it cannot place `(unnamed)`
// and names no line, and these are the hooks that can fail that way.
export const hookLines = (file, read = (path) => readFileSync(path, "utf8")) => {
    let text;
    try {
        text = read(file);
    } catch {
        // a file moved since bun named it has no lines to name
        return [];
    }
    return text.split("\n").flatMap((line, index) => (/\b(?:beforeAll|afterAll)\s*\(/u.test(line) ? [`${file}:${String(index + 1)}`] : []));
};

// The `(unnamed)` failures that were hooks timing out, each with the hooks of its file that can fail that way.
const hookNotes = (progress, hooks) =>
    [...new Set(progress?.unnamedHooks ?? [])].map((file) => {
        const found = hooks(file);
        const named = found.length === 0 ? "" : `: ${found.join(", ")}`;
        return `suites: the "(unnamed)" failure in ${file} is one of its beforeAll/afterAll hooks timing out, which bun names no line for${named}`;
    });

// The first error bun reported outside any test, as the sentence for it.
const betweenNote = (code, between) => {
    const [first] = between;
    const where = [first.file, first.at].filter((part) => part !== undefined).join(" at ");
    const count = `${String(between.length)} error${between.length === 1 ? "" : "s"}`;
    return `suites: bun exited ${String(code)} without a failing test: ${count} thrown outside any test, the first${where === "" ? "" : ` in ${where}`}: ${first.error ?? "(no message)"}`;
};

// Why bun failed a run that reported no failing test, or undefined when one did (or nothing failed).
const exitReason = ({ code, signal, progress, unstarted }) => {
    if (unstarted !== undefined) {
        return `suites: bun did not start, so nothing was tested: ${unstarted.message}`;
    }
    if (signal !== null) {
        return `suites: bun was ended by ${signal} (${SIGNAL_CAUSES[signal] ?? "a signal"}), so the run fails without a failing test`;
    }
    const between = progress?.between ?? [];
    if (between.length > 0) {
        return betweenNote(code, between);
    }
    if (progress !== undefined && !progress.summary) {
        const last = progress.file === undefined ? "" : `; the last file it named is ${progress.file}`;
        return `suites: bun exited ${String(code)} without a failing test and before its summary, so it crashed or was ended${last}`;
    }
    return code >= 128 || progress !== undefined ? `suites: bun exited ${String(code)} without a failing test; the reason is in its own output above` : undefined;
};

// Why a run failed when its output names no failing test, in lines for stderr, and the hooks behind any `(unnamed)`
// failure. `progress` is what the output said (undefined where it was not read: a terminal keeps bun's colours), `signal`
// and `code` how bun exited, `unstarted` the error of a bun that never ran, `killed` whether the memory ceiling ended it, which said so itself.
export const explainExit = ({ code, signal, progress, unstarted, killed = false }, hooks = hookLines) => {
    const notes = hookNotes(progress, hooks);
    const passed = code === 0 && signal === null;
    if (killed || passed || (progress?.failures ?? 0) > 0) {
        return notes;
    }
    const reason = exitReason({ code, signal, progress, unstarted });
    return reason === undefined ? notes : [...notes, reason];
};
