import { SingleFlight, within } from "@intentic/base/async";
import type { DeviceRun, DeviceRunState, RunBuiltFrom, RunOutput } from "@intentic/sandbox-contract/schemas/run-targets";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import { callFailure } from "../../peers/call-failure.js";
import type { DeviceTunnels } from "../device-tunnels.js";

// PROGRAMS RUNNING ON THE OWNER'S COMPUTERS, AS THE SANDBOX SEES THEM: what a device run (`devices run`, the Run
// view's Run on <device>) left running there, its state, its output, and the Stop that ends it together with the
// ports the sandbox opened for it (`reach`). The computer is the record: its app_status lists every program this
// sandbox started there, whoever started it, and survives a daemon restart. What only the sandbox knows (which
// repository a run came from, which tunnels it opened) is held here in memory, beside it.
//
// The machine's app_* tools answer in sentences (devices/machine/src/device/tools/programs/programs.ts: runLine,
// appLogs, startApp), which are read here by their shape. A line that does not read is left out rather than guessed at,
// so an agent that words them differently shows fewer runs, never wrong ones.

// A run id the machine mints: the run's name, slugged, and six hex digits (programs.ts idFor).
const RUN_ID = String.raw`[A-Za-z0-9._-]+-[0-9a-f]{6}`;

// One run as app_status lists it: `▶ <id>  <name>  <said>  (started <at>[, ended <at>])`.
const RUN_LINE = new RegExp(String.raw`^(▶|■|\?) (${RUN_ID}) {2}(.+?) {2}(.+) {2}\(started ([^,)]+)(?:, ended ([^)]+))?\)$`);
const EXIT_CODE = /^exited with (?:code (-?\d+)|(0x[0-9A-Fa-f]+))/;
const LOGS_HEADER = /, (\d+) bytes(?:,[^:]*)?:$/;
const NOTHING_PRINTED = /^\(nothing printed yet;.*\)$/;
const STARTED_RUN = new RegExp(String.raw`^Started .+? as (${RUN_ID})\b`);
const FELL_RUN = new RegExp(String.raw`^.+? \((${RUN_ID})\) (?:exited|ended|stopped)`);
const stateOf = (glyph: string): DeviceRunState => (glyph === "▶" ? "running" : glyph === "■" ? "ended" : "unknown");

export type ListedRun = Omit<DeviceRun, "device" | "repo" | "ports" | "startedBy" | "builtFrom" | "landsSince">;

const parseRunLine = (line: string): ListedRun | undefined => {
    const match = RUN_LINE.exec(line.trim());
    if (match === null) {
        return undefined;
    }
    const [, glyph = "", id = "", name = "", said = "", startedAt = "", endedAt] = match;
    const code = EXIT_CODE.exec(said);
    const exitCode = code === null ? undefined : code[1] !== undefined ? Number(code[1]) : Number.parseInt(code[2] ?? "", 16);
    const run: ListedRun = { id, name, state: stateOf(glyph), said, startedAt };
    if (exitCode !== undefined && !Number.isNaN(exitCode)) {
        run.exitCode = exitCode;
    }
    if (endedAt !== undefined) {
        run.endedAt = endedAt;
    }
    return run;
};

// app_status without an id: one line per run, newest first, and the builds pushed after them.
export const parseRunList = (text: string): ListedRun[] =>
    text
        .split("\n")
        .map(parseRunLine)
        .filter((run) => run !== undefined);

export interface RunLogsRead {
    readonly run: ListedRun | undefined;
    readonly total: number;
    readonly lines: string[];
}

// app_logs: the run's line, `<log>, <total> bytes:`, then what it printed (or a sentence saying it printed nothing).
export const parseRunLogs = (text: string): RunLogsRead => {
    const all = text.split("\n");
    let header = -1;
    let total = 0;
    for (let index = 0; index < all.length; index += 1) {
        const match = LOGS_HEADER.exec(all[index] ?? "");
        if (match !== null) {
            header = index;
            total = Number(match[1] ?? 0);
            break;
        }
    }
    if (header === -1) {
        return { run: undefined, total: 0, lines: [] };
    }
    let run: ListedRun | undefined;
    for (let index = 0; index < header; index += 1) {
        run = parseRunLine(all[index] ?? "");
        if (run !== undefined) {
            break;
        }
    }
    const body = all.slice(header + 1);
    const nothing = total === 0 || (body.length === 1 && NOTHING_PRINTED.test(body[0] ?? ""));
    return { run, total, lines: nothing ? [] : body };
};

// What app_start's answer names as the run it started, or the run that fell over at once: undefined when it names none.
export const startedRun = (text: string): { id: string; ended: boolean } | undefined => {
    const started = STARTED_RUN.exec(text);
    if (started?.[1] !== undefined) {
        return { id: started[1], ended: false };
    }
    const fell = FELL_RUN.exec(text);
    return fell?.[1] === undefined ? undefined : { id: fell[1], ended: true };
};

// The lines of a log's tail that came after an earlier read, from the two sizes the reads answered. Counted back from
// the end in bytes, a line and its newline each, so a log of `\r\n` lines can repeat a line or two at worst.
export const linesSince = (tail: readonly string[], total: number, since: number): string[] => {
    if (total === since) {
        return [];
    }
    if (total < since) {
        // The log was started again or cut: all of what is there is new.
        return [...tail];
    }
    let bytes = 0;
    let index = tail.length;
    while (index > 0 && bytes < total - since) {
        index -= 1;
        bytes += Buffer.byteLength(tail[index] ?? "") + 1;
    }
    return tail.slice(index);
};

// What the app_* tools are called with here.
export type DeviceToolArgs = Readonly<Record<string, string | number | boolean>>;

export interface DeviceToolAnswer {
    readonly text: string;
    // The machine's own refusal, said in `text`.
    readonly refused: boolean;
}

// One call to a device tool.
export type DeviceToolCall = (device: string, tool: string, args: DeviceToolArgs, timeoutMs: number) => Promise<DeviceToolAnswer>;

/* ONE READ OF A COMPUTER, HOWEVER MANY POLL IT (2026-12-29). Every open board and badge polls each computer on its own
   clock, and each poll was a call of its own over the link. Over twelve hours that was ~3,700 calls each of
   `list_stacks` and `host_stats` and 5,800 of `app_status`; with a WSL distro hung on omen every one of them waited out
   its whole deadline, a minute for a stack read. So the pollers of one read share it: an answer stands for `freshMs`, one
   read runs at a time, and an answer up to `staleMs` old is given at once while it is read again behind the ask.

   A computer that left SILENT_AFTER asks in a row unanswered is taken as hung: a poll gets the last answer or the last
   failure at once, and one ask every PROBE_EVERY_MS goes out to find it back. Any answer ends that, a refusal
   included, and so does a new connection. */
const SILENT_AFTER = 2;
const PROBE_EVERY_MS = 15_000;
// What the poll that sends that one ask waits for it: a computer that is back answers in less, and is seen at once.
const PROBE_WAIT_MS = 1_000;

export interface DevicePollOptions {
    readonly freshMs: number;
    // How old an answer may be and still be given while a newer one is read; `freshMs` when left out, so never.
    readonly staleMs?: number;
    // Whether a failed ask is the computer not answering, as against what it answered.
    readonly silent: (device: string, error: Error) => boolean;
    readonly now?: () => number;
    readonly probeWaitMs?: number;
}

export interface DevicePolls<T> {
    // `link` is the connection it is read over: what was read, or not answered, over another one says nothing of this.
    readonly read: (device: string, ask: () => Promise<T>, link?: object) => Promise<T>;
    // Somebody acts on the computer: nothing read so far stands, that of an ask still on its way and its silence included.
    readonly forget: (device: string) => void;
    // Drops every key under a prefix (e.g. per-stack reads of one computer when any stack changes on it).
    readonly forgetPrefix: (prefix: string) => void;
}

interface Polled<T> {
    readonly link: object | undefined;
    answer?: { readonly at: number; readonly value: T } | undefined;
    asking?: Promise<T> | undefined;
    silence?: { readonly asks: number; readonly error: Error; readonly probeAt: number } | undefined;
}

export const createDevicePolls = <T>({ freshMs, staleMs = freshMs, silent, now = Date.now, probeWaitMs = PROBE_WAIT_MS }: DevicePollOptions): DevicePolls<T> => {
    const polled = new Map<string, Polled<T>>();

    const entryOf = (device: string, link: object | undefined): Polled<T> => {
        const held = polled.get(device);
        if (held !== undefined && held.link === link) {
            return held;
        }
        const entry: Polled<T> = { link };
        polled.set(device, entry);
        return entry;
    };

    // The ask in flight, or a new one. Only the one the entry still holds is filed: `forget` takes it away.
    const asked = (device: string, entry: Polled<T>, ask: () => Promise<T>): Promise<T> => {
        if (entry.asking !== undefined) {
            return entry.asking;
        }
        const started = Promise.resolve().then(ask);
        entry.asking = started;
        const file = (told: Pick<Polled<T>, "answer" | "silence">): void => {
            if (entry.asking === started) {
                entry.asking = undefined;
                entry.answer = told.answer;
                entry.silence = told.silence;
            }
        };
        started.then(
            (value) => file({ answer: { at: now(), value } }),
            (error: Error) =>
                file(silent(device, error) ? { answer: entry.answer, silence: { asks: (entry.silence?.asks ?? 0) + 1, error, probeAt: now() + PROBE_EVERY_MS } } : {}),
        );
        return started;
    };

    return {
        read: async (device, ask, link) => {
            const entry = entryOf(device, link);
            const at = now();
            const age = entry.answer === undefined ? Number.POSITIVE_INFINITY : at - entry.answer.at;
            if (entry.answer !== undefined && age < freshMs) {
                return entry.answer.value;
            }
            const last = age < staleMs ? entry.answer : undefined;
            const { silence } = entry;
            if (silence === undefined || silence.asks < SILENT_AFTER) {
                const answer = asked(device, entry, ask);
                return last === undefined ? await answer : last.value;
            }
            if (entry.asking === undefined && at >= silence.probeAt) {
                const probed = asked(device, entry, ask).then((value) => ({ value }));
                const heard = await within(probed, probeWaitMs, undefined).catch((error: Error) => {
                    if (!silent(device, error)) {
                        throw error;
                    }
                    return undefined;
                });
                if (heard !== undefined) {
                    return heard.value;
                }
            }
            if (last === undefined) {
                throw silence.error;
            }
            return last.value;
        },
        forget: (device) => void polled.delete(device),
        forgetPrefix: (prefix) => {
            for (const key of polled.keys()) {
                if (key.startsWith(prefix)) {
                    polled.delete(key);
                }
            }
        },
    };
};

const LIST_MS = 15_000;
// How long a computer's list stands for the polls of it. Every start and stop made here ends it sooner.
const LIST_FRESH_MS = 3_000;
const LOGS_MS = 15_000;
// app_stop asks, waits the run's grace (five seconds unless its target says otherwise), forces, and waits five more:
// this covers all of it but the grace, which is added per run.
const STOP_MS = 30_000;
const DEFAULT_GRACE_SECONDS = 5;
// A run this sandbox did not start since its last restart has an unknown grace: this much is allowed for it.
const UNKNOWN_GRACE_SECONDS = 60;
// The most of a log read at once, to find what came after an earlier read (programs.ts MAX_LOG_LINES).
const MAX_TAIL_LINES = 2000;

interface Held {
    readonly name: string;
    readonly repo: string | undefined;
    readonly ports: readonly number[];
    readonly stopGraceSeconds: number | undefined;
    readonly startedBy: string | undefined;
    readonly builtFrom: RunBuiltFrom | undefined;
    ended: boolean;
}

// What the door knows of a run it just started (device-door.routes.ts).
export interface StartedRun {
    readonly name: string;
    readonly repo?: string | undefined;
    readonly ports: readonly number[];
    readonly ended?: boolean;
    readonly stopGraceSeconds?: number | undefined;
    readonly startedBy?: string | undefined;
    readonly builtFrom?: RunBuiltFrom | undefined;
}

// A stop's options: `by` is who asked, as the computer records it ("stopped by <by>": programs.ts appStop).
export interface StopAsk {
    readonly force?: boolean;
    readonly by?: string | undefined;
}

export interface DeviceRuns {
    // A run the door just started: which repository it came from and the ports opened for it.
    readonly started: (device: string, id: string, held: StartedRun) => void;
    readonly list: (device: string) => Promise<DeviceRun[]>;
    // The computer's sentence; throws its refusal.
    readonly stop: (device: string, id: string, ask?: StopAsk) => Promise<string>;
    // Every running program called `name` on the computer, stopped.
    readonly stopNamed: (device: string, name: string, by?: string) => Promise<{ id: string; text: string }[]>;
    readonly output: (device: string, id: string, read: { since?: number | undefined; lines: number }) => Promise<RunOutput>;
    // Which computer holds a run this sandbox started, for a stop that names only the run.
    readonly deviceOf: (id: string) => string | undefined;
}

// A listed run with what this sandbox holds of it: its repository, ports, starter, provenance and the lands since.
const seenRun = (own: Held | undefined, device: string, run: ListedRun, landsSince: ((repo: string, since: number) => number) | undefined): DeviceRun => {
    const seen: DeviceRun = { ...run, device, ports: own === undefined || own.ended ? [] : [...own.ports] };
    if (own?.repo !== undefined) {
        seen.repo = own.repo;
    }
    if (own?.startedBy !== undefined) {
        seen.startedBy = own.startedBy;
    }
    if (own?.builtFrom !== undefined) {
        seen.builtFrom = own.builtFrom;
        const since = Date.parse(own.builtFrom.at);
        if (own.repo !== undefined && landsSince !== undefined && !Number.isNaN(since)) {
            seen.landsSince = landsSince(own.repo, since);
        }
    }
    return seen;
};

const keyOf = (device: string, id: string): string => `${device}\n${id}`;

const HELD_PRUNE_THRESHOLD = 500;

export const createDeviceRuns = (deps: {
    readonly call: DeviceToolCall;
    readonly tunnels: () => Pick<DeviceTunnels, "close">;
    readonly logger: Pick<Logger, "info">;
    // Current connection object for `device`: a reconnect resets cached lists and silence backoff immediately.
    readonly link?: (device: string) => object | undefined;
    // Lands into a repository since a moment (run-builds.ts), for a run's `landsSince`.
    readonly landsSince?: (repo: string, since: number) => number;
    readonly now?: () => number;
}): DeviceRuns => {
    const held = new Map<string, Held>();
    const polls = createDevicePolls<readonly ListedRun[]>({
        freshMs: LIST_FRESH_MS,
        silent: (device, error) => callFailure("device", device, "app_status", error, LIST_MS).kind === "timeout",
        ...opt("now", deps.now),
    });
    // Coalesces concurrent in-flight app_logs RPCs for the same run & tail size across open viewers without caching past completion.
    const logReads = new SingleFlight<string, RunLogsRead>();

    const asked = async (device: string, tool: string, args: DeviceToolArgs, timeoutMs: number): Promise<string> => {
        const { text, refused } = await deps.call(device, tool, args, timeoutMs);
        if (refused) {
            throw new Error(text);
        }
        return text;
    };

    const withHeld = (device: string, run: ListedRun): DeviceRun => seenRun(held.get(keyOf(device, run.id)), device, run, deps.landsSince);

    // A run that ended gives back the ports opened for it, unless another of this sandbox's runs there still holds one.
    const release = async (device: string, id: string): Promise<void> => {
        const own = held.get(keyOf(device, id));
        if (own === undefined || own.ended) {
            return;
        }
        own.ended = true;
        if (own.ports.length === 0) {
            return;
        }
        const prefix = `${device}\n`;
        const stillHeld = new Set<number>();
        for (const [key, other] of held) {
            if (key.startsWith(prefix) && !other.ended) {
                for (const port of other.ports) {
                    stillHeld.add(port);
                }
            }
        }
        const tunnels = deps.tunnels();
        await Promise.all(
            own.ports
                .filter((entry) => !stillHeld.has(entry))
                .map(async (port) => {
                    if (await tunnels.close(device, port)) {
                        deps.logger.info({ device, port, run: id }, "device run ended: closed the port the sandbox reached for it");
                    }
                }),
        );
    };

    const listed = async (device: string): Promise<readonly ListedRun[]> => parseRunList(await asked(device, "app_status", {}, LIST_MS));

    // The computer's lines are what the polls share; what this sandbox holds of each run is laid over them per ask.
    const seen = async (device: string, runs: readonly ListedRun[]): Promise<DeviceRun[]> => {
        await Promise.all(runs.filter((run) => run.state === "ended").map((run) => release(device, run.id)));
        if (held.size > HELD_PRUNE_THRESHOLD) {
            const prefix = `${device}\n`;
            const present = new Set(runs.map((run) => keyOf(device, run.id)));
            for (const [key, entry] of held) {
                if (key.startsWith(prefix) && entry.ended && !present.has(key)) {
                    held.delete(key);
                }
            }
        }
        return runs.map((run) => withHeld(device, run));
    };

    const stop = async (device: string, id: string, ask: StopAsk = {}): Promise<string> => {
        const own = held.get(keyOf(device, id));
        const grace = own === undefined ? UNKNOWN_GRACE_SECONDS : (own.stopGraceSeconds ?? DEFAULT_GRACE_SECONDS);
        const args = { id, force: ask.force === true, ...opt("by", ask.by) };
        try {
            const text = await asked(device, "app_stop", args, STOP_MS + grace * 1000);
            await release(device, id);
            return text;
        } finally {
            // A stop that failed may have stopped it all the same.
            polls.forget(device);
        }
    };

    return {
        started: (device, id, run) => {
            polls.forget(device);
            held.set(keyOf(device, id), {
                name: run.name,
                repo: run.repo,
                ports: [...run.ports],
                stopGraceSeconds: run.stopGraceSeconds,
                startedBy: run.startedBy,
                builtFrom: run.builtFrom,
                ended: false,
            });
            if (run.ended === true) {
                void release(device, id);
            }
        },
        list: async (device) => await seen(device, await polls.read(device, () => listed(device), deps.link?.(device))),
        stop,
        stopNamed: async (device, name, by) => {
            // Asked now, never of the polls: a run started since their last read would be left running.
            const running = (await seen(device, await listed(device))).filter((run) => run.name === name && run.state === "running");
            return await Promise.all(running.map(async (run) => ({ id: run.id, text: await stop(device, run.id, { by }) })));
        },
        output: async (device, id, { since, lines }) => {
            const requestedLines = since === undefined ? lines : MAX_TAIL_LINES;
            const read = await logReads.run(`${device}\n${id}\n${String(requestedLines)}`, async () =>
                parseRunLogs(await asked(device, "app_logs", { id, lines: requestedLines }, LOGS_MS)),
            );
            if (read.run?.state === "ended") {
                if (held.get(keyOf(device, id))?.ended === false) {
                    polls.forget(device);
                }
                await release(device, id);
            }
            const answer: RunOutput = { total: read.total, lines: since === undefined ? read.lines : linesSince(read.lines, read.total, since) };
            if (read.run !== undefined) {
                answer.run = withHeld(device, read.run);
            }
            return answer;
        },
        deviceOf: (id) => {
            const suffix = `\n${id}`;
            let found: string | undefined;
            for (const key of held.keys()) {
                if (key.endsWith(suffix)) {
                    found = key;
                }
            }
            return found?.slice(0, found.length - suffix.length);
        },
    };
};
