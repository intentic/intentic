// A key press as Input.dispatchKeyEvent takes it, read from either vocabulary an agent writes: Playwright's ("Enter",
// "ArrowLeft", "Control+a", "Shift+Tab"), which the sandbox's browser_press_key takes, and the desktop tools' ("Return",
// "ctrl+f"), which this package took first. Modifier and key names are matched without case; a single character is that
// character, typed. Shaped after Puppeteer's US layout: a key that produces text is sent with it, which is what makes the
// browser fire `keypress` and insert the character (and what makes Enter submit a form), and a modifier other than Shift
// produces no text, so Control+a selects rather than types.

export interface KeyPress {
    // CDP's bit field: Alt 1, Control 2, Meta 4, Shift 8.
    readonly modifiers: number;
    readonly key: string;
    readonly code: string;
    readonly keyCode: number;
    // What the press types, or "" for a key that types nothing.
    readonly text: string;
}

interface Named {
    readonly key: string;
    readonly code: string;
    readonly keyCode: number;
    readonly text: string;
}

const named = (key: string, keyCode: number, text = "", code = key): Named => ({ key, code, keyCode, text });

const ENTER = named("Enter", 13, "\r");
const ESCAPE = named("Escape", 27);
const DELETE = named("Delete", 46);

// Lower-cased names, each with the aliases agents reach for.
const NAMED_KEYS = new Map<string, Named>([
    ["enter", ENTER],
    ["return", ENTER],
    ["tab", named("Tab", 9)],
    ["escape", ESCAPE],
    ["esc", ESCAPE],
    ["backspace", named("Backspace", 8)],
    ["delete", DELETE],
    ["del", DELETE],
    ["insert", named("Insert", 45)],
    ["home", named("Home", 36)],
    ["end", named("End", 35)],
    ["pageup", named("PageUp", 33)],
    ["pagedown", named("PageDown", 34)],
    ["arrowleft", named("ArrowLeft", 37)],
    ["arrowup", named("ArrowUp", 38)],
    ["arrowright", named("ArrowRight", 39)],
    ["arrowdown", named("ArrowDown", 40)],
    ["left", named("ArrowLeft", 37)],
    ["up", named("ArrowUp", 38)],
    ["right", named("ArrowRight", 39)],
    ["down", named("ArrowDown", 40)],
    ["space", named(" ", 32, " ", "Space")],
    ...Array.from({ length: 12 }, (_unused, index): [string, Named] => [`f${index + 1}`, named(`F${index + 1}`, 112 + index)]),
]);

const ALT = 1;
const CONTROL = 2;
const META = 4;
const SHIFT = 8;

const modifierBit = (name: string, platform: NodeJS.Platform): number | undefined => {
    switch (name.toLowerCase()) {
        case "alt":
        case "option":
            return ALT;
        case "control":
        case "ctrl":
            return CONTROL;
        case "meta":
        case "cmd":
        case "command":
        case "super":
        case "win":
            return META;
        case "shift":
            return SHIFT;
        // Playwright's portable name: Command on a Mac, Control everywhere else.
        case "controlormeta":
            return platform === "darwin" ? META : CONTROL;
        default:
            return undefined;
    }
};

// The physical key a character sits on in a US layout, for the `code` and keyCode a page's handler may read; a
// character outside it still types, with no code.
const characterKey = (character: string, shifted: boolean): Named => {
    const upper = character.toUpperCase();
    if (/^[a-z]$/i.test(character)) {
        const key = shifted ? upper : character;
        return named(key, upper.charCodeAt(0), key, `Key${upper}`);
    }
    if (/^[0-9]$/.test(character)) {
        return named(character, character.charCodeAt(0), character, `Digit${character}`);
    }
    return { key: character, code: "", keyCode: 0, text: character };
};

// Splits on "+" without losing a "+" that is the key itself ("Control++", "+").
const parts = (combo: string): string[] => {
    const trimmed = combo.trim();
    if (trimmed.endsWith("+") && trimmed.length > 1 && trimmed.at(-2) === "+") {
        return [...trimmed.slice(0, -2).split("+"), "+"];
    }
    return trimmed === "+" ? ["+"] : trimmed.split("+");
};

// Undefined for a combination that names no key, or a word that is neither a modifier nor a key this knows.
export const keyPress = (combo: string, platform: NodeJS.Platform = process.platform): KeyPress | undefined => {
    const tokens = parts(combo).map((token) => token.trim());
    const last = tokens.pop();
    if (last === undefined || last === "") {
        return undefined;
    }
    let modifiers = 0;
    for (const token of tokens) {
        const bit = modifierBit(token, platform);
        if (bit === undefined) {
            return undefined;
        }
        modifiers |= bit;
    }
    const shifted = (modifiers & SHIFT) !== 0;
    const found = NAMED_KEYS.get(last.toLowerCase()) ?? ([...last].length === 1 ? characterKey(last, shifted) : undefined);
    if (found === undefined) {
        return undefined;
    }
    // An uppercase letter is a shifted press, as it is on a keyboard.
    const withShift = /^[A-Z]$/.test(found.key) ? modifiers | SHIFT : modifiers;
    const typesNothing = (withShift & (ALT | CONTROL | META)) !== 0;
    return { modifiers: withShift, key: found.key, code: found.code, keyCode: found.keyCode, text: typesNothing ? "" : found.text };
};

// What a refusal lists as the names it knows.
export const KEY_NAMES_HINT =
    'a single character ("a", "/"), or a key name: Enter, Tab, Escape, Backspace, Delete, Home, End, PageUp, PageDown, ArrowLeft/Up/Right/Down, Space, F1-F12; with modifiers joined by "+": "Control+a", "Shift+Tab", "ControlOrMeta+Enter"';
