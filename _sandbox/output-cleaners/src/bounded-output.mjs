// Commands that bound their own output. A model that writes `| head -40`, `sed -n '80,160p' f`, `rg -m 3` or
// `--budget 9000` has already chosen how much it wants to read, and a cleaner trimming that further only sends it back
// for the rest: 2026-12-07, `webq "<url>" --query "…" --budget 9000 2>&1 | tail -n +3 | head -220` came back 90 lines of
// its 208 and was read again. Such a command gets Microsoft FreeHand's single rule instead (src/freehand/runtime/
// agent.py, `truncate_middle` and `tool_bash`): past 40,000 characters the middle is cut, with the way back to the
// whole; nothing else is touched.
//
// Read the way search-probes.mjs reads a line: only what is read with certainty counts. A subshell, a command
// substitution, a heredoc, a group, a loop, a background job, or a count that is not a literal number leaves the line
// to the cleaners. Every pipeline of the line must be bounded or silent (`cd`, `export`, stdout sent to a file): one
// `cat` beside a bounded `rg | head` leaves the whole line to them.
//
// A declared bound is then held to the output. A stage before the bound writing to stderr (`cargo build | head -20`)
// is not bounded by it, so an output with more lines or characters than declared (plus slack) is cleaned as before.

export const CEILING_CHARS = 40_000;
// How far a cut moves to land on a line break rather than inside a line.
const SNAP_CHARS = 2_000;
// What a held bound may exceed by: a stray stderr line of an earlier stage.
const SLACK_LINES = 10;
const SLACK_CHARS = 2_000;
// Characters a budgeted webq/fileq page may spend per token of its budget, beside its capsule.
const CHARS_PER_BUDGET_TOKEN = 8;
const CAPSULE_CHARS = 4_000;
// What head/tail -c adds per file: the `==> name <==` header.
const HEADER_CHARS = 300;

const INFINITE = Number.POSITIVE_INFINITY;
const SILENT = { lines: 0, chars: 0 };

// ---- Reading the line ---------------------------------------------------------------------------------------------------

// A newline ends a pipeline as `;` does.
const OPERATORS = ["&&", "||", "|&", "|", ";", "\n"];
// `2>&1`, `>out`, `&>>log`, `<in`; a heredoc, a here-string and process substitution are refused where they are met.
const REDIRECT = /^(\d|&)?(>>|>\||>|<)/;
const WORD_END = new Set([" ", "\t", "\n", "|", ";", "&", "<", ">"]);
const GLOB = new Set(["*", "?", "[", "{", "}"]);

// A double-quoted run from just past its quote, or undefined for a command substitution or no closing quote. `$`
// marks the word expanded: its text is not what the command will see.
const doubleQuoted = (line, start) => {
    let text = "";
    let literal = true;
    for (let index = start; index < line.length; index += 1) {
        const character = line[index];
        if (character === '"') {
            return { text, literal, end: index + 1 };
        }
        if (character === "`" || (character === "$" && line[index + 1] === "(")) {
            return undefined;
        }
        literal &&= character !== "$";
        const escaped = character === "\\" && '$`"\\\n'.includes(line[index + 1] ?? "");
        text += escaped ? line[index + 1] : character;
        index += escaped ? 1 : 0;
    }
    return undefined;
};

const refusedCharacter = (line, index, starting) => {
    const character = line[index];
    return character === "`" || character === "(" || character === ")" || (character === "$" && line[index + 1] === "(") || (character === "#" && starting);
};

// One piece of a word at `index`: its text, whether it is literal (no expansion, no glob), and where reading goes on;
// undefined where the shell would do more than split, unquote and expand a variable.
const wordPieceAt = (line, index, starting) => {
    const character = line[index];
    if (character === "'") {
        const end = line.indexOf("'", index + 1);
        return end === -1 ? undefined : { text: line.slice(index + 1, end), literal: true, end: end + 1 };
    }
    if (character === '"') {
        return doubleQuoted(line, index + 1);
    }
    if (character === "\\") {
        return index + 1 < line.length ? { text: line[index + 1] === "\n" ? "" : line[index + 1], literal: true, end: index + 2 } : undefined;
    }
    return refusedCharacter(line, index, starting) ? undefined : { text: character, literal: character !== "$" && !GLOB.has(character), end: index + 1 };
};

// A redirection at `index`: its descriptor (`""`, a digit or `&`), operator, and `dup` (`1`, `-`) when it names a
// descriptor rather than a file; undefined for none, false for one refused.
const redirectAt = (line, index) => {
    const match = REDIRECT.exec(line.slice(index));
    if (match === null) {
        return undefined;
    }
    const [whole, fd = "", op] = match;
    const next = line[index + whole.length];
    if (next === "(" || (op === "<" && next === "<")) {
        return false;
    }
    if (next !== "&" || fd === "&") {
        return { token: { redirect: { fd, op } }, end: index + whole.length };
    }
    const dup = /^&(\d+|-)/.exec(line.slice(index + whole.length));
    return dup === null ? false : { token: { redirect: { fd, op, dup: dup[1] } }, end: index + whole.length + dup[0].length };
};

// What starts at `index` between words: an operator or redirection token, blank space (no token), undefined for the
// start of a word, false for a lone `&` or a refused redirection.
const betweenWordsAt = (line, index) => {
    const operator = OPERATORS.find((text) => line.startsWith(text, index));
    if (operator !== undefined) {
        return { token: { op: operator === "\n" ? ";" : operator }, end: index + operator.length };
    }
    const redirect = redirectAt(line, index);
    if (redirect !== undefined || line[index] === "&") {
        return redirect ?? false;
    }
    return line[index] === " " || line[index] === "\t" ? { end: index + 1 } : undefined;
};

// The line as tokens (`{ word: { text, literal } }`, `{ op }`, `{ redirect }`), or undefined for one not fully read.
const tokensOf = (line) => {
    const tokens = [];
    let word;
    for (let index = 0; index < line.length; ) {
        if (word !== undefined && WORD_END.has(line[index])) {
            tokens.push({ word });
            word = undefined;
        }
        const between = word === undefined ? betweenWordsAt(line, index) : undefined;
        if (between === false) {
            return undefined;
        }
        if (between !== undefined) {
            tokens.push(...(between.token === undefined ? [] : [between.token]));
            index = between.end;
            continue;
        }
        const piece = wordPieceAt(line, index, word === undefined);
        if (piece === undefined) {
            return undefined;
        }
        word = { text: (word?.text ?? "") + piece.text, literal: (word?.literal ?? true) && piece.literal };
        index = piece.end;
    }
    return word === undefined ? tokens : [...tokens, { word }];
};

const splitTokens = (tokens, separates) => {
    const cuts = [-1, ...tokens.flatMap((token, index) => (separates(token) ? [index] : [])), tokens.length];
    return cuts.slice(1).map((cut, index) => tokens.slice(cuts[index] + 1, cut));
};

// One stage's tokens as its words and redirections, or undefined for a redirection with no target.
const stageOf = (tokens) => {
    const stage = { words: [], redirects: [] };
    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        const target = token.redirect?.dup === undefined ? tokens[index + 1]?.word : undefined;
        if (token.word !== undefined) {
            stage.words.push(token.word);
        } else if (token.redirect.dup !== undefined) {
            stage.redirects.push(token.redirect);
        } else if (target === undefined) {
            return undefined;
        } else {
            stage.redirects.push({ ...token.redirect, target });
            index += 1;
        }
    }
    return stage.words.length === 0 && stage.redirects.length === 0 ? undefined : stage;
};

// The tokens as pipelines of stages, or undefined for a pipe with no stage on one side or a redirection with no target.
const pipelinesOf = (tokens) => {
    const pipelines = [];
    for (const segment of splitTokens(tokens, (token) => token.op === "&&" || token.op === "||" || token.op === ";")) {
        const stages = segment.length === 0 ? [] : splitTokens(segment, (token) => token.op !== undefined).map(stageOf);
        if (stages.includes(undefined)) {
            return undefined;
        }
        pipelines.push(...(stages.length === 0 ? [] : [stages]));
    }
    return pipelines;
};

// ---- Reading each stage -------------------------------------------------------------------------------------------------

// Words that make a line more than a list of pipelines: loops, conditionals, groups, negation.
const KEYWORDS = new Set(["for", "while", "until", "if", "then", "else", "elif", "fi", "do", "done", "case", "esac", "select", "function", "{", "}", "[[", "]]", "!", "coproc"]);
// Words in front of the program that change nothing about what it prints.
const PREFIXES = new Set(["command", "env", "nice", "sudo", "time", "exec", "nohup"]);
// Programs that print nothing as the only stage of a pipeline.
const SILENT_PROGRAMS = new Set(["cd", "export", "unset", "true", "false", ":", "sleep", "touch"]);

// The stage's program and its arguments, past env assignments and prefix words (and `timeout DURATION`); undefined for
// assignments alone.
const commandOf = (words) => {
    let index = 0;
    while (index < words.length) {
        const text = words[index].text;
        const timeout = text === "timeout" && /^\d+(?:\.\d+)?[smhd]?$/.test(words[index + 1]?.text ?? "");
        if (!timeout && !/^[A-Za-z_]\w*=/.test(text) && !PREFIXES.has(text)) {
            break;
        }
        index += timeout ? 2 : 1;
    }
    const program = words[index];
    return program === undefined ? undefined : { program: program.literal ? program.text.split("/").at(-1) : "", args: words.slice(index + 1) };
};

const bound = (lines, chars, stdin) => ({ kind: "bound", bound: { lines, chars }, stdin });
const NARROW = { kind: "narrow" };

const HEADER_SWITCHES = new Set(["-q", "-v", "--quiet", "--silent", "--verbose"]);

// A count as head or tail reads it: `N`, and tail's `+N` (from line N on) and `-N` (the same as N).
const amountOf = (program, text) => {
    const match = /^([+-]?)(\d+)$/.exec(text ?? "");
    return match === null || (program === "head" && match[1] !== "") ? undefined : { amount: Number(match[2]), from: match[1] === "+" };
};

// A count option at `index` (`-n 40`, `-n40`, `--lines=40`, `-c 2000`): its amount, unit (n or c) and the words it
// used; null for no count option, undefined for one not read.
const countOption = (program, args, index) => {
    const { text, literal } = args[index];
    const option = /^-([nc])(.*)$/.exec(text) ?? /^--(lines|bytes)(?:=(.*))?$/.exec(text);
    if (option === null) {
        return null;
    }
    const joined = option[2] !== undefined && option[2] !== "";
    const value = joined ? { text: option[2], literal } : args[index + 1];
    const amount = value?.literal === true ? amountOf(program, value.text) : undefined;
    return amount === undefined ? undefined : { ...amount, unit: option[1] === "n" || option[1] === "lines" ? "n" : "c", used: joined ? 1 : 2 };
};

// One head/tail argument: a count, a file or a header switch, with the words it `used`; undefined for anything else.
const headTailArg = (program, args, index) => {
    const { text, literal } = args[index];
    const option = literal ? countOption(program, args, index) : undefined;
    if (option !== null) {
        return option;
    }
    if (/^-\d+$/.test(text) || (program === "tail" && /^\+\d+$/.test(text))) {
        return { amount: Number(text.slice(1)), from: text[0] === "+", unit: "n", used: 1 };
    }
    if (HEADER_SWITCHES.has(text)) {
        return { used: 1 };
    }
    return text.startsWith("-") && text !== "-" ? undefined : { file: text, used: 1 };
};

// `head`/`tail`: a line or byte count over stdin or each listed file. `tail -n +N` only drops lines, so it narrows a
// bound over stdin and bounds nothing over a file.
const readHeadTail = (program, args, first) => {
    let count = { amount: 10, from: false, unit: "n" };
    let files = 0;
    for (let index = 0; index < args.length; ) {
        const arg = headTailArg(program, args, index);
        if (arg === undefined) {
            return undefined;
        }
        count = arg.amount === undefined ? count : arg;
        files += arg.file === undefined ? 0 : 1;
        index += arg.used;
    }
    if (count.from) {
        return files === 0 && !first ? NARROW : undefined;
    }
    const sources = Math.max(1, files);
    // Several files: each gets its own count, a `==> name <==` header and a blank line between.
    return count.unit === "n"
        ? bound(sources * count.amount + (sources > 1 ? 2 * sources : 0), INFINITE, files === 0)
        : bound(INFINITE, sources * (count.amount + HEADER_CHARS), files === 0);
};

// One command of a `-n` script: the lines it prints (`A,Bp`, `A,+Np`, `Ap`), 0 for a quit (`Nq`), undefined for any
// other (a regex address, `$`, a substitution).
const sedCommandLines = (command) => {
    const text = command.trim();
    const range = /^(\d+)(?:,(\+?)(\d+))?p$/.exec(text);
    if (range === null) {
        return /^\d+[qQ]$/.test(text) || text === "" ? 0 : undefined;
    }
    const [, start, plus, end] = range;
    return end === undefined ? 1 : plus === "+" ? Number(end) + 1 : Math.max(1, Number(end) - Number(start) + 1);
};

// sed's arguments as `{ quiet, scripts, files }`, or undefined for a flag not read here (-i, -s, -z, …).
const sedArgs = (args) => {
    const read = { quiet: false, scripts: [], files: 0 };
    for (let index = 0; index < args.length; index += 1) {
        const { text } = args[index];
        const cluster = text === "-" ? null : /^-([nEr]*)(e?)$/.exec(text);
        if (cluster !== null || text === "--quiet" || text === "--silent" || text === "--expression") {
            read.quiet ||= cluster?.[1].includes("n") ?? text !== "--expression";
            read.scripts.push(...(cluster?.[2] === "e" || text === "--expression" ? [args[++index]] : []));
        } else if (text.startsWith("-") && text !== "-" && text !== "--regexp-extended") {
            return undefined;
        } else if (text !== "--regexp-extended") {
            read.files += read.scripts.length === 0 ? 0 : 1;
            read.scripts.push(...(read.scripts.length === 0 ? [args[index]] : []));
        }
    }
    return read;
};

// `sed -n 'A,Bp' [FILE…]` (several ranges with `;`, `-e` scripts) or `sed Nq`. The files are read as one stream, so the
// bound holds whatever the file list expands to.
const readSed = (args) => {
    const read = sedArgs(args);
    if (read === undefined || read.scripts.length === 0 || read.scripts.some((script) => script?.literal !== true)) {
        return undefined;
    }
    const commands = read.scripts.flatMap((script) => script.text.split(/[;\n]/));
    // Without -n every line prints; only a lone quit (`sed 20q`) bounds that.
    const quit = commands.length === 1 ? /^\s*(\d+)q\s*$/.exec(commands[0]) : null;
    const lines = read.quiet ? commands.map(sedCommandLines) : [quit === null ? undefined : Number(quit[1])];
    if (lines.includes(undefined) || lines.every((entry) => entry === 0)) {
        return undefined;
    }
    const total = lines.reduce((sum, entry) => sum + entry, 0);
    return bound(total, INFINITE, read.files === 0);
};

const WC_LONG = new Set(["--lines", "--words", "--bytes", "--chars", "--max-line-length"]);

// `wc`: a line per listed file, a total past one, one line for stdin.
const readWc = (args) => {
    const flags = new Set(args.filter((word) => /^-[lwcmL]+$/.test(word.text) || WC_LONG.has(word.text)));
    const files = args.filter((word) => !flags.has(word));
    if (files.some((word) => !word.literal || (word.text.startsWith("-") && word.text !== "-"))) {
        return undefined;
    }
    return bound(files.length <= 1 ? 1 : files.length + 1, INFINITE, files.length === 0);
};

// Value-taking short flags of each search, and long flags of either whose value may be the next word; any other flag
// is read as a switch. A flag misread here can only misplace an operand, which the output's own size then checks.
const SEARCH_VALUED_SHORT = { rg: "ABCdEefgjMmrTt", grep: "ABCDdefm" };
const SEARCH_VALUED_LONG = new Set(
    "--after-context --before-context --context --max-count --regexp --file --glob --iglob --type --type-not --max-depth --include --exclude --exclude-dir".split(" "),
);

// A long flag at `index` as an entry `{ flag, value?, literal }`, with the words it used; undefined for a valued flag
// with no value.
const longFlag = (args, index) => {
    const word = args[index];
    const equals = word.text.indexOf("=");
    const flag = equals === -1 ? word.text : word.text.slice(0, equals);
    if (equals !== -1) {
        return { entries: [{ flag, value: word.text.slice(equals + 1), literal: word.literal }], used: 1 };
    }
    if (!SEARCH_VALUED_LONG.has(flag)) {
        return { entries: [{ flag, literal: word.literal }], used: 1 };
    }
    const taken = args[index + 1];
    return taken === undefined ? undefined : { entries: [{ flag, value: taken.text, literal: word.literal && taken.literal }], used: 2 };
};

// A short cluster at `index` letter by letter (`-nm3`, `-C 2`), the rest of it after a valued letter being its value.
const shortFlags = (args, index, valued) => {
    const word = args[index];
    const entries = [];
    for (let letter = 1; letter < word.text.length; letter += 1) {
        const flag = `-${word.text[letter]}`;
        if (!valued.includes(word.text[letter])) {
            entries.push({ flag, literal: word.literal });
            continue;
        }
        const rest = word.text.slice(letter + 1);
        const taken = rest === "" ? args[index + 1] : { text: rest, literal: word.literal };
        return taken === undefined ? undefined : { entries: [...entries, { flag, value: taken.text, literal: word.literal && taken.literal }], used: rest === "" ? 2 : 1 };
    }
    return { entries, used: 1 };
};

// A search's flags and operands, or undefined for a valued flag with no value.
const searchFlags = (args, valued) => {
    const flags = [];
    const operands = [];
    for (let index = 0; index < args.length; ) {
        const text = args[index].text;
        if (text === "--") {
            operands.push(...args.slice(index + 1));
            break;
        }
        const plain = !text.startsWith("-") || text === "-";
        const read = plain ? { entries: [], used: 1 } : text.startsWith("--") ? longFlag(args, index) : shortFlags(args, index, valued);
        if (read === undefined) {
            return undefined;
        }
        operands.push(...(plain ? [args[index]] : []));
        flags.push(...read.entries);
        index += read.used;
    }
    return { flags, operands };
};

const RECURSIVE = new Set(["-r", "-R", "--recursive", "--dereference-recursive"]);
const PATTERN_FLAGS = new Set(["-e", "--regexp", "-f", "--file"]);

// Lines of context a match brings with it; NaN for a count not read.
const contextLines = (flags) => {
    const valueOf = (...names) => {
        const value = flags.findLast((entry) => names.includes(entry.flag))?.value;
        return value === undefined ? 0 : /^\d+$/.test(value) ? Number(value) : Number.NaN;
    };
    const both = valueOf("-C", "--context");
    return Math.max(both, valueOf("-A", "--after-context")) + Math.max(both, valueOf("-B", "--before-context"));
};

// `rg`/`grep -m N`: N matches (and their context) per file, so over stdin a count of lines, over files a bound only the
// ceiling measures. Without -m a search of stdin only drops lines (context separators can double them).
const readSearch = (program, args, first) => {
    const parsed = searchFlags(args, SEARCH_VALUED_SHORT[program]);
    if (parsed === undefined || parsed.flags.some((entry) => !entry.literal)) {
        return undefined;
    }
    const patterned = parsed.flags.some((entry) => PATTERN_FLAGS.has(entry.flag));
    const paths = parsed.operands.length - (patterned ? 0 : 1);
    const stdin = !first && paths <= 0 && !(program === "grep" && parsed.flags.some((entry) => RECURSIVE.has(entry.flag)));
    const context = contextLines(parsed.flags);
    const max = parsed.flags.findLast((entry) => entry.flag === "-m" || entry.flag === "--max-count")?.value;
    if (Number.isNaN(context) || (max !== undefined && !/^\d+$/.test(max))) {
        return undefined;
    }
    if (max !== undefined) {
        return stdin ? bound(Number(max) * (context + 2), INFINITE, true) : bound(INFINITE, INFINITE, false);
    }
    return stdin ? { kind: "narrow", factor: context > 0 ? 2 : 1 } : undefined;
};

// `webq`/`fileq --budget N`: N tokens of page on stdout beside a capsule.
const readBudgeted = (args) => {
    const index = args.findIndex((word) => word.text === "--budget" || word.text.startsWith("--budget="));
    const word = args[index];
    const value = word?.text === "--budget" ? args[index + 1] : word === undefined ? undefined : { text: word.text.slice("--budget=".length), literal: word.literal };
    return value?.literal === true && /^\d+$/.test(value.text) ? bound(INFINITE, Number(value.text) * CHARS_PER_BUDGET_TOKEN + CAPSULE_CHARS, false) : undefined;
};

// `echo`/`printf` of literal words: at most a line per word and per newline in it.
const readEcho = (args) => {
    const lines = Math.max(1, args.reduce((sum, word) => sum + 1 + (word.text.match(/\n|\\n/g)?.length ?? 0), 0));
    return args.every((word) => word.literal) ? bound(lines, INFINITE, false) : undefined;
};

// `git log --oneline -N`: a line per commit. Only flags that keep it one line per commit are read.
const ONE_LINE_LOG_FLAG = /^--(?:oneline|no-decorate|decorate|first-parent|no-merges|merges|reverse|all|abbrev-commit|no-color|(?:author|since|until|after|before|grep|decorate|color)=.+)$/;
// The commit count of `git log`'s arguments after the verb, or undefined for none or a flag that could print more.
const logCommits = (args) => {
    let commits;
    for (let at = 0; at < args.length && args[at].text !== "--"; at += 1) {
        const { text, literal } = args[at];
        const counted = /^-(\d+)$/.exec(text) ?? /^--max-count=(\d+)$/.exec(text) ?? (text === "-n" ? /^(\d+)$/.exec(args[++at]?.text ?? "") : null);
        if (!literal || (counted === null && text.startsWith("-") && !ONE_LINE_LOG_FLAG.test(text))) {
            return undefined;
        }
        commits = counted === null ? commits : Number(counted[1]);
    }
    return commits;
};

const readGit = (args) => {
    let index = 0;
    while (args[index]?.text === "-C" || args[index]?.text === "--no-pager") {
        index += args[index].text === "-C" ? 2 : 1;
    }
    const commits = args[index]?.text === "log" && args.some((word) => word.text === "--oneline") ? logCommits(args.slice(index + 1)) : undefined;
    return commits === undefined ? undefined : bound(commits, INFINITE, false);
};

// A stage over stdin that never prints more lines than reach it, given flags only: an operand would be a file to read.
// `valuedShort` names the letters whose value may be the next word.
const narrowing =
    (valuedShort = "") =>
    (args, first) => {
        for (let index = 0; index < args.length; index += 1) {
            const text = args[index].text;
            if (first || !text.startsWith("-") || text === "-" || /^-o|^--output/.test(text)) {
                return undefined;
            }
            index += /^-[A-Za-z]$/.test(text) && valuedShort.includes(text[1]) ? 1 : 0;
        }
        return first ? undefined : NARROW;
    };

const silent = () => ({ kind: "silent" });

// Each program read here. A reader answers `bound` (`stdin`: whether it reads the pipe), `narrow` (reads the pipe,
// prints no more lines than reach it), `silent`, or undefined for a producer or a form not read.
const STAGE_READERS = new Map([
    ["head", (args, first) => readHeadTail("head", args, first)],
    ["tail", (args, first) => readHeadTail("tail", args, first)],
    ["sed", readSed],
    ["wc", readWc],
    ["rg", (args, first) => readSearch("rg", args, first)],
    ...["grep", "egrep", "fgrep"].map((name) => [name, (args, first) => readSearch("grep", args, first)]),
    ["git", readGit],
    ...["webq", "fileq"].map((name) => [name, readBudgeted]),
    ...["echo", "printf"].map((name) => [name, readEcho]),
    ["cut", narrowing("bcdf")],
    ["sort", narrowing("ktST")],
    ["uniq", narrowing("fsw")],
    ...["cat", "nl"].map((name) => [name, narrowing()]),
    ["tee", (_args, first) => (first ? undefined : NARROW)],
    ["set", (args) => (args.length > 0 ? silent() : undefined)],
    ["mkdir", (args) => (args.some((word) => /^-\w*v|^--verbose/.test(word.text)) ? undefined : silent())],
    ...[...SILENT_PROGRAMS].map((name) => [name, silent]),
]);

// One stage read, or false when a keyword makes the whole line one not read here.
const readStage = (stage, first) => {
    if (KEYWORDS.has(stage.words[0]?.text ?? "")) {
        return false;
    }
    const read = commandOf(stage.words);
    return read === undefined ? silent() : STAGE_READERS.get(read.program)?.(read.args, first);
};

// Where a stage's stdout goes: the pipe or screen (`shown`), a file (`file`), or elsewhere (`>&2`), not read here.
const stdoutOf = (stage) => {
    let to = "shown";
    for (const redirect of stage.redirects) {
        const out = redirect.op !== "<" && (redirect.fd === "" || redirect.fd === "1" || redirect.fd === "&");
        if (out) {
            to = redirect.dup === undefined ? "file" : redirect.dup === "1" ? to : "elsewhere";
        }
    }
    return to;
};

// The bound after one more stage: its own over files, the tighter of the two over the pipe, kept by a narrowing stage
// (scaled by its factor), lost to anything else.
const nextBound = (current, read, sole) => {
    if (read?.kind === "silent") {
        return sole ? SILENT : undefined;
    }
    if (read?.kind === "bound") {
        return read.stdin && current !== undefined ? { lines: Math.min(current.lines, read.bound.lines), chars: Math.min(current.chars, read.bound.chars) } : read.bound;
    }
    return read?.kind === "narrow" && current !== undefined ? { lines: current.lines * (read.factor ?? 1), chars: current.chars } : undefined;
};

// A pipeline's bound, SILENT, undefined for an unbounded one, or false to refuse the line.
const pipelineBound = (stages) => {
    let current;
    for (const [index, stage] of stages.entries()) {
        const read = readStage(stage, index === 0);
        const to = stdoutOf(stage);
        const last = index === stages.length - 1;
        if (read === false || to === "elsewhere" || (to === "file" && !last)) {
            return false;
        }
        current = to === "file" ? SILENT : nextBound(current, read, stages.length === 1);
    }
    return current;
};

// The output bound a command declares, `{ lines, chars }` (either infinite where only the ceiling measures it), or
// undefined when it declares none: a pipeline that is unbounded, a line not fully read, or nothing but silent steps.
export const declaredBound = (command) => {
    const tokens = tokensOf(String(command ?? "").trim());
    const pipelines = tokens === undefined ? undefined : pipelinesOf(tokens);
    const bounds = pipelines?.map(pipelineBound) ?? [];
    if (bounds.length === 0 || bounds.some((entry) => entry === undefined || entry === false) || bounds.every((entry) => entry === SILENT)) {
        return undefined;
    }
    return bounds.reduce((sum, entry) => ({ lines: sum.lines + entry.lines, chars: sum.chars + entry.chars }), { lines: 0, chars: 0 });
};

const lineCount = (raw) => (raw === "" ? 0 : raw.split("\n").length - (raw.endsWith("\n") ? 1 : 0));

// Whether the command bounds its own output: true when it declares a bound its output kept, false when its output
// broke the bound it declared (an earlier stage's stderr), undefined when it declares none.
export const selfBounded = (command, raw) => {
    const declared = declaredBound(command);
    if (declared === undefined) {
        return undefined;
    }
    return lineCount(raw) <= declared.lines + SLACK_LINES && raw.length <= declared.chars + SLACK_CHARS;
};

// FreeHand's `truncate_middle`: text over `limit` characters keeps the first and last half of the limit. Here each
// cut moves to the nearest line break within SNAP_CHARS, so no line is split unless one is that long. Undefined when it
// fits.
export const middleCut = (text, limit = CEILING_CHARS) => {
    if (text.length <= limit) {
        return undefined;
    }
    const half = Math.floor(limit / 2);
    const lastBreak = text.lastIndexOf("\n", half - 1);
    const headEnd = lastBreak !== -1 && half - lastBreak <= SNAP_CHARS ? lastBreak + 1 : half;
    const tailFrom = text.length - (limit - half);
    const nextBreak = text.indexOf("\n", tailFrom - 1);
    const tailStart = nextBreak !== -1 && nextBreak + 1 - tailFrom <= SNAP_CHARS ? nextBreak + 1 : tailFrom;
    const removed = text.slice(headEnd, tailStart);
    return { head: text.slice(0, headEnd), tail: text.slice(tailStart), chars: removed.length, lines: removed.split("\n").length - 1 };
};

// The cut text with its marker where the middle was, pointing at the retained whole when there is one.
export const withCutMarker = (cut, retained) => {
    const where = retained === undefined ? " …" : `: retrieve-output ${retained} [pattern] prints them …`;
    return `${cut.head}${cut.head.endsWith("\n") ? "" : "\n"}… ${cut.chars} chars (${cut.lines} lines) elided${where}\n${cut.tail}`;
};
