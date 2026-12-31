import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type DestinationStream, type Logger, type LoggerOptions, destination, multistream, pino, stdSerializers, stdTimeFunctions } from "pino";
import type { Config } from "./env.config.js";
import { PERF_ROLLUPS_FILE, type RollupSink } from "./system/resources/rollups/perf-rollup.js";

// What a log line was written on behalf of: the conversation whose turn or the browser request whose handler was running.
export interface LogContext {
    readonly conversationId?: string;
    readonly requestId?: string;
}

// Ambient, not explicit: work a turn or request merely started (a lazily armed timer) inherits it, so it names who was
// running, never who owns the line.
export const logContext = new AsyncLocalStorage<LogContext>();

// For what serves the whole fleet but is started lazily by whoever needs it first (one clock over every conversation's
// runs): started in here, it names nobody, rather than naming that first conversation on every line for the rest of
// the daemon's life. On 2026-10-20 the input-wait clock, armed in one subagent's turn, logged another conversation's
// stuck `grep` under that subagent's id an hour after its turn had ended.
export const outsideLogContext = <T>(start: () => T): T => logContext.exit(start);

// Every step of `source` runs inside `context`, since an async generator's body resumes in whoever calls next().
export async function* inLogContext<T>(context: LogContext, source: AsyncGenerator<T>): AsyncGenerator<T> {
    try {
        for (;;) {
            const step = await logContext.run(context, () => source.next());
            if (step.done === true) {
                return;
            }
            yield step.value;
        }
    } finally {
        await logContext.run(context, () => source.return(undefined));
    }
}

// One config for every logger built here (base pid, ISO timestamps, `message` as message key) so lines from any sink
// parse and sort together. JSON unless logPretty is set (dev).
export const loggerOptions = (config: Pick<Config, "logLevel">): LoggerOptions => ({
    base: { pid: process.pid },
    level: config.logLevel,
    messageKey: "message",
    formatters: { level: (label) => ({ level: label }) },
    serializers: { err: stdSerializers.err },
    timestamp: stdTimeFunctions.isoTime,
    mixin: () => {
        const context = logContext.getStore();
        return context === undefined ? {} : { ctx: context };
    },
});

// Log file under historyRoot/logs, or undefined when historyRoot is empty or unwritable (dev, tests). pruneLogFiles
// owns retention; this creates none.
const logFile = (historyRoot: string, name: string): DestinationStream | undefined => {
    if (historyRoot === "") {
        return undefined;
    }
    try {
        // allow(daemon-sync-io): once, at boot, before anything is served: the first line logged needs its file
        mkdirSync(join(historyRoot, "logs"), { recursive: true });
        return destination(join(historyRoot, "logs", name));
    } catch {
        return undefined;
    }
};

// Perf spans (historyRoot/logs/perf.jsonl) get their own file so daemon.log stays readable for actual errors. Undefined
// when there is no writable historyRoot; callers fall back to the main logger.
const createPerfLogger = (config: Pick<Config, "logLevel" | "logPretty" | "historyRoot">): Logger | undefined => {
    if (config.logPretty) {
        // Dev reads one pretty stream; a second file nobody is tailing would only hide the spans.
        return undefined;
    }
    const file = logFile(config.historyRoot, "perf.jsonl");
    return file === undefined ? undefined : pino(loggerOptions(config), file);
};

// Every span's ten-minute rollup rows (historyRoot/logs/perf-rollups.jsonl, system/resources/perf-rollup.ts): one append
// per window, so a plain async append rather than a stream, and nothing is opened until the first window closes. Kept
// wherever the slow spans have a file of their own.
const createPerfRollupSink = (config: Pick<Config, "logPretty" | "historyRoot">): RollupSink | undefined => {
    if (config.logPretty || config.historyRoot === "") {
        return undefined;
    }
    const dir = join(config.historyRoot, "logs");
    return async (text) => {
        await mkdir(dir, { recursive: true });
        await appendFile(join(dir, PERF_ROLLUPS_FILE), text);
    };
};

// Browser-reported lines, kept out of daemon.log which is otherwise all daemon-authored. Fixed at `warn` regardless of
// the daemon's logLevel, so stall reports are not dropped; undefined means the route records nothing.
const createClientLogger = (config: Pick<Config, "historyRoot">): Logger | undefined => {
    const file = logFile(config.historyRoot, "client.jsonl");
    return file === undefined ? undefined : pino(loggerOptions({ logLevel: "warn" }), file);
};

// The log files composing opens besides daemon.log: the perf spans', their rollups' and the browser's reports'. NO_LOG_FILES is for a
// one-shot that must open nothing for writing: the target image's composer runs over read-only mounts of the running
// sandbox's volumes, where a log's open fails after composing has returned and ends the process (compose-overlay.ts).
export interface LogFiles {
    readonly perf: Logger | undefined;
    readonly perfRollups: RollupSink | undefined;
    readonly client: Logger | undefined;
}
export const NO_LOG_FILES: LogFiles = { perf: undefined, perfRollups: undefined, client: undefined };
export const openLogFiles = (config: Pick<Config, "logLevel" | "logPretty" | "historyRoot">): LogFiles => ({
    perf: createPerfLogger(config),
    perfRollups: createPerfRollupSink(config),
    client: createClientLogger(config),
});

export const createLogger = (config: Pick<Config, "logLevel" | "logPretty" | "historyRoot">): Logger => {
    const options = loggerOptions(config);
    if (config.logPretty) {
        return pino({ ...options, transport: { target: "pino-pretty" } });
    }
    // JSON lines go to both stdout and historyRoot/logs/daemon.log: `docker logs` dies with the container, the volume
    // survives; GET /logs/file serves the tail. Falls back to stdout only when historyRoot is unwritable.
    const file = logFile(config.historyRoot, "daemon.log");
    if (file === undefined) {
        return pino(options);
    }
    return pino(
        options,
        multistream([
            { level: config.logLevel, stream: process.stdout },
            { level: config.logLevel, stream: file },
        ]),
    );
};
