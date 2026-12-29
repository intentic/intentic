import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { insideRel } from "@intentic/base/contained";
import { isRecord } from "@intentic/base/escape";
import type { HookScript } from "@intentic/sandbox-contract/schemas/approvals";

/* The files a declared command runs by name, whose bytes an approval pins beside the command: read off a hook's command
 * line (settings-hooks.ts, cursor-project-hooks.ts) and off an MCP server's program and arguments (project-servers.ts).
 * What a script reads without being named is outside. */

export interface ScriptPlace {
    // The CLI's working directory as the turn's namespace sees it; the project's settings file lives under it.
    readonly cwd: string;
    readonly home: string;
    // The file the daemon opens for a path the turn's namespace names; the caller owns the namespace's layout.
    readonly readable: (path: string) => string;
}

// Keys sorted at every depth, arrays kept in order: a reformatted or reordered file is the same set, a reordered hook
// list is not.
export const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) {
        return value.map(canonical);
    }
    if (isRecord(value)) {
        return Object.fromEntries(
            Object.keys(value)
                .toSorted()
                .map((key) => [key, canonical(value[key])]),
        );
    }
    return value;
};

// The path as the approval shows and pins it, the same whichever worktree the turn ran in.
export const spelled = (path: string, place: ScriptPlace): string => {
    const inProject = insideRel(place.cwd, path) ?? "";
    if (inProject !== "") {
        return `$CLAUDE_PROJECT_DIR/${inProject}`;
    }
    const inHome = insideRel(place.home, path) ?? "";
    return inHome === "" ? path : `~/${inHome}`;
};

// Shell words with the operators kept apart, so a redirection's target is told from an argument.
const TOKEN = /\d*[<>]&\d*-?|\d*>>?|&>>?|<<?<?|&&|\|\|?|[;&()`]|(?:[^\s;&|<>()`"']|"[^"]*"|'[^']*')+/gu;
// A descriptor duplication (`2>&1`): a redirection with no file after it.
const DUPLICATION = /^\d*[<>]&\d*-?$/u;
const REDIRECT = /^(?:\d*>>?|&>>?|<<?<?)$/u;
const OPERATOR = /^(?:&&|\|\|?|[;&()`])$/u;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
// Programs whose first plain argument is what actually runs.
const LAUNCHERS = new Set(["sh", "bash", "zsh", "dash", "node", "bun", "deno", "tsx", "python", "python3", "ruby", "perl", "php", "pwsh", "env", "exec", "nohup"]);
const SCRIPT_NAME = /\.(?:sh|bash|zsh|js|mjs|cjs|ts|mts|cts|py|rb|pl|php|ps1|lua)$/u;

export interface Word {
    readonly text: string;
    // In a place a program runs from: a command's first word, or a launcher's first plain argument.
    readonly runs: boolean;
}

interface Position {
    readonly commandStart: boolean;
    readonly launcher: boolean;
}

const COMMAND_START: Position = { commandStart: true, launcher: false };

// One plain word at a position: what it names (itself, and a `--flag=value`'s value), and where the next word stands.
const step = (text: string, at: Position): { readonly words: Word[]; readonly next: Position } => {
    if (at.commandStart && ASSIGNMENT.test(text)) {
        return { words: [], next: at };
    }
    const plain = !text.startsWith("-");
    const equals = text.indexOf("=");
    return {
        words: [{ text, runs: at.commandStart || (at.launcher && plain) }, ...(!plain && equals !== -1 ? [{ text: text.slice(equals + 1), runs: false }] : [])],
        next: { commandStart: false, launcher: at.commandStart ? LAUNCHERS.has(basename(text)) : at.launcher && !plain },
    };
};

// The words of a command line that could name a file. Not a shell parser: a redirection's target is left out (a log
// the hook appends to would otherwise change the digest on every run), and so is anything behind a variable.
export const wordsOf = (line: string): Word[] => {
    const words: Word[] = [];
    let at = COMMAND_START;
    let redirected = false;
    for (const token of line.match(TOKEN) ?? []) {
        if (DUPLICATION.test(token)) {
            continue;
        }
        if (REDIRECT.test(token) || OPERATOR.test(token)) {
            redirected = REDIRECT.test(token);
            at = redirected ? at : COMMAND_START;
            continue;
        }
        if (redirected) {
            redirected = false;
            continue;
        }
        const stepped = step(token.replaceAll(/["']/gu, ""), at);
        words.push(...stepped.words);
        at = stepped.next;
    }
    return words;
};

// Programs that only start the one named after their own flags and assignments.
const WRAPPERS = new Set(["env", "exec", "nohup"]);

const unwrapped = (argv: readonly string[]): readonly string[] => {
    const [program, ...rest] = argv;
    if (program === undefined || !WRAPPERS.has(basename(program))) {
        return argv;
    }
    const next = rest.findIndex((arg) => !arg.startsWith("-") && !ASSIGNMENT.test(arg));
    return next === -1 ? rest : unwrapped(rest.slice(next));
};

// The words of a program started with its arguments and no shell: each is one word where it stands, and one holding a
// space is read as a command line too, which `sh -c` makes of it.
export const argvWords = (argv: readonly string[]): Word[] => {
    const words: Word[] = [];
    let at = COMMAND_START;
    for (const text of unwrapped(argv)) {
        const runs = at.commandStart || at.launcher;
        const stepped = step(text, at);
        words.push(...stepped.words, ...(/\s/u.test(text) ? wordsOf(text).map((word) => ({ ...word, runs: word.runs && runs })) : []));
        at = stepped.next;
    }
    return words;
};

// Where a word is resolved from, when not the turn's own folder: the plugin declaring it, which ${CLAUDE_PLUGIN_ROOT}
// names, or the folder a server says it runs in.
interface ScriptBase {
    readonly pluginRoot?: string | undefined;
    readonly folder?: string | undefined;
}

// A word as the path its shell would open, in the namespace's view; undefined behind a variable this can't resolve.
const pathOf = (word: string, place: ScriptPlace, { pluginRoot, folder = place.cwd }: ScriptBase): string | undefined => {
    const plugin = /^\$(?:\{CLAUDE_PLUGIN_ROOT\}|CLAUDE_PLUGIN_ROOT\b)/u.exec(word);
    if (plugin !== null && pluginRoot !== undefined) {
        return join(pluginRoot, word.slice(plugin[0].length));
    }
    const project = /^\$(?:\{CLAUDE_PROJECT_DIR\}|CLAUDE_PROJECT_DIR\b)/u.exec(word);
    if (project !== null) {
        return join(place.cwd, word.slice(project[0].length));
    }
    const home = /^(?:~(?=\/|$)|\$(?:\{HOME\}|HOME\b))/u.exec(word);
    if (home !== null) {
        return join(place.home, word.slice(home[0].length));
    }
    return word.includes("$") || word.includes("*") ? undefined : resolve(folder, word);
};

export const sha256File = async (path: string): Promise<string> => {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) {
        hash.update(chunk as Buffer);
    }
    return hash.digest("hex");
};

// A word that names an existing script: in a place a program runs from, named like a script, or executable. Data a
// hook merely mentions (a log it tees to) stays out, or the approval would never hold.
export const scriptOf = async (word: Word, place: ScriptPlace, base: ScriptBase = {}): Promise<HookScript | undefined> => {
    const path = pathOf(word.text, place, base);
    if (path === undefined) {
        return undefined;
    }
    const file = place.readable(path);
    const stats = await stat(file).catch(() => undefined);
    if (stats === undefined || !stats.isFile() || !(word.runs || SCRIPT_NAME.test(path) || (stats.mode & 0o111) !== 0)) {
        return undefined;
    }
    // An unreadable script still pins its presence, so it becoming readable later changes the set.
    const sha256 = await sha256File(file).catch(() => "unreadable");
    return { path: spelled(path, place), sha256 };
};

// The scripts found, once each and sorted, as an approval pins them.
export const uniqueScripts = (found: readonly (HookScript | undefined)[]): HookScript[] =>
    [...new Map(found.filter((script) => script !== undefined).map((script) => [script.path, script])).values()].toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
