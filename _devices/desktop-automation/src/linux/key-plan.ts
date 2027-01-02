import { chordKeysyms, MODIFIER_KEYSYM, textKeysyms } from "./keysyms.js";
import type { Modifier } from "../keys.js";
import { DesktopError } from "../types.js";

/* TEXT AND CHORDS AS THE KEYS OF A KEYBOARD OF OUR OWN (2026-12-31), for a compositor that takes one from a program
   (`zwp_virtual_keyboard_v1`, linux/hands.ts). The keyboard brings its own layout, so the person's does not matter: US
   keys where they are on any keyboard, which is what a page reads as `KeyboardEvent.code` and a shortcut is matched on.
   A character those keys lack is put on one of them behind AltGr, as a Polish or German layout has it. A keycode of its
   own, which is what wtype gives every character, is one Chromium does not know and drops. */

/** One key going down (1) or up (0), and the modifiers held while it does. */
export type KeyStroke = readonly [code: number, down: 0 | 1, modifiers: number];

/** The keyboard's layout as XKB text, and what is pressed on it. */
export interface KeyPlan {
    readonly keymap: string;
    readonly strokes: readonly KeyStroke[];
}

// evdev's codes, first key of each run, with what the US layout makes of it plain and shifted.
const US_ROWS: readonly (readonly [number, string, string])[] = [
    [2, "1234567890-=", "!@#$%^&*()_+"],
    [16, "qwertyuiop[]", "QWERTYUIOP{}"],
    [30, "asdfghjkl;'`", 'ASDFGHJKL:"~'],
    [43, "\\zxcvbnm,./", "|ZXCVBNM<>?"],
];

// XKB's names of the same keys, in the same order: what a layout's text calls them.
const US_NAMES: readonly string[] = [
    "AE01 AE02 AE03 AE04 AE05 AE06 AE07 AE08 AE09 AE10 AE11 AE12",
    "AD01 AD02 AD03 AD04 AD05 AD06 AD07 AD08 AD09 AD10 AD11 AD12",
    "AC01 AC02 AC03 AC04 AC05 AC06 AC07 AC08 AC09 AC10 AC11 TLDE",
    "BKSL AB01 AB02 AB03 AB04 AB05 AB06 AB07 AB08 AB09 AB10",
].flatMap((row) => row.split(" "));

interface UsKey {
    readonly code: number;
    readonly name: string;
    readonly plain: string;
    readonly shifted: string;
}

const US_KEYS: readonly UsKey[] = US_ROWS.flatMap(([first, plain, shifted]) =>
    [...plain].map((char, index) => ({ code: first + index, plain: char, shifted: shifted[index] ?? char })),
).map((key, index) => ({ ...key, name: US_NAMES[index] ?? "" }));

// Keys that make no character, by keysym.
const NAMED_CODE: ReadonlyMap<number, number> = new Map([
    [0x20, 57],
    [0xff0d, 28],
    [0xff09, 15],
    [0xff1b, 1],
    [0xff08, 14],
    [0xffff, 111],
    [0xff63, 110],
    [0xff50, 102],
    [0xff51, 105],
    [0xff52, 103],
    [0xff53, 106],
    [0xff54, 108],
    [0xff55, 104],
    [0xff56, 109],
    [0xff57, 107],
    [0xff67, 127],
    [0xff61, 99],
    [0xff13, 119],
    [0xff14, 70],
    [0xff7f, 69],
    [0xffe5, 58],
    [0xff8d, 96],
    [0xffe1, 42],
    [0xffe2, 54],
    [0xffe3, 29],
    [0xffe4, 97],
    [0xffe9, 56],
    [0xffea, 100],
    [0xffeb, 125],
    [0xffec, 126],
    [0x1008ff11, 114],
    [0x1008ff12, 113],
    [0x1008ff13, 115],
    [0x1008ff14, 164],
    [0x1008ff15, 166],
    [0x1008ff16, 165],
    [0x1008ff17, 163],
    ...Array.from({ length: 10 }, (_, index) => [0xffbe + index, 59 + index] as const),
    [0xffc8, 87],
    [0xffc9, 88],
    ...Array.from({ length: 12 }, (_, index) => [0xffca + index, 183 + index] as const),
]);

const SHIFT = { code: 42, mask: 0x01 } as const;
// AltGr, where the layout has one (`keymapOf`): X's fifth modifier.
const ALT_GR = { code: 100, mask: 0x80 } as const;

const MODIFIER: ReadonlyMap<number, { readonly code: number; readonly mask: number }> = new Map([
    [MODIFIER_KEYSYM.shift, SHIFT],
    [MODIFIER_KEYSYM.ctrl, { code: 29, mask: 0x04 }],
    [MODIFIER_KEYSYM.alt, { code: 56, mask: 0x08 }],
    [MODIFIER_KEYSYM.super, { code: 125, mask: 0x40 }],
]);

/** The key of a modifier, and the bit it is in XKB's mask. */
export const modifierKey = (modifier: Modifier): { readonly code: number; readonly mask: number } => MODIFIER.get(MODIFIER_KEYSYM[modifier]) ?? SHIFT;

// A key and what is held to get its keysym.
interface Press {
    readonly code: number;
    readonly held: readonly { readonly code: number; readonly mask: number }[];
}

const US_PRESS: ReadonlyMap<number, Press> = new Map<number, Press>([
    ...US_KEYS.flatMap(({ code, plain, shifted }) => [
        [plain.charCodeAt(0), { code, held: [] }] as const,
        [shifted.charCodeAt(0), { code, held: [SHIFT] }] as const,
    ]),
    ...[...NAMED_CODE].map(([keysym, code]) => [keysym, { code, held: [] }] as const),
]);

// How many characters the US layout lacks fit on one keyboard: two on each of its keys, behind AltGr and behind both.
const FOREIGN_MOST = US_KEYS.length * 2;

const keysymWord = (keysym: number): string => `0x${keysym.toString(16)}`;

/* The layout as text, which the compositor compiles with the same xkeyboard-config the person's keyboard is made from.
   `foreign` are the keysyms put behind AltGr. */
const keymapOf = (foreign: readonly number[]): string => {
    const keys = US_KEYS.flatMap(({ name, plain, shifted }, index) => {
        const third = foreign[index];
        if (third === undefined) {
            return [];
        }
        const fourth = foreign[index + US_KEYS.length] ?? third;
        const levels = [plain.charCodeAt(0), shifted.charCodeAt(0), third, fourth].map(keysymWord).join(", ");
        return [`key <${name}> { type[Group1] = "FOUR_LEVEL", symbols[Group1] = [ ${levels} ] };`];
    });
    const symbols = keys.length === 0 ? "pc+us+inet(evdev)" : "pc+us+inet(evdev)+level3(ralt_switch)";
    return [
        "xkb_keymap {",
        'xkb_keycodes { include "evdev+aliases(qwerty)" };',
        'xkb_types { include "complete" };',
        'xkb_compat { include "complete" };',
        `xkb_symbols { include "${symbols}" ${keys.join(" ")} };`,
        "};",
    ].join("\n");
};

const pressOf = (keysym: number, foreign: readonly number[]): Press => {
    const known = US_PRESS.get(keysym);
    if (known !== undefined) {
        return known;
    }
    const at = foreign.indexOf(keysym);
    const key = US_KEYS[at % US_KEYS.length];
    if (at === -1 || key === undefined) {
        throw new DesktopError(`There is no key for keysym ${keysymWord(keysym)} on the keyboard laid out for this text.`);
    }
    return { code: key.code, held: at < US_KEYS.length ? [ALT_GR] : [ALT_GR, SHIFT] };
};

/* `presses` in order, every modifier held for as long as the presses that need it follow one another, as a hand does.
   A modifier's own key goes down before the state says it is held, and up before the state says it is not. */
const strokesOf = (presses: readonly Press[]): KeyStroke[] => {
    const strokes: KeyStroke[] = [];
    let held: Press["held"] = [];
    const masked = (): number => held.reduce((mask, modifier) => mask | modifier.mask, 0);
    const hold = (wanted: Press["held"]): void => {
        for (const modifier of held.toReversed().filter((one) => !wanted.some(({ code }) => code === one.code))) {
            strokes.push([modifier.code, 0, masked()]);
            held = held.filter(({ code }) => code !== modifier.code);
        }
        for (const modifier of wanted.filter((one) => !held.some(({ code }) => code === one.code))) {
            strokes.push([modifier.code, 1, masked()]);
            held = [...held, modifier];
        }
    };
    for (const press of presses) {
        hold(press.held);
        strokes.push([press.code, 1, masked()], [press.code, 0, masked()]);
    }
    hold([]);
    return strokes;
};

// How many characters go to the compositor at once: past a few hundred a program that is slow to read its keys has them
// queued against it, and the compositor hangs up on one whose queue is full.
const AT_ONCE = 100;

/** `text` as what is pressed for it, a hundred characters to a plan at most. */
export const typingPlans = (text: string): KeyPlan[] => {
    // One layout for as much of the text as fits on it: the compositor compiles each new one.
    const layouts: { readonly foreign: number[]; readonly keysyms: number[] }[] = [];
    for (const keysym of textKeysyms(text)) {
        let on = layouts.at(-1);
        const isNew = !US_PRESS.has(keysym) && on?.foreign.includes(keysym) !== true;
        if (on === undefined || (isNew && on.foreign.length === FOREIGN_MOST)) {
            on = { foreign: [], keysyms: [] };
            layouts.push(on);
        }
        if (isNew) {
            on.foreign.push(keysym);
        }
        on.keysyms.push(keysym);
    }
    return layouts.flatMap(({ foreign, keysyms }) => {
        const keymap = keymapOf(foreign);
        return Array.from({ length: Math.ceil(keysyms.length / AT_ONCE) }, (_, chunk) => ({
            keymap,
            strokes: strokesOf(keysyms.slice(chunk * AT_ONCE, (chunk + 1) * AT_ONCE).map((keysym) => pressOf(keysym, foreign))),
        }));
    });
};

/** One chord of keys.ts's vocabulary: its modifiers go down first, and up last. */
export const chordPlan = (combo: string): KeyPlan => {
    const { modifiers, key } = chordKeysyms(combo);
    const foreign = US_PRESS.has(key) ? [] : [key];
    const press = pressOf(key, foreign);
    const held = [
        ...modifiers.flatMap((keysym) => MODIFIER.get(keysym) ?? []),
        // "ctrl++" is a key that needs Shift itself.
        ...press.held.filter((needed) => !modifiers.some((keysym) => MODIFIER.get(keysym)?.code === needed.code)),
    ];
    return { keymap: keymapOf(foreign), strokes: strokesOf([{ code: press.code, held }]) };
};
