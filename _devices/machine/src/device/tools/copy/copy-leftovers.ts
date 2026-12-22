import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";

/* WHAT A COPY LEAVES WHEN THE AGENT ENDS UNDER IT (2026-12-22), as it does at every update. A folder copied off lies
   packed in `outgoing`, which only copies write. A copy onto this machine lies in a part file beside its target, in one
   of the person's own folders, so the agent notes where before it makes one: without the note nothing here could find
   it again, and up to 2 GB stayed under a hidden name for good. upkeep/retention.ts deletes both after LEFTOVER_KEEP_MS. */

export const LEFTOVER_KEEP_MS = 24 * 60 * 60_000;

export const outgoingDir = (base: string): string => join(base, "outgoing");
const notesDir = (base: string): string => join(base, "copying");

// Named so an owner who finds one knows whose it is; `copy` is the copy's id, 32 hex characters.
export const partBeside = (target: string, copy: string): string => join(dirname(target), `.${basename(target)}.${copy.slice(0, 8)}.intentic-part`);
export const unpackBeside = (target: string, copy: string): string =>
    join(dirname(target), `.${basename(target)}.${copy.slice(0, 8)}.intentic-unpack`);

export const noteCopy = async (base: string, copy: string, target: string): Promise<void> => {
    await mkdir(notesDir(base), { recursive: true });
    await writeFile(join(notesDir(base), copy), target, { mode: 0o600 });
};

export const forgetCopy = async (base: string, copy: string): Promise<void> => await rm(join(notesDir(base), copy), { force: true });

// When it last changed; undefined when it is not there.
const changedAt = async (path: string): Promise<number | undefined> => (await lstat(path).catch(undefinedIfMissing))?.mtimeMs;

export interface CopyLeftover {
    // What is there to delete, as a person is told of it.
    readonly what: string;
    readonly remove: () => Promise<void>;
}

// What is left of copies nobody has written to in LEFTOVER_KEEP_MS. A copy still arriving writes its part, and one still
// being served is read through a handle its name can go from under. The part's name is worked out from the note's own
// name and what it says, never read out of it, so a note that is wrong or torn can only ever name such a file.
export const copyLeftovers = async (base: string, now: number): Promise<CopyLeftover[]> => {
    const old = (at: number | undefined): boolean => at !== undefined && now - at >= LEFTOVER_KEEP_MS;
    const packed = ((await readdir(outgoingDir(base)).catch(undefinedIfMissing)) ?? []).filter((name) => /^[0-9a-f]{32}\.tar$/.test(name));
    const notes = ((await readdir(notesDir(base)).catch(undefinedIfMissing)) ?? []).filter((name) => /^[0-9a-f]{32}$/.test(name));
    const found = await Promise.all([
        ...packed.map(async (name): Promise<CopyLeftover | undefined> => {
            const path = join(outgoingDir(base), name);
            return old(await changedAt(path)) ? { what: path, remove: async () => await rm(path, { force: true }) } : undefined;
        }),
        ...notes.map(async (copy): Promise<CopyLeftover | undefined> => {
            const target = await readFile(join(notesDir(base), copy), "utf8").catch(undefinedIfMissing);
            const noted = await changedAt(join(notesDir(base), copy));
            if (target === undefined || !old(noted)) {
                return undefined;
            }
            const part = partBeside(target, copy);
            const written = await changedAt(part);
            if (written !== undefined && !old(written)) {
                return undefined;
            }
            return {
                what: written === undefined ? join(notesDir(base), copy) : part,
                remove: async () => {
                    await rm(part, { force: true });
                    await rm(unpackBeside(target, copy), { recursive: true, force: true });
                    await forgetCopy(base, copy);
                },
            };
        }),
    ]);
    return found.filter((leftover) => leftover !== undefined);
};
