import { type ChildProcess, spawn, type SpawnOptions } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { bunHere, type PlaceBun } from "./bun.js";

// WHERE A FOLDER'S AGENTS RUN. A harness is started beside the files it works on: on this computer's own side, or
// inside the WSL distro that holds the folder (`\\wsl.localhost\<distro>\…`), where the reader's tools and their
// harness's sign-in for that folder live. The same split the folder's search makes (local-files ripgrep.ts), for the
// same reason: a Windows process working a distro's files crosses the share on every read, and runs none of the
// distro's own toolchain.
//
// A harness is not run in the bare environment a desktop app is started with. A program started from a dock or a
// start menu never read the reader's shell profile, so it lacks what their terminal has: the PATH entries a version
// manager adds, the variables a toolchain needs. Each place asks the reader's own login shell for its environment
// once (`parseEnvironment`) and every program there is started with it, so an agent finds the tools a terminal would.

export type Place = { readonly kind: `native` } | { readonly kind: `wsl`; readonly distro: string; readonly path: string };

export const placeKey = (place: Place): string => (place.kind === `native` ? `native` : `wsl:${place.distro.toLowerCase()}`);

export interface Ran {
    // Null for a program that never ran, or one this side stopped.
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
}

export interface RunOptions {
    readonly cwd?: string | undefined;
    readonly env?: Readonly<Record<string, string>> | undefined;
    readonly timeoutMs?: number | undefined;
    readonly signal?: AbortSignal | undefined;
    // Each line of either stream as it arrives, for a run somebody watches (an install, a sign-in).
    readonly onLine?: ((line: string) => void) | undefined;
    // Left open for a program that waits on it (a sign-in that would take a pasted code); closed otherwise.
    readonly keepStdin?: boolean | undefined;
    // Written to the program's stdin before it is closed.
    readonly input?: string | undefined;
}

export interface ProbeResult {
    readonly bins: ReadonlyMap<string, string | undefined>;
    readonly files: ReadonlyMap<string, boolean>;
}

// One side of this computer, as a harness sees it.
export interface PlaceHost {
    readonly key: string;
    // The platform programs run on there: a distro's is Linux, whatever this process runs on.
    readonly platform: NodeJS.Platform;
    readonly arch: string;
    // The reader's home there, where a harness keeps its sign-in and this package keeps the adapters it fetched.
    readonly home: () => Promise<string>;
    readonly which: (bin: string) => Promise<string | undefined>;
    // Optional batch lookup of executables and paths in one round-trip (used on WSL to avoid spawning one shell per probe).
    readonly probe?: (bins: readonly string[], files: readonly string[]) => Promise<ProbeResult>;
    // Bun on this process's own side (bun.ts). A distro has none: its own npm and Node fetch and run what is there.
    readonly bun?: PlaceBun | undefined;
    readonly exists: (path: string) => Promise<boolean>;
    readonly join: (...parts: string[]) => string;
    // A folder made with every folder above it, and a small text file written whole, for what this package keeps there.
    readonly mkdirs: (path: string) => Promise<void>;
    readonly write: (path: string, text: string) => Promise<void>;
    // A program started in `cwd` with the place's environment under `env`, its three streams piped.
    readonly spawn: (argv: readonly string[], cwd: string | undefined, env?: Readonly<Record<string, string>>) => Promise<ChildProcess>;
    readonly run: (argv: readonly string[], options?: RunOptions) => Promise<Ran>;
}

const OUTPUT_CAP = 256 * 1024;

// Keeps the last `cap` characters across streamed chunks in O(total bytes) instead of re-slicing `cap` bytes per chunk.
const tailCollector = (cap: number) => {
    let chunks: string[] = [];
    let head = 0;
    let total = 0;
    return {
        push(chunk: string): void {
            if (chunk.length === 0) {
                return;
            }
            if (chunk.length >= cap) {
                chunks = [chunk.slice(-cap)];
                head = 0;
                total = cap;
                return;
            }
            chunks.push(chunk);
            total += chunk.length;
            while (head < chunks.length && total - chunks[head]!.length >= cap) {
                total -= chunks[head]!.length;
                head += 1;
            }
            if (head > 64 && head * 2 >= chunks.length) {
                chunks = chunks.slice(head);
                head = 0;
            }
        },
        text(): string {
            if (head >= chunks.length) {
                return ``;
            }
            const joined = chunks.length - head === 1 ? chunks[head]! : (head === 0 ? chunks : chunks.slice(head)).join(``);
            return joined.length > cap ? joined.slice(-cap) : joined;
        },
    };
};

/** Runs a started program to its end, keeping the tail of what it said. */
const collect = (child: ChildProcess, options: RunOptions = {}): Promise<Ran> =>
    new Promise((resolve) => {
        const stdout = tailCollector(OUTPUT_CAP);
        const stderr = tailCollector(OUTPUT_CAP);
        let carry = ``;
        const lines = (chunk: string): void => {
            if (options.onLine === undefined) {
                return;
            }
            const parts = (carry + chunk).split(/\r?\n|\r/);
            carry = parts.pop() ?? ``;
            for (const line of parts) {
                options.onLine(line);
            }
        };
        child.stdout?.setEncoding(`utf8`);
        child.stderr?.setEncoding(`utf8`);
        child.stdout?.on(`data`, (chunk: string) => {
            stdout.push(chunk);
            lines(chunk);
        });
        child.stderr?.on(`data`, (chunk: string) => {
            stderr.push(chunk);
            lines(chunk);
        });
        if (options.keepStdin !== true) {
            child.stdin?.end(options.input);
        }
        let stopped = false;
        const stop = (): void => {
            stopped = true;
            child.kill();
        };
        const timer = options.timeoutMs === undefined ? undefined : setTimeout(stop, options.timeoutMs);
        options.signal?.addEventListener(`abort`, stop, { once: true });
        let settled = false;
        const done = (code: number | null): void => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            options.signal?.removeEventListener(`abort`, stop);
            if (carry !== ``) {
                options.onLine?.(carry);
            }
            resolve({ code: stopped ? null : code, stdout: stdout.text(), stderr: stderr.text() });
        };
        // A program that is not there never ran: no code, and its error's words where stderr would be.
        child.on(`error`, (error) => {
            if (stderr.text() === ``) {
                stderr.push(error.message);
            }
            done(null);
        });
        child.on(`close`, done);
    });

// What a login shell prints its environment after, so whatever its profile says first is not read as a variable.
const ENV_MARK = `__INTENTIC_ENV__`;

/** The variables in what `env -0` printed after the mark; nothing when the mark never came. */
export const parseEnvironment = (said: string): Record<string, string> | undefined => {
    const at = said.lastIndexOf(ENV_MARK);
    if (at === -1) {
        return undefined;
    }
    const env: Record<string, string> = {};
    for (const entry of said.slice(at + ENV_MARK.length).split(`\0`)) {
        const eq = entry.indexOf(`=`);
        if (eq > 0) {
            env[entry.slice(0, eq)] = entry.slice(eq + 1);
        }
    }
    return Object.keys(env).length === 0 ? undefined : env;
};

// The reader's shell, asked as a terminal would start it (login and interactive, so both kinds of profile are read).
// One command every shell reads alike, fish included.
const SHELL_ENV_COMMAND = `printf ${ENV_MARK}; env -0`;
const SHELL_ENV_TIMEOUT_MS = 8_000;

const ownEnvironment = (): Record<string, string> =>
    Object.fromEntries(Object.entries(process.env).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])));

const WINDOWS_EXTENSIONS = [`.exe`, `.cmd`, `.bat`, `.com`];

/** Where `bin` is on a PATH, as the platform would find it. */
export const findOnPath = (bin: string, path: string, platform: NodeJS.Platform, there: (file: string) => boolean = existsSync): string | undefined => {
    const names = platform === `win32` && !/\.[a-z]{2,4}$/i.test(bin) ? WINDOWS_EXTENSIONS.map((extension) => `${bin}${extension}`) : [bin];
    const seen = new Set<string>();
    for (const dir of path.split(platform === `win32` ? `;` : `:`)) {
        if (dir === `` || seen.has(dir)) {
            continue;
        }
        seen.add(dir);
        for (const name of names) {
            const candidate = join(dir, name);
            if (there(candidate)) {
                return candidate;
            }
        }
    }
    return undefined;
};

// A program as spawn takes it. `verbatim`: the arguments are a command line already, which nothing may quote again.
interface Started {
    readonly command: string;
    readonly args: readonly string[];
    readonly verbatim: boolean;
}

// One argument as cmd.exe and then the script read it: quoted when it holds anything cmd.exe might act on, a quote
// doubled, and each `%` followed by an empty piece of the current directory, which leaves cmd.exe no `%NAME%` to replace.
// An ending backslash is doubled, or it would take the closing quote with it.
const batchArgument = (argument: string): string => {
    if (/^[\w#$*+\-./:?@\\\u0080-\uffff]+$/.test(argument) && !argument.endsWith(`\\`)) {
        return argument;
    }
    const inside = argument
        .replaceAll(/(\\*)"/g, `$1$1""`)
        .replace(/\\+$/, `$&$&`)
        .replaceAll(`%`, `%%cd:~,%`);
    return `"${inside}"`;
};

/**
 * How Windows is asked for a program. A `.cmd` or `.bat`, which is what npm puts on the PATH, runs only through the
 * command interpreter. That one takes the first and the last quote off its command, so the whole command stands in a pair
 * of its own: without it, a path with a space in it (`C:\Users\Ada Lovelace\AppData\Roaming\npm`) loses its quotes and is
 * cut at the space. The launcher of a command in the background writes the same line (win-launcher command_line.blood).
 */
export const windowsStart = (argv: readonly string[], interpreter: string = process.env[`ComSpec`] ?? `cmd.exe`): Started => {
    const [command = ``, ...args] = argv;
    if (!/\.(cmd|bat)$/i.test(command)) {
        return { command, args, verbatim: false };
    }
    // The interpreter ends a command at a line break, quoted or not.
    if (args.some((argument) => /[\r\n]/.test(argument))) {
        throw new Error(`${command} can't be given words with a line break in them.`);
    }
    return { command: interpreter, args: [`/e:ON`, `/v:OFF`, `/d`, `/s`, `/c`, `"${[`"${command}"`, ...args.map(batchArgument)].join(` `)}"`], verbatim: true };
};

const PIPED = { stdio: [`pipe`, `pipe`, `pipe`], windowsHide: true } satisfies SpawnOptions;

export const nativePlace = (platform: NodeJS.Platform = process.platform): PlaceHost => {
    let asked: Promise<Record<string, string>> | undefined;
    // Windows has no profile a shell reads: a process there already has the reader's own variables.
    const environment = (): Promise<Record<string, string>> => {
        asked ??= (async () => {
            const own = ownEnvironment();
            const shell = own[`SHELL`];
            if (platform === `win32` || shell === undefined || shell === ``) {
                return own;
            }
            // In a session of its own: an interactive shell takes the terminal it finds, and one started from a terminal
            // (a dev run, a test) would take that one and leave this process stopped behind it.
            const ran = await collect(spawn(shell, [`-ilc`, SHELL_ENV_COMMAND], { ...PIPED, env: own, detached: true }), { timeoutMs: SHELL_ENV_TIMEOUT_MS });
            // A shell that would not answer (a profile that waits on a terminal) leaves a harness this process's own.
            return { ...own, ...parseEnvironment(ran.stdout) };
        })();
        return asked;
    };
    const start: PlaceHost[`spawn`] = async (argv, cwd, env) => {
        const [program = ``, ...rest] = argv;
        const { command, args, verbatim } = platform === `win32` ? windowsStart(argv) : { command: program, args: rest, verbatim: false };
        return spawn(command, args, { ...PIPED, cwd, env: { ...(await environment()), ...env }, windowsVerbatimArguments: verbatim });
    };
    return {
        key: `native`,
        platform,
        arch: process.arch,
        home: () => Promise.resolve(homedir()),
        which: async (bin) => {
            const env = await environment();
            return findOnPath(bin, env[`PATH`] ?? env[`Path`] ?? ``, platform);
        },
        bun: bunHere(),
        exists: (path) => Promise.resolve(existsSync(path)),
        join: (...parts) => join(...parts),
        mkdirs: async (path) => {
            await mkdir(path, { recursive: true });
        },
        write: (path, text) => writeFile(path, text),
        spawn: start,
        run: async (argv, options = {}) => collect(await start(argv, options.cwd, options.env), options),
    };
};

// A program on one of Windows' drives, which a distro's PATH lists beside its own (`/mnt/c/…`). It is Windows' program:
// its Node would run a script on the Windows side of the share, and its npm is not a Linux program at all. A harness in
// a distro is run by the distro's own tools or not at all.
const WINDOWS_DRIVE = /^\/mnt\/[a-z]\//;

// A distro's own paths are POSIX whatever this process runs on.
const posixJoin = (...parts: string[]): string => parts.join(`/`).replaceAll(/\/{2,}/g, `/`);

// Checks any number of executables and file paths inside a distro in one shell invocation, NUL-delimited.
const WSL_PROBE = `n=$1; shift; while [ "$n" -gt 0 ]; do command -v -- "$1" 2>/dev/null || true; printf '\\0'; shift; n=$((n - 1)); done; for f in "$@"; do [ -e "$f" ] && printf 1; printf '\\0'; done`;

/** Parses the NUL-delimited answer of `WSL_PROBE` into executable paths and file existence results. */
export const parseWslProbe = (output: string, bins: readonly string[], files: readonly string[]): ProbeResult => {
    const parts = output.split(`\0`);
    const foundBins = new Map<string, string | undefined>();
    for (let index = 0; index < bins.length; index += 1) {
        const found = parts[index]?.trim();
        foundBins.set(bins[index]!, found?.startsWith(`/`) === true && !WINDOWS_DRIVE.test(found) ? found : undefined);
    }
    const foundFiles = new Map<string, boolean>();
    for (let index = 0; index < files.length; index += 1) {
        foundFiles.set(files[index]!, parts[bins.length + index] === `1`);
    }
    return { bins: foundBins, files: foundFiles };
};

const wslPlace = (distro: string): PlaceHost => {
    const through = (rest: readonly string[], cwd?: string): string[] => [`-d`, distro, ...(cwd === undefined ? [] : [`--cd`, cwd]), `--exec`, ...rest];
    let asked: Promise<Record<string, string>> | undefined;
    let basePairs: Promise<readonly string[]> | undefined;
    // The distro user's own shell, found by a plain sh, since `$SHELL` is the distro's to name.
    const environment = (): Promise<Record<string, string>> => {
        asked ??= (async () => {
            const child = spawn(`wsl.exe`, through([`sh`, `-c`, `exec "\${SHELL:-/bin/sh}" -ilc '${SHELL_ENV_COMMAND}'`]), PIPED);
            const ran = await collect(child, { timeoutMs: SHELL_ENV_TIMEOUT_MS * 2 });
            return parseEnvironment(ran.stdout) ?? {};
        })();
        return asked;
    };
    const envPairs = (): Promise<readonly string[]> => {
        basePairs ??= environment().then((vars) => Object.entries(vars).map(([name, value]) => `${name}=${value}`));
        return basePairs;
    };
    // Variables reach a distro's program as `env`'s own arguments: Windows' environment does not cross by itself.
    const start: PlaceHost[`spawn`] = async (argv, cwd, env) => {
        const pairs =
            env === undefined || Object.keys(env).length === 0
                ? await envPairs()
                : Object.entries({ ...(await environment()), ...env }).map(([name, value]) => `${name}=${value}`);
        return spawn(`wsl.exe`, through(pairs.length === 0 ? argv : [`/usr/bin/env`, `-i`, ...pairs, ...argv], cwd), PIPED);
    };
    const said = async (argv: readonly string[]): Promise<string | undefined> => {
        const ran = await collect(await start(argv, undefined), { timeoutMs: 15_000 });
        return ran.code === 0 ? ran.stdout.trim() : undefined;
    };
    return {
        key: `wsl:${distro.toLowerCase()}`,
        platform: `linux`,
        arch: process.arch,
        home: async () => (await environment())[`HOME`] ?? (await said([`sh`, `-c`, `echo "$HOME"`])) ?? `/root`,
        which: async (bin) => {
            const found = await said([`sh`, `-c`, `command -v -- "$0"`, bin]);
            return found?.startsWith(`/`) === true && !WINDOWS_DRIVE.test(found) ? found : undefined;
        },
        probe: async (bins, files) => {
            if (bins.length === 0 && files.length === 0) {
                return { bins: new Map(), files: new Map() };
            }
            const ran = await collect(await start([`sh`, `-c`, WSL_PROBE, `_`, String(bins.length), ...bins, ...files], undefined), { timeoutMs: 15_000 });
            return ran.code === 0 ? parseWslProbe(ran.stdout, bins, files) : parseWslProbe(``, bins, files);
        },
        exists: async (path) => (await said([`sh`, `-c`, `test -e "$0" && echo yes`, path])) === `yes`,
        join: posixJoin,
        mkdirs: async (path) => {
            await said([`mkdir`, `-p`, path]);
        },
        write: async (path, text) => {
            await collect(await start([`sh`, `-c`, `cat > "$0"`, path], undefined), { input: text, timeoutMs: 15_000 });
        },
        spawn: start,
        run: async (argv, options = {}) => collect(await start(argv, options.cwd, options.env), options),
    };
};

/** The host for a place, one per side of this computer for the process's life (its environment is asked once). */
export const placeHosts = (): ((place: Place) => PlaceHost) => {
    const hosts = new Map<string, PlaceHost>();
    return (place) => {
        const key = placeKey(place);
        let host = hosts.get(key);
        if (host === undefined) {
            host = place.kind === `native` ? nativePlace() : wslPlace(place.distro);
            hosts.set(key, host);
        }
        return host;
    };
};
