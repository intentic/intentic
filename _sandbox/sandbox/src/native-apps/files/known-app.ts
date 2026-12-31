import type { AppListing } from "@intentic/sandbox-contract/schemas/native-apps";

/* WHICH APP OF THE CATALOG AN INSTALLER IS (2026-12-31): by the names it carries (its own, its file's), read down to the
   app's name: "DiscordSetup.exe" and "Discord - https://discord.com/" are both Discord. Only a whole name counts, never a
   part of one, since the answer is offered in the file's place. A file that names itself after another app gets that app
   offered, which is the safer of the two. */

// Said of an installer rather than of the app in it.
const INSTALLER_WORDS = ["setup", "installer", "install", "bootstrapper", "stub"] as const;
const EDITIONS = "full offline online web user system machine portable latest stable release official package edition".split(" ");
const SYSTEMS = "windows win win32 win64 linux debian ubuntu x64 x86 x32 i386 i686 amd64 arm64 aarch64 64bit 32bit bit".split(" ");
const BUILD_WORDS: ReadonlySet<string> = new Set([...INSTALLER_WORDS, ...EDITIONS, ...SYSTEMS]);
// Said of the app by some and left out by others: "Telegram Desktop", "FileZilla Client".
const LOOSE_WORDS = new Set(["desktop", "client", "app", "application", "for", "the"]);
const MAKERS = new Set(["microsoft", "google", "mozilla"]);

const GLUED = new RegExp(`(?<=.)(?:${INSTALLER_WORDS.join("|")})(?:full|stub)?$`, "iu");
const isNumber = (word: string): boolean => /^v?\d+(?:\w{0,2})?$/u.test(word);

// Its words, lower case, without an address or anything in brackets, "DiscordSetup" read as two.
const wordsOf = (name: string): string[] =>
    name
        .replace(/\s+-\s+https?:.*$/iu, "")
        .replace(/\([^)]*\)|\[[^\]]*\]/gu, " ")
        .split(/[^\p{L}\p{N}+]+/u)
        .flatMap((word) => [word.replace(GLUED, ""), GLUED.test(word) ? "setup" : ""])
        .map((word) => word.toLowerCase())
        .filter((word) => word !== "");

const withoutLast = (words: readonly string[], drop: ReadonlySet<string>): readonly string[] => {
    const last = words.at(-1);
    return words.length > 1 && last !== undefined && drop.has(last) ? withoutLast(words.slice(0, -1), drop) : words;
};

// Every way a name may be how the catalog has it, the fullest first: "microsoftvisualstudiocode", "visualstudiocode".
const keysOf = (name: string): readonly string[] => {
    // A number that opens a name is part of it (7-Zip, 0 A.D.); any other is a version.
    const named = wordsOf(name).filter((word, index) => index === 0 || !(isNumber(word) || BUILD_WORDS.has(word)));
    const loose = withoutLast(named, LOOSE_WORDS);
    const [first, ...rest] = loose;
    const bare = first !== undefined && rest.length > 0 && MAKERS.has(first) ? rest : loose;
    return [...new Set([named, loose, bare].map((words) => words.join("")))].filter((key) => key !== "");
};

/** The listing one of `names` is, the first name's match first; undefined where none is. Pure. */
export const knownApp = (names: readonly string[], listings: readonly Pick<AppListing, "id" | "name">[]): string | undefined => {
    const byKey = new Map(listings.flatMap(({ id, name }) => [...keysOf(name), id.replaceAll("-", "")].map((key) => [key, id] as const)).toReversed());
    for (const key of names.flatMap(keysOf)) {
        const found = byKey.get(key);
        if (found !== undefined) {
            return found;
        }
    }
    return undefined;
};

// "install-potter.sh": a script says first what others say last.
const FIRST_WORDS = new RegExp(`^(?:${INSTALLER_WORDS.join("|")})[_-]+(?=\\p{L})`, "iu");
const LAST_WORDS = new RegExp(`[\\s_.-]+(?:${[...INSTALLER_WORDS, "package", "release", "x64", "x86", "amd64", "arm64", "x86_64", "win64", "win32"].join("|")}|v?\\d[\\w.+~-]*|\\([^)]*\\))$`, "iu");

/** An installer's name as its reader calls the app: "Obsidian-1.8.4" is Obsidian, "DiscordSetup" Discord. Pure. */
export const appName = (said: string): string => {
    let name = said
        .replace(/\s+-\s+https?:.*$/iu, "")
        .trim()
        .replace(FIRST_WORDS, "");
    for (let shorter = name.replace(LAST_WORDS, ""); shorter !== name && shorter !== ""; shorter = name.replace(LAST_WORDS, "")) {
        name = shorter.trim();
    }
    const unglued = name.replace(GLUED, "").trim();
    return unglued === "" ? name : unglued;
};

/** Whether a name says only that it installs something: "install", "setup-x64". */
export const isNameless = (name: string): boolean => wordsOf(name).every((word) => isNumber(word) || BUILD_WORDS.has(word));
