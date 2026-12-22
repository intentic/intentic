import { isPhoneJid, jidUser } from "./content.js";
import type { DirectoryEntry } from "./store-directory.js";

// Finding the person or group someone meant by a name or a number, among the directory's entries.

export type Resolution =
    | { readonly kind: "found"; readonly entry: DirectoryEntry }
    | { readonly kind: "ambiguous"; readonly candidates: readonly DirectoryEntry[] }
    | { readonly kind: "none" };

// Case- and accent-insensitive form for matching names; only Latin combining accents are dropped, since the marks of
// scripts like Khmer or Devanagari are letters, not decoration.
export const foldName = (text: string): string =>
    text
        .normalize("NFKD")
        .replaceAll(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replaceAll(/\s+/g, " ")
        .trim();

const namesOf = (entry: DirectoryEntry): string[] =>
    [entry.name, entry.chatName, entry.notify, entry.verified, entry.username].filter((name): name is string => name !== undefined);

// 0: a name equals the query; 1: every query word starts a word of one name; 2: a name or number contains it.
const rank = (entry: DirectoryEntry, query: string, digits: string): number | undefined => {
    const names = namesOf(entry).map(foldName);
    if (names.includes(query)) {
        return 0;
    }
    const words = query.split(" ");
    if (names.some((name) => words.every((word) => name.split(" ").some((part) => part.startsWith(word))))) {
        return 1;
    }
    if (names.some((name) => name.includes(query))) {
        return 2;
    }
    if (digits.length >= 4 && [entry.phone, entry.jid].some((jid) => jid !== undefined && isPhoneJid(jid) && jidUser(jid).includes(digits))) {
        return 2;
    }
    return undefined;
};

/** The entries `text` could mean, best match first and then most recently active. */
export const ranked = (entries: readonly DirectoryEntry[], text: string): { entry: DirectoryEntry; tier: number }[] => {
    const query = foldName(text);
    if (query === "") {
        return [];
    }
    const digits = /^\+?[\d\s().-]+$/.test(text.trim()) ? text.replaceAll(/\D/g, "") : "";
    return entries
        .flatMap((entry) => {
            const tier = rank(entry, query, digits);
            return tier === undefined ? [] : [{ entry, tier }];
        })
        .toSorted((a, b) => a.tier - b.tier || (b.entry.lastAt ?? 0) - (a.entry.lastAt ?? 0));
};

/** The one entry `text` means, or the ones it could. */
export const resolveName = (entries: readonly DirectoryEntry[], text: string): Resolution => {
    const matches = ranked(entries, text);
    const [best] = matches;
    if (best === undefined) {
        return { kind: "none" };
    }
    const alone = matches.filter((match) => match.tier === best.tier).length === 1;
    // A loose substring hit is only taken when it is the sole hit of any kind.
    if (alone && (best.tier < 2 || matches.length === 1)) {
        return { kind: "found", entry: best.entry };
    }
    return { kind: "ambiguous", candidates: matches.slice(0, 10).map((match) => match.entry) };
};
