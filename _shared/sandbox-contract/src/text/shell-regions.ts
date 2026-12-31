// Marks command text that is not a program, so the un-waivable hard-rule tier stops firing inside comments, heredoc
// bodies, and quoted arguments of verbs that can't execute them (echo, grep, a -m message), unless a shell reads that
// text as its stdin. Missing a region costs one judge call; inventing one only skips the hard rule, never the judge.
// sed/awk/perl are excluded: each can run its own argument.

import type { CommandSpan } from "../policy/command-classes.js";

// Verbs whose quoted argument this scanner treats as text; each prints or matches it, none executes it.
const QUOTING_VERBS: ReadonlySet<string> = new Set([
    "echo",
    "printf",
    "rg",
    "grep",
    "egrep",
    "fgrep",
    "ack",
    "ag",
    "ripgrep",
]);

// The quoting verbs whose argument is what they send down the pipe.
const PRINTING_VERBS: ReadonlySet<string> = new Set(["echo", "printf"]);

// The `agents` CLI's own words for telling another conversation something, or looking for what one said: the text is read
// by an agent, never run. Not `loop`, whose `--until` is a command. 2026-12-31: a parent telling its subagent to drop a
// held `rm -rf` was held for quoting it.
const AGENTS_CLI = "agents";
const TELLING_WORDS: ReadonlySet<string> = new Set(["message", "send", "answer", "find"]);

// A message flag (git's -m, etc.): the quoted argument is prose, whatever verb precedes it.
const MESSAGE_FLAGS: ReadonlySet<string> = new Set(["-m", "--message", "-am", "--body", "-b"]);

// Where an unquoted word ends: whitespace, a pipeline/list operator, a redirect, a paren.
const WORD_END = /[\s;|&<>()]/;

// A variable-assignment prefix (`FOO=bar cmd`), skipped when looking for the verb.
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

// Is this offset inside an already-found span? Heredoc bodies are skipped wholesale by the word scan.
const within = (spans: readonly CommandSpan[], offset: number): CommandSpan | undefined =>
    spans.find((span) => offset >= span.start && offset < span.end);

// `<<EOF`, `<<-EOF`, quoted or not; the delimiter's quoting only affects expansion, not classification here. Never the tail
// of a here-string (`<<<word`), which has no body: read as one, everything after it would pass for text.
const HEREDOC_OPEN = /(?<!<)<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g;

interface Heredoc {
    readonly body: CommandSpan;
    // Where the opener ends, so inside the command the body is fed to.
    readonly openerEnd: number;
    // Where the terminator ends, and the command's own text resumes.
    readonly resume: number;
}

const heredocsOf = (command: string): Heredoc[] => {
    const heredocs: Heredoc[] = [];
    const bodies: CommandSpan[] = [];
    for (const open of command.matchAll(HEREDOC_OPEN)) {
        if (within(bodies, open.index) !== undefined) {
            // An opener written inside another's body is that body's text, and ends nothing.
            continue;
        }
        const indented = command.slice(open.index, open.index + 3).startsWith("<<-");
        const openerEnd = open.index + open[0].length;
        // A continued line (`cat <<EOF \`, then `| sh`) is still the command's, so the body starts after it.
        const newline = command.slice(openerEnd).search(/(?<!\\)\n/);
        if (newline === -1) {
            // An unterminated heredoc (nothing after the opener): no body to mark.
            continue;
        }
        const start = openerEnd + newline + 1;
        const terminator = new RegExp(`^${indented ? "[ \\t]*" : ""}${open[2] as string}[ \\t]*$`, "m");
        const rest = command.slice(start);
        const close = terminator.exec(rest);
        // An unterminated body runs to the end of the command, same as the shell would read it.
        const body = { start, end: close === null ? command.length : start + close.index };
        bodies.push(body);
        heredocs.push({ body, openerEnd, resume: body.end + (close?.[0].length ?? 0) });
    }
    return heredocs;
};

// Heredoc bodies in order, each from the line after its opener to its terminator's line; as in bash, only `<<-` indents that.
export const heredocBodies = (command: string): CommandSpan[] => heredocsOf(command).map(({ body }) => body);

// A substitution inside double quotes, the one thing that turns a quoted argument back into a program.
const EXPANDS = /\$\(|`/;

// The span covers the quotes too, so a match anywhere in `"rm -rf /"` reads as contained.
interface QuotedSegment {
    readonly span: CommandSpan;
    // A double-quoted substitution is not text and never becomes a region; single quotes never set this.
    readonly expands: boolean;
}

interface ShellWord {
    readonly start: number;
    // The word with quoting removed, compared against a verb name or a flag.
    readonly text: string;
    readonly quoted: readonly QuotedSegment[];
    // Does this word begin a simple command? True for the first word after a separator or at the start.
    readonly opensCommand: boolean;
    // Does this word open the next stage of a pipeline, reading what the command before it printed?
    readonly piped: boolean;
    // A redirect's file, delimiter, here-string or descriptor number: part of the command, never an argument of it.
    readonly redirect: boolean;
}

// A verb by its bare name: `/bin/echo` and `./echo` are both echo, the path says nothing new.
const bareVerb = (text: string): string => text.slice(Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\")) + 1);

// Every list/pipeline operator; past one, the next word is a verb again.
const SEPARATORS = new Set(["\n", ";", "|", "&", "(", ")"]);
const BLANKS = new Set([" ", "\t", "\r"]);
// The operators that pipe; a newline after one continues the pipeline.
const PIPE = /^\|&?\n*$/;

// An unbalanced quote runs to the end of the command, as a shell waiting for more input would, keeping the caller
// advancing.
const readQuoted = (command: string, open: number): QuotedSegment & { readonly text: string; readonly end: number } => {
    const quote = command[open] as string;
    const close = command.indexOf(quote, open + 1);
    const end = close === -1 ? command.length : close + 1;
    const text = command.slice(open + 1, close === -1 ? command.length : close);
    return { span: { start: open, end }, expands: quote === '"' && EXPANDS.test(text), text, end };
};

// end === start can't happen: the caller only enters here on a character that is neither blank nor a separator.
const readWord = (command: string, start: number): { readonly word: Pick<ShellWord, "start" | "text" | "quoted">; readonly end: number } => {
    const quoted: QuotedSegment[] = [];
    let text = "";
    let index = start;
    while (index < command.length && !WORD_END.test(command[index] as string)) {
        const char = command[index] as string;
        if (char === "'" || char === '"') {
            const segment = readQuoted(command, index);
            quoted.push({ span: segment.span, expands: segment.expands });
            text += segment.text;
            index = segment.end;
            continue;
        }
        if (char === "\\") {
            text += command[index + 1] ?? "";
            index += 2;
            continue;
        }
        text += char;
        index += 1;
    }
    return { word: { start, text, quoted }, end: index };
};

// A scanner, not a parser: tracks quoting and the separators that start a new command, nothing about control flow,
// functions or expansion.
const scanWords = (command: string, skip: readonly CommandSpan[]): ShellWord[] => {
    const words: ShellWord[] = [];
    let index = 0;
    let opensCommand = true;
    let operator = "";
    let redirect = false;
    while (index < command.length) {
        const skipped = within(skip, index);
        if (skipped !== undefined) {
            index = skipped.end;
            continue;
        }
        const char = command[index] as string;
        // The `&` of `2>&1` or `&>log` belongs to the redirect and ends no command.
        const redirects = char === "&" && (/[<>]/.test(command[index - 1] ?? "") || command[index + 1] === ">");
        if (SEPARATORS.has(char) && !redirects) {
            opensCommand = true;
            operator += char;
            redirect = false;
            index += 1;
            continue;
        }
        if (BLANKS.has(char)) {
            index += 1;
            continue;
        }
        if (char === "\\" && command[index + 1] === "\n") {
            // A line continuation between words is a blank.
            index += 2;
            continue;
        }
        if (char === "#") {
            // Runs to end of line; only reached at a word boundary, so `a#b` is one word.
            const newline = command.indexOf("\n", index);
            index = newline === -1 ? command.length : newline;
            continue;
        }
        const { word, end } = readWord(command, index);
        // A stray character, neither separator nor word (e.g. a bad redirect): step over it so the loop advances.
        index = end === index ? index + 1 : end;
        if (end === word.start) {
            redirect ||= char === "<" || char === ">";
            continue;
        }
        const descriptor = /^\d+$/.test(word.text) && /[<>]/.test(command[end] ?? "");
        words.push({ ...word, opensCommand, piped: opensCommand && PIPE.test(operator), redirect: redirect || descriptor });
        opensCommand = false;
        operator = "";
        redirect = false;
    }
    return words;
};

type ShellCommand = readonly ShellWord[];

const commandsIn = (command: string, heredocs: readonly Heredoc[]): ShellCommand[] => {
    const commands: ShellWord[][] = [];
    for (const word of scanWords(command, heredocs.map(({ body, resume }) => ({ start: body.start, end: resume })))) {
        if (word.opensCommand) {
            commands.push([]);
        }
        commands.at(-1)?.push(word);
    }
    return commands;
};

const argvOf = (command: ShellCommand): string[] => command.filter((word) => !word.redirect).map((word) => word.text);

// How a shell's own arguments say where its program is: in one of them (or, `-n`, that none is run), or on stdin
// outright. `valued` flags take the next word. With no argument saying otherwise, the program is stdin.
interface ShellFlags {
    readonly elsewhere: RegExp;
    readonly stdin: RegExp;
    readonly valued: RegExp;
}

const POSIX_FLAGS: ShellFlags = {
    elsewhere: /^-[a-zA-Z]*[cn]/,
    stdin: /^-[a-zA-Z]*s|^\/dev\/(?:stdin|fd\/0)$/,
    valued: /^[-+][a-zA-Z]*[oO]|^--(?:rcfile|init-file)$/,
};
const POWERSHELL_FLAGS: ShellFlags = {
    elsewhere: /^-(?:c(?!onf)|e$|ec$|en|f)/i,
    stdin: /^-$/,
    valued: /^-(?:ex|ep|inp|if|o|w|v|conf|set)/i,
};

const SHELLS: ReadonlyMap<string, ShellFlags> = new Map([
    ...["sh", "bash", "zsh", "dash", "ash", "ksh", "fish"].map((name) => [name, POSIX_FLAGS] as const),
    ...["pwsh", "powershell"].map((name) => [name, POWERSHELL_FLAGS] as const),
]);

// A program that runs another with its own stdin, or a login shell when given none: its flags that take the next word,
// and how many words (a host, a container) come before that program.
interface Carrier {
    readonly valued: RegExp;
    readonly operands: number;
}

const CARRIERS: ReadonlyMap<string, Carrier> = new Map([
    ["env", { valued: /^-[uC]$/, operands: 0 }],
    ["timeout", { valued: /^(?:-[ks]|--(?:kill-after|signal))$/, operands: 1 }],
    ["nice", { valued: /^(?:-n|--adjustment)$/, operands: 0 }],
    ["stdbuf", { valued: /^(?:-[ioe]|--(?:input|output|error))$/, operands: 0 }],
    ...["nohup", "setsid"].map((name) => [name, { valued: /^$/, operands: 0 }] as const),
    ["sudo", { valued: /^(?:-[bEHnS]*[CDghpRrTtUu]|--(?:user|group))$/, operands: 0 }],
    ["wsl", { valued: /^(?:-[du]|--(?:distribution|user|cd))$/, operands: 0 }],
    ["ssh", { valued: /^-[BbcDEeFIiJLlmOopQRSWw]$/, operands: 1 }],
]);
const CONTAINER_CLIS: ReadonlySet<string> = new Set(["docker", "docker-compose", "podman"]);
const CONTAINER_EXEC: Carrier = { valued: /^(?:-[dit]*[euw]|--(?:env|env-file|user|workdir|index))$/, operands: 1 };

// Interpreters of another language: what they are fed is their program, and what they print is not that text.
const OTHER_INTERPRETER = /^(?:python[\d.]*|node|nodejs|deno|bun)$/;

// What may stand before a command's verb: an assignment, or the keyword it is the body or condition of.
const BEFORE_VERB = /^(?:[A-Za-z_][A-Za-z0-9_]*=[\s\S]*|[!{]|if|then|elif|else|do|while|until|time)$/;

// What becomes of a command's stdin: a shell runs it, another interpreter does, or it is only text passing through.
type StdinUse = "shell" | "interpreter" | "text";

const shellStdin = (args: readonly string[], flags: ShellFlags): StdinUse => {
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index] as string;
        if (flags.elsewhere.test(arg)) {
            // PowerShell's `-Command -` is stdin again.
            return args[index + 1] === "-" ? "shell" : "text";
        }
        if (flags.stdin.test(arg)) {
            return "shell";
        }
        if (flags.valued.test(arg)) {
            index += 1;
        } else if (!/^[-+]/.test(arg)) {
            // A script file: stdin is that script's data.
            return "text";
        }
    }
    return "shell";
};

// The words of the program a carrier runs.
const carriedBy = (args: readonly string[], { valued, operands }: Carrier): readonly string[] => {
    let before = operands;
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index] as string;
        if (valued.test(arg)) {
            index += 1;
        } else if (!arg.startsWith("-")) {
            if (before === 0) {
                return args.slice(index);
            }
            before -= 1;
        }
    }
    return [];
};

const stdinUse = (argv: readonly string[]): StdinUse => {
    const verbAt = argv.findIndex((word) => !BEFORE_VERB.test(word));
    if (verbAt === -1) {
        return "text";
    }
    const verb = bareVerb(argv[verbAt] as string)
        .toLowerCase()
        .replace(/\.exe$/, "");
    const args = argv.slice(verbAt + 1);
    const shell = SHELLS.get(verb);
    if (shell !== undefined) {
        return shellStdin(args, shell);
    }
    const exec = CONTAINER_CLIS.has(verb) ? args.indexOf("exec") : -1;
    const carrier = exec === -1 ? CARRIERS.get(verb) : CONTAINER_EXEC;
    if (carrier === undefined) {
        return OTHER_INTERPRETER.test(verb) ? "interpreter" : "text";
    }
    const carried = carriedBy(args.slice(exec + 1), carrier);
    if (carried.length === 0) {
        return "shell";
    }
    if (verb !== "ssh") {
        return stdinUse(carried);
    }
    // ssh hands its words to the far shell as one line, which may be a list of commands.
    const line = carried.join(" ");
    const uses = commandsIn(line, heredocsOf(line)).map((command) => stdinUse(argvOf(command)));
    return uses.find((use) => use !== "text") ?? "text";
};

// For each command, whether text given to it, or printed by it, is a shell's program there or further down its pipe.
// Read from the end, so each command only asks the one it pipes into.
const feedingShells = (commands: readonly ShellCommand[]): boolean[] => {
    const feeds: boolean[] = [];
    for (let at = commands.length - 1; at >= 0; at -= 1) {
        const use = stdinUse(argvOf(commands[at] as ShellCommand));
        feeds[at] = use === "text" ? commands[at + 1]?.[0]?.piped === true && feeds[at + 1] === true : use === "shell";
    }
    return feeds;
};

// A body is one region, unless a shell runs it: then it is a program of its own, with its own comments and quotes.
const heredocRegions = (command: string, { body, openerEnd }: Heredoc, commands: readonly ShellCommand[], feeds: readonly boolean[]): CommandSpan[] => {
    const reader = commands.findLastIndex((words) => (words[0] as ShellWord).start < openerEnd);
    return feeds[reader] === true
        ? inertRegions(command.slice(body.start, body.end)).map(({ start, end }) => ({ start: body.start + start, end: body.start + end }))
        : [body];
};

// Unsorted and possibly overlapping; callers only ask containment of them. Computed once per command by the classifier
// and shared across every table.
export const inertRegions = (command: string): CommandSpan[] => {
    // First, in a pass of their own: a body can hold anything, and an odd quote count in it would desync the word scanner.
    const heredocs = heredocsOf(command);
    const commands = commandsIn(command, heredocs);
    const feeds = feedingShells(commands);
    const regions: CommandSpan[] = heredocs.flatMap((heredoc) => heredocRegions(command, heredoc, commands, feeds));
    // Found again here, where quoting state lives: a `#` inside a quoted string isn't a comment.
    let quotingVerb = false;
    let verb = "";
    let previous: ShellWord | undefined;
    let at = -1;
    for (const word of commands.flat()) {
        if (word.opensCommand) {
            at += 1;
            verb = bareVerb(word.text);
            quotingVerb = QUOTING_VERBS.has(verb) && !(PRINTING_VERBS.has(verb) && feeds[at] === true);
            previous = undefined;
        }
        // An env assignment before the verb (`LC_ALL=C grep`) isn't the verb; re-read the next word instead.
        if (word.opensCommand && ASSIGNMENT.test(word.text) && word.quoted.length === 0) {
            quotingVerb = false;
            previous = undefined;
            continue;
        }
        quotingVerb ||= verb === AGENTS_CLI && previous?.opensCommand === true && TELLING_WORDS.has(word.text);
        const afterMessageFlag = previous !== undefined && MESSAGE_FLAGS.has(previous.text);
        if (quotingVerb || afterMessageFlag) {
            regions.push(...word.quoted.filter((segment) => !segment.expands).map((segment) => segment.span));
        }
        previous = word;
    }
    regions.push(...commentRegions(command, heredocs.map(({ body }) => body)));
    return regions;
};

// Its own walk: the word scan needs what's inside a quote, this only needs to be past it. Sharing readQuoted keeps both
// agreeing on where one ends.
const commentRegions = (command: string, skip: readonly CommandSpan[]): CommandSpan[] => {
    const comments: CommandSpan[] = [];
    let index = 0;
    while (index < command.length) {
        const skipped = within(skip, index);
        if (skipped !== undefined) {
            index = skipped.end;
            continue;
        }
        const char = command[index] as string;
        if (char === "'" || char === '"') {
            index = readQuoted(command, index).end;
            continue;
        }
        if (char === "\\") {
            index += 2;
            continue;
        }
        // A word boundary before it is what makes it a comment, not part of a word.
        if (char === "#" && (index === 0 || WORD_END.test(command[index - 1] as string))) {
            const newline = command.indexOf("\n", index);
            const end = newline === -1 ? command.length : newline;
            comments.push({ start: index, end });
            index = end;
            continue;
        }
        index += 1;
    }
    return comments;
};

// Judged on where the fragment starts, not whether the whole match is contained: every pattern begins at the verb, so
// the start is what's found. A verb outside every region stays live no matter what follows it.
export const isLive = (span: CommandSpan, regions: readonly CommandSpan[]): boolean =>
    !regions.some((region) => span.start >= region.start && span.start < region.end);
