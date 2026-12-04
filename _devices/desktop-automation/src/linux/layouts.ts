import { environment, runOutput } from "../run.js";
import { DesktopError } from "../types.js";

/* WHAT A TYPED TEXT MAY LOSE ON THE WAY IN (2026-12-04). The Remote Desktop portal presses keysyms, and Mutter types
   one only where the active keyboard layout has a key for it: any other is skipped, and nothing tells the caller (on
   a US layout "zażółć" came out as "za"). No portal or compositor interface lists a layout's keys, so this goes by what
   can be known. Printable ASCII, Enter and Tab are taken as typable, as every Latin layout has them; the rest is named
   to the agent after typing, with what to check. Where GNOME's settings show the plain US layout as the only one, with
   no option that puts a character on a key, those characters certainly have no key, and nothing is typed at all.
   Where they list a layout that may have no Latin letters (Cyrillic, Greek, an input method), plain words are named
   as at risk too: with the Greek layout active, " abc;" came out as " ;". GNOME keeps no reliable record of which
   layout is active (its mru-sources stayed empty after a switch), so that is said as "may".
   ydotool presses keys where a US layout has them, so the characters outside ASCII are named after it too. */

// How many characters a sentence names before it counts the rest.
const MOST_NAMED = 12;

const typableEverywhere = (char: string): boolean => char === "\n" || char === "\t" || (char >= " " && char <= "~");

// The characters of `text` only some layouts have keys for, each once, in the order they first come. A CR is Enter.
export const layoutDependent = (text: string): string[] => [...new Set([...text.replaceAll("\r", "\n")].filter((char) => !typableEverywhere(char)))];

// Characters as a sentence names them: quoted, or as U+XXXX where a quote would show nothing (a control, a space, a mark).
export const nameCharacters = (chars: readonly string[]): string => {
    const named = chars
        .slice(0, MOST_NAMED)
        .map((char) => (/^[\p{L}\p{N}\p{P}\p{S}]$/u.test(char) ? `"${char}"` : `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`));
    const rest = chars.length - named.length;
    return rest > 0 ? `${named.join(", ")} and ${rest} more` : named.join(", ");
};

// GNOME's input sources ("xkb:us", "xkb:de+nodeadkeys", "ibus:mozc-jp") and xkb options, as gsettings lists them.
export interface GnomeLayouts {
    readonly sources: readonly string[];
    readonly options: readonly string[];
}

// Reads `gsettings list-recursively org.gnome.desktop.input-sources`, whose values are GVariant text.
export const parseGnomeLayouts = (listing: string): GnomeLayouts => {
    const value = (key: string): string => new RegExp(`^org\\.gnome\\.desktop\\.input-sources ${key} (.*)$`, "m").exec(listing)?.[1] ?? "";
    return {
        sources: [...value("sources").matchAll(/\('([^']*)', '([^']*)'\)/g)].map((match) => `${match[1] ?? ""}:${match[2] ?? ""}`),
        options: [...value("xkb-options").matchAll(/'([^']*)'/g)].map((match) => match[1] ?? ""),
    };
};

// xkb option groups that move modifiers and layout switches around without putting a character on any key.
const NO_CHARACTER_OPTIONS = new Set(["altwin", "caps", "compose", "ctrl", "grp", "grp_led", "lv3", "lv5", "mod_led", "shift", "terminate"]);

// Whether the keys are certainly the plain US layout's, which has no key for anything outside printable ASCII.
export const onlyUsLayout = (layouts: GnomeLayouts): boolean =>
    layouts.sources.length === 1 &&
    layouts.sources[0] === "xkb:us" &&
    layouts.options.every((option) => NO_CHARACTER_OPTIONS.has(option.split(":")[0] ?? ""));

// Layouts whose own keys carry the Latin letters a to z. Any other source may have none: a Cyrillic, Greek, Hebrew or
// Arabic layout, or an input method (IBus), which turns keys into text of its own.
const LATIN_LAYOUTS = new Set(['us', 'gb', 'ie', 'au', 'nz', 'ca', 'za', 'ng', 'gh', 'ke', 'tz', 'ph', 'id', 'my', 'jp', 'kr', 'cn', 'de', 'at', 'ch', 'fr', 'be', 'nl', 'es', 'latam', 'pt', 'br', 'it', 'mt', 'epo', 'se', 'no', 'dk', 'fi', 'is', 'fo', 'ee', 'lv', 'lt', 'pl', 'cz', 'sk', 'hu', 'ro', 'si', 'hr', 'ba', 'al', 'tr', 'az', 'vn']);

// The input sources that may have no Latin letters, as a sentence names them ("ru", "ibus:mozc-jp").
export const nonLatinSources = (layouts: GnomeLayouts): string[] =>
    layouts.sources
        .filter((source) => !(source.startsWith("xkb:") && LATIN_LAYOUTS.has(source.slice("xkb:".length).split("+")[0] ?? "")))
        .map((source) => source.replace(/^xkb:/, ""));

const gnomeLayouts = async (): Promise<GnomeLayouts | undefined> => {
    if (!/GNOME/i.test(environment()["XDG_CURRENT_DESKTOP"] ?? "")) {
        return undefined;
    }
    try {
        return parseGnomeLayouts((await runOutput("gsettings", ["list-recursively", "org.gnome.desktop.input-sources"], undefined, 5_000)).stdout);
    } catch {
        // allow(silent-catch): without gsettings the layout is not known, which leaves the after-typing caveat
        return undefined;
    }
};

const PASTE_INSTEAD = "put the text on the clipboard with the clipboard tool and paste it with ctrl+v";

const SKIPS = "The desktop types only characters its active keyboard layout has keys for, and skips any other without a word";

/* Before the portal types `text`: refuses where GNOME's settings show some of its characters certainly have no key,
   and answers the caveat for after typing where some may not; undefined where every character is safe to type. */
export const portalTypingCaveat = async (text: string): Promise<string | undefined> => {
    const risky = layoutDependent(text);
    const letters = /[A-Za-z]/.test(text);
    if (risky.length === 0 && !letters) {
        return undefined;
    }
    const layouts = await gnomeLayouts();
    if (risky.length > 0 && layouts !== undefined && onlyUsLayout(layouts)) {
        throw new DesktopError(
            `Nothing was typed: this computer's only keyboard layout is English (US), which has no key for ${nameCharacters(risky)}, and its desktop skips a character with no key without a word. ` +
                `To enter the text whole, ${PASTE_INSTEAD}; or type it without those characters.`,
        );
    }
    const others = layouts === undefined || !letters ? "" : nonLatinSources(layouts).join(", ");
    if (risky.length > 0) {
        const latin = others.length === 0 ? "" : `, and the Latin letters too (${others} may be the layout in use, and may have none)`;
        return `${SKIPS}: check on screen that ${nameCharacters(risky)} went in${latin}, or ${PASTE_INSTEAD}.`;
    }
    return others.length === 0 ? undefined : `${SKIPS}: ${others} may be the layout in use, and may have no Latin letters, so check on screen that the text went in, or ${PASTE_INSTEAD}.`;
};

// After ydotool typed `text`: the characters a US layout's key positions cannot give, or undefined where there are none.
export const ydotoolTypingCaveat = (text: string): string | undefined => {
    const risky = layoutDependent(text);
    return risky.length === 0
        ? undefined
        : `Typed with ydotool, which presses keys where a US layout has them and knows no key for ${nameCharacters(risky)}: check on screen whether they went in, or ${PASTE_INSTEAD}.`;
};
