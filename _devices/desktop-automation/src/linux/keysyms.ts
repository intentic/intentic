import { parseChord } from "../keys.js";
import { DesktopError } from "../types.js";

/* KEYS AS X11 KEYSYMS (2026-12-04), which is what the Remote Desktop portal presses: NotifyKeyboardKeysym takes one, and
   the compositor finds the key that makes it in the person's own layout, with Shift or AltGr held where that layout
   needs them. Mutter drops a keysym its layout has no key for (it logs "No keycode found for keyval"), so a letter goes
   by the keysym layouts name it with: the legacy value where keysymdef.h has one (Latin-2 to Latin-4, Cyrillic, Greek,
   Hebrew, Arabic, Thai, typographic marks), the Unicode form (0x01000000 + code point) for the rest. A character the
   active layout has no key for is still skipped: layouts.ts says so to the agent. */

const NAMED: ReadonlyMap<string, number> = new Map([
    ["Return", 0xff0d],
    ["Tab", 0xff09],
    ["Escape", 0xff1b],
    ["BackSpace", 0xff08],
    ["Delete", 0xffff],
    ["Insert", 0xff63],
    ["Home", 0xff50],
    ["Left", 0xff51],
    ["Up", 0xff52],
    ["Right", 0xff53],
    ["Down", 0xff54],
    ["Page_Up", 0xff55],
    ["Page_Down", 0xff56],
    ["End", 0xff57],
    ["Menu", 0xff67],
    ["Print", 0xff61],
    ["Pause", 0xff13],
    ["Scroll_Lock", 0xff14],
    ["Num_Lock", 0xff7f],
    ["Caps_Lock", 0xffe5],
    ["KP_Enter", 0xff8d],
    ["space", 0x20],
    ["minus", 0x2d],
    ["equal", 0x3d],
    ["plus", 0x2b],
    ["comma", 0x2c],
    ["period", 0x2e],
    ["slash", 0x2f],
    ["backslash", 0x5c],
    ["semicolon", 0x3b],
    ["apostrophe", 0x27],
    ["grave", 0x60],
    ["bracketleft", 0x5b],
    ["bracketright", 0x5d],
    ["Shift_L", 0xffe1],
    ["Shift_R", 0xffe2],
    ["Control_L", 0xffe3],
    ["Control_R", 0xffe4],
    ["Alt_L", 0xffe9],
    ["Alt_R", 0xffea],
    ["Super_L", 0xffeb],
    ["Super_R", 0xffec],
    ["XF86AudioLowerVolume", 0x1008ff11],
    ["XF86AudioMute", 0x1008ff12],
    ["XF86AudioRaiseVolume", 0x1008ff13],
    ["XF86AudioPlay", 0x1008ff14],
    ["XF86AudioStop", 0x1008ff15],
    ["XF86AudioPrev", 0x1008ff16],
    ["XF86AudioNext", 0x1008ff17],
]);

// A modifier pressed on its own ("super" opens GNOME's overview) is named by its modifier word.
const LONE_MODIFIERS: readonly (readonly [string, number])[] = [
    ["super", 0xffeb],
    ["win", 0xffeb],
    ["windows", 0xffeb],
    ["meta", 0xffeb],
    ["cmd", 0xffeb],
    ["ctrl", 0xffe3],
    ["control", 0xffe3],
    ["alt", 0xffe9],
    ["shift", 0xffe1],
];

const BY_LOWER_NAME: ReadonlyMap<string, number> = new Map([...[...NAMED].map(([name, keysym]) => [name.toLowerCase(), keysym] as const), ...LONE_MODIFIERS]);

export const MODIFIER_KEYSYM = { ctrl: 0xffe3, shift: 0xffe1, alt: 0xffe9, super: 0xffeb } as const;

/* Every keysym below 0xfe00 that keysymdef.h (xorgproto 2024.1) gives one exact character above U+00FF, in runs: the
   character at index i is keysym start + i, and a space is a keysym this table leaves out. Mutter matches the number,
   so where a layout names a character by its legacy keysym (Greek_alpha is 0x7e1), the Unicode form (0x10003b1) finds
   no key. Where two keysyms, or a keysym and the Unicode form, spell one character, the table keeps the spelling
   xkeyboard-config 2.42's layouts use most, which leaves 19 characters (U+2015, U+21D2, ...) to the Unicode form.
   Generated from those two sources' text. */
const LEGACY_RUNS: readonly (readonly [number, string])[] = [
    [0x1a1, "Ą˘Ł ĽŚ  ŠŞŤŹ ŽŻ ą˛ł ľśˇ šşťź˝žżŔ  Ă ĹĆ Č Ę Ě  ĎĐŃŇ  Ő  ŘŮ Ű  Ţ ŕ  ă ĺć č ę ě  ďđńň  ő  řů ű  ţ˙"],
    [0x2a1, "Ħ    Ĥ  İ ĞĴ    ħ    ĥ  ı ğĵ        ĊĈ              Ġ  Ĝ    ŬŜ      ċĉ              ġ  ĝ    ŭŝ"],
    [0x3a2, "ĸŖ ĨĻ   ĒĢŦ      ŗ ĩļ   ēģŧŊ ŋĀ      Į    Ė  Ī ŅŌĶ     Ų   ŨŪ ā      į    ė  ī ņōķ     ų   ũū"],
    [0x47e, "‾"],
    [0x4a1, "。「」、・ヲァィゥェォャュョッーアイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワン゛゜"],
    [0x5ac, "،              \u061b   \u061f \u0621\u0622\u0623\u0624\u0625\u0626\u0627\u0628\u0629\u062a\u062b\u062c\u062d\u062e\u062f\u0630\u0631\u0632\u0633\u0634\u0635\u0636\u0637\u0638\u0639\u063a     \u0640\u0641\u0642\u0643\u0644\u0645\u0646\u0647\u0648\u0649\u064a\u064b\u064c\u064d\u064e\u064f\u0650\u0651\u0652"],
    [0x6a1, "ђѓёєѕіїјљњћќґўџ№ЂЃЁЄЅІЇЈЉЊЋЌҐЎЏюабцдефгхийклмнопярстужвьызшэщчъЮАБЦДЕФГХИЙКЛМНОПЯРСТУЖВЬЫЗШЭЩЧЪ"],
    [0x7a1, "ΆΈΉΊΪ ΌΎΫ Ώ  ΅  άέήίϊΐόύϋΰώ     ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣ ΤΥΦΧΨΩ       αβγδεζηθικλμνξοπρσςτυφχψω"],
    [0x8a1, "⎷  ⌠⌡ ⎡⎣⎤⎦⎛⎝⎞⎠⎨⎬           ≤≠≥∫∴∝∞  ∇  ∼≃   ⇔        √   ⊂ ∩∪"],
    [0x8ef, "∂      ƒ    ←↑→↓"],
    [0x9e0, "◆▒␉␌␍␊  ␤␋┘  └┼⎺⎻─⎼⎽├┤┴┬│"],
    [0xaa1, "\u2003\u2002\u2004\u2005\u2007\u2008\u2009 —–   …‥⅓⅔⅕⅖⅗⅘⅙⅚℅  ‒       ⅛⅜⅝⅞  ™      ‘’“”℞‰′″ ✝"],
    [0xaec, "♣♦♥ ✠†‡ ✗♯♭♂♀ ⌕℗‸‚„"],
    [0xbca, "∘"],
    [0xcdf, "‗\u05d0\u05d1\u05d2\u05d3\u05d4\u05d5\u05d6\u05d7\u05d8\u05d9\u05da\u05db\u05dc\u05dd\u05de\u05df\u05e0\u05e1\u05e2\u05e3\u05e4\u05e5\u05e6\u05e7\u05e8\u05e9\u05ea"],
    [0xda1, "กขฃคฅฆงจฉชซฌญฎฏฐฑฒณดตถทธนบปผฝพฟภมยรฤลฦวศษสหฬอฮฯะ\u0e31าำ\u0e34\u0e35\u0e36\u0e37\u0e38\u0e39\u0e3a    ฿เแโใไๅๆ\u0e47\u0e48\u0e49\u0e4a\u0e4b\u0e4c\u0e4d  ๐๑๒๓๔๕๖๗๘๙"],
    [0xea1, "ㄱㄲㄳㄴㄵㄶㄷㄸㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅃㅄㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣᆨᆩᆪᆫᆬᆭᆮᆯᆰᆱᆲᆳᆴᆵᆶᆷᆸᆹᆺᆻᆼᆽᆾᆿᇀᇁᇂㅭㅱㅸㅿㆁㆄㆆㆍㆎᇫᇰᇹ"],
    [0x13bc, "ŒœŸ"],
    [0x20ac, "€"],
];

const LEGACY: ReadonlyMap<string, number> = new Map(
    LEGACY_RUNS.flatMap(([start, chars]) => [...chars].flatMap((char, index) => (char === " " ? [] : [[char, start + index] as const]))),
);

// The keysym that types `char`, or undefined for a control character nothing should press. A newline (LF or CR) is Enter.
export const keysymOf = (char: string): number | undefined => {
    const code = char.codePointAt(0) ?? 0;
    if (char === "\n" || char === "\r") {
        return 0xff0d;
    }
    if (char === "\t") {
        return 0xff09;
    }
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code < 0xa0)) {
        return undefined;
    }
    if (code <= 0xff) {
        return code;
    }
    return LEGACY.get(char) ?? 0x0100_0000 + code;
};

// Text as the keysyms that type it, one per character; a CRLF is one Enter.
export const textKeysyms = (text: string): number[] =>
    [...text.replaceAll("\r\n", "\n")].map((char) => keysymOf(char)).filter((keysym): keysym is number => keysym !== undefined);

export interface KeysymChord {
    readonly modifiers: readonly number[];
    readonly key: number;
}

// One chord of keys.ts's vocabulary as keysyms. With a modifier held, a capital letter is its key: "ctrl+C" is Ctrl+C,
// not Ctrl+Shift+C, which is spelled with the shift.
export const chordKeysyms = (combo: string): KeysymChord => {
    const chord = parseChord(combo);
    const modifiers = chord.modifiers.map((modifier) => MODIFIER_KEYSYM[modifier]);
    if ([...chord.key].length === 1) {
        const char = modifiers.length > 0 && /^[A-Z]$/.test(chord.key) ? chord.key.toLowerCase() : chord.key;
        const key = keysymOf(char);
        if (key !== undefined) {
            return { modifiers, key };
        }
    }
    const fkey = /^[fF](\d{1,2})$/.exec(chord.key);
    const index = Number(fkey?.[1] ?? 0);
    if (index >= 1 && index <= 35) {
        return { modifiers, key: 0xffbe + index - 1 };
    }
    const named = NAMED.get(chord.key) ?? BY_LOWER_NAME.get(chord.key.toLowerCase());
    if (named === undefined) {
        throw new DesktopError(
            `"${chord.key}" is not a key this desktop knows, so nothing was pressed. Name it as a letter, a digit, F1–F24, or an X11 key name like Return, Tab, Escape, Page_Up.`,
        );
    }
    return { modifiers, key: named };
};
