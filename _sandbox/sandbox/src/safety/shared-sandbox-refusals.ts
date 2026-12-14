import path from "node:path";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { tokenize } from "./shell-words.js";
import { BUILTIN_SKILLS_ROOT } from "../store/loaded-skills.js";
import { AGENT_HOME } from "../workload/domain/agent-domain.js";
import type { GuardOutcome } from "../guard/command-guard.js";

// Two commands refused outright, ahead of the safety tiers and with no card, on every runtime the turn's command gate
// serves (command-guard.ts consult), because each harms the other conversations sharing this sandbox rather than the one
// that runs it. Until 2026-12-04 both were only sentences in the system prompt (guidance `walks` and `underfoot`).
//
// A walk of `/`, `/history` or a home directory. `/history/worktrees` holds every conversation's checkout, tens of
// gigabytes: one `find /` read 3.2 GB in two minutes and stalled the machine (2026-10-21), and transcripts since 11-15
// still show one in about one conversation in twenty, most of them `find / -maxdepth 6 … -name SKILL.md`, an agent
// hunting a skill's file it was not told the path of, so the refusal names the one folder every skill reads from
// (store/skills/home-skill-links.ts). A shallow look (`ls /`, `find / -maxdepth 2`) lists names, never a tree, and
// goes through, as does any walk under a named folder.
//
// A `git stash` that changes the stash. Every checkout of a repository shares one `refs/stash`, so a pop or apply can
// bring back another conversation's work: in the shinobi-society audit (2026-11-17) one popped 106 files of another
// conversation's into its own tree. The git shim (bin/guard-shims/git) is the narrower net under this for whatever
// reaches git past the gate (a script, a person's terminal): a pop, apply or drop there takes only an entry made on the
// checkout's own branch, and clear is refused. Here it is the plain rule the prompt stated: list, show and create, which
// leave the stack alone, go through, and nothing else does.
//
// A third, asked only of a turn in its own checkout while the sandbox runs hands-off (TurnPolicy.handsOff): a `git push`.
// Such a sandbox lands, versions and backs up finished work itself, for people who never push, so a push from a
// conversation's own branch puts work on the remote before anyone accepted it. The main tree is where a turn the sandbox
// handed a backup problem to works, and pushes; a person's terminal never meets this gate; the git shim
// (bin/guard-shims/git) refuses the same push to whatever reaches git past it in a turn's shell.
//
// Read off the words a shell would run (safety/shell-words.ts): a walk, a stash or a push quoted as an argument, in a
// heredoc or behind `echo` is not one, while one behind `sudo`, `nice`, `timeout`, `bash -c '…'`, `eval`, inside
// `( … )` or `$( … )`, or after a `cd /` in the same command is.

const WORKTREES = `${HISTORY_ROOT}/worktrees`;

// The homes an agent's shell may have: the sandbox's own user's, and the agent domain's (and the folder holding it).
const HOMES: ReadonlySet<string> = new Set(["/root", AGENT_HOME, path.posix.dirname(AGENT_HOME)]);
// What `~`, `$HOME` and a bare `cd` stand for. Whichever home a shell has, every home is a root here, so either reads
// the same.
const HOME = "/root";

// Down to this depth a walk lists names rather than reading a tree: `find / -maxdepth 2` reaches /history/worktrees
// but not into any checkout under it.
const BOUNDED_DEPTH = 2;

export type WalkedRoot = "filesystem" | "history" | "home";

export type SharedHazard =
    // `path` as the command spelled it (`.` when the program walks its working directory by default); `resolved` is
    // where it points.
    | { readonly kind: "walk"; readonly program: string; readonly path: string; readonly resolved: string; readonly root: WalkedRoot }
    // `command` is the stash invocation as it reads (`git stash`, `git stash pop`); `action` what it does (`push` for
    // a bare `git stash` or one with only options).
    | { readonly kind: "stash"; readonly command: string; readonly action: string }
    // Only where the search was asked to look for one (HazardScope.push).
    | { readonly kind: "push" };

// What a search looks for beyond the walk and the stash every turn is refused: a `git push`, for a turn in its own
// checkout of a hands-off sandbox.
export interface HazardScope {
    readonly push: boolean;
}

const EVERY_TURN: HazardScope = { push: false };

const rootOf = (resolved: string): WalkedRoot | undefined => {
    if (resolved === "/") {
        return "filesystem";
    }
    if (resolved === HISTORY_ROOT || resolved === WORKTREES) {
        return "history";
    }
    return HOMES.has(resolved) ? "home" : undefined;
};

const HOME_PREFIX = /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/;
const GLOB = /[*?[{]/;

// Where a path argument points, as the shell expands it and the walker reads it; undefined where that cannot be known
// from the text (another variable, a substitution, a relative path with no working directory to read it from). A glob
// walks every folder it expands to, so it is read as the folder it expands in: `/*` is `/`, `/history/*` is `/history`.
const resolvedPath = (word: string, cwd: string | undefined): string | undefined => {
    const spelled = word.replace(HOME_PREFIX, HOME);
    if (/[$`]/.test(spelled)) {
        return undefined;
    }
    const parts = spelled.split("/");
    const globbed = parts.findIndex((part) => GLOB.test(part));
    const fixed = globbed === -1 ? spelled : parts.slice(0, globbed).join("/") || (spelled.startsWith("/") ? "/" : ".");
    if (path.posix.isAbsolute(fixed)) {
        return path.posix.resolve(fixed);
    }
    return cwd === undefined || !path.posix.isAbsolute(cwd) ? undefined : path.posix.resolve(cwd, fixed);
};

// Where a `cd` leaves the shell: home with no argument, unknown for `cd -`, a glob or a variable.
const changedDir = (args: readonly string[], cwd: string | undefined): string | undefined => {
    const target = args.find((arg) => arg === "-" || !arg.startsWith("-"));
    if (target === undefined) {
        return HOME;
    }
    return target === "-" || GLOB.test(target) ? undefined : resolvedPath(target, cwd);
};

// One program's option grammar, enough to tell its operands from its options' values: the short options and the long
// ones that take a value, and the options past which the rest of the words are another program's (fd's `--exec`).
interface Grammar {
    readonly short: string;
    readonly long: ReadonlySet<string>;
    readonly stop?: ReadonlySet<string>;
}

interface Parsed {
    readonly operands: readonly string[];
    // Every option by the name it was given under, each value it was given (an empty one for a flag).
    readonly options: ReadonlyMap<string, readonly string[]>;
}

// One option word read: how many words it took, and whether the program's own words end at it.
interface Step {
    readonly taken: number;
    readonly stop: boolean;
}

type Setter = (name: string, value: string) => void;

// `--name=value`, `--name value` for one that takes a value, else a flag.
const longOption = (arg: string, next: string | undefined, grammar: Grammar, set: Setter): Step => {
    const [name = "", ...value] = arg.slice(2).split("=");
    if (grammar.stop?.has(name) === true) {
        return { taken: 1, stop: true };
    }
    if (value.length > 0) {
        set(name, value.join("="));
        return { taken: 1, stop: false };
    }
    if (grammar.long.has(name)) {
        set(name, next ?? "");
        return { taken: 2, stop: false };
    }
    set(name, "");
    return { taken: 1, stop: false };
};

// A cluster of short ones split (`-hd1` is `-h -d 1`): the first that takes a value takes the rest of the cluster,
// or the next word when none is left.
const shortCluster = (arg: string, next: string | undefined, grammar: Grammar, set: Setter): Step => {
    for (let at = 1; at < arg.length; at += 1) {
        const flag = arg.charAt(at);
        if (grammar.stop?.has(flag) === true) {
            return { taken: 1, stop: true };
        }
        if (!grammar.short.includes(flag)) {
            set(flag, "");
            continue;
        }
        const attached = arg.slice(at + 1);
        set(flag, attached === "" ? (next ?? "") : attached);
        return { taken: attached === "" ? 2 : 1, stop: false };
    }
    return { taken: 1, stop: false };
};

// Options read as getopt reads them; a bare `-` is an operand, and past `--` every word is one.
const parseOptions = (args: readonly string[], grammar: Grammar): Parsed => {
    const operands: string[] = [];
    const options = new Map<string, string[]>();
    const set: Setter = (name, value) => {
        options.set(name, [...(options.get(name) ?? []), value]);
    };
    let index = 0;
    while (index < args.length) {
        const arg = args[index] ?? "";
        if (arg === "--") {
            operands.push(...args.slice(index + 1));
            break;
        }
        if (!arg.startsWith("-") || arg === "-") {
            operands.push(arg);
            index += 1;
            continue;
        }
        const step = (arg.startsWith("--") ? longOption : shortCluster)(arg, args[index + 1], grammar, set);
        if (step.stop) {
            break;
        }
        index += step.taken;
    }
    return { operands, options };
};

const given = (parsed: Parsed, ...names: string[]): boolean => names.some((name) => parsed.options.has(name));
const valueOf = (parsed: Parsed, ...names: string[]): string | undefined => names.map((name) => parsed.options.get(name)?.at(-1)).find((value) => value !== undefined);
const shallow = (depth: string | undefined): boolean => depth !== undefined && /^\d+$/.test(depth) && Number(depth) <= BOUNDED_DEPTH;

// What one invocation walks: its paths as spelled, whether a depth limit keeps it shallow, and the folder its relative
// paths are read from where the program takes one of its own (fd's `--base-directory`).
interface Walk {
    readonly paths: readonly string[];
    readonly shallow: boolean;
    readonly base?: string;
}

// `piped`: the invocation reads a pipe, which may hand it its operands (`… | xargs du -sh`, the xargs read off by the
// tokenizer) or be what it searches (`… | rg x`), so the working directory is not assumed to be what it walks.
type WalkReader = (args: readonly string[], piped: boolean) => Walk | undefined;

const orHere = (paths: readonly string[], piped: boolean): readonly string[] => (paths.length > 0 || piped ? paths : ["."]);

const FIND_GLOBAL = /^-(?:[HLP]|O\d*)$/;
const FIND_EXPRESSION = /^[-(!),]/;

const findWalk: WalkReader = (args, piped) => {
    let index = 0;
    while (index < args.length) {
        const arg = args[index] ?? "";
        if (arg === "-D") {
            index += 2;
        } else if (FIND_GLOBAL.test(arg)) {
            index += 1;
        } else {
            break;
        }
    }
    const starts: string[] = [];
    for (let start = args[index]; start !== undefined && !FIND_EXPRESSION.test(start); start = args[index]) {
        starts.push(start);
        index += 1;
    }
    const expression = args.slice(index);
    const limit = expression.indexOf("-maxdepth");
    return { paths: orHere(starts, piped), shallow: limit !== -1 && shallow(expression[limit + 1]) };
};

const DU: Grammar = { short: "dBtX", long: new Set(["max-depth", "block-size", "threshold", "exclude", "exclude-from", "files0-from", "time-style"]) };

// du reads the whole tree whatever depth it prints, so no depth keeps it shallow.
const duWalk: WalkReader = (args, piped) => ({ paths: orHere(parseOptions(args, DU).operands, piped), shallow: false });

const RG: Grammar = {
    short: "ABCdeEfgjMmrtT",
    long: new Set([
        "after-context", "before-context", "context", "max-depth", "maxdepth", "regexp", "encoding", "file", "glob", "iglob",
        "threads", "max-columns", "max-count", "replace", "type", "type-not", "type-add", "type-clear", "ignore-file",
        "max-filesize", "path-separator", "pre", "pre-glob", "sort", "sortr", "colors", "color", "context-separator",
        "field-context-separator", "field-match-separator", "dfa-size-limit", "regex-size-limit", "engine", "hostname-bin",
        "hyperlink-format", "generate",
    ]),
};

const rgWalk: WalkReader = (args, piped) => {
    const parsed = parseOptions(args, RG);
    if (given(parsed, "help", "version", "type-list", "generate")) {
        return undefined;
    }
    // A pattern given by option, or none wanted (`--files`), leaves every operand a path.
    const patterned = given(parsed, "e", "regexp", "f", "file", "files");
    if (!patterned && parsed.operands.length === 0) {
        return undefined;
    }
    const paths = patterned ? parsed.operands : parsed.operands.slice(1);
    return { paths: orHere(paths, piped), shallow: shallow(valueOf(parsed, "d", "max-depth", "maxdepth")) };
};

const GREP: Grammar = {
    short: "efmABCdD",
    long: new Set([
        "regexp", "file", "max-count", "after-context", "before-context", "context", "directories", "devices", "include",
        "exclude", "exclude-dir", "exclude-from", "label", "binary-files", "group-separator",
    ]),
};

// Only a recursive grep walks; it has no depth limit.
const grepWalk: WalkReader = (args, piped) => {
    const parsed = parseOptions(args, GREP);
    const recursive = given(parsed, "r", "R", "recursive", "dereference-recursive") || valueOf(parsed, "d", "directories") === "recurse";
    if (!recursive || given(parsed, "help", "version")) {
        return undefined;
    }
    const paths = given(parsed, "e", "regexp", "f", "file") ? parsed.operands : parsed.operands.slice(1);
    return { paths: orHere(paths, piped), shallow: false };
};

const FD: Grammar = {
    short: "dteEjSoc",
    long: new Set([
        "max-depth", "maxdepth", "min-depth", "exact-depth", "type", "extension", "exclude", "threads", "size",
        "changed-within", "changed-before", "change-newer-than", "change-older-than", "newer", "older", "owner",
        "max-results", "base-directory", "search-path", "path-separator", "color", "ignore-file", "batch-size", "format",
    ]),
    stop: new Set(["x", "X", "exec", "exec-batch"]),
};

const fdWalk: WalkReader = (args, piped) => {
    const parsed = parseOptions(args, FD);
    if (given(parsed, "help", "version")) {
        return undefined;
    }
    const paths = [...parsed.operands.slice(1), ...(parsed.options.get("search-path") ?? [])];
    const walk: Walk = { paths: orHere(paths, piped), shallow: shallow(valueOf(parsed, "d", "max-depth", "maxdepth", "exact-depth")) };
    const base = valueOf(parsed, "base-directory");
    return base === undefined ? walk : { ...walk, base };
};

const TREE: Grammar = { short: "LPIoHT", long: new Set(["charset", "filelimit", "timefmt", "sort"]) };

const treeWalk: WalkReader = (args, piped) => {
    const parsed = parseOptions(args, TREE);
    return given(parsed, "help", "version") ? undefined : { paths: orHere(parsed.operands, piped), shallow: shallow(valueOf(parsed, "L")) };
};

const LS: Grammar = {
    short: "ITw",
    long: new Set(["hide", "ignore", "block-size", "format", "sort", "time", "time-style", "width", "tabsize", "quoting-style", "indicator-style"]),
};

// Only `ls -R` walks.
const lsWalk: WalkReader = (args, piped) => {
    const parsed = parseOptions(args, LS);
    return given(parsed, "R", "recursive") ? { paths: orHere(parsed.operands, piped), shallow: false } : undefined;
};

const WALKERS: ReadonlyMap<string, WalkReader> = new Map([
    ["find", findWalk],
    ["du", duWalk],
    ["rg", rgWalk],
    ["grep", grepWalk],
    ["egrep", grepWalk],
    ["fgrep", grepWalk],
    ["fd", fdWalk],
    ["fdfind", fdWalk],
    ["tree", treeWalk],
    ["ls", lsWalk],
]);

// Shells, whose `-c` word is a command of its own.
const SHELLS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);

// Programs that run the rest of their words as a command, after options of their own this does not learn one by one:
// the command is the first word that names a program read here, or a word that is a whole command line (`watch 'du
// -sh /'`). The tokenizer already reads off the common ones when they stand bare; these catch them with options left
// over (`timeout -s KILL 60 …`) and the rest. `quiet` and `base` are this sandbox's own (`quiet -- <cmd>`,
// `base run <cmd>`).
const RUNNERS: ReadonlySet<string> = new Set([
    "sudo", "doas", "env", "nice", "ionice", "nohup", "time", "timeout", "stdbuf", "chrt", "taskset", "setsid", "unbuffer",
    "watch", "flock", "strace", "xargs", "command", "exec", "quiet", "base",
]);

const NAMED: ReadonlySet<string> = new Set([...WALKERS.keys(), ...SHELLS, ...RUNNERS, "su", "eval", "git"]);

// `bash -lc '…'` and friends nest this deep at most before the rest is left alone.
const NESTING_LIMIT = 4;

const programOf = (word: string | undefined): string => path.posix.basename(word ?? "");

// The command a shell's `-c` names: the first operand after an option cluster holding `c`.
const shellScript = (args: readonly string[]): string | undefined => {
    let commanded = false;
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index] ?? "";
        if (/^[-+][oO]$/.test(arg)) {
            index += 1;
        } else if (/^[-+][a-zA-Z]+$/.test(arg)) {
            commanded ||= arg.startsWith("-") && arg.includes("c");
        } else if (!arg.startsWith("--")) {
            return commanded ? arg : undefined;
        }
    }
    return undefined;
};

const suScript = (args: readonly string[]): string | undefined => {
    const long = args.find((arg) => arg.startsWith("--command="));
    if (long !== undefined) {
        return long.slice("--command=".length);
    }
    const at = args.findIndex((arg) => arg === "-c" || arg === "--command");
    return at === -1 ? undefined : args[at + 1];
};

// git's own options before its verb, the ones naming a value as the next word.
const GIT_VALUED: ReadonlySet<string> = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env"]);
// The stash verbs that leave the stack as it is.
const STASH_READS: ReadonlySet<string> = new Set(["list", "show", "create"]);

// A push, but not one asking only for its help.
const pushOf = (rest: readonly string[], scope: HazardScope): SharedHazard | undefined =>
    scope.push && !rest.some((arg) => arg === "-h" || arg === "--help") ? { kind: "push" } : undefined;

const gitHazard = (args: readonly string[], scope: HazardScope): SharedHazard | undefined => {
    let index = 0;
    for (let option = args[index]; option?.startsWith("-") === true; option = args[index]) {
        index += GIT_VALUED.has(option) ? 2 : 1;
    }
    if (args[index] === "push") {
        return pushOf(args.slice(index + 1), scope);
    }
    if (args[index] !== "stash") {
        return undefined;
    }
    const verb = args[index + 1];
    if (verb === "-h" || verb === "--help" || (verb !== undefined && STASH_READS.has(verb))) {
        return undefined;
    }
    // Bare, or with only options, `git stash` is a push.
    const action = verb === undefined || verb.startsWith("-") ? "push" : verb;
    return { kind: "stash", command: verb === undefined ? "git stash" : `git stash ${verb}`, action };
};

const walkOf = (program: string, walk: Walk, cwd: string | undefined): SharedHazard | undefined => {
    if (walk.shallow) {
        return undefined;
    }
    const from = walk.base === undefined ? cwd : resolvedPath(walk.base, cwd);
    for (const spelled of walk.paths) {
        const resolved = resolvedPath(spelled, from);
        const root = resolved === undefined ? undefined : rootOf(resolved);
        if (resolved !== undefined && root !== undefined) {
            return { kind: "walk", program, path: spelled, resolved, root };
        }
    }
    return undefined;
};

// The rest of a runner's words, read for the command it runs.
const runnersCommand = (words: readonly string[], cwd: string | undefined, piped: boolean, nesting: number, scope: HazardScope): SharedHazard | undefined => {
    for (let index = 0; index < words.length; index += 1) {
        const word = words[index] ?? "";
        if (/\s/.test(word)) {
            const found = commandHazard(word, cwd, nesting + 1, scope);
            if (found !== undefined) {
                return found;
            }
        } else if (NAMED.has(programOf(word))) {
            return invocationHazard(words.slice(index), cwd, piped, nesting + 1, scope);
        }
    }
    return undefined;
};

function invocationHazard(words: readonly string[], cwd: string | undefined, piped: boolean, nesting: number, scope: HazardScope): SharedHazard | undefined {
    if (nesting > NESTING_LIMIT) {
        return undefined;
    }
    const first = words[0] ?? "";
    const program = programOf(first);
    const args = words.slice(1);
    // `command -v find` names a program rather than running it; so does what the tokenizer leaves of it.
    if ((program === "command" && /^-[vV]$/.test(args[0] ?? "")) || /^-[vV]$/.test(first)) {
        return undefined;
    }
    // A prefix's options the tokenizer left behind when it read the prefix off (`sudo -u x …`, `nice -n 10 …`).
    if (first.startsWith("-")) {
        return runnersCommand(words, cwd, piped, nesting, scope);
    }
    if (RUNNERS.has(program)) {
        return runnersCommand(args, cwd, piped, nesting, scope);
    }
    if (SHELLS.has(program) || program === "su") {
        const script = program === "su" ? suScript(args) : shellScript(args);
        return script === undefined ? undefined : commandHazard(script, cwd, nesting + 1, scope);
    }
    if (program === "eval") {
        return commandHazard(args.join(" "), cwd, nesting + 1, scope);
    }
    if (program === "git") {
        return gitHazard(args, scope);
    }
    const walk = WALKERS.get(program)?.(args, piped);
    return walk === undefined ? undefined : walkOf(program, walk, cwd);
}

function commandHazard(command: string, cwd: string | undefined, nesting: number, scope: HazardScope): SharedHazard | undefined {
    if (nesting > NESTING_LIMIT) {
        return undefined;
    }
    // Where the shell stands at each `( … )` depth: a `cd` inside a group or a substitution ends with it.
    const where: (string | undefined)[] = [cwd];
    let piped = false;
    for (const segment of tokenize(command)) {
        while (where.length > segment.depth + 1) {
            where.pop();
        }
        while (where.length < segment.depth + 1) {
            where.push(where.at(-1));
        }
        const top = where.length - 1;
        const program = programOf(segment.words[0]);
        if (program === "cd" || program === "pushd") {
            where[top] = changedDir(segment.words.slice(1), where[top]);
        } else if (program === "popd") {
            where[top] = undefined;
        } else {
            const found = invocationHazard(segment.words, where[top], piped, nesting, scope);
            if (found !== undefined) {
                return found;
            }
        }
        piped = segment.next === "|";
    }
    return undefined;
}

/**
 * The first walk of a shared root or change to the shared stash `command` makes, run from `cwd`, else undefined; with
 * `scope.push`, a `git push` too.
 */
export const sharedHazardOf = (command: string, cwd?: string, scope: HazardScope = EVERY_TURN): SharedHazard | undefined => commandHazard(command, cwd, 0, scope);

const WALKED = {
    filesystem: () => "the whole filesystem",
    history: (resolved) => `\`${resolved}\``,
    home: () => "the home directory",
} satisfies Record<WalkedRoot, (resolved: string) => string>;

const WHY = {
    filesystem: `\`${WORKTREES}\` holds every conversation's checkout, tens of gigabytes, and one such walk read 3.2 GB in two minutes and stalled every session on the machine.`,
    history: `\`${WORKTREES}\` holds every conversation's checkout, tens of gigabytes, and one such walk read 3.2 GB in two minutes and stalled every session on the machine.`,
    home: "The home directory holds gigabytes of toolchain caches and package stores, and a walk of it slows every session on the machine.",
} satisfies Record<WalkedRoot, string>;

/** What a refused walk is told: why, and where to look instead. */
export const walkRefusal = (hazard: Extract<SharedHazard, { kind: "walk" }>): string =>
    [
        `Refused: \`${hazard.program} ${hazard.path}\` walks ${WALKED[hazard.root](hazard.resolved)}.`,
        WHY[hazard.root],
        `Look somewhere bounded instead: \`rg --files ${WORKSPACE_ROOT} | rg <name>\` for a file in this workspace;`,
        `every skill's file is \`${BUILTIN_SKILLS_ROOT}/<name>/SKILL.md\`, this workspace's own included;`,
        `another conversation's work is \`agents find '<text>'\` and \`agents show <handle>\`.`,
        `A shallow look (\`ls /\`, \`find / -maxdepth ${BOUNDED_DEPTH}\`) and a walk under a named folder (${WORKSPACE_ROOT}, /tmp, /usr) are fine.`,
    ].join(" ");

/** What a refused stash is told: why, and the patch to save instead. */
export const stashRefusal = (hazard: Extract<SharedHazard, { kind: "stash" }>): string =>
    [
        `Refused: \`${hazard.command}\` changes the stash, and every conversation's checkout of a repository shares that one stash (\`refs/stash\` in the common git dir):`,
        "a push lands on top of other conversations' entries, a pop or apply can bring back another conversation's work, and a drop or clear deletes it.",
        "Save a patch instead: `git diff HEAD > /tmp/<name>.patch` (staged changes included), and `git apply /tmp/<name>.patch` to bring it back.",
        "To run something on the commit your work started from, `base run <command>` does it beside your tree without touching it.",
        "`git stash list` and `git stash show` are fine.",
    ].join(" ");

/** What a refused push is told: why, and where the backup stands instead. The git shim says the same in its own words. */
export const HANDS_OFF_PUSH_REFUSAL = [
    "Refused: `git push` from your own checkout. This sandbox runs hands-off and backs up by itself when your turn ends;",
    "pushing from your branch would put work on the remote before it is accepted.",
    "Do not look for another way to push: say it happens as your turn ends.",
    "`backup status` shows where things stand.",
].join(" ");

const refusalOf = (hazard: SharedHazard): string => {
    switch (hazard.kind) {
        case "walk":
            return walkRefusal(hazard);
        case "stash":
            return stashRefusal(hazard);
        case "push":
            return HANDS_OFF_PUSH_REFUSAL;
    }
};

/**
 * A refusal for a shell command that walks a shared root or changes the shared stash, else undefined; with
 * `scope.push` (a turn in its own checkout of a hands-off sandbox), for a `git push` too.
 */
export const sharedSandboxOutcome = (command: string, cwd: string | undefined, scope: HazardScope = EVERY_TURN): GuardOutcome | undefined => {
    const hazard = sharedHazardOf(command, cwd, scope);
    return hazard === undefined ? undefined : { allow: false, reason: refusalOf(hazard) };
};
