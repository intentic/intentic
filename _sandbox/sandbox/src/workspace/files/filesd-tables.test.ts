import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PACKED_EXTENSIONS } from "@intentic/sandbox-contract/formats/packed-formats";
import { compareNames } from "@intentic/sandbox-contract/schemas/workspace/name-order";
import { MIME_BY_EXT } from "./workspace-files-download.js";

// The lists filesd answers by, which are the daemon's own: its MIME types, the formats a ZIP stores as they are, and the
// order names are listed in. filesd has no ICU, so that order is a table here, one rank a character, taken from the very
// collator the daemon sorts with. A stale file fails this test once and is written anew.

const FILE = join(import.meta.dirname, "../../../../filesd/src/tables.blood");
const FROM = 0x20;
const TO = 0x530;

// `·` joins the letter before it, and the rest are digits or letter pairs in another dress: filesd leaves a folder that
// holds such a name to the daemon, as it does for every script the table does not reach.
const LEFT_OUT = new Set("·²³¹¼½¾ƍƾȸȹ");
const DIGITS = [..."0123456789"];
const LETTERS = [..."abcdefghijklmnopqrstuvwxyz"];
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const same = (left: string, right: string): boolean => collator.compare(left, right) === 0;

const SILENT = 1;
const PAIR = 0x8000;

const ranks = (): number[] => {
    const known = Array.from({ length: TO - FROM }, (_, at) => String.fromCodePoint(FROM + at)).filter(
        (char) => !/[\p{Cn}\p{Cc}]/u.test(char) && !LEFT_OUT.has(char) && !(char >= "\u{250}" && char < "\u{300}"),
    );
    const rank = new Map(DIGITS.map((digit) => [digit, 0]));
    const spoken: string[] = [];
    for (const char of known.filter((one) => !DIGITS.includes(one))) {
        if (same(`a${char}b`, "ab")) {
            rank.set(char, SILENT);
            continue;
        }
        const pair = /[a-z]/iu.test(char)
            ? undefined
            : LETTERS.flatMap((first) => LETTERS.map((second) => first + second)).find((both) => same(char, both));
        if (pair === undefined) {
            spoken.push(char);
        } else {
            rank.set(char, PAIR + LETTERS.indexOf(pair[0] ?? "") * 26 + LETTERS.indexOf(pair[1] ?? ""));
        }
    }
    let next = SILENT;
    let previous = "";
    for (const char of [...spoken, "0"].toSorted(collator.compare)) {
        next += previous !== "" && same(previous, char) ? 0 : 1;
        previous = char;
        for (const one of char === "0" ? DIGITS : [char]) {
            rank.set(one, next);
        }
    }
    return Array.from({ length: TO - FROM }, (_, at) => rank.get(String.fromCodePoint(FROM + at)) ?? 0);
};

const rows = (numbers: readonly number[]): string =>
    Array.from({ length: Math.ceil(numbers.length / 16) }, (_, row) => `    ${numbers.slice(row * 16, row * 16 + 16).join(", ")},`).join("\n");

const source = (): string => `/// Written by _sandbox/sandbox/src/workspace/files/filesd-tables.test.ts from the daemon's own lists. Do not edit.
namespace filesd.tables

/// The first character \`RANKS\` has.
pub const RANKS_FROM: u32 = ${FROM}

/// Where each character sorts: 0 for one not in the table, ${SILENT} for one that does not count, ${PAIR} and above for two letters written as one.
pub const RANKS: [u16; ${TO - FROM}] = [
${rows(ranks())}
]

/// The content type of a file by its lowercased extension.
pub fn type_of(extension: str) -> str {
    match extension {
${Object.entries(MIME_BY_EXT)
    .map(([extension, type]) => `        "${extension}" => "${type}",`)
    .join("\n")}
        _ => "application/octet-stream",
    }
}

/// Whether a file of this extension is compressed already.
pub fn is_packed(extension: str) -> bool {
    match extension {
${[...PACKED_EXTENSIONS].map((extension) => `        "${extension}" => true,`).join("\n")}
        _ => false,
    }
}
`;

test("the tables filesd answers by are the daemon's", () => {
    const wanted = source();
    let written = "";
    try {
        written = readFileSync(FILE, "utf8");
    } catch {
        // not there yet: written below
    }
    if (written !== wanted) {
        writeFileSync(FILE, wanted);
    }
    expect(written).toBe(wanted);
});

// What filesd does with the table (src/order.blood), so that a table that no longer tells the truth is noticed here,
// where the collator is.
const rankOf = ranks();
const spelled = (name: string): readonly (number | string)[] => {
    const out: (number | string)[] = [];
    for (let at = 0; at < name.length; at += 1) {
        const digits = /^[0-9]+/u.exec(name.slice(at))?.[0];
        if (digits !== undefined) {
            out.push(rankOf[0x30 - FROM] ?? 0, digits.replace(/^0+/u, ""));
            at += digits.length - 1;
            continue;
        }
        const rank = rankOf[(name.codePointAt(at) ?? 0) - FROM] ?? 0;
        if (rank >= PAIR) {
            out.push(rankOf[0x61 + Math.floor((rank - PAIR) / 26) - FROM] ?? 0, rankOf[0x61 + ((rank - PAIR) % 26) - FROM] ?? 0);
        } else if (rank !== SILENT) {
            out.push(rank);
        }
    }
    return out;
};
const compareSpelled = (left: string, right: string): number => {
    const [a, b] = [spelled(left), spelled(right)];
    for (let at = 0; at < Math.min(a.length, b.length); at += 1) {
        const [x, y] = [a[at] ?? 0, b[at] ?? 0];
        if (x !== y) {
            const longer = typeof x === "string" && typeof y === "string" ? x.length - y.length : 0;
            return longer !== 0 ? longer : x < y ? -1 : 1;
        }
    }
    return a.length - b.length || (left < right ? -1 : left > right ? 1 : 0);
};

test("names sort by the table as the collator sorts them", () => {
    const chars = Array.from({ length: TO - FROM }, (_, at) => String.fromCodePoint(FROM + at)).filter((_, at) => rankOf[at] !== 0);
    // A mark counts for nothing after a Latin letter; after another script's it can make a letter of its own, and filesd leaves those.
    const spoken = chars.filter((char) => char < "\u{300}" || char >= "\u{370}");
    const latin = chars.filter((char) => char < "\u{370}");
    const common = [..."aAbBzZ019 -_.()"];
    // a fixed sequence, so a failure is the same failure on the next run
    let seed = 7;
    const under = (limit: number): number => {
        seed = (seed * 48271) % 2147483647;
        return seed % limit;
    };
    const name = (of: readonly string[]): string =>
        Array.from({ length: 1 + under(5) }, () => (under(3) === 0 ? of[under(of.length)] : common[under(common.length)])).join("");
    const wrong: string[] = [];
    for (let round = 0; round < 60_000; round += 1) {
        const of = round % 2 === 0 ? spoken : latin;
        const left = name(of);
        const right = under(2) === 0 ? name(of) : left.slice(0, under(left.length + 1)) + name(of);
        if (Math.sign(compareNames(left, right)) !== Math.sign(compareSpelled(left, right))) {
            wrong.push(`${JSON.stringify(left)} ${JSON.stringify(right)}`);
        }
    }
    expect(wrong).toEqual([]);
});
