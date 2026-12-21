import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, open, readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { renameOver } from "@intentic/base/fs";
import { STATE_DIR } from "@intentic/constants";

// BUN ON THIS COMPUTER'S OWN SIDE: what fetches a harness's adapter from npm, and what runs one that is a script where
// the reader has no Node. The desktop app's file server is itself a compiled Bun program, but one compiled ahead of time
// (or trimmed) carries no Bun command line and exits 70 when asked to act as Bun (`BUN_BE_BUN`), so Bun is a program of
// its own here: the npm package of its build for this platform, fetched the first time a harness has to be, checked
// against the integrity below, and kept beside the adapters (`~/.intentic/engines/host-agents/bun/<version>`).
//
// A run from source is under Bun already, and uses that one.

// Moved with every other Bun this repository pins, by the tool bump (_tools/scripts/tools/tool-pins.mjs `bun`), each
// integrity being npm's own for that package at that version. Read by pattern there: keep one package to a line.
const BUN_VERSION = `1.5.0`;
const BUN_BUILDS: Readonly<Record<string, BunBuild>> = {
    "linux-x64": { pkg: `bun-linux-x64`, integrity: `sha512-D42dKQKqEJGGJ7ECSHkF8BV2M/nTP6ZJPr1p1ph3LHo79R4WPicLRDewd9O7yLRnExExNmr033YebWE8INHAPg==` },
    "linux-arm64": { pkg: `bun-linux-aarch64`, integrity: `sha512-2wuCl4uzDRyEcce91YcO/znzgCJPHNQ4tWp8tA24hreFW0jVlOwochNZ4ikPQ7rLFuh13ZpnWj766m3JcrVYhQ==` },
    "darwin-x64": { pkg: `bun-darwin-x64`, integrity: `sha512-89GflEv5byPV6J6z+Zxu0l6HOxoNp69bY1gDezNp9Cxjb1Oy+ZHf8+9XrOfEdPxgAItKGsQBzaJTGtHdFYEJRg==` },
    "darwin-arm64": { pkg: `bun-darwin-aarch64`, integrity: `sha512-4TxAYZCfVYcbjWLSCJQHnSHy6MO+XcVeyntguKYiUZfuYsQAVb3M0urLb4e6GkUosL6r3hfbZUwvjKTiG3uNNQ==` },
    "win32-x64": { pkg: `bun-windows-x64`, integrity: `sha512-9iCXtcNoh0fpbjttB6ee1m2nAJ2RNQSWbL4gW9DYW5NQfn61Twx/y3E3Ht5vlyD5eN3DKd5DaNJjkhy/IZ3+Fg==` },
    "win32-arm64": { pkg: `bun-windows-aarch64`, integrity: `sha512-ggpDqzEelHMQ3oEQXE+oRcOozstKZdDe9UJVZMsvCzZSIVQXSHAfv36xOZfIk9tj2y2nm0wBaiJfCQxgInEQeg==` },
};

interface BunBuild {
    readonly pkg: string;
    readonly integrity: string;
}

// Bun as one side of this computer has it.
export interface PlaceBun {
    // A Bun that is here already; nothing until one was fetched.
    readonly program: () => Promise<string | undefined>;
    // The pinned Bun, fetched if it is not here yet. Throws with words a card can show.
    readonly fetch: (onLine: (line: string) => void) => Promise<string>;
}

export interface BunOptions {
    readonly root?: string | undefined;
    readonly platform?: NodeJS.Platform | undefined;
    readonly arch?: string | undefined;
    // Whether this process is a compiled program, so not a Bun that can fetch or run anything for anyone else.
    readonly compiled?: boolean | undefined;
    readonly registry?: string | undefined;
    readonly version?: string | undefined;
    readonly builds?: Readonly<Record<string, BunBuild>> | undefined;
    readonly stallMs?: number | undefined;
}

// A connection that answers and then sends nothing would hold the reader's card for ever; any byte resets the clock.
const STALL_MS = 60_000;

const VERSION = /^\d+\.\d+\.\d+$/;

// Windows moves no folder while its virus scanner reads the program just written into it: about five seconds of tries.
const MOVE_ATTEMPTS = 200;

/** Downloads `url` into `file`, answering the sha512 of what arrived in npm's spelling of it. */
const download = async (url: string, file: string, stallMs: number): Promise<string> => {
    const stop = new AbortController();
    let stall = setTimeout(() => stop.abort(), stallMs);
    const hash = createHash(`sha512`);
    const out = await open(file, `w`);
    try {
        const response = await fetch(url, { signal: stop.signal });
        if (!response.ok || response.body === null) {
            throw new Error(`npm answered ${response.status}`);
        }
        const reader = response.body.getReader();
        for (let read = await reader.read(); !read.done; read = await reader.read()) {
            clearTimeout(stall);
            stall = setTimeout(() => stop.abort(), stallMs);
            hash.update(read.value);
            await out.write(read.value);
        }
        return `sha512-${hash.digest(`base64`)}`;
    } catch (error) {
        throw stop.signal.aborted ? new Error(`the download stopped arriving`) : error;
    } finally {
        clearTimeout(stall);
        await out.close();
    }
};

/** Bun for this computer's own side, or nothing for a platform Bun has no build for. */
export const bunHere = (options: BunOptions = {}): PlaceBun | undefined => {
    const {
        root = join(homedir(), STATE_DIR, `engines`, `host-agents`, `bun`),
        platform = process.platform,
        arch = process.arch,
        compiled = Bun.isStandaloneExecutable,
        registry = `https://registry.npmjs.org`,
        version = BUN_VERSION,
        builds = BUN_BUILDS,
        stallMs = STALL_MS,
    } = options;
    if (!compiled) {
        return { program: () => Promise.resolve(process.execPath), fetch: () => Promise.resolve(process.execPath) };
    }
    const build = builds[`${platform}-${arch}`];
    if (build === undefined) {
        return undefined;
    }
    const name = platform === `win32` ? `bun.exe` : `bun`;
    const at = (wanted: string): string => join(root, wanted, name);
    // The pinned one, else the newest an earlier app version fetched: an app update moves the pin, and what the old one
    // fetched it goes on running until a harness is next fetched, so no harness the reader set up comes undone.
    const program = async (): Promise<string | undefined> => {
        // allow(silent-catch): no folder yet is the answer "none fetched", not a failure
        const fetched = (await readdir(root).catch(() => [])).filter((entry) => VERSION.test(entry));
        const newestFirst = fetched.toSorted((a, b) => b.localeCompare(a, `en`, { numeric: true }));
        return [version, ...newestFirst].map(at).find((candidate) => existsSync(candidate));
    };
    const fetchPinned = async (onLine: (line: string) => void): Promise<string> => {
        const pinned = at(version);
        if (existsSync(pinned)) {
            return pinned;
        }
        // Made whole beside its place and moved into it, so a fetch cut short is never read as a Bun.
        const part = join(root, `${version}.part-${process.pid}`);
        await rm(part, { recursive: true, force: true });
        await mkdir(part, { recursive: true });
        try {
            onLine(`fetching Bun ${version}`);
            const archive = join(part, `bun.tgz`);
            const arrived = await download(`${registry}/@oven/${build.pkg}/-/${build.pkg}-${version}.tgz`, archive, stallMs);
            if (arrived !== build.integrity) {
                throw new Error(`what npm sent is not the Bun ${version} this app was built with`);
            }
            await new Bun.Archive(Bun.file(archive)).extract(part, { glob: `package/bin/${name}` });
            await rm(archive);
            await chmod(join(part, `package`, `bin`, name), 0o755);
            await renameOver(join(part, `package`, `bin`), join(root, version), MOVE_ATTEMPTS).catch((error: Error) => {
                // Another window's process put it there first.
                if (!existsSync(pinned)) {
                    throw error;
                }
            });
        } catch (error) {
            throw new Error(`Fetching Bun, which sets this up, failed: ${errorMessage(error)}`, { cause: error });
        } finally {
            await rm(part, { recursive: true, force: true });
        }
        // The versions it replaces, and what a fetch cut short by the app's end left. One a harness still runs on is held by
        // Windows, and goes with the next fetch.
        for (const older of (await readdir(root)).filter((entry) => entry !== version)) {
            // allow(silent-catch): a Bun still in use stays, and the next fetch asks again
            await rm(join(root, older), { recursive: true, force: true }).catch(() => undefined);
        }
        return pinned;
    };
    // Two harnesses set up at once share one download.
    let fetching: Promise<string> | undefined;
    return {
        program,
        fetch: (onLine) => {
            fetching ??= fetchPinned(onLine).finally(() => {
                fetching = undefined;
            });
            return fetching;
        },
    };
};
