// Random terminal output for holding the native screen against xterm.js: everything a program can print that moves,
// overwrites, erases or resets, along with input no program should send.

// A small deterministic generator (mulberry32), so a failing seed can be run again.
export const randomOf = (seed: number) => {
    let state = seed;
    return (below: number): number => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
        return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
    };
};

type Random = ReturnType<typeof randomOf>;

export interface StreamCase {
    readonly cols: number;
    readonly rows: number;
    readonly scrollback: number;
    // An update is taken after each chunk that says so.
    readonly chunks: readonly { readonly bytes: Buffer; readonly update: boolean }[];
}

const WORDS = ["error", "ok", "żółć", "日本語", "e\u0301a\u0308", "─│┌┐", "👍🏽", "\u{20000}", "ｆｕｌｌ", "x", "  ", "a\u200bb", "\u0301", "\ufeff", "𝒳", "क्षि"];
const CSI_FINALS = "@ABCDEFGHIJKLMPSTXZ`abdefghlmnrsuq";
const MODES = [2, 3, 4, 6, 7, 20, 25, 45, 47, 1047, 1048, 1049, 2004, 2026];

const pick = <T>(random: Random, from: ArrayLike<T>): T => from[random(from.length)] as T;

const csi = (random: Random): string => {
    const final = pick(random, CSI_FINALS);
    const small = (): string => (random(4) === 0 ? "" : String(random(14)));
    if (final === "J") {
        // The emulator throws on ESC[1J in the last column of the last line; never sent from there.
        return random(4) === 0 ? "\x1b[2G\x1b[1J" : `\x1b[${random(5) === 0 ? "?" : ""}${pick(random, ["", "0", "2", "3"])}J`;
    }
    if (final === "h" || final === "l") {
        const modes = Array.from({ length: random(3) + 1 }, () => String(pick(random, MODES)));
        return `\x1b[${random(4) === 0 ? "" : "?"}${modes.join(";")}${final}`;
    }
    if (final === "m") {
        return `\x1b[${pick(random, ["", "0", "1;32", "38;5;0", "48;2;0;0;0", "38:2::1:2:3", "4:3", "0;1", "38;5;0;0", "58;2;1;0;0;0"])}m`;
    }
    return `\x1b[${random(8) === 0 ? "?" : ""}${Array.from({ length: random(4) }, small).join(";")}${final}`;
};

const PIECES: readonly ((random: Random) => string)[] = [
    (random) => pick(random, WORDS),
    (random) => pick(random, WORDS) + pick(random, WORDS),
    (random) => "x".repeat(random(50)),
    (random) => "日".repeat(random(12)),
    () => "\r\n",
    () => "\n",
    () => "\r\n",
    (random) => `line ${String(random(1000))}\r\n`,
    (random) => pick(random, ["\r", "\b", "\t", "\v", "\f", "\b\b", "\x07", "\x0e", "\x0f", "\0", "\x7f"]),
    csi,
    csi,
    csi,
    csi,
    (random) => `\x1b${pick(random, "78DEHMc=>no|}~\\<")}`,
    (random) => `\x1b${pick(random, "()*+-./")}${pick(random, "0AB4C5RQKYE6ZH7=x")}`,
    (random) => pick(random, ["\x1b[?6l\x1b#8", "\x1b%G", "\x1b%@", "\x1b[!p", '\x1b[1"q', '\x1b[0"q', "\x1b[2 q", "\x1b[ @", "\x1b[2 A", "\x1b[2'}", "\x1b[2'~"]),
    (random) => pick(random, ["\u0084", "\u0085", "\u0088", "\u009b2A", "\u009dtitle\u009c", "\u0090q\u009c", "\u0098x\u009c", "\u009a"]),
    (random) => pick(random, ["\x1b]0;title\x07", "\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\", "\x1b]0;ti\ttle\x1b[31m", "\x1bPq#0;1\x1b\\", "\x1bP1$r\x18", "\x1b_apc é", "\x1b^pm\x1b\\", "\x1bXsos\x1b\\"]),
    // After a NUL, since a title inside a run of characters splits it here and not there: that shows with wrapping off and a
    // wide character past the last column, and nowhere else.
    (random) => `\0${pick(random, ["\x1bktitle\x1b\\", "\x1bktitle\x07", "\x1bkti\x1b[tle\x1b\\", "\x1b\x1bkt\x07", "\x1b\x1b[1mA"])}`,
    (random) => `\x1b[${pick(random, ["12;34;", "1:2:3:4;5", "1;".repeat(40), "<5", "5<", "1 ", "1$", "5\n", "5\x18", "5é"])}${pick(random, CSI_FINALS.replace(/[bJ]/g, ""))}`,
    // Not with a function the emulator repeats that many times in a loop (I, L, M, S, T, Z, b): two billion turns.
    (random) => `\x1b[9999999999${pick(random, "@ABCDEFGHPX`adefr")}`,
    (random) => pick(random, ["\x1b[2;4r\x1b[4;1H\r\n\r\nregion\x1b[r", "\x1b[H\x1bM\x1bM", "\x1b[?1049h\x1b[Hfull", "\x1b[?1049l", "\x1b[2J\x1b[H", "\x1b[3J"]),
];

const BROKEN: readonly number[][] = [[0xff], [0xc0, 0x80], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0xf0, 0x9f], [0xf4, 0x90, 0x80, 0x80], [0x80], [0xe0, 0x80, 0x80]];

/** One case: a small screen, and chunks cut at any byte. */
export const randomStream = (seed: number): StreamCase => {
    const random = randomOf(seed);
    const chunks: { bytes: Buffer; update: boolean }[] = [];
    // Whether the last piece could be the first half of a character: then the next chunk is not looked at before more comes,
    // since Node holds back a few malformed endings that stay invisible until then.
    for (let step = random(40) + 5; step > 0; step--) {
        const pieces: Buffer[] = [];
        for (let count = random(12); count >= 0; count--) {
            pieces.push(random(60) === 0 ? Buffer.from([...pick(random, BROKEN), 0x41]) : Buffer.from(pick(random, PIECES)(random)));
        }
        const bytes = Buffer.concat(pieces);
        const cut = random(3) === 0 ? random(bytes.length + 1) : bytes.length;
        chunks.push({ bytes: bytes.subarray(0, cut), update: false }, { bytes: bytes.subarray(cut), update: random(3) !== 0 });
    }
    return {
        cols: pick(random, [10, 13, 20, 40, 80]),
        rows: pick(random, [2, 3, 6, 10]),
        scrollback: pick(random, [0, 3, 20, 5000]),
        chunks,
    };
};
