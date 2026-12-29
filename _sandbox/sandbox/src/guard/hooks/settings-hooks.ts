import { createHash } from "node:crypto";
import { join } from "node:path";
import { isRecord } from "@intentic/base/escape";
import type { HookMarketplace, HookPlugin, HookScript, SettingsHook } from "@intentic/sandbox-contract/schemas/approvals";
import { frontmatterHooks } from "./frontmatter-hooks.js";
import { canonical, scriptOf, type ScriptPlace, sha256File, spelled, uniqueScripts, type Word, wordsOf } from "./named-scripts.js";
import { enabledPluginsOf, installedPluginDirs, jsonIn, pluginHooks, skillFolderPlugins } from "./plugin-hooks.js";
import { claudeProjectServers } from "./project-servers.js";
import { homeDir } from "../../system/home-dir.js";
import type { JsonValue } from "@intentic/base/json";
import { z } from "zod";
import { opt } from "../../opt.js";

/* The hooks Claude Code loads for one turn, folded to one sha256: from the user and project sources
 * (`settingSources: ["user", "project"]`) each settings file's and each skill, subagent or command frontmatter's `hooks`
 * as canonical JSON, plus the bytes of every script a hook names by an existing path; and from every plugin the turn
 * loads that the image does not ship, its hooks the same way plus its hooks module's code (plugin-hooks.ts). The
 * settings' `enabledPlugins` and `extraKnownMarketplaces` are in it too, since they make Claude Code install and load
 * plugins of its own, and so are the MCP servers of the project's .mcp.json, which it starts with the same settings
 * (project-servers.ts). What a script reads without being named is outside.
 *
 * Exempt, decided 2026-10-04: only the plugins baked into the image (webq, the extensions under EXTENSIONS_DIR, and
 * the managed policy plugin, which managed settings load and so never reaches this scan). Nothing in /work can change
 * them, and the image is what the owner runs. Git-installed extensions and plugin
 * connections are pinned to a commit the owner chose, but their checkouts sit under /work/.intentic, which every turn
 * can write, so the pin says what was cloned rather than what the CLI loads; and an extension's install review is of the
 * powers its manifest declares, never of a hooks module. They are hashed like the rest: a plugin declaring no hooks and
 * no module adds nothing, so only one that does asks. */

export interface HookPlace extends ScriptPlace {
    // Claude Code's user config directory: CLAUDE_CONFIG_DIR, else ~/.claude.
    readonly configDir: string;
    // The plugins the turn mounts that the image does not ship (agent-mounts.ts), as the turn's namespace names them.
    readonly plugins?: readonly MountedPlugin[];
}

export interface MountedPlugin {
    readonly name: string;
    readonly from: "plugin" | "extension" | "role";
    readonly dir: string;
}

// The place as the CLI will resolve it: the daemon's own environment is the one the turn's CLI inherits.
export const hookPlaceOf = (cwd: string, readable: (path: string) => string, plugins: readonly MountedPlugin[] = []): HookPlace => {
    const home = homeDir();
    return { cwd, home, configDir: process.env["CLAUDE_CONFIG_DIR"] ?? join(home, ".claude"), readable, plugins };
};

// A plugin in the set, as the approval lists it (its module's summary is filled in by hook-approvals.ts).
export interface FoundPlugin {
    readonly plugin: Omit<HookPlugin, "module">;
    // Its hooks module, as its hooks.json names it.
    readonly module?: string;
    // The directory as the daemon opens it, for reading what the module does.
    readonly readDir?: string;
}

export interface HookSet {
    readonly digest: string;
    readonly hooks: readonly SettingsHook[];
    readonly scripts: readonly HookScript[];
    readonly plugins: readonly FoundPlugin[];
    readonly marketplaces: readonly HookMarketplace[];
}

// A set with the project's MCP servers in it, which run apart from the hooks: a turn may run the one and not the other.
export interface ProjectSet extends HookSet {
    // The digest of all of it but the servers, which is the whole set's where there are none; undefined when the servers are
    // all there is.
    readonly hooksDigest: string | undefined;
    readonly servers: readonly string[];
    // Of the servers alone; undefined where there are none.
    readonly serversDigest: string | undefined;
}

type Source = SettingsHook["source"];

// One place a source declares hooks: its settings file, a definition's frontmatter, or a plugin's hooks file.
interface Declaration {
    readonly source: Source;
    // The skill, subagent, command or plugin hooks file, in the namespace's view; absent for the settings file itself.
    readonly file?: string;
    readonly hooks: unknown;
    // The plugin declaring it, by its listed name, and its directory, which ${CLAUDE_PLUGIN_ROOT} names.
    readonly plugin?: { readonly name: string; readonly root: string };
}

const sha256Text = (text: string): string => createHash("sha256").update(text).digest("hex");

// A settings file's keys this reads; empty for a file that is absent or not strict JSON, which Claude Code also loads
// nothing from.
const settingsIn = async (path: string): Promise<Record<string, unknown>> => {
    const parsed = await jsonIn(path);
    return isRecord(parsed) ? parsed : {};
};

// What one hook runs, as the row a person approves: its command line, else its address, script, prompt or tool.
const runOf = (hook: Record<string, unknown>): string => {
    const text = (key: string): string | undefined => (typeof hook[key] === "string" ? hook[key] : undefined);
    const command = text("command");
    if (command !== undefined) {
        const args = Array.isArray(hook["args"]) ? hook["args"].map(String) : [];
        return [command, ...args].join(" ");
    }
    return text("url") ?? text("file") ?? text("script") ?? text("prompt") ?? text("tool") ?? JSON.stringify(canonical(hook));
};

// Every hook a declaration holds, in file order; a piece of unexpected shape becomes a row of its raw JSON rather than
// vanishing, since the CLI may still run it.
const rowsOf = ({ source, file, hooks, plugin }: Declaration, place: HookPlace): SettingsHook[] => {
    const where = { source, ...(plugin === undefined ? {} : { plugin: plugin.name }), ...(file === undefined ? {} : { declaredIn: spelled(file, place) }) };
    const raw = (event: string, value: unknown): SettingsHook => ({ ...where, event, type: "unknown", run: JSON.stringify(canonical(value)) });
    if (hooks === undefined || hooks === null) {
        return [];
    }
    if (!isRecord(hooks)) {
        return [raw("*", hooks)];
    }
    return Object.entries(hooks).flatMap(([event, matchers]) => {
        if (!Array.isArray(matchers)) {
            return [raw(event, matchers)];
        }
        return matchers.flatMap((entry: unknown) => {
            if (!isRecord(entry) || !Array.isArray(entry["hooks"])) {
                return [raw(event, entry)];
            }
            const matcher = typeof entry["matcher"] === "string" && entry["matcher"] !== "" ? entry["matcher"] : undefined;
            return entry["hooks"].map(
                (hook: unknown): SettingsHook =>
                    isRecord(hook)
                        ? {
                              ...where,
                              event,
                              ...(matcher === undefined ? {} : { matcher }),
                              type: typeof hook["type"] === "string" ? hook["type"] : "unknown",
                              run: runOf(hook),
                          }
                        : raw(event, hook),
            );
        });
    });
};

// Every hook object a source declares, for the script scan; the malformed pieces rowsOf shows raw name no file.
const hookObjectsOf = (hooks: unknown): Record<string, unknown>[] =>
    isRecord(hooks)
        ? Object.values(hooks).flatMap((matchers) =>
              Array.isArray(matchers)
                  ? matchers.flatMap((entry: unknown) =>
                        isRecord(entry) && Array.isArray(entry["hooks"]) ? entry["hooks"].filter((hook: unknown) => isRecord(hook)) : [],
                    )
                  : [],
          )
        : [];

// The candidate words of one hook: its command line, its argv, its script file.
const candidatesOf = (hook: Record<string, unknown>): Word[] => [
    ...(typeof hook["command"] === "string" ? wordsOf(hook["command"]) : []),
    ...(Array.isArray(hook["args"]) ? hook["args"].filter((arg: unknown): arg is string => typeof arg === "string").map((text) => ({ text, runs: false })) : []),
    ...(typeof hook["file"] === "string" ? [{ text: hook["file"], runs: true }] : []),
];

// The rows a project's Claude Code settings file declares, for another loader that reads the same file (Cursor's project
// hooks, cursor-project-hooks.ts); `file` names one other than the project's settings.json.
export const projectSettingsRows = (hooks: JsonValue, place: HookPlace, file?: string): SettingsHook[] =>
    rowsOf({ source: "project", hooks, ...opt("file", file) }, place);

// Cursor's own hooks.json: one flat list of hooks per event; a piece of another shape names no script.
const FlatHooksSchema = z.record(z.string(), z.array(z.json()).catch([])).catch({});
const HookObjectSchema = z.record(z.string(), z.json());

// Every script the hook objects under `hooks` name by an existing path, once each and sorted, as an approval pins them;
// `hooks` is a Claude Code settings file's (event, matchers, hooks), or with `flat` one list of hooks per event, as
// Cursor's own hooks.json holds them.
export const scriptsNamed = async (hooks: readonly JsonValue[], place: HookPlace, flat = false): Promise<HookScript[]> => {
    const objects = hooks.flatMap((declared): Record<string, unknown>[] =>
        flat
            ? Object.values(FlatHooksSchema.parse(declared))
                  .flat()
                  .flatMap((entry) => {
                      const hook = HookObjectSchema.safeParse(entry).data;
                      return hook === undefined ? [] : [hook];
                  })
            : hookObjectsOf(declared),
    );
    return uniqueScripts(await Promise.all(objects.flatMap(candidatesOf).map((word) => scriptOf(word, place))));
};

type SettingsSource = "user" | "project";

// One config root the CLI reads, with its settings file's keys.
interface Root {
    readonly source: SettingsSource;
    readonly root: string;
    readonly keys: Record<string, unknown>;
}

// One plugin as the set holds it: the row the approval lists, the places it declares hooks, its module, its code.
interface PluginPart {
    readonly found: FoundPlugin;
    readonly declarations: readonly Declaration[];
    readonly modules: readonly { readonly declaredIn: string; readonly name: string }[];
    readonly code: readonly string[];
}

const pluginPart = async (plugin: Omit<HookPlugin, "module" | "dir">, dir: string, place: HookPlace): Promise<PluginPart> => {
    const read = await pluginHooks(dir, place.readable);
    const declarations = read.declared.map(({ file, hooks }): Declaration => ({ source: "plugin", file, hooks, plugin: { name: plugin.name, root: dir } }));
    // The CLI admits one module per plugin and refuses the plugin's module outright for a second, so the first is the one
    // the card describes; every one named is pinned all the same.
    const module = read.modules[0];
    return {
        found: { plugin: { ...plugin, dir: spelled(dir, place) }, ...(module === undefined ? {} : { module: module.name, readDir: place.readable(dir) }) },
        declarations,
        modules: read.modules,
        code: read.code,
    };
};

// A plugin's module as a row of the set, so the count and the ledger see it beside the classic hooks.
const moduleRows = ({ found, modules }: PluginPart, place: HookPlace): SettingsHook[] =>
    modules.map((module) => ({ source: "plugin", plugin: found.plugin.name, declaredIn: spelled(module.declaredIn, place), event: "*", type: "module", run: module.name }));

// Where a marketplace entry fetches from: its repository, address or path, else the entry itself.
const locationOf = (entry: unknown): string => {
    const from = isRecord(entry) ? entry["source"] : undefined;
    if (isRecord(from)) {
        for (const key of ["repo", "url", "path"]) {
            if (typeof from[key] === "string") {
                return from[key];
            }
        }
    }
    return JSON.stringify(canonical(entry));
};

const marketplacesOf = ({ source, keys }: Root): HookMarketplace[] => {
    const added = keys["extraKnownMarketplaces"];
    return isRecord(added) ? Object.entries(added).map(([name, entry]) => ({ source, name, location: locationOf(entry) })) : [];
};

// Every plugin the CLI loads at `place` beyond the image's own: the turn's mounts, plugin folders among the skills,
// and the plugins settings enable, at each place Claude Code installed them.
const pluginsAt = async (place: HookPlace, roots: readonly Root[]): Promise<{ parts: PluginPart[]; uninstalled: FoundPlugin[] }> => {
    const enabled = roots.flatMap(({ source, keys }) => enabledPluginsOf(keys["enabledPlugins"]).map((key) => ({ source, key })));
    const [installs, skillFolders] = await Promise.all([
        installedPluginDirs(place.configDir, place.readable, enabled.map(({ key }) => key)),
        Promise.all(roots.map(async ({ source, root }) => (await skillFolderPlugins(root, place.readable)).map((plugin) => ({ ...plugin, source })))),
    ]);
    const parts = await Promise.all([
        ...(place.plugins ?? []).map((plugin) => pluginPart({ name: plugin.name, from: plugin.from }, plugin.dir, place)),
        ...skillFolders.flat().map(({ name, dir, source }) => pluginPart({ name, from: "skills", source }, dir, place)),
        ...enabled.flatMap(({ source, key }) => (installs.get(key) ?? []).map((dir) => pluginPart({ name: key, from: "settings", source }, dir, place))),
    ]);
    const uninstalled = enabled.filter(({ key }) => (installs.get(key) ?? []).length === 0).map(({ source, key }): FoundPlugin => ({ plugin: { name: key, from: "settings", source } }));
    return { parts, uninstalled };
};

// The hooks and project servers the CLI would load at `place`, and the one digest an approval pins; undefined when no
// source declares any, no plugin brings a module, and the settings enable no plugin of their own.
export const settingsHookSet = async (place: HookPlace): Promise<ProjectSet | undefined> => {
    const projectRoot = join(place.cwd, ".claude");
    const roots = await Promise.all(
        ([
            ["user", place.configDir],
            ["project", projectRoot],
        ] as const).map(async ([source, root]): Promise<Root> => ({ source, root, keys: await settingsIn(place.readable(join(root, "settings.json"))) })),
    );
    const [definitions, { parts, uninstalled }, servers] = await Promise.all([
        Promise.all(roots.map(({ root }) => frontmatterHooks(root, place.readable))),
        pluginsAt(place, roots),
        claudeProjectServers(place),
    ]);
    const declarations: Declaration[] = [
        ...roots.map(({ source, keys }): Declaration => ({ source, hooks: keys["hooks"] })),
        ...roots.flatMap(({ source }, index) => (definitions[index] ?? []).map(({ file, hooks }): Declaration => ({ source, file, hooks }))),
    ];
    // A plugin declaring no hooks and no module adds nothing, so mounting one never asks.
    const contributing = parts.filter((part) => part.modules.length > 0 || part.declarations.some((declaration) => rowsOf(declaration, place).length > 0));
    const fromSettings = parts.filter((part) => part.found.plugin.from === "settings" && !contributing.includes(part));
    const plugins = [...contributing.map((part) => part.found), ...fromSettings.map((part) => part.found), ...uninstalled];
    const marketplaces = roots.flatMap(marketplacesOf);
    const hooks = [
        ...declarations.flatMap((declaration) => rowsOf(declaration, place)),
        ...contributing.flatMap((part) => [...part.declarations.flatMap((declaration) => rowsOf(declaration, place)), ...moduleRows(part, place)]),
    ];
    const declaresHooks = hooks.length > 0 || plugins.length > 0 || marketplaces.length > 0;
    if (!declaresHooks && servers.digest === undefined) {
        return undefined;
    }
    const pluginDeclarations = contributing.flatMap((part) => part.declarations);
    const found = await Promise.all([
        ...[...declarations, ...pluginDeclarations].flatMap(({ hooks: declared, plugin }) =>
            hookObjectsOf(declared)
                .flatMap(candidatesOf)
                .map((word) => scriptOf(word, place, { pluginRoot: plugin?.root })),
        ),
        ...contributing.flatMap((part) => part.code).map(async (path): Promise<HookScript> => ({ path: spelled(path, place), sha256: await sha256File(place.readable(path)).catch(() => "unreadable") })),
    ]);
    const scripts = uniqueScripts(found);
    // Keys beyond the first two only where there is something under them, so a set with no plugin in it keeps the digest
    // it was approved under before plugins counted.
    const settingsPlugins = roots
        .filter(({ keys }) => keys["enabledPlugins"] !== undefined || keys["extraKnownMarketplaces"] !== undefined)
        .map(({ source, keys }) => [source, keys["enabledPlugins"] ?? null, keys["extraKnownMarketplaces"] ?? null]);
    const pinned = {
        sources: declarations.map(({ source, file, hooks: declared }) => [source, file === undefined ? null : spelled(file, place), declared ?? null]),
        scripts: scripts.map((script) => [script.path, script.sha256]),
        ...(contributing.length === 0
            ? {}
            : {
                  plugins: contributing.map(({ found: { plugin }, declarations: declared, modules }) => [
                      plugin.dir ?? null,
                      declared.map(({ file, hooks: value }) => [file === undefined ? null : spelled(file, place), value ?? null]),
                      modules.map((module) => [spelled(module.declaredIn, place), module.name]),
                  ]),
              }),
        ...(settingsPlugins.length === 0 ? {} : { settings: settingsPlugins }),
    };
    const digestOf = (value: unknown): string => sha256Text(JSON.stringify(canonical(value)));
    // The servers go in by a digest of their own, their scripts with them, so the hooks' digest is what it was without them.
    const digest = digestOf(servers.digest === undefined ? pinned : { ...pinned, servers: servers.digest });
    return {
        digest,
        hooksDigest: declaresHooks ? digestOf(pinned) : undefined,
        hooks: [...hooks, ...servers.rows],
        scripts: uniqueScripts([...scripts, ...servers.scripts]),
        plugins,
        marketplaces,
        servers: servers.names,
        serversDigest: servers.digest,
    };
};
