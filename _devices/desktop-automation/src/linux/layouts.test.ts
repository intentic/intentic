import { layoutDependent, nameCharacters, nonLatinSources, onlyUsLayout, parseGnomeLayouts } from "./layouts.js";

/* Which characters of a typed text a keyboard layout may lack, and when GNOME's settings say for certain. */

// As the Ubuntu 24.04 GNOME VM listed it, 2026-12-04.
const UBUNTU_US = `org.gnome.desktop.input-sources current uint32 0
org.gnome.desktop.input-sources mru-sources @a(ss) []
org.gnome.desktop.input-sources per-window false
org.gnome.desktop.input-sources show-all-sources false
org.gnome.desktop.input-sources sources [('xkb', 'us')]
org.gnome.desktop.input-sources xkb-model 'pc105+inet'
org.gnome.desktop.input-sources xkb-options @as []`;

const listing = (sources: string, options: string): string =>
    `org.gnome.desktop.input-sources sources ${sources}\norg.gnome.desktop.input-sources xkb-options ${options}`;

test("printable ASCII, Enter and Tab are typable everywhere; the rest is named once each, in order", () => {
    expect(layoutDependent("plain text, with {symbols} ~!\n\tand CRLF\r\n")).toEqual([]);
    expect(layoutDependent("zażółć gęślą jaźń")).toEqual(["ż", "ó", "ł", "ć", "ę", "ś", "ą", "ź", "ń"]);
    expect(layoutDependent("a\u001bb c")).toEqual(["\u001b", " "]);
});

test("characters are quoted, or spelled U+XXXX where a quote would show nothing, and a long list is counted", () => {
    expect(nameCharacters(["ż", "—"])).toBe('"ż", "—"');
    expect(nameCharacters(["\u0301", "\u00a0", "\u001b"])).toBe("U+0301, U+00A0, U+001B");
    expect(nameCharacters([..."ąćęłńóśźżĄĆĘŁŃ"])).toBe('"ą", "ć", "ę", "ł", "ń", "ó", "ś", "ź", "ż", "Ą", "Ć", "Ę" and 2 more');
});

test("GNOME's input sources and options read from its gsettings listing", () => {
    expect(parseGnomeLayouts(UBUNTU_US)).toEqual({ sources: ["xkb:us"], options: [] });
    expect(parseGnomeLayouts(listing("[('xkb', 'pl'), ('xkb', 'de+nodeadkeys'), ('ibus', 'mozc-jp')]", "['compose:ralt', 'caps:escape']"))).toEqual({
        sources: ["xkb:pl", "xkb:de+nodeadkeys", "ibus:mozc-jp"],
        options: ["compose:ralt", "caps:escape"],
    });
    expect(parseGnomeLayouts("")).toEqual({ sources: [], options: [] });
});

test("only the plain US layout alone, with no option that adds a character, is certain to lack the rest", () => {
    expect(onlyUsLayout({ sources: ["xkb:us"], options: [] })).toBe(true);
    expect(onlyUsLayout({ sources: ["xkb:us"], options: ["compose:ralt", "caps:escape", "lv3:ralt_switch"] })).toBe(true);
    expect(onlyUsLayout({ sources: ["xkb:us"], options: ["eurosign:e"] })).toBe(false);
    expect(onlyUsLayout({ sources: ["xkb:us+intl"], options: [] })).toBe(false);
    expect(onlyUsLayout({ sources: ["xkb:us", "xkb:pl"], options: [] })).toBe(false);
    // No source set: GNOME falls back to the system's layout, which this does not read.
    expect(onlyUsLayout({ sources: [], options: [] })).toBe(false);
});

test("a layout that may have no Latin letters, or an input method, is named; Latin layouts and their variants are not", () => {
    expect(nonLatinSources({ sources: ["xkb:us", "xkb:pl", "xkb:de+nodeadkeys", "xkb:ru", "xkb:gr", "ibus:mozc-jp"], options: [] })).toEqual(["ru", "gr", "ibus:mozc-jp"]);
    expect(nonLatinSources({ sources: [], options: [] })).toEqual([]);
});
