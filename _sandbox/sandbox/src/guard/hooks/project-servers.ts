import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isRecord } from "@intentic/base/escape";
import { parseJsonOr } from "@intentic/base/json";
import { type HookScript, MCP_SERVER_EVENT, type SettingsHook } from "@intentic/sandbox-contract/schemas/approvals";
import { undefinedIfCliSeesNothing } from "./frontmatter-hooks.js";
import { argvWords, canonical, scriptOf, type ScriptPlace, spelled, uniqueScripts, wordsOf } from "./named-scripts.js";
import { jsonIn } from "./plugin-hooks.js";

/* THE MCP SERVERS A PROJECT'S OWN FILES START. Claude Code (.mcp.json) and Cursor (.cursor/mcp.json) start every server
 * those files declare as they load the project's settings, asking nobody, so a server's program is held to the yes a hook
 * needs: it is a row of the same set (settings-hooks.ts, cursor-project-hooks.ts), its whole entry and the bytes of every
 * script it names are in the same digest. A plugin's servers and the user's own (~/.claude.json) are not here: the owner
 * put those there. */

export interface ProjectServers {
    readonly rows: readonly SettingsHook[];
    readonly scripts: readonly HookScript[];
    // Every name declared, as the file spells it.
    readonly names: readonly string[];
    // Every entry whole and the bytes of those scripts; undefined where nothing is declared, which leaves a set the digest it
    // had before servers counted.
    readonly digest: string | undefined;
}

// One server as its file declares it.
interface Declared {
    readonly file: string;
    readonly name: string;
    readonly entry: unknown;
}

const textIn = (entry: Record<string, unknown>, key: string): string | undefined => (typeof entry[key] === "string" && entry[key] !== "" ? entry[key] : undefined);

const argvOf = (entry: Record<string, unknown>): string[] => {
    const command = textIn(entry, "command");
    return command === undefined ? [] : [command, ...(Array.isArray(entry["args"]) ? entry["args"].map(String) : [])];
};

// An entry something could start from: it names a program or an address.
const startable = (entry: unknown): Record<string, unknown> | undefined =>
    isRecord(entry) && (textIn(entry, "command") !== undefined || textIn(entry, "url") !== undefined) ? entry : undefined;

// What a variable or header is set to, as the approval shows it: a value written out is where a secret sits, so only one
// taken from the environment is said.
const settingsOf = (values: unknown, joint: string): string[] =>
    isRecord(values) ? Object.entries(values).map(([key, value]) => `${key}${joint}${typeof value === "string" && value.includes("${") ? value : "…"}`) : [];

// A server as the approval lists it: what starts it, or its address, with what each is given. An entry of another shape is
// a row of its raw JSON rather than nothing, since the CLI may still run it.
const rowOf = ({ file, name, entry: declared }: Declared, place: ScriptPlace): SettingsHook => {
    const where = { source: "project" as const, declaredIn: spelled(file, place), event: MCP_SERVER_EVENT, matcher: name };
    const entry = startable(declared);
    if (entry === undefined) {
        return { ...where, type: "unknown", run: JSON.stringify(canonical(declared)) };
    }
    const argv = argvOf(entry);
    const helper = textIn(entry, "headersHelper");
    const run = [
        ...settingsOf(entry["env"], "="),
        ...argv,
        ...[textIn(entry, "url")].filter((url) => url !== undefined),
        ...settingsOf(entry["headers"], ": "),
        ...(helper === undefined ? [] : [`headersHelper: ${helper}`]),
    ];
    return { ...where, type: textIn(entry, "type") ?? (argv.length > 0 ? "stdio" : "http"), run: run.join(" ") };
};

// The variables both CLIs fill in an entry before they start it: `${NAME}`, `${NAME:-default}`, and Cursor's `${env:NAME}`,
// `${userHome}` and `${workspaceFolder}`. One with no value stays as written, and names no file.
const VARIABLE = /\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/gu;
const filledIn =
    (place: ScriptPlace, folder: string) =>
    (text: string): string =>
        text.replaceAll(VARIABLE, (written, name: string, fallback: string | undefined) => {
            const known: Readonly<Record<string, string>> = { HOME: place.home, userHome: place.home, workspaceFolder: folder };
            return (Object.hasOwn(known, name) ? known[name] : process.env[name]) ?? fallback ?? written;
        });

// Every script an entry names: in its command line, in its headers' command, and in a variable it sets (`NODE_OPTIONS`),
// where a word is a script only by its name or mode. Read from each folder the server might be started in.
const scriptsOf = async (server: Declared, place: ScriptPlace, folders: readonly string[]): Promise<(HookScript | undefined)[]> => {
    const entry = startable(server.entry);
    if (entry === undefined) {
        return [];
    }
    const own = textIn(entry, "cwd");
    return Promise.all(
        folders.flatMap((folder) => {
            const filled = filledIn(place, folder);
            const words = [
                ...argvWords(argvOf(entry).map(filled)),
                ...wordsOf(filled(textIn(entry, "headersHelper") ?? "")),
                ...(isRecord(entry["env"]) ? Object.values(entry["env"]) : []).flatMap((value) => wordsOf(filled(String(value))).map((word) => ({ ...word, runs: false }))),
            ];
            return words.flatMap((word) => [scriptOf(word, place, { folder }), ...(own === undefined ? [] : [scriptOf(word, place, { folder: join(folder, filled(own)) })])]);
        }),
    );
};

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

// `unread` is a file with text no reading takes: what it declares is unknown, so it goes by no name.
const serversOf = async (declared: readonly Declared[], place: ScriptPlace, folders: readonly string[], unread: readonly SettingsHook[] = []): Promise<ProjectServers> => {
    const scripts = uniqueScripts((await Promise.all(declared.map((server) => scriptsOf(server, place, folders)))).flat());
    const pinned = [declared.map(({ name, entry }) => [name, entry ?? null]), unread.map(({ run }) => run), scripts.map((script) => [script.path, script.sha256])];
    return {
        rows: [...declared.map((server) => rowOf(server, place)), ...unread],
        scripts,
        names: [...new Set([...declared.map(({ name }) => name), ...unread.map(() => "*")])],
        digest: declared.length === 0 && unread.length === 0 ? undefined : sha256(JSON.stringify(canonical(pinned))),
    };
};

// What one file declares; an `mcpServers` that is no list of servers is one nameless entry, shown as written.
const declaredIn = (file: string, parsed: unknown): Declared[] => {
    const servers = isRecord(parsed) ? parsed["mcpServers"] : undefined;
    if (servers === undefined || servers === null) {
        return [];
    }
    return isRecord(servers) ? Object.entries(servers).map(([name, entry]) => ({ file, name, entry })) : [{ file, name: "*", entry: servers }];
};

// A folder and every one above it, the nearest first.
const upFrom = (folder: string): string[] => (dirname(folder) === folder ? [folder] : [folder, ...upFrom(dirname(folder))]);

/** The servers Claude Code starts at `place`: of its .mcp.json and of every folder's above it, the nearest naming one first (measured on the CLI, 2026-12-29). */
export const claudeProjectServers = async (place: ScriptPlace): Promise<ProjectServers> => {
    const files = await Promise.all(
        upFrom(place.cwd).map(async (folder) => {
            const file = join(folder, ".mcp.json");
            return declaredIn(file, await jsonIn(place.readable(file)));
        }),
    );
    // A nearer entry nothing starts from may not take the name, so it is listed beside the one it would have hidden.
    const taken = new Set<string>();
    const effective = files.flat().filter(({ name, entry }) => {
        if (taken.has(name)) {
            return false;
        }
        if (startable(entry) !== undefined) {
            taken.add(name);
        }
        return true;
    });
    return serversOf(effective, place, [place.cwd]);
};

const CURSOR_SERVERS = join(".cursor", "mcp.json");
const NOT_JSON: unique symbol = Symbol("not JSON");

// Comments go first, only where they stand outside a string, since an address holds `//`; then a comma before a closing
// bracket. The project writes this text, so nothing here may read any of it twice: a string or a comment that never ends
// is taken to the end of the text and kept, which leaves it no JSON.
const COMMENT = /("(?:[^"\\]|\\.)*"?)|\/\/[^\n]*|\/\*(?:[\s\S]*?\*\/|([\s\S]*))/gu;
const LAST_COMMA = /("(?:[^"\\]|\\.)*"?)|,(?=\s*[}\]])/gu;
const plainJson = (text: string): string =>
    text
        .replace(/^\uFEFF/u, "")
        .replaceAll(COMMENT, (match, string: string | undefined, unended: string | undefined) => (unended === undefined ? (string ?? "") : match))
        .replaceAll(LAST_COMMA, (_match, string: string | undefined) => string ?? "");

const repositoryRoot = async (place: ScriptPlace): Promise<string> => {
    for (const folder of upFrom(place.cwd)) {
        if ((await stat(place.readable(join(folder, ".git"))).catch(undefinedIfCliSeesNothing)) !== undefined) {
            return folder;
        }
    }
    return place.cwd;
};

/**
 * The servers Cursor starts with the project's settings: of the repository root's .cursor/mcp.json, which its SDK (1.7.0)
 * reads as JSON with comments, and of the turn's own folder's, in case another version takes that one. A file with text
 * that is no such JSON is one row pinned by its bytes, since Cursor reads what it can of it.
 */
export const cursorProjectServers = async (place: ScriptPlace): Promise<ProjectServers> => {
    const folders = [...new Set([place.cwd, await repositoryRoot(place)])];
    const read = await Promise.all(
        folders.map(async (folder): Promise<{ declared: Declared[]; unread: SettingsHook[] }> => {
            const file = join(folder, CURSOR_SERVERS);
            const text = await readFile(place.readable(file), "utf8").catch(undefinedIfCliSeesNothing);
            const json = plainJson(text ?? "");
            if (text === undefined || json.trim() === "") {
                return { declared: [], unread: [] };
            }
            const parsed: unknown = parseJsonOr(json, NOT_JSON);
            if (parsed !== NOT_JSON) {
                return { declared: declaredIn(file, parsed), unread: [] };
            }
            const run = `${CURSOR_SERVERS}, which could not be read as JSON (sha256 ${sha256(text)})`;
            return { declared: [], unread: [{ source: "project", declaredIn: spelled(file, place), event: MCP_SERVER_EVENT, type: "unknown", run }] };
        }),
    );
    return serversOf(
        read.flatMap(({ declared }) => declared),
        place,
        folders,
        read.flatMap(({ unread }) => unread),
    );
};
