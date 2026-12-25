import { basename, resolve } from "node:path";
import { commandWords } from "../../../safety/shell-words.js";

// Which of a conversation's siblings (sibling-repos.ts) a shell command is about to write in, as far as its text says: a
// guess made to spare it a refusal. Nothing rests on it, since the mount refuses every write it misses, and a command
// taken for a write that only reads costs one checkout.

// Commands that only read, whatever their arguments.
const READERS = new Set([
    "[", "awk", "basename", "bat", "cat", "cd", "cmp", "cut", "date", "diff", "dirname", "du", "echo", "egrep", "false", "fgrep", "file", "grep", "head", "jq", "less",
    "ls", "md5sum", "more", "nl", "od", "popd", "printf", "pushd", "pwd", "readlink", "realpath", "rg", "sha256sum", "sleep", "stat", "strings", "tac", "tail", "test",
    "tr", "tree", "true", "type", "uniq", "wc", "which", "xxd",
]);
// Commands that read unless one of these options is among their words.
const READERS_UNLESS: Readonly<Record<string, RegExp>> = {
    fd: /^(?:-[xX]|--exec(?:-batch)?)$/,
    find: /^-(?:delete|exec|execdir|ok|okdir|fprint.*|fls)$/,
    sed: /^(?:-[a-zA-Z]*i.*|--in-place.*)$/,
    sort: /^(?:-[a-zA-Z]*o.*|--output.*)$/,
    yq: /^(?:-[a-zA-Z]*i.*|--inplace.*)$/,
};
const GIT_READERS = new Set(["blame", "cat-file", "describe", "diff", "for-each-ref", "grep", "log", "ls-files", "ls-tree", "merge-base", "rev-list", "rev-parse", "shortlog", "show", "status"]);
// git's own options that take the next word, before its verb.
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);

const gitVerb = (words: readonly string[]): string | undefined => {
    let index = 1;
    while (words[index]?.startsWith("-") === true) {
        index += GIT_VALUE_OPTIONS.has(words[index] ?? "") ? 2 : 1;
    }
    return words[index];
};

const reads = (words: readonly string[]): boolean => {
    const command = basename(words[0] ?? "");
    if (command === "git") {
        return GIT_READERS.has(gitVerb(words) ?? "");
    }
    const unless = READERS_UNLESS[command];
    return READERS.has(command) || (unless !== undefined && !words.some((word) => unless.test(word)));
};

const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/gu;
// An output redirection to anything but another descriptor or /dev/null.
const REDIRECTED = />{1,2}\|?\s*(?!&|\/dev\/null|[>|\s])/u;

const onlyReads = (command: string): boolean => commandWords(command).every(reads) && !REDIRECTED.test(command.replaceAll(QUOTED, "''"));

/** The repository of `repos` a path lies in, the path named as the turn sees it under `root`. */
export const siblingOf = (path: string, root: string, repos: Iterable<string>): string | undefined => {
    for (const repo of repos) {
        const dir = `${root}/${repo}`;
        if (path === dir || path.startsWith(`${dir}/`)) {
            return repo;
        }
    }
    return undefined;
};

// Every path a command's text could name: each word cut at the shell's and a script's own punctuation, read from the
// folder it starts in and from each one it changes to.
const namedPaths = (command: string, cwd: string): string[] => {
    const words = command.split(/[\s;|&()<>"'`=,:{}[\]]+/u).filter((word) => word !== "");
    const folders = [cwd];
    for (const [index, word] of words.entries()) {
        const next = words[index + 1];
        if ((word === "cd" || word === "pushd") && next !== undefined) {
            folders.push(resolve(folders.at(-1) ?? cwd, next));
        }
    }
    return [...folders, ...words.flatMap((word) => (word.startsWith("/") ? [resolve(word)] : folders.map((folder) => resolve(folder, word))))];
};

/** The siblings a command or its output names, by path or by standing in one. */
export const siblingsNamed = (text: string, cwd: string, root: string, repos: readonly string[]): string[] => {
    const named = new Set(namedPaths(text, cwd).map((path) => siblingOf(path, root, repos)));
    return repos.filter((repo) => named.has(repo));
};

/** The siblings a command names, where it does more than read. */
export const siblingsWritten = (command: string, cwd: string, root: string, repos: readonly string[]): string[] =>
    repos.length === 0 || onlyReads(command) ? [] : siblingsNamed(command, cwd, root, repos);
