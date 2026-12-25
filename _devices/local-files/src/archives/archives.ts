import { randomUUID } from "node:crypto";
import { mkdir, readdir, realpath, rename, rm, stat, statfs } from "node:fs/promises";
import { basename, join } from "node:path";
import { SingleFlight } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { archiveFormat, archiveStem, wrapsItsOwnName } from "@intentic/sandbox-contract/formats/archives";
import { within } from "../paths.js";
import { decompressTo, type Limits, NoTool, unpackWithTool } from "./tools.js";
import { ArchiveError, unreadable } from "./trouble.js";
import { unzipInto } from "./zip.js";

// What an archive holds, unpacked once into the app's cache and read from there, never beside the archive: how a folder's
// tree opens a zip in place (through.ts), and how one dropped on Intentic Browser opens as a folder of its own (grants.ts
// `unpack`). The daemon reads one in /work the same way (its files/archive/).
//
// It is the person's own files over again, so it stays no longer than it is looked at: a copy goes with the last window
// that opened the archive, and whatever a run left behind goes as the next one starts.

const LIMITS: Limits = { maxBytes: 8 * 1024 * 1024 * 1024, maxFiles: 200_000 };

// Copies kept that no window is on by itself: archives opened in place, the ones used last.
const KEPT_IN_PLACE = 12;

// Two kinds the contract does not name, since its list is of what a sandbox has a tool for.
const MORE = /^(.+)\.(?:7z|rar)$/i;

/** Whether `name` is an archive, which opens as what it holds wherever the computer has a tool for it. */
export const isArchive = (name: string): boolean => archiveFormat(name) !== undefined || MORE.test(name);

/** Whether an archive of this name holds one file and no folder: `notes.txt.gz`. */
export const holdsOneFile = (name: string): boolean => {
    const format = archiveFormat(name);
    return format !== undefined && format !== `zip` && format !== `tar`;
};

const stemOf = (name: string): string => archiveStem(name) ?? MORE.exec(name)?.[1] ?? name;

const MAC_JUNK = `__MACOSX`;

// `site.zip` holding one `site/` is that folder, not a folder with it inside, as the daemon has it.
const tidied = async (dir: string, stem: string): Promise<void> => {
    await rm(join(dir, MAC_JUNK), { recursive: true, force: true });
    const [sole, ...others] = await readdir(dir, { withFileTypes: true });
    if (sole === undefined || others.length > 0 || !sole.isDirectory() || !wrapsItsOwnName(sole.name, stem)) {
        return;
    }
    // By way of a name nothing inside it has.
    const lifted = join(dir, randomUUID());
    await rename(join(dir, sole.name), lifted);
    for (const child of await readdir(lifted)) {
        await rename(join(lifted, child), join(dir, child));
    }
    await rm(lifted, { recursive: true });
};

const unpackInto = async (abs: string, dir: string, limits: Limits): Promise<void> => {
    const name = basename(abs);
    const format = archiveFormat(name);
    switch (format) {
        case `zip`:
            return unzipInto(abs, dir, limits).catch(async (error: unknown) => {
                if (!(error instanceof ArchiveError) || error.trouble !== `unreadable`) {
                    throw error;
                }
                // Packed in a way of its own, which a tool here may know. With none, the zip's own trouble stands.
                await unpackWithTool(`any`, abs, dir, limits).catch((failure: unknown) => {
                    throw failure instanceof NoTool ? error : failure;
                });
            });
        case `gzip`:
        case `zstd`:
            return decompressTo(format, abs, join(dir, stemOf(name)), limits);
        default:
            return unpackWithTool(format ?? `any`, abs, dir, limits);
    }
};

export interface ArchivesDeps {
    /** Where archives are unpacked: a folder of the app's cache that is this process's alone. */
    readonly dir: string;
    readonly log: (line: string) => void;
    readonly limits?: Limits;
}

interface Held {
    readonly abs: string;
    readonly dir: string;
    /** A window has been on it. Until one is, it is on its way to the window that asked. */
    readonly claimed: boolean;
}

export class Archives {
    readonly #unpacking = new SingleFlight<string, string>();
    /** What is unpacked, by the archive's place and version, the ones asked for last at the end. */
    readonly #held = new Map<string, Held>();
    #home: Promise<string> | undefined;
    /** The folders windows are on now (`keepFor`). */
    #roots: readonly string[] = [];

    constructor(private readonly deps: ArchivesDeps) {}

    /** The folder archives are unpacked in, emptied of what an earlier run left there. */
    ready(): Promise<string> {
        return (this.#home ??= this.#cleared().catch((error: unknown) => {
            // Tried again by the next archive opened.
            this.#home = undefined;
            throw error;
        }));
    }

    /** The folder of what the archive at `abs` holds, unpacked on the first ask: its real path. */
    async folderOf(abs: string): Promise<string> {
        const found = await stat(abs);
        const key = [abs, found.size, found.mtimeMs].join(`\0`);
        return this.#unpacking.run(key, async () => {
            const held = this.#held.get(key) ?? { abs, dir: await this.#unpacked(abs), claimed: false };
            this.#held.delete(key);
            this.#held.set(key, held);
            await this.#letGo();
            return held.dir;
        });
    }

    /** The folders windows are on, each time that changes: a copy no window reaches any more is taken away. */
    async keepFor(roots: readonly string[]): Promise<void> {
        this.#roots = roots;
        await this.#letGo();
    }

    // Keeps every copy a window is on, and of the ones opened in place the last few, an archive found in another's copy
    // with that one.
    async #letGo(): Promise<void> {
        const roots = [...this.#roots];
        const gone: string[] = [];
        let spare = KEPT_IN_PLACE;
        // Each one's outer archive was asked for before it, or since: every copy still here counts as reached.
        const dirs = [...this.#held.values()].map((held) => held.dir);
        for (const [key, held] of [...this.#held].toReversed()) {
            const own = roots.some((root) => within(held.dir, root));
            const reached = own || [...roots, ...dirs].some((root) => within(root, held.abs));
            if (own || ((reached || !held.claimed) && spare-- > 0)) {
                this.#held.set(key, { ...held, claimed: held.claimed || reached });
            } else {
                this.#held.delete(key);
                gone.push(held.dir);
            }
        }
        await Promise.all(gone.map((dir) => this.#remove(dir)));
        // What was found in a copy that just went goes after it.
        if (gone.length > 0) {
            await this.#letGo();
        }
    }

    async #cleared(): Promise<string> {
        await mkdir(this.deps.dir, { recursive: true, mode: 0o700 });
        const home = await realpath(this.deps.dir);
        await Promise.all((await readdir(home)).map((left) => this.#remove(join(home, left))));
        return home;
    }

    async #remove(dir: string): Promise<void> {
        try {
            await rm(dir, { recursive: true, force: true, maxRetries: 3 });
        } catch (error) {
            this.deps.log(`what an archive held could not be taken away again: ${errorMessage(error)}`);
        }
    }

    async #unpacked(abs: string): Promise<string> {
        const dir = join(await this.ready(), randomUUID());
        await mkdir(dir, { mode: 0o700 });
        try {
            const { bavail, bsize } = await statfs(dir);
            const { maxBytes, maxFiles } = this.deps.limits ?? LIMITS;
            // Never the last of the disk.
            await unpackInto(abs, dir, { maxFiles, maxBytes: Math.min(maxBytes, (bavail * bsize) / 2) });
            await tidied(dir, stemOf(basename(abs)));
            return dir;
        } catch (error) {
            await this.#remove(dir);
            const why = error instanceof ArchiveError || error instanceof NoTool ? error : unreadable(error);
            this.deps.log(`${basename(abs)} was not opened: ${why.message}${why.cause === undefined ? `` : ` ${errorMessage(why.cause)}`}`);
            throw why;
        }
    }
}
