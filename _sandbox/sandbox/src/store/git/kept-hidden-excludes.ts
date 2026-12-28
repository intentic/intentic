import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { commonDirOf, gitDirOf } from "./git-dir.js";
import { textFile } from "../plain-files/text-file.js";

// Files an ignore rule hid until a land changed the rules, kept hidden as they were (conversations/land/unhidden/unhidden.ts):
// a marked block of exact paths in the repository's own info/exclude, which every checkout of it reads and nothing
// commits. The workspace history's scopes read their own exclude files, so the block is carried onto them too
// (syncRootExcludes, history.ts), or a restore point would hash every one of them: 4,992 build files once took 263 s,
// and a discard queued behind that snapshot held the repo lock for three minutes (2026-11-21).

const START = "# intentic: kept hidden after a land changed the ignore rules that hid them";
const END = "# intentic: end kept hidden";

// A block of patterns this daemon keeps inside an exclude file that is the owner's otherwise, between two marker lines.
export const markedBlock = (start: string, end: string) => {
    const pattern = new RegExp(`^${start}\\n[\\s\\S]*?^${end}\\n?`, "m");
    return {
        // The block as it stands in `content`, markers included; empty when there is none.
        in: (content: string): string => pattern.exec(content)?.[0] ?? "",
        of: (patterns: readonly string[]): string => (patterns.length === 0 ? "" : `${start}\n${patterns.join("\n")}\n${end}\n`),
        // The file's block made exactly what `blockOf` answers for the one it holds, the rest of it as it was.
        write: (path: string, blockOf: (held: string) => string): Promise<unknown> =>
            textFile(path).update((current) => {
                const block = blockOf(pattern.exec(current)?.[0] ?? "");
                const bare = current.replace(pattern, "");
                const next = `${bare}${bare === "" || bare.endsWith("\n") || block === "" ? "" : "\n"}${block}`;
                return next === current ? undefined : next;
            }),
    };
};

const KEPT_HIDDEN = markedBlock(START, END);
export const keptHiddenBlock = KEPT_HIDDEN.in;

// The patterns a marked block lists, its markers left out.
export const patternsOf = (block: string): string[] => block.split("\n").filter((line) => line !== "" && !line.startsWith("#"));

// A gitignore line matching exactly `path` (worktree-relative) and nothing else: anchored, every wildcard and escape
// character escaped, trailing spaces kept. A name with a line break cannot be written as a pattern. Also how the
// history scopes list the large files their snapshots leave out (history/large-files.ts).
export const literalPattern = (path: string): string | undefined => {
    if (/[\n\r]/u.test(path)) {
        return undefined;
    }
    const escaped = path.replaceAll(/[\\*?[\]!#]/gu, (char) => `\\${char}`).replace(/ +$/u, (spaces) => spaces.replaceAll(" ", "\\ "));
    return `/${escaped}`;
};

// A pattern's path as it stands in the checkout: patterns are anchored literals (literalPattern).
const pathOf = (pattern: string): string => pattern.slice(1).replaceAll(/\\(.)/gu, "$1");

// The info/exclude every checkout of the repository at `checkout` reads; undefined for a folder with no git.
export const commonExcludeOf = async (checkout: string): Promise<string | undefined> => {
    const gitDir = await gitDirOf(checkout);
    return gitDir === undefined ? undefined : join(await commonDirOf(gitDir), "info", "exclude");
};

// Adds `patterns` to the block of the repository at `checkout`, dropping any whose path is gone from the checkout (a
// folder deleted since): the block only ever names what is still there to hide.
export const keepHidden = async (checkout: string, patterns: readonly string[]): Promise<void> => {
    const exclude = await commonExcludeOf(checkout);
    if (exclude === undefined || patterns.length === 0) {
        return;
    }
    const current = await textFile(exclude).read();
    const wanted = [...new Set([...patternsOf(keptHiddenBlock(current)), ...patterns])];
    const present = await Promise.all(wanted.map(async (pattern) => (await lstat(join(checkout, pathOf(pattern))).catch(undefinedIfMissing)) !== undefined));
    const kept = wanted.filter((_, index) => present[index] === true);
    await KEPT_HIDDEN.write(exclude, () => KEPT_HIDDEN.of(kept));
};

// Carries the block of `from` (a repository's exclude) onto `to` (its history scope's), leaving the rest of `to` alone.
export const mirrorKeptHidden = async (from: string, to: string): Promise<void> => {
    const block = keptHiddenBlock(await textFile(from).read());
    await KEPT_HIDDEN.write(to, () => block);
};
