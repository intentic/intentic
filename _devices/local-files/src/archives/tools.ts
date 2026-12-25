import { spawn } from "node:child_process";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { access, open, readdir, stat } from "node:fs/promises";
import { basename, delimiter, join } from "node:path";
import type { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createZstdDecompress } from "node:zlib";
import { mapPool } from "@intentic/base/async";
import { runBounded } from "@intentic/base/process";
import { locked, tooLarge, unreadable } from "./trouble.js";

// The archives this process does not read itself, unpacked by what the computer has for them: Windows' own tar.exe and
// libarchive's bsdtar read nearly every kind there is, GNU tar every tar, 7-Zip the rest.

/** Nothing on this computer opens this kind of archive. */
export class NoTool extends Error {}

export interface Limits {
    readonly maxBytes: number;
    readonly maxFiles: number;
}

interface Tool {
    readonly command: string;
    readonly args: (abs: string, dir: string) => readonly string[];
    /** It writes the one file an archive holds to its output, which goes to this name in the folder. */
    readonly into?: (abs: string) => string;
}

const tar = (command: string): Tool => ({ command, args: (abs, dir) => [`-x`, `--no-same-owner`, `-f`, abs, `-C`, dir] });
// Told an empty password, 7-Zip refuses a locked archive instead of asking for one.
const sevenZip = (command: string): Tool => ({ command, args: (abs, dir) => [`x`, `-y`, `-p`, `-bso0`, `-bsp0`, `-o${dir}`, `--`, abs] });
const decoder = (command: string): Tool => ({
    command,
    args: (abs) => [`-dc`, `--`, abs],
    into: (abs) => basename(abs).replace(/\.[^.]+$/, ``),
});

const onWindows = process.platform === `win32`;
// By its whole path: a tar of Git's own ahead of it on PATH takes the drive in `C:\` for another computer.
const SYSTEM_TAR = tar(join(process.env[`SystemRoot`] ?? `C:\\Windows`, `System32`, `tar.exe`));
const SEVEN_ZIPS = (
    onWindows ? [join(process.env[`ProgramFiles`] ?? `C:\\Program Files`, `7-Zip`, `7z.exe`), `7z.exe`] : [`7z`, `7zz`, `7za`]
).map(sevenZip);

const TOOLS = {
    tar: onWindows ? [SYSTEM_TAR] : [tar(`bsdtar`), tar(`tar`)],
    bzip2: [decoder(`bzip2`), ...SEVEN_ZIPS],
    xz: [decoder(`xz`), ...SEVEN_ZIPS],
    // A 7z, a rar, a zip packed in a way this process does not read.
    any: [onWindows ? SYSTEM_TAR : tar(`bsdtar`), ...SEVEN_ZIPS],
} as const satisfies Record<string, readonly Tool[]>;

const isThere = async (command: string): Promise<boolean> => {
    const places = /[\\/]/.test(command) ? [command] : (process.env[`PATH`] ?? ``).split(delimiter).map((folder) => join(folder, command));
    const found = await Promise.all(
        // allow(silent-catch): a place that holds no such program is what the false says
        places.map((place) => access(place, constants.X_OK).then(() => true, () => false)),
    );
    return found.includes(true);
};

// Whether a folder holds more than it may by now.
const isOver = async (dir: string, limits: Limits): Promise<boolean> => {
    // allow(silent-catch): a tool is writing here: what is not there yet, or not any more, is counted the next time
    const entries = await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
    let bytes = 0;
    await mapPool(entries, 32, async (entry) => {
        if (entry.isFile()) {
            // allow(silent-catch): as above
            bytes += (await stat(join(entry.parentPath, entry.name)).catch(() => undefined))?.size ?? 0;
        }
    });
    return entries.length > limits.maxFiles || bytes > limits.maxBytes;
};

const COUNT_EVERY_MS = 1_000;
// A backup on a slow disk. The tab says it loads meanwhile, and may be closed.
const LONGEST_MS = 10 * 60_000;

interface Ran {
    readonly ok: boolean;
    readonly said: string;
}

// A decoder's output goes straight to its file, which it may fill with gigabytes.
const runInto = async (tool: Tool, abs: string, target: string, signal: AbortSignal): Promise<Ran> => {
    const file = await open(target, `wx`);
    try {
        return await new Promise<Ran>((resolve, reject) => {
            const child = spawn(tool.command, tool.args(abs, ``), { stdio: [`ignore`, file.fd, `pipe`], signal, killSignal: `SIGKILL` });
            let said = ``;
            child.stderr?.on(`data`, (chunk: Buffer) => (said = `${said}${chunk.toString()}`.slice(-2_000)));
            child.once(`error`, (error) => (signal.aborted ? resolve({ ok: false, said }) : reject(error)));
            child.once(`close`, (code) => resolve({ ok: code === 0, said }));
        });
    } finally {
        await file.close();
    }
};

const runWhole = async (tool: Tool, abs: string, dir: string, signal: AbortSignal): Promise<Ran> => {
    const ran = await runBounded(tool.command, tool.args(abs, dir), { signal });
    return { ok: ran.exitCode === 0, said: `${ran.stderr.text}\n${ran.stdout.text}`.trim() };
};

const runTool = async (tool: Tool, abs: string, dir: string, limits: Limits): Promise<void> => {
    const stop = new AbortController();
    let counting = false;
    // allow(product-polling): what a tool has written is the only honest size, and nothing says it; only while one unpacks
    const watch = setInterval(() => {
        if (!counting) {
            counting = true;
            void isOver(dir, limits).then((over) => {
                counting = false;
                if (over) {
                    stop.abort();
                }
            });
        }
    }, COUNT_EVERY_MS);
    const late = AbortSignal.timeout(LONGEST_MS);
    try {
        const signal = AbortSignal.any([stop.signal, late]);
        const ran = await (tool.into === undefined ? runWhole(tool, abs, dir, signal) : runInto(tool, abs, join(dir, tool.into(abs)), signal));
        if (stop.signal.aborted || (await isOver(dir, limits))) {
            throw tooLarge();
        }
        if (!ran.ok) {
            throw /password|passphrase|encrypt/i.test(ran.said) ? locked() : unreadable(late.aborted ? `${tool.command} took too long` : ran.said);
        }
    } finally {
        clearInterval(watch);
    }
};

/** Unpacks the archive at `abs` into `dir` with the first tool this computer has for its kind. */
export const unpackWithTool = async (kind: keyof typeof TOOLS, abs: string, dir: string, limits: Limits): Promise<void> => {
    for (const tool of TOOLS[kind]) {
        if (await isThere(tool.command)) {
            return runTool(tool, abs, dir, limits);
        }
    }
    throw new NoTool(`nothing on this computer opens ${basename(abs)}`);
};

const cappedAt = (limit: number) =>
    async function* (source: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array> {
        let seen = 0;
        for await (const chunk of source) {
            seen += chunk.byteLength;
            if (seen > limit) {
                throw tooLarge();
            }
            yield chunk;
        }
    };

const DECODERS = { gzip: createGunzip, zstd: createZstdDecompress } as const satisfies Record<string, () => Transform>;

/** The one file in a `.gz` or `.zst`, written to `target`. */
export const decompressTo = (format: keyof typeof DECODERS, abs: string, target: string, limits: Limits): Promise<void> =>
    pipeline(createReadStream(abs), DECODERS[format](), cappedAt(limits.maxBytes), createWriteStream(target));
