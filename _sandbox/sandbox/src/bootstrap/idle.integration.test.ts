import { AsyncLocalStorage } from "node:async_hooks";
import * as realChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as realFsPromises from "node:fs/promises";
import * as realOs from "node:os";
import { join, relative, sep } from "node:path";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import { allowingLine, pragmaReason } from "@intentic/constants/allow";
import { realSleep, realYield, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { refusedFetchError } from "@intentic/testing/real-failures";

// AN IDLE DAEMON DOES NOTHING. The rule is react to events, never poll (_tools/checks/product-polling.mjs reads the
// forms in source): a sandbox nobody uses starts no process, sends no signal or request and fires no timer it was not
// deliberately kept for, so it costs no CPU, no battery and nothing at the platform. This suite holds the running daemon
// to it. It composes the real services over temp roots, starts the phases main.ts starts, lets the boot's own tail pass,
// and then an idle hour on fake timers. A timer that fires there fails it unless it is one of IDLE_KEPT, each named by
// the `// allow(product-polling): <reason>` pragma at its site and held to a cadence; a process or a request fails it
// unless a kept timer set it off and its entry names it. A new periodic wakeup therefore fails here until this list says
// why it may run on a daemon nobody is using. Then an editor connects for a minute and leaves: what it started (the
// runtime sampler, the extensions' health sweep) must stop with it, and the watches that run at full rate only while
// somebody is served (the loop watchdog, the thread pool's probe, the memory sampler) go back to resting.

const SRC = join(import.meta.dirname, "..");
const THIS_FILE = import.meta.filename;
const REPO = join(SRC, "../../..");
const CHECK = "product-polling";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/* THE KEPT TIMERS. */

// What may fire on a daemon nobody is using, and at most how often an hour. `file` (under src/) and `pragma`, the start
// of the reason its `allow(product-polling)` pragma gives, are what a fired timer is matched by: its arming line carries
// that pragma, or a timer armed inside its callback inherits it. `why` says why an idle daemon still pays for it, and
// `spawns` and `requests` name, by words the command line or URL contains, what its callback may start or ask for and
// how often an hour. Every entry must fire in the idle hour: one that no longer does comes off, so the list stays what
// an idle daemon actually does. Counts are of every timer the entry's callbacks run, its own waits among them.
interface Kept {
    readonly file: string;
    readonly pragma: string;
    readonly perHour: number;
    readonly why: string;
    readonly spawns?: Readonly<Record<string, number>>;
    readonly requests?: Readonly<Record<string, number>>;
}

const IDLE_KEPT: readonly Kept[] = [
    {
        file: "system/resources/loop/loop-watchdog.ts",
        pragma: "a watchdog: the event loop's own lag",
        perHour: 120,
        why: "Every 30 s while nothing runs and nobody is connected (every 500 ms otherwise): a host that slept shows only as a timer firing late, and onMachineWoke's wall-clock schedules hear the wake through it.",
    },
    {
        file: "system/quiet-watch.ts",
        pragma: "terminal typing (tmux activity) and apps in use",
        perHour: 60,
        why: "Terminal typing and apps in use push nothing, and the keeper's decision to let the sandbox sleep reads them; tmux is listed again only once it says it changed or while a client is attached (terminal/tmux-watch.ts).",
    },
    {
        file: "workload/work-signal.ts",
        pragma: "the heartbeat ic's keeper reads freshness off",
        perHour: 60,
        why: "The heartbeat the host's keeper reads this daemon's liveness off; what it carries is evented.",
    },
    {
        file: "system/resources/resource-metrics.ts",
        pragma: "the minute resource series",
        perHour: 60,
        why: "A record over time of readings (memory, CPU, PSI) that have no push.",
    },
    {
        file: "system/resources/storage/disk-pressure.ts",
        pragma: "free space on the history volume",
        perHour: 60,
        why: "statfs has no push, and a full history volume stops every write.",
    },
    {
        file: "bootstrap/boot-sweeps.ts",
        pragma: "what the invariants check",
        perHour: 36,
        why: "The invariants read files, mounts and processes that drift outside the daemon.",
    },
    {
        file: "agent/providers/adapter-health.ts",
        pragma: "a sign-in a runtime's own store keeps",
        perHour: 12,
        why: "A sign-in a runtime keeps in its own store lapses with no event; read from cache.",
    },
    {
        file: "system/chore-clock.ts",
        pragma: "the housekeeping clock",
        perHour: 12,
        why: "Hourly and daily chores on the wall clock: finished terminals are read off the tmux listing kept by its events, and listed afresh only before a kill; git maintenance hands git only a repository written to since its last pass, and this one has none.",
    },
    {
        file: "environment/drift-sweep.ts",
        pragma: "what is installed drifts",
        perHour: 6,
        why: "What is installed drifts by a terminal or an installer, unannounced; a sweep that finds nothing new writes nothing.",
    },
    {
        file: "agent/providers/accounts/pool-signals.ts",
        pragma: "the platform pushes no run-outs to a sandbox",
        perHour: 1,
        why: "The platform pushes no run-outs to a sandbox; hourly while no turn runs.",
    },
];

// One more than the cadence: an hour's edge may fall either side of a beat.
const EDGE = 1;

/* WHAT THE DAEMON DOES, RECORDED. */

// boot: composing and starting. tail: the boot's own deferred work (first looks, delayed checks), an hour of it. idle:
// the hour measured. watched: an editor connected. after: the hour after it left.
type Stretch = "boot" | "tail" | "idle" | "watched" | "after";
let stretch: Stretch = "boot";

interface Site {
    // Relative to src/ for the daemon's own code, to the repository otherwise.
    readonly where: string;
    // The kept timer's pragma, when the site carries one.
    readonly reason: string | undefined;
    readonly file: string | undefined;
}

interface Happened {
    // The command line, or the URL.
    readonly what: string;
    // Where in the code it was asked for.
    readonly at: string;
    readonly stretch: Stretch;
    // The timer whose callback set it off, when one did.
    readonly by: Site | undefined;
}

const spawned: Happened[] = [];
const requested: Happened[] = [];
const signalled: Happened[] = [];
const fired: { readonly site: Site; readonly stretch: Stretch }[] = [];
// A timer armed or a process asked for: the real-time settle below waits until these stop moving.
let moved = 0;

// The timer whose callback is running, through everything it awaits: what it arms, spawns or asks for is its own.
const firing = new AsyncLocalStorage<Site>();

const FRAME = /\(?((?:\/|[A-Za-z]:[\\/])[^():]+):(\d+):\d+\)?\s*$/u;

interface Frame {
    readonly file: string;
    readonly line: number;
}

const framesOf = (stack: string | undefined): Frame[] =>
    (stack ?? "")
        .split("\n")
        .slice(1)
        .flatMap((text) => {
            const found = FRAME.exec(text.trim());
            return found?.[1] === undefined ? [] : [{ file: found[1], line: Number(found[2]) }];
        });

const isDaemonFile = (file: string): boolean => file.startsWith(`${SRC}${sep}`) && file !== THIS_FILE;
const nameOf = (frame: Frame): string => `${relative(isDaemonFile(frame.file) ? SRC : REPO, frame.file)}:${String(frame.line)}`;

const sourceLines = new Map<string, readonly string[]>();
const linesOf = (file: string): readonly string[] => {
    let lines = sourceLines.get(file);
    if (lines === undefined) {
        lines = readFileSync(file, "utf8").split("\n");
        sourceLines.set(file, lines);
    }
    return lines;
};
const indentOf = (text: string): number => text.length - text.trimStart().length;
const COMMENT = /^\s*(?:\/\/|\/\*|\*)/u;

// How far above a wait its loop's pragma may sit: a sleep-loop is excused on its loop line, and the wait is inside it.
const ENCLOSING_LINES = 40;

// The pragma that keeps the timer armed on `line`: on the line or the comment block above it (as the check reads it),
// else on the nearest kept site above that encloses it (a loop whose wait this is).
const pragmaAt = (file: string, line: number): string | undefined => {
    const lines = linesOf(file);
    const exact = allowingLine(lines, line, CHECK);
    if (exact !== undefined) {
        return pragmaReason(lines[exact - 1] ?? "", CHECK);
    }
    const indent = indentOf(lines[line - 1] ?? "");
    for (let at = line - 1; at >= Math.max(1, line - ENCLOSING_LINES); at--) {
        const reason = pragmaReason(lines[at - 1] ?? "", CHECK);
        if (reason !== undefined) {
            const site = lines.slice(at).find((text) => !COMMENT.test(text) && text.trim() !== "") ?? "";
            return indentOf(site) < indent ? reason : undefined;
        }
    }
    return undefined;
};

// Where a timer was armed: the innermost frame of the daemon's own code that a pragma keeps (a helper such as
// startPeriodic is skipped for its caller), else the timer whose callback armed it, else the innermost frame of the
// daemon's code, else the first frame that is not this suite's. JavaScriptCore's proper tail calls drop the frame of a
// function that only returns `startPeriodic(...)`: its timer shows as its caller's, where no pragma is, and fails here
// as unkept until the arming is a statement of its own.
const siteOf = (stack: string | undefined): Site => {
    const frames = framesOf(stack);
    const ours = frames.filter((frame) => isDaemonFile(frame.file));
    for (const frame of ours) {
        const reason = pragmaAt(frame.file, frame.line);
        if (reason !== undefined) {
            return { where: nameOf(frame), reason, file: relative(SRC, frame.file) };
        }
    }
    const parent = firing.getStore();
    if (parent !== undefined) {
        return parent;
    }
    const first = ours[0] ?? frames.find((frame) => frame.file !== THIS_FILE && !frame.file.includes(`${sep}_tools${sep}testing${sep}`));
    return { where: first === undefined ? `(no frame: ${(stack ?? "").split("\n").slice(1, 4).map((line) => line.trim()).join(" | ")})` : nameOf(first), reason: undefined, file: undefined };
};

// Where a process or a request was asked for, for the report: the daemon's innermost frame, and the timer behind it.
const askedAt = (what: string): Happened => {
    const frames = framesOf(new Error("where it was asked for").stack);
    const first = frames.find((frame) => isDaemonFile(frame.file)) ?? frames.find((frame) => frame.file !== THIS_FILE);
    return { what, at: first === undefined ? "(no frame)" : nameOf(first), stretch, by: firing.getStore() };
};

/* THE WORLD AROUND IT: NOTHING ELSE RUNS. */

const base = mkdtempSync(join(realOs.tmpdir(), "idle-daemon-"));
const workspaceRoot = join(base, "work");
const historyRoot = join(base, "history");
const extensionsDir = join(base, "extensions");
for (const dir of [workspaceRoot, historyRoot, extensionsDir, join(base, "tmp"), join(base, "home")]) {
    mkdirSync(dir);
}
// The daemon's scratch and home are its own: the run dirs, job files and tmp sweeps of a live sandbox this suite may run
// inside are none of its business, and no sweep here reaches them. Bun's homedir() keeps the HOME it started with, so
// node:os answers the one set here.
process.env["TMPDIR"] = join(base, "tmp");
process.env["HOME"] = join(base, "home");
// The machine's live dev previews too (processes/dev-previews.ts), whose idle stop keeps the reaper's clock running.
process.env["INTENTIC_PREVIEWS_DIR"] = join(base, "previews");
// And the host's drive under this container's engine, whose hint caps the free space read below.
delete process.env["HOST_ENGINE"];
jest.doMock("node:os", () => ({ ...realOs, homedir: () => process.env["HOME"] ?? realOs.homedir() }));

// Every process the daemon asks for is recorded. git over this suite's own roots runs, so the history, the repos and the
// sweeps over them settle as they do in a sandbox; anything else answers at once as a command that succeeded and printed
// nothing (a tmux with no session, a find that found nothing). Nothing else runs on the machine the suite runs on.
// The real functions are taken before the mock, which bun applies to the loaded module in place.
// It goes in before any of the daemon's modules loads, those the fakes below import among them: @intentic/base's runner
// keeps the execFile it finds as it loads, so with drift.ts loaded first (it was, until 2026-12-22) every tmux command of
// this daemon ran for real, on the container's own tmux server.
const real = {
    spawn: realChildProcess.spawn,
    execFile: promisify(realChildProcess.execFile),
    execFileSync: realChildProcess.execFileSync,
};

interface SpawnOptions {
    readonly cwd?: string;
    readonly encoding?: BufferEncoding | "buffer";
    readonly env?: NodeJS.ProcessEnv;
}

type Callback = (error: Error | null, stdout: string | Buffer, stderr: string | Buffer) => void;

const isCallback = (value: unknown): value is Callback => typeof value === "function";
const isOptions = (value: unknown): value is SpawnOptions => typeof value === "object" && value !== null && !Array.isArray(value);
const wordsOf = (args: unknown): string[] => (Array.isArray(args) ? args.map(String) : []);

// Node's (file, args?, options?, callback?) call, sorted out.
interface Call {
    readonly args: string[];
    readonly options: SpawnOptions;
    readonly callback: Callback | undefined;
}

const callOf = (rest: readonly unknown[]): Call => {
    const args = Array.isArray(rest[0]) ? wordsOf(rest[0]) : [];
    const options = rest.find(isOptions) ?? {};
    return { args, options, callback: rest.findLast(isCallback) };
};

const NICE_WORDS = new Set(["nice", "ionice", "-n", "-c", "10", "2", "7"]);
const inSuiteRoots = (command: string, args: readonly string[], options: SpawnOptions): boolean => {
    const words = [command, ...args];
    const program = words.find((word) => !NICE_WORDS.has(word));
    return program === "git" && ((options.cwd ?? "").startsWith(base) || words.some((word) => word.startsWith(base)));
};

class FakeChild extends EventEmitter {
    readonly stdin = new PassThrough();
    readonly stdout = new PassThrough();
    readonly stderr = new PassThrough();
    readonly stdio = [this.stdin, this.stdout, this.stderr];
    readonly pid = undefined;
    exitCode: number | null = null;
    readonly signalCode = null;
    readonly killed = false;
    readonly connected = false;
    kill(): boolean {
        return false;
    }
    ref(): void {}
    unref(): void {}
    send(): boolean {
        return false;
    }
    disconnect(): void {}
}

// A child that printed nothing and exited 0.
const doneChild = (): FakeChild => {
    const child = new FakeChild();
    setImmediate(() => {
        child.stdout.end();
        child.stderr.end();
        child.exitCode = 0;
        child.emit("exit", 0, null);
        child.emit("close", 0, null);
    });
    return child;
};

const record = (command: string, args: readonly string[]): void => {
    moved += 1;
    spawned.push(askedAt([command, ...args].join(" ")));
};

const emptyOutput = (options: SpawnOptions): string | Buffer => (options.encoding === undefined || options.encoding === "buffer" ? Buffer.alloc(0) : "");

const fakeChildProcess = {
    spawn: (command: string, ...rest: unknown[]): realChildProcess.ChildProcess | FakeChild => {
        const { args, options } = callOf(rest);
        record(command, args);
        // tmux's change watch (terminal/tmux-watch.ts) is one client blocked in `wait-for` until tmux changes: it waits.
        if (command === "tmux" && args.includes("wait-for")) {
            return new FakeChild();
        }
        return inSuiteRoots(command, args, options) ? real.spawn(command, args, options) : doneChild();
    },
    fork: (module: string, ...rest: unknown[]): FakeChild => {
        record(module, callOf(rest).args);
        return doneChild();
    },
    execFile: Object.assign(
        (command: string, ...rest: unknown[]): FakeChild => {
            const { args, options, callback } = callOf(rest);
            record(command, args);
            if (inSuiteRoots(command, args, options)) {
                real.execFile(command, args, { ...options, encoding: "utf8" }).then(
                    ({ stdout, stderr }) => callback?.(null, stdout, stderr),
                    (error: Error & { readonly stdout?: string; readonly stderr?: string }) => callback?.(error, error.stdout ?? "", error.stderr ?? ""),
                );
                return new FakeChild();
            }
            const empty = options.encoding === "buffer" ? Buffer.alloc(0) : "";
            setImmediate(() => callback?.(null, empty, empty));
            return doneChild();
        },
        {
            [promisify.custom]: async (command: string, ...rest: unknown[]): Promise<{ readonly stdout: string | Buffer; readonly stderr: string | Buffer }> => {
                const { args, options } = callOf(rest);
                record(command, args);
                if (inSuiteRoots(command, args, options)) {
                    return await real.execFile(command, args, { ...options, encoding: options.encoding === "buffer" ? "buffer" : "utf8" });
                }
                const empty = options.encoding === "buffer" ? Buffer.alloc(0) : "";
                return { stdout: empty, stderr: empty };
            },
        },
    ),
    exec: Object.assign(
        (command: string, ...rest: unknown[]): FakeChild => {
            record(command, []);
            const { callback } = callOf(rest);
            setImmediate(() => callback?.(null, "", ""));
            return doneChild();
        },
        {
            [promisify.custom]: async (command: string): Promise<{ readonly stdout: string; readonly stderr: string }> => {
                record(command, []);
                return { stdout: "", stderr: "" };
            },
        },
    ),
    execFileSync: (command: string, ...rest: unknown[]): string | Buffer => {
        const { args, options } = callOf(rest);
        record(command, args);
        return inSuiteRoots(command, args, options) ? real.execFileSync(command, args, options) : emptyOutput(options);
    },
    execSync: (command: string, ...rest: unknown[]): string | Buffer => {
        record(command, []);
        return emptyOutput(callOf(rest).options);
    },
    spawnSync: (command: string, ...rest: unknown[]): realChildProcess.SpawnSyncReturns<string> => {
        record(command, callOf(rest).args);
        return { pid: 0, output: [null, "", ""], stdout: "", stderr: "", status: 0, signal: null };
    },
};
jest.doMock("node:child_process", () => ({ ...realChildProcess, ...fakeChildProcess }));

// A container holding nothing but the daemon: no runner, job or orphan for a scan to find, whatever runs beside this
// suite on the machine (a live sandbox's own agents among them).
const processScan = await import("../system/resources/process-scan.js");
jest.doMock("../system/resources/process-scan.js", () => ({
    ...processScan,
    listPids: async () => [process.pid],
    scanProcesses: async () => [],
    createProcessScanner: () => async () => [],
}));

// A container with no network share mounted, whatever the machine running the suite mounts: the thread pool's probe runs
// on an idle daemon only while one is (netdisk/network-mounts.ts).
const mountinfo = await import("../netdisk/mountinfo.js");
jest.doMock("../netdisk/mountinfo.js", () => ({ ...mountinfo, readMountinfo: async () => [] }));

// The container as built, born hours ago with nothing installed since: the drift probe would otherwise walk the host's
// own install prefixes (a real walk of tens of thousands of files, still running when the hour it began in is over) and
// read its birth as the clock less its uptime, a fake clock against a real /proc/uptime.
const drift = await import("../environment/drift.js");
const BORN_AT = Date.now() - 6 * HOUR_MS;
jest.doMock("../environment/drift.js", () => ({
    ...drift,
    containerBornAtMs: async () => BORN_AT,
    computeDrift: async () => ({ bornAt: BORN_AT, at: Date.now(), apt: [], paths: [] }),
}));

// Every read and write the daemon has in flight through node:fs/promises (its callback API serves only the thread pool's
// probe): the settle below waits for them as it waits for timers and processes, so fake time never runs past a read the
// machine is slow to answer. With few timers left to pace an idle hour, a jump to the next one used to land on an
// invariant check's five-second deadline while the check's own reads were still out on a loaded machine, and the
// deadline fired as if the check had hung.
let ioInFlight = 0;
const ioDone = (): void => {
    ioInFlight -= 1;
};
const counted =
    <A extends readonly unknown[], R>(call: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
        ioInFlight += 1;
        const result = call(...args);
        result.then(ioDone, ioDone);
        return result;
    };
// The real functions, taken before the mock patches the loaded module in place.
const fsPromises = { ...realFsPromises };
// A terabyte, half of it free, whatever the machine's own disk holds: other work moving that one across a pressure level
// (storage/disk-pressure.ts) in the idle hour is news the daemon rightly announces, and failed this suite (2026-12-22).
const ROOMY_VOLUME = { type: 0xef53, bsize: 4096, blocks: 2 ** 28, bfree: 2 ** 27, bavail: 2 ** 27, files: 2 ** 26, ffree: 2 ** 25 };
jest.doMock("node:fs/promises", () => ({
    ...fsPromises,
    access: counted(fsPromises.access),
    appendFile: counted(fsPromises.appendFile),
    copyFile: counted(fsPromises.copyFile),
    lstat: counted(fsPromises.lstat),
    mkdir: counted(fsPromises.mkdir),
    mkdtemp: counted(fsPromises.mkdtemp),
    open: counted(fsPromises.open),
    readFile: counted(fsPromises.readFile),
    readdir: counted(fsPromises.readdir),
    readlink: counted(fsPromises.readlink),
    realpath: counted(fsPromises.realpath),
    rename: counted(fsPromises.rename),
    rm: counted(fsPromises.rm),
    stat: counted(fsPromises.stat),
    statfs: counted(async () => ROOMY_VOLUME),
    unlink: counted(fsPromises.unlink),
    writeFile: counted(fsPromises.writeFile),
}));

// A signal to anyone else answers as a process already gone; one to this process is noted and not delivered.
const realKill = process.kill.bind(process);
process.kill = ((pid: number, signal?: string | number): true => {
    moved += 1;
    signalled.push(askedAt(`${String(signal ?? "SIGTERM")} to ${String(pid)}`));
    if (pid === process.pid) {
        return true;
    }
    throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH", errno: -3, syscall: "kill" });
}) satisfies (pid: number, signal?: string | number) => true;

// Offline: every request is recorded and fails as a refused connection does, in the running runtime's own words.
const refused = await refusedFetchError();
stubGlobal("fetch", async (input: string | URL | Request): Promise<never> => {
    moved += 1;
    requested.push(askedAt(input instanceof Request ? input.url : String(input)));
    throw refused;
});

/* EVERY TIMER, ATTRIBUTED. */

// Bun's fake timers freeze every clock; setImmediate and Atomics.waitAsync alone stay real (realYield, realSleep).
jest.useFakeTimers();
const fakeSetTimeout = globalThis.setTimeout;
const fakeSetInterval = globalThis.setInterval;

type TimerCallback = (...args: never[]) => void;

const attributed =
    (callback: TimerCallback, stack: string | undefined) =>
    (...args: never[]): void => {
        const site = siteOf(stack);
        moved += 1;
        fired.push({ site, stretch });
        return firing.run(site, () => callback(...args));
    };

// SAFETY: each wrapper takes and answers what the fake it wraps does, the callback swapped for one that records
globalThis.setTimeout = Object.assign(
    (callback: TimerCallback, ms?: number, ...args: never[]) => {
        moved += 1;
        return fakeSetTimeout(attributed(callback, new Error("where the timer was armed").stack), ms, ...args);
    },
    fakeSetTimeout,
) as typeof setTimeout;
// SAFETY: as above
globalThis.setInterval = Object.assign(
    (callback: TimerCallback, ms?: number, ...args: never[]) => {
        moved += 1;
        return fakeSetInterval(attributed(callback, new Error("where the timer was armed").stack), ms, ...args);
    },
    fakeSetInterval,
) as typeof setInterval;

// Real time for what the boot left in flight (its reads, writes and git), until nothing has moved for a while.
const settle = async (quietRounds = 10, capRounds = 1_000): Promise<void> => {
    let seen = moved;
    let quiet = 0;
    for (let round = 0; round < capRounds && quiet < quietRounds; round++) {
        await realSleep(10);
        quiet = moved === seen && ioInFlight === 0 ? quiet + 1 : 0;
        seen = moved;
    }
};

// Lets `ms` of fake time pass one timer at a time, what each one set off given real time to finish before the next:
// a callback's read, write or git completes on the real clock, and arms its next timer when it does.
const pass = async (ms: number): Promise<void> => {
    const deadline = Date.now() + ms;
    for (;;) {
        const before = moved;
        await realYield();
        await realYield();
        if (moved !== before || ioInFlight > 0) {
            await settle(3, 200);
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            return;
        }
        // Fences the step at the window's edge, unattributed: advanceTimersToNextTimer would jump past it otherwise.
        const fence = fakeSetTimeout(() => undefined, remaining);
        jest.advanceTimersToNextTimer();
        clearTimeout(fence);
    }
};

/* THE DAEMON. */

const pino = (await import("pino")).default;
const { DisposableStore } = await import("@intentic/base/lifecycle");
const { testConfig } = await import("../env.config.testing.js");
const { createServices, servicesTeardown } = await import("../composition.js");
const { profileTraits } = await import("../system/boot/profile.js");
const { startLoopWatchdog } = await import("../system/resources/loop/loop-watchdog.js");
const { startRoomSocket } = await import("../workload/room-socket.js");
const { commandPeaks } = await import("../system/resources/queue/command-peaks.js");
const { startQuietWatch } = await import("../system/quiet-watch.js");
const { startSleepSocket } = await import("../system/sleep/sleep-socket.js");
const { startWorkSignal } = await import("../workload/work-signal.js");
const { onExtensionHoldsChange } = await import("../extensions/runtime/extension-holds.js");
const { bootFacts } = await import("../system/boot/restarts/boot-history.js");
const { workingNow } = await import("./working-now.js");
const { onSettingsFileChange } = await import("../settings/settings-store.js");
const { startDaemonMetrics } = await import("./daemon-metrics.js");
const { startProviderBoot } = await import("../agent/providers/provider-registry.js");
const { armSetupPairings, dropSupersededDeviceKeys } = await import("./boot-pairings.js");
const { quietProbes, startPlatformPresence, startPlatformSleep } = await import("./platform-presence.js");
const { wireDependencyCoordinator } = await import("./deps-coordination.js");
const { readInFlight } = await import("./restart/in-flight-kinds.js");
const { startWorkspaceApps } = await import("./workspace-apps.js");
const { startBootSweeps } = await import("./boot-sweeps.js");
const { paceDaemonWatches } = await import("./activity/daemon-activity.js");
const { startBootRestores } = await import("./boot-restores.js");
const { startBootSchedulers } = await import("./boot-schedulers.js");
const { startBootResumes } = await import("./boot-resumes.js");
const { startVersionWatches } = await import("./version-watches.js");
const { startChangeReactions } = await import("./change-reactions.js");
const { inBackground } = await import("../system/background-git.js");
const { subscribeRuntimeChanges } = await import("../system/runtime-watch.js");
const { registerPresence } = await import("../system/presence.js");
const config = { ...testConfig, workspaceRoot, historyRoot, extensionsDir };
const logger = pino({ level: "silent" });
const shutdown = new DisposableStore();

// main.ts's boot, in its order, over temp roots and as the container's own daemon (the role with the most to start).
// Left out, each for what it would reach outside the suite: claiming the container and converging stored files (the
// container's own home), the daemon's cgroup keeper (it moves this process between cgroups), the boot profile (a CPU
// profiler over the boot window), the credential gateway and the ssh agent (fixed ports and /run/intentic sockets), the
// netd door (netd's sockets) and the boot chain (the container's tmux server, agent token and home). The gate those two
// precede is opened here after the rest, as main.ts opens it. No extension is installed: a backend host is a process of
// its own, which no fake child stands in for.
const boot = async (): Promise<void> => {
    const traits = profileTraits(config);
    const role = { container: true, roots: true };
    const loopWatchdog = startLoopWatchdog(logger);
    shutdown.push(() => loopWatchdog.stop());
    const services = createServices(config, logger);
    for (const teardown of servicesTeardown(services)) {
        shutdown.push(teardown);
    }
    const room = await startRoomSocket(services.resources, logger, { perf: services.perf, peaks: commandPeaks(historyRoot), path: join(base, "room.sock") });
    shutdown.push(() => room.close());
    // The work signal ticks on the quiet watch's changes and reads it, so the watch's listener is set once both exist.
    const beat = { tick: (): void => undefined };
    const quiet = startQuietWatch(quietProbes(services), { logger, onChange: () => beat.tick() });
    shutdown.push(() => quiet.stop());
    const sleepSocket = await startSleepSocket(quiet, () => workingNow(services, "idle-stop").length, logger, join(base, "sleep.sock"));
    shutdown.push(() => sleepSocket.close());
    const signal = startWorkSignal({
        working: () => workingNow(services, "restart").length,
        events: services.events,
        changes: [(listener) => services.conversations.observe(() => listener()), onExtensionHoldsChange],
        logger,
        boot: bootFacts,
        quiet: quiet.read,
        path: join(base, "work.json"),
    });
    beat.tick = () => void signal.tick();
    shutdown.push(() => signal.stop());
    services.audit.start((changed) => onSettingsFileChange(services.sandboxSettings, changed));
    shutdown.push(services.audit.stop);
    const phase = { config, logger, traits, role, services, shutdown, stop: () => undefined };
    startDaemonMetrics(phase);
    startProviderBoot(services, role, logger);
    armSetupPairings(phase);
    dropSupersededDeviceKeys(phase);
    startPlatformPresence(phase, { by: "loopback", reason: "the suite serves no front door" });
    const sleep = startPlatformSleep(phase);
    wireDependencyCoordinator(services);
    const left = await readInFlight(phase);
    services.boot.finish();
    // Past the gate, as main.ts's pastGate starts it: first the watches' pace, then the rest.
    paceDaemonWatches(phase, loopWatchdog);
    await startWorkspaceApps(phase);
    const phases: readonly (readonly [string, () => void])[] = [
        ["sweeps", () => startBootSweeps(phase)],
        ["restores", () => startBootRestores(phase)],
        ["schedulers", () => startBootSchedulers(phase)],
        ["resumes", () => startBootResumes(phase, left)],
        ["sleep alarm", () => sleep?.takeCharge()],
        ["version watches", () => startVersionWatches(phase)],
        ["change reactions", () => startChangeReactions(phase)],
    ];
    for (const [name, start] of phases) {
        inBackground(name, start);
    }
};

// The boot runs on the fake clock as well, so every timer it arms is one this suite sees; time moves only if the boot
// waits on a timer of its own.
interface BootState {
    done: boolean;
    failure?: unknown;
}
const bootState: BootState = { done: false };
void boot().then(
    () => {
        bootState.done = true;
    },
    (error: unknown) => {
        bootState.done = true;
        bootState.failure = error;
    },
);
for (let round = 0; !bootState.done; round++) {
    await realSleep(10);
    if (round > 50) {
        jest.advanceTimersByTime(1_000);
    }
}
await settle();
stretch = "tail";
await pass(HOUR_MS);

afterAll(() => {
    jest.useRealTimers();
    unstubAllGlobals();
    process.kill = realKill;
    rmSync(base, { recursive: true, force: true });
});

const countsOf = (items: readonly string[]): string[] => {
    const counts = new Map<string, number>();
    for (const item of items) {
        counts.set(item, (counts.get(item) ?? 0) + 1);
    }
    return [...counts].map(([item, count]) => `${item} ×${String(count)}`);
};

const keptBy = (site: Site | undefined): Kept | undefined =>
    site === undefined ? undefined : IDLE_KEPT.find((kept) => kept.file === site.file && site.reason?.startsWith(kept.pragma) === true);

const firesIn = (which: Stretch) => fired.filter((entry) => entry.stretch === which);
const siteName = (site: Site): string => `${site.where} :: ${site.reason ?? "(no pragma)"}`;

// The timers that fired in a stretch with no kept entry behind them, with how often.
const unkeptFires = (which: Stretch): string[] =>
    countsOf(
        firesIn(which)
            .filter((entry) => keptBy(entry.site) === undefined)
            .map((entry) => siteName(entry.site)),
    );

// The kept timers that fired past their cadence.
const pastCadence = (which: Stretch): string[] =>
    IDLE_KEPT.flatMap((kept) => {
        const count = firesIn(which).filter((entry) => keptBy(entry.site) === kept).length;
        return count > kept.perHour + EDGE ? [`${kept.file} (${kept.pragma}): ${String(count)} fires, kept at ${String(kept.perHour)} an hour`] : [];
    });

type Allowance = "spawns" | "requests";
const allowedWords = (entry: Happened, allowance: Allowance): string | undefined =>
    Object.keys(keptBy(entry.by)?.[allowance] ?? {}).find((words) => entry.what.includes(words));

// What was started or asked for in a stretch that no kept timer's entry names, with how often.
const unexcused = (items: readonly Happened[], which: Stretch, allowance: Allowance): string[] =>
    countsOf(
        items
            .filter((entry) => entry.stretch === which && allowedWords(entry, allowance) === undefined)
            .map((entry) => `${entry.what} @ ${entry.at}, set off by ${entry.by?.where ?? "no timer"}`),
    );

// What a kept timer started or asked for past the count its entry names.
const pastAllowance = (items: readonly Happened[], which: Stretch, allowance: Allowance): string[] =>
    IDLE_KEPT.flatMap((kept) =>
        Object.entries(kept[allowance] ?? {}).flatMap(([words, perHour]) => {
            const count = items.filter((entry) => entry.stretch === which && keptBy(entry.by) === kept && entry.what.includes(words)).length;
            return count > perHour + EDGE ? [`${kept.file} (${kept.pragma}): "${words}" ${String(count)} times, kept at ${String(perHour)} an hour`] : [];
        }),
    );

// Everything a stretch did that an idle daemon may not: each list names the offender and how often.
const offences = (which: Stretch) => ({
    unkeptFires: unkeptFires(which),
    pastCadence: pastCadence(which),
    unexcusedSpawns: unexcused(spawned, which, "spawns"),
    spawnsPastAllowance: pastAllowance(spawned, which, "spawns"),
    unexcusedRequests: unexcused(requested, which, "requests"),
    requestsPastAllowance: pastAllowance(requested, which, "requests"),
    signals: countsOf(signalled.filter((entry) => entry.stretch === which).map((entry) => `${entry.what} @ ${entry.at}`)),
});
const NONE = { unkeptFires: [], pastCadence: [], unexcusedSpawns: [], spawnsPastAllowance: [], unexcusedRequests: [], requestsPastAllowance: [], signals: [] };

const firedFrom = (which: Stretch, file: string): number => firesIn(which).filter((entry) => entry.site.file === file).length;

test("the boot completes", () => {
    expect(bootState.failure).toBeUndefined();
});

test("the processes the daemon starts through base's runner reach the fake", () => {
    // The boot points every new pane's log at this suite's history (logs/log-files.ts), which only the fake may hear.
    expect(spawned.filter((entry) => entry.what.startsWith("tmux set-hook -g session-created") && entry.what.includes(historyRoot))).toHaveLength(1);
});

test("every kept timer is still kept, by its pragma, at its site", () => {
    const gone = IDLE_KEPT.filter((kept) => !linesOf(join(SRC, kept.file)).some((line) => pragmaReason(line, CHECK)?.startsWith(kept.pragma) === true));
    expect(gone.map((kept) => `${kept.file}: ${kept.pragma}`)).toEqual([]);
});

test("an idle hour starts no process, sends no signal or request, and fires only the kept timers", async () => {
    stretch = "idle";
    await pass(HOUR_MS);
    expect(offences("idle")).toEqual(NONE);
    // A kept timer that no longer fires on an idle daemon comes off the list.
    expect(IDLE_KEPT.filter((kept) => !firesIn("idle").some((entry) => keptBy(entry.site) === kept)).map((kept) => `${kept.file}: ${kept.pragma}`)).toEqual([]);
    // An hour of fake time passed one timer at a time, each given real time to settle: about ten seconds, more on a loaded machine.
}, 110_000);

test("what an editor's connection starts stops when it leaves", async () => {
    stretch = "watched";
    const unsubscribe = subscribeRuntimeChanges(() => undefined);
    const leave = registerPresence("idle-suite", { email: "owner@example.com", tier: "owner" });
    await pass(MINUTE_MS);
    unsubscribe();
    leave();
    // What the leaving itself published goes out within the runtime feed's rate limit, a second at the most.
    await pass(2_000);
    stretch = "after";
    await pass(HOUR_MS);
    // The runtime sampler runs while an /events connection is subscribed, the extensions' health sweep while anyone is
    // present: both ran while the editor was there, and neither after it left.
    expect([firedFrom("watched", "system/runtime-watch.ts") > 0, firedFrom("watched", "extensions/backend/backend-supervisor.ts") > 0]).toEqual([true, true]);
    expect([firedFrom("after", "system/runtime-watch.ts"), firedFrom("after", "extensions/backend/backend-supervisor.ts")]).toEqual([0, 0]);
    // The daemon's own watches (bootstrap/activity/daemon-activity.ts) ran at full rate while somebody was served: the
    // loop watchdog every 500 ms, the thread pool's probe and the memory sampler every 10 s. After, the watchdog is back at
    // its idle pace and the other two rest.
    const watches = (which: Stretch): number[] =>
        ["system/resources/loop/loop-watchdog.ts", "system/resources/loop/io-pool-probe.ts", "workload/resource-budget.ts"].map((file) => firedFrom(which, file));
    const [watchdog = 0, pool = 0, sampler = 0] = watches("watched");
    expect([watchdog >= 110, pool >= 4, sampler >= 4]).toEqual([true, true, true]);
    const [watchdogAfter = 0, ...restingAfter] = watches("after");
    expect([watchdogAfter <= 120 + EDGE, ...restingAfter]).toEqual([true, 0, 0]);
    expect(offences("after")).toEqual(NONE);
    // An hour of fake time passed one timer at a time, each given real time to settle: about ten seconds, more on a loaded machine.
}, 110_000);

test("the daemon stops within its deadline, every teardown done", async () => {
    jest.useRealTimers();
    const stopped = await shutdown.disposeWithin(5_000);
    expect(stopped.failed).toEqual([]);
    // Teardown has its own five-second deadline, which this outlasts.
}, 10_000);
