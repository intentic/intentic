/* FREEDESKTOP DESKTOP ENTRIES, READ AS A LAUNCHER READS THEM (2026-12-07): the `.desktop` files an app installs to say
   it has a window, its name and its icon. A sandbox lists its own for the owner's screen, and a Linux computer the apps
   it has. Pure: what is on disk, and whether a TryExec is installed, are the caller's.
   The rules kept are the Desktop Entry Specification's (1.5) that decide what a launcher shows and how it starts it:
   the `[Desktop Entry]` group, Type=Application, NoDisplay and Hidden, Terminal, OnlyShowIn and NotShowIn, TryExec, and
   Exec's quoting and field codes. Localised names are not read: a sandbox's language is not the screen's. Its actions are
   read apart (`entryActions`), by whoever offers them. */

/** One entry a launcher could show, before its icon is looked up. */
export interface DesktopEntry {
    /** The desktop file id without `.desktop`: its path under `applications/`, `/` as `-` (`org.gnome.Calculator`). */
    readonly id: string;
    readonly name: string;
    readonly note: string | null;
    /** The Icon key as written: a theme name, or an absolute path. */
    readonly icon: string | null;
    /** The command, field codes expanded or dropped. */
    readonly argv: readonly string[];
}

/** What a file says about itself, shown or not: an entry that hides itself still hides one of the same id below it. */
export type ReadEntry = { readonly shown: true; readonly entry: DesktopEntry } | { readonly shown: false; readonly id: string; readonly why: string };

const ENTRY_GROUP = "Desktop Entry";

// All requested groups parsed in a single pass over the `.desktop` text.
const entryGroups = (text: string, wanted?: ReadonlySet<string>): Map<string, Map<string, string>> => {
    const groups = new Map<string, Map<string, string>>();
    let current: Map<string, string> | undefined;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (line === "" || line.startsWith("#")) {
            continue;
        }
        if (line.startsWith("[")) {
            const name = line.endsWith("]") ? line.slice(1, -1) : undefined;
            if (name === undefined || (wanted !== undefined && !wanted.has(name))) {
                current = undefined;
                continue;
            }
            const existing = groups.get(name) ?? new Map<string, string>();
            groups.set(name, existing);
            current = existing;
            continue;
        }
        if (current === undefined) {
            continue;
        }
        const at = line.indexOf("=");
        if (at < 1) {
            continue;
        }
        const key = line.slice(0, at).trim();
        // The first value wins, as a duplicate key is an error the spec leaves to the reader.
        if (!current.has(key)) {
            current.set(key, line.slice(at + 1).trim());
        }
    }
    return groups;
};

// The keys of one group, unlocalised: the app's own, unless it is an action's that are wanted.
const entryKeys = (text: string, group = ENTRY_GROUP): ReadonlyMap<string, string> => entryGroups(text, new Set([group])).get(group) ?? new Map<string, string>();

// A string value's escapes (`\s`, `\n`, `\t`, `\r`, `\\`); any other backslash stays for Exec's own quoting below.
const unescapeValue = (value: string): string =>
    value.replace(/\\([sntr\\])/g, (_, code: string) => ({ s: " ", n: "\n", t: "\t", r: "\r", "\\": "\\" })[code] ?? code);

const isTrue = (value: string | undefined): boolean => value === "true";

const listOf = (value: string | undefined): string[] => (value ?? "").split(";").filter((item) => item !== "");

/** The program an entry's TryExec names, which has to be installed for a launcher to show it; undefined without one. Pure. */
export const tryExecOf = (text: string): string | undefined => {
    const named = unescapeValue(entryKeys(text).get("TryExec") ?? "");
    return named === "" ? undefined : named;
};

/** Exec split into its arguments: spaces separate, double quotes group, and inside quotes a backslash escapes `"`, `` ` ``,
 *  `$` and `\`. Undefined for a value the spec calls malformed (an unclosed quote). Pure. */
export const splitExec = (exec: string): string[] | undefined => {
    const args: string[] = [];
    let current = "";
    let started = false;
    let quoted = false;
    for (let index = 0; index < exec.length; index++) {
        const char = exec.charAt(index);
        if (quoted) {
            if (char === "\\" && index + 1 < exec.length && '"`$\\'.includes(exec.charAt(index + 1))) {
                current += exec.charAt(++index);
            } else if (char === '"') {
                quoted = false;
            } else {
                current += char;
            }
        } else if (char === '"') {
            quoted = true;
            started = true;
        } else if (char === " " || char === "\t") {
            if (started) {
                args.push(current);
                current = "";
                started = false;
            }
        } else {
            current += char;
            started = true;
        }
    }
    if (quoted) {
        return undefined;
    }
    if (started) {
        args.push(current);
    }
    return args;
};

// Field codes a launcher fills with files or URLs it was handed; this one hands none, so each goes. `%d %D %n %N %v %m`
// are deprecated and go too.
const DROPPED_CODES = new Set(["f", "F", "u", "U", "d", "D", "n", "N", "v", "m"]);

/** The argv to run with nothing to open: `%f`-type codes gone, `%c` the name, `%k` the file, `%i` the icon, `%%` a
 *  percent. An argument that was only a dropped code goes whole. Pure. */
export const expandFieldCodes = (args: readonly string[], fields: { readonly name: string; readonly icon: string | null; readonly file: string }): string[] =>
    args.flatMap((arg) => {
        if (arg === "%i") {
            return fields.icon === null ? [] : ["--icon", fields.icon];
        }
        if (arg.length === 2 && arg.startsWith("%") && DROPPED_CODES.has(arg.charAt(1))) {
            return [];
        }
        return [
            arg.replace(/%(.)/g, (whole, code: string) => {
                switch (code) {
                    case "%":
                        return "%";
                    case "c":
                        return fields.name;
                    case "k":
                        return fields.file;
                    default:
                        return DROPPED_CODES.has(code) || code === "i" ? "" : whole;
                }
            }),
        ];
    });

/** The desktop file id of `relative`, a path under an `applications/` directory: `kde/okular.desktop` is `kde-okular`. */
export const desktopFileId = (relative: string): string => relative.replace(/\.desktop$/, "").split("/").join("-");

// Exec as the argv to run; empty where it is no command line.
const argvOf = (keys: ReadonlyMap<string, string>, fields: Parameters<typeof expandFieldCodes>[1]): string[] => {
    const split = splitExec(unescapeValue(keys.get("Exec") ?? ""));
    const argv = split === undefined ? [] : expandFieldCodes(split, fields);
    return argv[0] === "" ? [] : argv;
};

// The name and the icon an entry goes by, which its field codes stand for.
const facesOf = (keys: ReadonlyMap<string, string>): { readonly name: string; readonly icon: string | null } => {
    const icon = unescapeValue(keys.get("Icon") ?? "");
    return { name: unescapeValue(keys.get("Name") ?? ""), icon: icon === "" ? null : icon };
};

/** One of the other things an app can be started for, as a launcher lists them under its icon: "New Private Window". */
export interface DesktopAction {
    /** As `Actions` names it. */
    readonly id: string;
    readonly name: string;
    readonly argv: readonly string[];
}

/** What the entry in `text`, the file at `file`, lists in its `Actions`, in that order, each from its own
 *  `[Desktop Action <id>]` group. One without a name or a command is left out, as the spec has it. Pure. */
export const entryActions = (text: string, file: string): DesktopAction[] => {
    const groups = entryGroups(text);
    const keys = groups.get(ENTRY_GROUP) ?? new Map<string, string>();
    const fields = { ...facesOf(keys), file };
    return listOf(keys.get("Actions")).flatMap((id) => {
        const own = groups.get(`Desktop Action ${id}`) ?? new Map<string, string>();
        const { name } = facesOf(own);
        const argv = argvOf(own, fields);
        return name === "" || argv.length === 0 ? [] : [{ id, name, argv }];
    });
};

// Why the entry asks a launcher not to show it, from its keys alone; undefined when nothing does.
const askedNotToShow = (keys: ReadonlyMap<string, string>, desktops: readonly string[]): string | undefined => {
    if (keys.get("Type") !== "Application") {
        return "not an application";
    }
    if (isTrue(keys.get("Hidden"))) {
        return "Hidden: deleted by whoever installed it";
    }
    if (isTrue(keys.get("NoDisplay"))) {
        return "NoDisplay: not for a launcher";
    }
    if (isTrue(keys.get("Terminal"))) {
        return "Terminal: a terminal program, with no window of its own";
    }
    const only = listOf(keys.get("OnlyShowIn"));
    if (only.length > 0 && !only.some((desktop) => desktops.includes(desktop))) {
        return "OnlyShowIn: made for another desktop";
    }
    return listOf(keys.get("NotShowIn")).some((desktop) => desktops.includes(desktop)) ? "NotShowIn: kept off this desktop" : undefined;
};

/**
 * What one `.desktop` file is to a launcher: an entry to show, or why not. `installed` says whether a TryExec's program is
 * there (an absolute path, or a name on PATH), and `desktops` which desktops the launcher's screen is (XDG_CURRENT_DESKTOP);
 * a screen that is none of them shows no entry made only for some. Pure.
 */
export const readDesktopEntry = (
    text: string,
    where: { readonly id: string; readonly file: string },
    installed: (program: string) => boolean,
    desktops: readonly string[] = [],
): ReadEntry => {
    const keys = entryKeys(text);
    const hidden = (why: string): ReadEntry => ({ shown: false, id: where.id, why });
    const asked = askedNotToShow(keys, desktops);
    if (asked !== undefined) {
        return hidden(asked);
    }
    const { name, icon } = facesOf(keys);
    if (name === "" || (keys.get("Exec") ?? "") === "") {
        return hidden("no Name or no Exec");
    }
    const rawTryExec = unescapeValue(keys.get("TryExec") ?? "");
    if (rawTryExec !== "" && !installed(rawTryExec)) {
        return hidden("TryExec: its program is not installed");
    }
    const argv = argvOf(keys, { name, icon, file: where.file });
    if (argv.length === 0) {
        return hidden("Exec: not a command line");
    }
    const note = unescapeValue(keys.get("GenericName") ?? keys.get("Comment") ?? "");
    return { shown: true, entry: { id: where.id, name, note: note === "" ? null : note, icon, argv } };
};

/**
 * The entries a launcher shows, from files read in priority order (the user's own first, then Flatpak's, then the
 * system's): the first file of an id decides it, so a user's copy that hides an app hides the system's too. In name
 * order. Pure.
 */
export const shownEntries = (read: readonly ReadEntry[]): DesktopEntry[] => {
    const decided = new Map<string, ReadEntry>();
    for (const entry of read) {
        const id = entry.shown ? entry.entry.id : entry.id;
        if (!decided.has(id)) {
            decided.set(id, entry);
        }
    }
    return [...decided.values()]
        .flatMap((entry) => (entry.shown ? [entry.entry] : []))
        .toSorted((one, other) => one.name.localeCompare(other.name) || one.id.localeCompare(other.id));
};
