import { chordKeysyms, keysymOf, MODIFIER_KEYSYM, textKeysyms } from "./keysyms.js";

/* The Remote Desktop portal presses keysyms, and Mutter drops one the person's layout has no key for, so a letter must
   go by the keysym layouts name it with. */

test("ASCII and Latin-1 are their own keysyms, a newline is Enter and a tab is Tab", () => {
    expect(textKeysyms("Hi é\n\t")).toEqual([0x48, 0x69, 0x20, 0xe9, 0xff0d, 0xff09]);
});

test("a CRLF is one Enter, a lone CR is Enter too, and control characters are not pressed", () => {
    expect(textKeysyms("a\r\nb\u0007\rc")).toEqual([0x61, 0xff0d, 0x62, 0xff0d, 0x63]);
});

test("Polish, Czech and Cyrillic letters go by their legacy keysyms, which their layouts name", () => {
    expect(keysymOf("ł")).toBe(0x1b3);
    expect(keysymOf("Ł")).toBe(0x1a3);
    expect(keysymOf("ż")).toBe(0x1bf);
    expect(keysymOf("ć")).toBe(0x1e6);
    expect(keysymOf("ř")).toBe(0x1f8);
    expect(keysymOf("ж")).toBe(0x6d6);
    expect(keysymOf("Я")).toBe(0x6f1);
    expect(keysymOf("ї")).toBe(0x6a7);
    expect(keysymOf("€")).toBe(0x20ac);
});

// The legacy blocks are 8-bit character sets' upper halves moved up (ISO 8859-2 to 0x1xx, 8859-3 to 0x2xx, ...), which
// checks the generated table against encodings it was not made from. A character two sets share goes by the first.
test("each legacy block matches the character set it was laid out from", () => {
    const blocks: readonly (readonly [string, number, number, number])[] = [
        ["iso-8859-2", 0x100, 0xa1, 0xff],
        ["iso-8859-3", 0x200, 0xa1, 0xff],
        ["iso-8859-4", 0x300, 0xa1, 0xff],
        ["koi8-r", 0x600, 0xc0, 0xff],
        // Greek Α to Ρ and α to ρ; sigma and the accented letters sit elsewhere in their block.
        ["iso-8859-7", 0x700, 0xc1, 0xd1],
        ["iso-8859-7", 0x700, 0xe1, 0xf1],
        ["iso-8859-6", 0x500, 0xac, 0xf2],
        ["iso-8859-8", 0xc00, 0xe0, 0xfa],
        // TIS-620's Thai, up to the marks keysymdef.h has no keysym for.
        ["windows-874", 0xd00, 0xa1, 0xed],
    ];
    const seen = new Set<string>();
    const wrong: string[] = [];
    for (const [encoding, offset, from, to] of blocks) {
        const decoder = new TextDecoder(encoding);
        for (let byte = from; byte <= to; byte++) {
            const char = decoder.decode(Uint8Array.of(byte));
            if ((char.codePointAt(0) ?? 0) > 0xff && char !== "\ufffd" && !seen.has(char)) {
                seen.add(char);
                if (keysymOf(char) !== offset + byte) {
                    wrong.push(`${char} (${encoding} 0x${byte.toString(16)})`);
                }
            }
        }
    }
    expect(wrong).toEqual([]);
    expect(seen.size).toBeGreaterThan(300);
});

test("Greek, Turkish, Baltic and Hebrew letters and typographic marks go by the keysyms their layouts name", () => {
    expect(keysymOf("α")).toBe(0x7e1);
    expect(keysymOf("σ")).toBe(0x7f2);
    expect(keysymOf("ς")).toBe(0x7f3);
    expect(keysymOf("ğ")).toBe(0x2bb);
    expect(keysymOf("ı")).toBe(0x2b9);
    expect(keysymOf("ė")).toBe(0x3ec);
    expect(keysymOf("ā")).toBe(0x3e0);
    expect(keysymOf("א")).toBe(0xce0);
    expect(keysymOf("—")).toBe(0xaa9);
    expect(keysymOf("„")).toBe(0xafe);
    expect(keysymOf("…")).toBe(0xaae);
    expect(keysymOf("Œ")).toBe(0x13bc);
});

test("a character layouts spell in its Unicode form keeps that form", () => {
    // xkeyboard-config names U+2015 HORIZONTAL BAR as U2015, not as its legacy Greek_horizbar (0x7af).
    expect(keysymOf("\u2015")).toBe(0x0100_2015);
});

test("anything else goes by its Unicode keysym", () => {
    expect(keysymOf("✓")).toBe(0x0100_2713);
    expect(textKeysyms("😀")).toEqual([0x0101_f600]);
});

test("a chord holds its modifiers around its key", () => {
    expect(chordKeysyms("ctrl+shift+t")).toEqual({ modifiers: [MODIFIER_KEYSYM.ctrl, MODIFIER_KEYSYM.shift], key: 0x74 });
    expect(chordKeysyms("Return")).toEqual({ modifiers: [], key: 0xff0d });
    expect(chordKeysyms("super")).toEqual({ modifiers: [], key: 0xffeb });
    expect(chordKeysyms("alt+F4")).toEqual({ modifiers: [MODIFIER_KEYSYM.alt], key: 0xffc1 });
    expect(chordKeysyms("page_down")).toEqual({ modifiers: [], key: 0xff56 });
});

test("with a modifier held, a capital letter is its key and shift is spelled out", () => {
    expect(chordKeysyms("ctrl+C").key).toBe(0x63);
    expect(chordKeysyms("A").key).toBe(0x41);
});

test("a key name no layout has is refused before anything is pressed", () => {
    expect(() => chordKeysyms("ctrl+NotAKey")).toThrow(/is not a key this desktop knows/);
});
