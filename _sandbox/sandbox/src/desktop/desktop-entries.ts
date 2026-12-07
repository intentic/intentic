import { basename } from "node:path";

/* FREEDESKTOP DESKTOP ENTRIES, READ AS A LAUNCHER READS THEM (2026-12-07): the `.desktop` files an app installs to say
   it has a window, its name and its icon. Intentic OS's launcher lists them from every sandbox allowed to draw on the
   owner's screen (screen-apps.ts). Pure: what is on disk, and whether a TryExec is installed, are the caller's.
   The rules kept are the Desktop Entry Specification's (1.5) that decide what a launcher shows and how it starts it:
   the `[Desktop Entry]` group, Type=Application, NoDisplay and Hidden, Terminal, OnlyShowIn, TryExec, and Exec's
   quoting and field codes. Localised names are not read: the sandbox's language is not the screen's. */

/** One entry a launcher could show, before its icon is looked up. */
export interface DesktopEntry {
    /** The desktop file id without `.desktop`: its path under `applications/`, `/` as `-` (`org.gnome.Calculator`). */
    readonly id: string;
    readonly name: string;
    readonly note: string | null;
    /** The Icon key as written: a theme name, or an absolute path. */
    readonly icon: string | null;
    /** The command, field codes expanded or dropped: the argv `on-screen` is given. */
    readonly argv: readonly string[];
}

/** What a file says about itself, shown or not: an entry that hides itself still hides one of the same id below it. */
export type ReadEntry = { readonly shown: true; readonly entry: DesktopEntry } | { readonly shown: false; readonly id: string; readonly why: string };

// The keys of the `[Desktop Entry]` group, unlocalised; a key in another group (an action's) is not the app's.
const entryKeys = (text: string): ReadonlyMap<string, string> => {
    const keys = new Map<string, string>();
    let inEntry = false;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (line === "" || line.startsWith("#")) {
            continue;
        }
        if (line.startsWith("[")) {
            inEntry = line === "[Desktop Entry]";
            continue;
        }
        const at = line.indexOf("=");
        if (!inEntry || at < 1) {
            continue;
        }
        const key = line.slice(0, at).trim();
        // The first value wins, as a duplicate key is an error the spec leaves to the reader.
        if (!keys.has(key)) {
            keys.set(key, line.slice(at + 1).trim());
        }
    }
    return keys;
};

// A string value's escapes (`\s`, `\n`, `\t`, `\r`, `\\`); any other backslash stays for Exec's own quoting below.
const unescapeValue = (value: string): string =>
    value.replace(/\\([sntr\\])/g, (_, code: string) => ({ s: " ", n: "\n", t: "\t", r: "\r", "\\": "\\" })[code] ?? code);

const isTrue = (value: string | undefined): boolean => value === "true";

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

/**
 * What one `.desktop` file is to a launcher: an entry to show, or why not. `installed` says whether a TryExec's program is
 * there (an absolute path, or a name on PATH). Pure.
 */
// Why the entry asks a launcher not to show it, from its keys alone; undefined when nothing does.
const askedNotToShow = (keys: ReadonlyMap<string, string>): string | undefined => {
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
    // Shown only in the desktops it names, none of which is this screen.
    return keys.has("OnlyShowIn") ? "OnlyShowIn: made for another desktop" : undefined;
};

export const readDesktopEntry = (
    text: string,
    where: { readonly id: string; readonly file: string },
    installed: (program: string) => boolean,
): ReadEntry => {
    const keys = entryKeys(text);
    const hidden = (why: string): ReadEntry => ({ shown: false, id: where.id, why });
    const asked = askedNotToShow(keys);
    if (asked !== undefined) {
        return hidden(asked);
    }
    const name = unescapeValue(keys.get("Name") ?? "");
    const exec = keys.get("Exec") ?? "";
    if (name === "" || exec === "") {
        return hidden("no Name or no Exec");
    }
    const tryExec = keys.get("TryExec") ?? "";
    if (tryExec !== "" && !installed(unescapeValue(tryExec))) {
        return hidden("TryExec: its program is not installed");
    }
    const split = splitExec(unescapeValue(exec));
    const iconKey = unescapeValue(keys.get("Icon") ?? "");
    const icon = iconKey === "" ? null : iconKey;
    const argv = split === undefined ? [] : expandFieldCodes(split, { name, icon, file: where.file });
    if (argv.length === 0 || argv[0] === "") {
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

// THE BROWSERS `on-screen` STARTS DRIVABLE: the same names as its own `case` (bin/on-screen), by the command's file name.
// `chrome` is the sandbox's own Chromium (Playwright's build), as Google's binary is also named.
const CHROMIUM_FAMILY = /^(?:chrome|chromium|chromium-browser|google-chrome(?:-stable|-beta|-unstable)?|brave|brave-browser(?:-stable|-beta|-nightly)?|microsoft-edge(?:-stable|-beta|-dev)?)$/;

/** Whether `on-screen` starts this command with a DevTools port the sandbox's agent can connect to. Pure. */
export const drivableBrowser = (argv: readonly string[]): boolean => argv[0] !== undefined && CHROMIUM_FAMILY.test(basename(argv[0]));
