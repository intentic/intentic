// WHAT THE PROMPT TELLS A MODEL IT HAS, AND WHETHER TURNS USE IT. The mentions are read off the prompt text itself (the
// system prompt's guidance and each turn note), so a new tool, CLI or skill in the prompt is measured the day it ships:
// a `backticked` command or tool name, an `mcp__server__tool` name, a `name` skill. A use is a call of that tool, a shell
// command that runs that program (or program and subcommand), or a load of that skill.

// A program's name and a subcommand's, as a backticked command opens: `rg -n`, `agents show <handle>`, `secrets ask`.
// A first word with a path, a colon or a dot in it (`node:test`, `/tmp`, `.env`) is a value, not a program.
const WORD = /^[a-z][\w-]*$/u;
const TOOL_NAME = /^(?:[A-Z][a-z]+){2,}$/u;
// A tool's short name, as a prompt names one beside its server (`run_command`, `wait` tool): matched by suffix.
const SHORT_TOOL = /^[a-z]+(?:_[a-z]+)+$/u;
const NAMED_TOOL = /`([a-z][a-z_]*)` tool\b/gu;
const MCP = /\bmcp__([a-z0-9-]+)__([a-z0-9_]*)/gu;
const SKILL = /`([a-z0-9][\w:-]*)` skill/gu;
const SERVER = /`([a-z][\w-]*)` (?:server|tools)\b/gu;

/**
 * The things `text` names that a turn could use: `[{ id, kind, name }]`, `kind` one of tool, mcp, skill, command. A
 * backticked word counts as a command only where `isProgram(word)` says a program of that name is installed, since a
 * prompt backticks values and placeholders too.
 */
export const mentionsIn = (text, isProgram = () => true) => {
    const found = new Map();
    const add = (kind, name) => found.set(`${kind}:${name}`, { id: `${kind}:${name}`, kind, name });
    for (const [, server, tool] of text.matchAll(MCP)) {
        add("mcp", server);
        if (tool !== "") {
            add("tool", `mcp__${server}__${tool}`);
        }
    }
    for (const [, skill] of text.matchAll(SKILL)) {
        add("skill", skill);
    }
    for (const [, server] of text.matchAll(SERVER)) {
        add("mcp", server);
    }
    for (const [, tool] of text.matchAll(NAMED_TOOL)) {
        add("tool", tool);
    }
    for (const match of text.matchAll(/`([^`\n]{1,80})`/gu)) {
        const trimmed = match[1].trim();
        // `name` skill, `name` server: named above as what it is, not a command of that name.
        if (/^ (?:skill|server|tools?)\b/u.test(text.slice(match.index + match[0].length, match.index + match[0].length + 8))) {
            continue;
        }
        if (TOOL_NAME.test(trimmed) || SHORT_TOOL.test(trimmed)) {
            add("tool", trimmed);
            continue;
        }
        const [program, sub] = trimmed.split(/\s+/u);
        if (WORD.test(program) && !program.startsWith("mcp__") && isProgram(program)) {
            add("command", sub !== undefined && WORD.test(sub) ? `${program} ${sub}` : program);
        }
    }
    return [...found.values()];
};

// A command as what it runs: heredoc bodies and quoted strings removed, so a script or a search that only names `tsc`
// or `oxlint` is not read as running it.
export const runnable = (command) =>
    String(command ?? "")
        .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/gu, " ")
        .replace(/'[^'\n]*'|"(?:[^"\\\n]|\\.)*"/gu, " ");

// Wrappers that run the program after them.
const WRAPPERS = new Set(["sudo", "nice", "timeout", "env", "time", "exec", "nohup", "setsid", "xargs", "quiet", "base"]);

/** The programs a shell command runs, each as `program` and `program subcommand`. */
export const commandWords = (command) => {
    const words = new Set();
    for (const segment of runnable(command).split(/[;&|\n(]+|\$\(|`/u)) {
        const tokens = segment
            .trim()
            .split(/\s+/u)
            .filter((token) => !/^[A-Z_][A-Z0-9_]*=/u.test(token));
        let at = 0;
        while (at < tokens.length && (WRAPPERS.has(tokens[at]) || /^-|^\d+$/u.test(tokens[at]))) {
            // `base run x` and `quiet -- x` are themselves mentioned programs: keep them, then read what they run.
            if (tokens[at] === "base" || tokens[at] === "quiet") {
                words.add(tokens[at]);
                words.add(`${tokens[at]} ${tokens[at + 1] ?? ""}`.trim());
            }
            at += 1;
        }
        const program = tokens[at]?.split("/").at(-1);
        if (program === undefined || !/^[a-z][\w.-]*$/u.test(program)) {
            continue;
        }
        words.add(program);
        const sub = tokens[at + 1];
        if (sub !== undefined && /^[a-z][\w-]*$/u.test(sub)) {
            words.add(`${program} ${sub}`);
        }
    }
    return words;
};

/** What one call used, as the keys `used` matches mentions against. `call`: `{ name, command, skill, file }`. */
export const usesOf = (call) => {
    const uses = new Set([`tool:${call.name}`]);
    const server = /^mcp__([a-z0-9-]+)__/u.exec(call.name ?? "")?.[1];
    if (server !== undefined) {
        uses.add(`mcp:${server}`);
    }
    if (call.command !== undefined) {
        for (const word of commandWords(call.command)) {
            uses.add(`command:${word}`);
        }
    }
    const skill = call.skill ?? /\/skills\/([\w:-]+)\/SKILL\.md/u.exec(`${call.file ?? ""} ${call.command ?? ""}`)?.[1];
    if (skill !== undefined) {
        uses.add(`skill:${skill}`);
    }
    return uses;
};

/** Whether a turn's uses include a mention: its own key, or a tool by its short name (`wait` → `mcp__subagents__wait`). */
export const used = (mention, uses) => uses.has(mention.id) || (mention.kind === "tool" && [...uses].some((use) => use.startsWith("tool:") && use.endsWith(`__${mention.name}`)));
