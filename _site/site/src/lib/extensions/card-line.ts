// THE ONE LINE A GALLERY CARD SHOWS (/extensions/). A registry description is the author's paragraph: it often opens on
// the extension's own name ("Deployments — …"), closes on what kind of package it is (", as a first-party intentic
// extension") and runs to 30 words. The card already names the extension, so its line keeps only what the extension
// does, at most twelve words, cut where the author's own punctuation ends a clause. The whole description stays on the
// extension's source page, which the card links.

const MAX_WORDS = 12;
const MIN_WORDS = 3;

const words = (text: string): number => text.split(/\s+/u).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;

/** Lower-case, without accents or separators, so "e-Urząd" matches `intentic.e-urzad`. */
const plain = (text: string): string =>
    text
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, "");

/** What kind of package it is, said wherever the author put it: the card is in a gallery of intentic extensions. */
const PACKAGE_NOTE = /,?\s*(?:—\s*)?\b(?:as\s+)?an?\s+(?:first-party\s+|standalone\s+)?intentic extension(?:\s+contributing\b[^—:,]*)?/gu;

/** Up to twelve words of `description` that say what the extension does; `name` is its registry name. */
export const cardLine = (description: string, name: string): string => {
    let line = description.replace(PACKAGE_NOTE, "").trim();

    // The extension's own name as the description's first words: the card's heading already says it.
    const lead = /^([^\s,:—]+(?:\s[^\s,:—]+)?)(?:\s+—\s+|,\s+|:\s+)/u.exec(line);
    const own = plain(name.split(".").at(-1) ?? name);
    if (lead?.[1] !== undefined && plain(lead[1]) === own) {
        line = line.slice(lead[0].length);
    }

    // The first clause, where the author's dash or colon ends it.
    const clause = /\s+—\s+|:\s+/u.exec(line);
    if (clause !== null && words(line.slice(0, clause.index)) >= MIN_WORDS) {
        line = line.slice(0, clause.index);
    }

    // Still long: the last comma that keeps it within the budget, or the budget itself.
    if (words(line) > MAX_WORDS) {
        const commas = [...line.matchAll(/,\s/gu)].map((match) => match.index).filter((at) => words(line.slice(0, at)) <= MAX_WORDS);
        const cut = commas.filter((at) => words(line.slice(0, at)) >= MIN_WORDS).at(-1);
        line =
            cut === undefined
                ? `${line
                      .split(/\s+/u)
                      .slice(0, MAX_WORDS)
                      .join(" ")
                      .replace(/[,;:]$/u, "")}…`
                : line.slice(0, cut);
    }

    line = line.replace(/[\s,;:.]+$/u, "");
    return line.charAt(0).toUpperCase() + line.slice(1);
};
