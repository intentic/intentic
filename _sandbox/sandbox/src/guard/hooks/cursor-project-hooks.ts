import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import type { SettingsHook } from "@intentic/sandbox-contract/schemas/approvals";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { z } from "zod";
import { opt } from "../../opt.js";
import { undefinedIfCliSeesNothing } from "./frontmatter-hooks.js";
import { canonical, uniqueScripts } from "./named-scripts.js";
import { cursorProjectServers } from "./project-servers.js";
import { type HookPlace, type HookSet, projectSettingsRows, scriptsNamed } from "./settings-hooks.js";

/* WHAT CURSOR RUNS WITH A PROJECT'S SETTINGS (settingSources "project", runtimes/cursor/cursor-agent.ts): the hooks of the
 * project's own .cursor/hooks.json and of the Claude Code settings Cursor reads beside it, .claude/settings.json and
 * .claude/settings.local.json, all from the turn's working directory, and the MCP servers of .cursor/mcp.json
 * (project-servers.ts). Cursor runs each one itself, outside the daemon's gate, so they are held to the rule Claude Code's
 * are (settings-hooks.ts, hook-approvals.ts): they load only once the owner approves that exact set, pinned by a digest
 * over every declaration and the bytes of every script one names by an existing path, in the same ledger and under the same
 * cards. Its own key leads the digest, so the Claude files read here
 * are a separate approval from the set Claude Code loads, which reads another set of files. Read over-wide rather than
 * short: Cursor reads its hooks.json as JSON with comments stripped and the Claude files as strict JSON, so each file is
 * read both ways, and one that reads neither way is pinned by its bytes, since a later Cursor might read it. */

const CURSOR_FILE = ".cursor/hooks.json";
const CLAUDE_SETTINGS = ".claude/settings.json";
const CLAUDE_LOCAL = ".claude/settings.local.json";

// How a hook's file is spelled on the card and in the digest, the same whichever worktree the turn ran in.
const spelledIn = (rel: string): string => `$CLAUDE_PROJECT_DIR/${rel}`;

const NOT_JSON: unique symbol = Symbol("not JSON");

// Cursor's own reading of its hooks.json: line and block comments cut, wherever they fall, then strict JSON.
const commentsCut = (text: string): string => text.replaceAll(/\/\/.*$/gmu, "").replaceAll(/\/\*[\s\S]*?\*\//gu, "");

// One file's hooks as each reading takes them: one per distinct reading, none for a file that is absent or empty, and
// `unread` for one with text neither reading takes.
interface FileHooks {
    readonly hooks: readonly JsonValue[];
    readonly unread?: string;
}

// A file's top-level `hooks`, whatever shape it has; null where it declares none.
const HoldsHooksSchema = z.object({ hooks: z.json() });

const hooksOf = async (file: string): Promise<FileHooks> => {
    // A file Cursor would find nothing in (absent, a folder) is no hooks; any other failure to read it is an error, never an
    // empty set Cursor might disagree with.
    const text = await readFile(file, "utf8").catch(undefinedIfCliSeesNothing);
    if (text === undefined || text.trim() === "") {
        return { hooks: [] };
    }
    const readings = [parseJsonOr(commentsCut(text), NOT_JSON), parseJsonOr(text, NOT_JSON)].filter((value) => value !== NOT_JSON);
    if (readings.length === 0) {
        return { hooks: [], unread: createHash("sha256").update(text).digest("hex") };
    }
    const hooks: JsonValue[] = readings.map((value) => HoldsHooksSchema.safeParse(value).data?.hooks ?? null);
    return { hooks: [...new Map(hooks.map((value) => [JSON.stringify(canonical(value)), value])).values()] };
};

// A hook as the script scan reads it: Cursor sets CURSOR_PROJECT_DIR beside CLAUDE_PROJECT_DIR, the one the scan resolves.
const scanned = (hooks: JsonValue): JsonValue => parseJsonOr(JSON.stringify(hooks).replaceAll(/\$\{CURSOR_PROJECT_DIR\}|\$CURSOR_PROJECT_DIR\b/gu, "$$CLAUDE_PROJECT_DIR"), null);

const CursorEventsSchema = z.record(z.string(), z.json());
const CursorEntriesSchema = z.array(z.json());
const CursorHookSchema = z.object({
    command: z.string().min(1).optional().catch(undefined),
    prompt: z.string().min(1).optional().catch(undefined),
    type: z.string().min(1).optional().catch(undefined),
    matcher: z.string().min(1).optional().catch(undefined),
});

// The rows Cursor's own file declares: each event a flat list of hooks, a command or a prompt. A piece of unexpected
// shape is a row of its raw JSON rather than nothing, since Cursor may still run it.
const cursorRows = (hooks: JsonValue): SettingsHook[] => {
    const where = { source: "project" as const, declaredIn: spelledIn(CURSOR_FILE) };
    const raw = (event: string, value: JsonValue): SettingsHook => ({ ...where, event, type: "unknown", run: JSON.stringify(canonical(value)) });
    if (hooks === null) {
        return [];
    }
    const events = CursorEventsSchema.safeParse(hooks);
    if (!events.success) {
        return [raw("*", hooks)];
    }
    return Object.entries(events.data).flatMap(([event, listed]) => {
        const entries = CursorEntriesSchema.safeParse(listed);
        if (!entries.success) {
            return [raw(event, listed)];
        }
        return entries.data.map((entry): SettingsHook => {
            const hook = CursorHookSchema.safeParse(entry).data;
            const run = hook?.command ?? hook?.prompt;
            if (hook === undefined || run === undefined) {
                return raw(event, entry);
            }
            return { ...where, event, ...opt("matcher", hook.matcher), type: hook.type ?? (hook.command === undefined ? "prompt" : "command"), run };
        });
    });
};

// A file neither reading takes, as the card lists it: the approval pins its bytes.
const unreadRows = (rel: string, file: FileHooks): SettingsHook[] =>
    file.unread === undefined ? [] : [{ source: "project", declaredIn: spelledIn(rel), event: "*", type: "unknown", run: `${rel}, which could not be read as JSON (sha256 ${file.unread})` }];

/** What Cursor would run from the project at `place`, and the digest an approval pins; undefined when it declares nothing. */
export const cursorProjectHookSet = async (place: HookPlace): Promise<(HookSet & { readonly servers: readonly string[] }) | undefined> => {
    const read = (rel: string): Promise<FileHooks> => hooksOf(place.readable(join(place.cwd, rel)));
    const [cursor, settings, local, servers] = await Promise.all([read(CURSOR_FILE), read(CLAUDE_SETTINGS), read(CLAUDE_LOCAL), cursorProjectServers(place)]);
    const hooks = [
        ...cursor.hooks.flatMap(cursorRows),
        ...unreadRows(CURSOR_FILE, cursor),
        ...settings.hooks.flatMap((declared) => projectSettingsRows(declared, place)),
        ...unreadRows(CLAUDE_SETTINGS, settings),
        ...local.hooks.flatMap((declared) => projectSettingsRows(declared, place, join(place.cwd, CLAUDE_LOCAL))),
        ...unreadRows(CLAUDE_LOCAL, local),
        ...servers.rows,
    ];
    if (hooks.length === 0) {
        return undefined;
    }
    const found = await Promise.all([scriptsNamed(cursor.hooks.map(scanned), place, true), scriptsNamed([...settings.hooks, ...local.hooks].map(scanned), place)]);
    const scripts = uniqueScripts([...found.flat(), ...servers.scripts]);
    const declared = { cursorProject: [cursor, settings, local].map((file, index) => [[CURSOR_FILE, CLAUDE_SETTINGS, CLAUDE_LOCAL][index], file.hooks, file.unread ?? null]) };
    // The servers only where there are some, so a project without them keeps the digest its hooks were approved under.
    const digest = createHash("sha256")
        .update(JSON.stringify(canonical({ ...declared, ...opt("servers", servers.digest), scripts: scripts.map((script) => [script.path, script.sha256]) })))
        .digest("hex");
    return { digest, hooks, scripts, plugins: [], marketplaces: [], servers: servers.names };
};

// Said to the model and shown on the message, so neither reads the missing project rules, skills and servers as broken.
export const CURSOR_HOOKS_HELD_NOTE: TurnNote = {
    title: "Project settings are off this turn",
    text: "This project's .cursor/hooks.json, .claude/settings.json or .claude/settings.local.json declares hooks, or its .cursor/mcp.json declares MCP servers, that the owner has not approved in their current form. Cursor loads them only with the rest of a project's settings, so this turn runs without the project's settings: no project rules or AGENTS.md, skills or MCP servers from it. The owner approves them under Approvals, and the project's settings load from the turn after that.",
};

// The same for a role that may run no command, where no approval would change it.
export const CURSOR_SERVERS_OFF_NOTE: TurnNote = {
    title: "Project settings are off this turn",
    text: "This project's .cursor/mcp.json declares MCP servers, and the role this turn acts as may not run commands. Cursor starts them only with the rest of a project's settings, so this turn runs without the project's settings: no project rules or AGENTS.md, skills or MCP servers from it.",
};
