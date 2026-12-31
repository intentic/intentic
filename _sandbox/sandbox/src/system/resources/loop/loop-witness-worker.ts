import { appendFileSync, closeSync, openSync, readFileSync, readlinkSync, readSync } from "node:fs";
import { type Debugger, type InspectorNotification, Session } from "node:inspector";
import { fileURLToPath } from "node:url";
import { workerData } from "node:worker_threads";
import type { LoopSighting, WitnessThread } from "./loop-witness.js";

// The thread that looks at the main one while its loop stands still (loop-witness.ts says what for).

// How late the loop is at the first look; below the watchdog's own threshold, so every stall it logs was looked at.
const LATE_MS = 1_000;
// The longest between two checks of whether a stall is over, so the debugger is let go of soon after.
const CHECK_MS = 1_000;
// A stall this long is written to the daemon's log from here: netd kills a daemon whose loop never turns again, and what it
// was in would go with it.
const SAID_FROM_MS = 4_000;
const FRAMES = 20;

const { beat, port, log } = workerData as WitnessThread;
const shared = new BigInt64Array(beat);

// The calls a thread is found blocked in, by the kernel's number for them: its name, and which argument names the file.
type Named = readonly [name: string, file?: "fd" | "path" | "at"];
const CALLS: Readonly<Record<string, Readonly<Record<number, Named>>>> = {
    x64: {
        0: ["read", "fd"], 1: ["write", "fd"], 2: ["open", "path"], 3: ["close", "fd"], 4: ["stat", "path"], 5: ["fstat", "fd"], 6: ["lstat", "path"],
        7: ["poll"], 17: ["pread64", "fd"], 18: ["pwrite64", "fd"], 20: ["writev", "fd"], 21: ["access", "path"], 61: ["wait4"], 72: ["fcntl", "fd"], 73: ["flock", "fd"],
        74: ["fsync", "fd"], 75: ["fdatasync", "fd"], 77: ["ftruncate", "fd"], 82: ["rename", "path"], 83: ["mkdir", "path"], 84: ["rmdir", "path"],
        87: ["unlink", "path"], 89: ["readlink", "path"], 202: ["futex"], 217: ["getdents64", "fd"], 232: ["epoll_wait"], 257: ["openat", "at"],
        262: ["newfstatat", "at"], 263: ["unlinkat", "at"], 264: ["renameat", "at"], 281: ["epoll_pwait"], 285: ["fallocate", "fd"], 316: ["renameat2", "at"],
        326: ["copy_file_range", "fd"], 332: ["statx", "at"],
    },
    arm64: {
        22: ["epoll_pwait"], 25: ["fcntl", "fd"], 32: ["flock", "fd"], 34: ["mkdirat", "at"], 35: ["unlinkat", "at"], 38: ["renameat", "at"],
        46: ["ftruncate", "fd"], 47: ["fallocate", "fd"], 48: ["faccessat", "at"], 56: ["openat", "at"], 57: ["close", "fd"], 61: ["getdents64", "fd"],
        63: ["read", "fd"], 64: ["write", "fd"], 66: ["writev", "fd"], 67: ["pread64", "fd"], 68: ["pwrite64", "fd"], 73: ["ppoll"], 78: ["readlinkat", "at"],
        79: ["newfstatat", "at"], 80: ["fstat", "fd"], 82: ["fsync", "fd"], 83: ["fdatasync", "fd"], 98: ["futex"], 260: ["wait4"], 276: ["renameat2", "at"],
        285: ["copy_file_range", "fd"], 291: ["statx", "at"],
    },
};

const STATES: Readonly<Record<string, string>> = { R: "running", S: "asleep", D: "asleep in the kernel, uninterruptible" };

// One of the kernel's files about the main thread, whose id is the process's; undefined where it may not be read.
const ofMainThread = (name: string): string | undefined => {
    try {
        return readFileSync(`/proc/self/task/${String(process.pid)}/${name}`, "utf8").trim();
    } catch {
        // no such file on this platform, or not this process's to read
        return undefined;
    }
};

// The words at an address of this process, as a system call's path argument points at them.
const wordsAt = (address: string): string | undefined => {
    let memory: number | undefined;
    try {
        memory = openSync("/proc/self/mem", "r");
        const bytes = Buffer.alloc(512);
        const got = readSync(memory, bytes, 0, bytes.length, Number(address));
        const end = bytes.indexOf(0);
        return bytes.toString("utf8", 0, end === -1 ? got : end);
    } catch {
        // the call returned meanwhile, or its page is not readable: the call is named without its path
        return undefined;
    } finally {
        if (memory !== undefined) {
            closeSync(memory);
        }
    }
};

// `fsync /history/conversations.db-wal`, from the call's number and arguments as the kernel gives them.
const callNamed = (syscall: string | undefined): string | undefined => {
    const [number, first, second] = syscall?.split(" ") ?? [];
    if (number === undefined || first === undefined || !/^\d+$/u.test(number)) {
        return undefined;
    }
    const [name, file] = CALLS[process.arch]?.[Number(number)] ?? [`syscall ${number}`];
    if (file === "fd") {
        try {
            return `${name} ${readlinkSync(`/proc/self/fd/${String(Number(first))}`)}`;
        } catch {
            // closed meanwhile: the call is named without its file
            return name;
        }
    }
    const path = file === undefined ? undefined : wordsAt(file === "path" ? first : (second ?? ""));
    return path === undefined || path === "" ? name : `${name} ${path}`;
};

const threadText = (): string | undefined => {
    // `pid (name) state …`, and the name may hold spaces.
    const state = ofMainThread("stat")?.match(/\) (\w) /u)?.[1];
    if (state === undefined) {
        return undefined;
    }
    const wait = ofMainThread("wchan");
    const call = callNamed(ofMainThread("syscall"));
    return [STATES[state] ?? `state ${state}`, ...(call === undefined ? [] : [`in ${call}`]), ...(wait === undefined || wait === "0" ? [] : [`waiting on ${wait}`])].join(", ");
};

// The kernel's stack, innermost first, as its function names alone.
const kernelText = (): string | undefined => {
    const frames = ofMainThread("stack")
        ?.split("\n")
        .map((line) => line.match(/\] ([^+\s]+)/u)?.[1])
        // The way into every system call says nothing of this one.
        .filter((name) => name !== undefined && !/sys_call|do_syscall|entry_SYSCALL|el0/u.test(name));
    return frames === undefined || frames.length === 0 ? undefined : frames.join(" < ");
};

const lateMs = (): number => Number(process.hrtime.bigint() - Atomics.load(shared, 0) - Atomics.load(shared, 1)) / 1e6;

const tell = (sighting: LoopSighting): void => {
    port.postMessage(sighting, []);
    if (log !== undefined && sighting.lateMs >= SAID_FROM_MS) {
        try {
            // One line as the daemon's own logger writes them (logger.ts loggerOptions).
            const { at, ...seen } = sighting;
            const line = { level: "warn", time: new Date(at).toISOString(), pid: process.pid, ...seen, message: "event loop still stuck: what its thread is in the middle of, seen from the thread beside it" };
            appendFileSync(log, `${JSON.stringify(line)}\n`);
        } catch {
            // a disk that takes no line has the main loop's own to wait for
        }
    }
};

// The debugger on the main thread while a stall lasts, and which file each of its scripts is.
interface Attached {
    readonly session: Session;
    readonly scripts: Map<string, string>;
    // Whether a stack was asked for and has not come: a thread in the kernel answers once its call returns.
    asked: boolean;
}
let attached: Attached | undefined;
let unattachable = false;

const placeOf = (url: string | undefined): string => (url === undefined || url === "" ? "?" : url.startsWith("file:") ? fileURLToPath(url) : url);

const paused =
    ({ session, scripts }: Attached) =>
    ({ params }: InspectorNotification<Debugger.PausedEventDataType>): void => {
        try {
            const stack = params.callFrames
                .slice(0, FRAMES)
                .map(({ functionName, location }) => `${functionName === "" ? "(anonymous)" : functionName} ${placeOf(scripts.get(location.scriptId))}:${String(location.lineNumber + 1)}`);
            tell({ at: Date.now(), lateMs: Math.round(lateMs()), stack });
        } finally {
            // Whatever became of the stack, the loop goes on.
            session.post("Debugger.resume");
        }
    };

const attach = (): Attached | undefined => {
    if (attached !== undefined || unattachable) {
        return attached;
    }
    try {
        const session = new Session();
        session.connectToMainThread();
        const made: Attached = { session, scripts: new Map(), asked: false };
        session.on("Debugger.scriptParsed", ({ params }) => void made.scripts.set(params.scriptId, params.url));
        session.on("Debugger.paused", (event) => {
            made.asked = false;
            paused(made)(event);
        });
        session.post("Debugger.enable");
        attached = made;
    } catch {
        // a runtime without an inspector (the suites' own): the kernel's half still says something
        unattachable = true;
    }
    return attached;
};

const letGo = (): void => {
    const held = attached;
    attached = undefined;
    if (held !== undefined) {
        // First, so a stack still asked for is not taken out of a loop that turns again.
        held.session.post("Debugger.disable");
        held.session.disconnect();
    }
};

const sight = (late: number): void => {
    const [thread, kernel] = [threadText(), kernelText()];
    tell({ at: Date.now(), lateMs: Math.round(late), ...(thread === undefined ? {} : { thread }), ...(kernel === undefined ? {} : { kernel }) });
    const held = attach();
    if (held !== undefined && !held.asked) {
        held.asked = true;
        held.session.post("Debugger.pause");
    }
};

let timer: ReturnType<typeof setTimeout> | undefined;
// The next look of a stall under way: each twice as late as the one before, so a long one is not looked at without end.
let nextAt = LATE_MS;

const look = (): void => {
    clearTimeout(timer);
    timer = undefined;
    const late = lateMs();
    if (Atomics.load(shared, 1) === 0n) {
        // Idle: nothing to watch until the loop says so.
        letGo();
        return;
    }
    if (late < LATE_MS) {
        letGo();
        nextAt = LATE_MS;
        timer = setTimeout(look, Math.ceil(LATE_MS - late));
        return;
    }
    if (late >= nextAt) {
        sight(late);
        // Never past the one that writes to the log: a first look at 1.6 s put the third at 7.
        nextAt = late < SAID_FROM_MS ? Math.min(late * 2, SAID_FROM_MS) : late * 2;
    }
    // allow(product-polling): only while the loop stands still, which nothing can announce; its next turn ends it.
    timer = setTimeout(look, CHECK_MS);
};

port.on("message", look);
