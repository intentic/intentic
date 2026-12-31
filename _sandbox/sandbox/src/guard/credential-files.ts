import { constants } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { isMissing } from "@intentic/base/errors";
import { holdsCredentialMaterial } from "@intentic/sandbox-contract/policy/credential-material";
import { homeDir } from "../system/home-dir.js";

// Checks whether a path actually holds a credential, the sandbox's half of `secrets.access`. May only subtract, and
// only on evidence: `false` means the file is empty or absent, everything else undefined, which the classifier treats
// as a hit. Nothing read here is returned, logged, or kept.

// Big enough for a dotenv, npmrc, aws ini or PEM key; past this the answer is undefined, not false.
const MAX_BYTES = 256 * 1024;

// Unresolvable: globs, substitutions, braces, a colon (remote path); a wrong guess falsely clears the class.
const UNRESOLVABLE = /[*?$`{}[\]:]/;

// Home as the shell about to run the command would expand it: `$HOME` when the environment sets it, the account's own.

// The three spellings of home (`~`, `$HOME`, `${HOME}`) whose location isn't in doubt.
const expandHome = (path: string): string => {
    if (path === "~" || path.startsWith("~/")) {
        return join(homeDir(), path.slice(1));
    }
    const home = /^\$(?:HOME\b|\{HOME\})/.exec(path);
    return home === null ? path : join(homeDir(), path.slice(home[0].length));
};

// Resolves which file the command means, absolute, or undefined when that can't be known. A relative path resolves
// against cwd; no cwd leaves it unresolved.
const resolveNamedFile = (path: string, cwd: string | undefined): string | undefined => {
    const expanded = expandHome(path.trim());
    if (expanded === "" || UNRESOLVABLE.test(expanded)) {
        return undefined;
    }
    if (isAbsolute(expanded)) {
        return expanded;
    }
    return cwd === undefined ? undefined : resolve(cwd, expanded);
};

// The whole judgement, over a file known to exist. Every uncertain answer comes back undefined, not false.
const judge = async (file: string): Promise<boolean | undefined> => {
    try {
        const stats = await stat(file);
        // A directory or non-file keeps the class; it has no contents to read but a copy of it still would be one.
        if (!stats.isFile() || stats.size > MAX_BYTES) {
            return undefined;
        }
        // Opened without waiting: a file swapped for a pipe after the stat ends this read at once instead of holding a
        // thread on it. One swapped for a bigger file is caught by the length below. Measuring and reading through one
        // descriptor would close that window too, but it buys nothing here: the command this judges runs later, so the
        // file can change after the judgement whatever is done inside it.
        const text = await readFile(file, { encoding: "utf8", flag: constants.O_RDONLY | constants.O_NONBLOCK });
        // A NUL byte means this isn't a text config file (a DER key, a database); not judged rather than cleared.
        return text.includes("\0") || text.length > MAX_BYTES ? undefined : holdsCredentialMaterial(text);
    } catch (error) {
        // Absence is the one failure that's an answer: no file, so no credential; every other failure stays undefined.
        return isMissing(error) ? false : undefined;
    }
};

// Whether the file a command names holds a credential, bound to the turn's cwd.
export const createCredentialOracle =
    (cwd?: string) =>
    async (path: string): Promise<boolean | undefined> => {
        const file = resolveNamedFile(path, cwd);
        return file === undefined ? undefined : judge(file);
    };

/**
 * Runs `classify` with the files it asks about already read (CommandContext.holdsSecret). A classifier cannot wait, so
 * one that asks about a file is run again with the answer, until it asks about none it was not given; most commands
 * name no such file and are classified once.
 */
export const classifiedWithSecrets = async <T>(cwd: string | undefined, classify: (holdsSecret: (path: string) => boolean | undefined) => T): Promise<T> => {
    const oracle = createCredentialOracle(cwd);
    const answers = new Map<string, boolean | undefined>();
    for (;;) {
        const unread = new Set<string>();
        const classified = classify((path) => {
            if (!answers.has(path)) {
                unread.add(path);
            }
            return answers.get(path);
        });
        if (unread.size === 0) {
            return classified;
        }
        await Promise.all([...unread].map(async (path) => answers.set(path, await oracle(path))));
    }
};
