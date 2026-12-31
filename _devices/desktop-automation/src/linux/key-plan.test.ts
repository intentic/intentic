import { chordPlan, type KeyStroke, typingPlans } from "./key-plan.js";

/* What is pressed for a text or a chord, on a keyboard of our own. evdev's codes: a 30, b 48, 1 2, Shift 42, AltGr 100. */

const strokes = (text: string): readonly KeyStroke[] => typingPlans(text).flatMap((plan) => plan.strokes);

const tap = (code: number, modifiers = 0): KeyStroke[] => [
    [code, 1, modifiers],
    [code, 0, modifiers],
];

test("text is US keys, with Shift held for as long as the characters that need it", () => {
    expect(strokes("aB!b\n")).toEqual([...tap(30), [42, 1, 0], ...tap(48, 1), ...tap(2, 1), [42, 0, 1], ...tap(48), ...tap(28)]);
});

test("a character the US layout lacks is behind AltGr on a key it has, and the layout says so", () => {
    const [plan] = typingPlans("aż");
    // ż is keysym 0x1bf, on the first key: the one of the digit 1.
    expect(plan?.keymap).toContain("key <AE01> { type[Group1] = \"FOUR_LEVEL\", symbols[Group1] = [ 0x31, 0x21, 0x1bf, 0x1bf ] };");
    expect(plan?.strokes).toEqual([...tap(30), [100, 1, 0], ...tap(2, 0x80), [100, 0, 0x80]]);
    // Without one, no AltGr: the right Alt stays what it is.
    expect(typingPlans("a")[0]?.keymap).not.toContain("level3");
});

test("more characters than a layout holds take another, and a long text goes in loads that share theirs", () => {
    const many = Array.from({ length: 95 }, (_, index) => String.fromCodePoint(0x4e00 + index)).join("");
    const plans = typingPlans(many);
    expect(plans.map((plan) => plan.strokes.filter(([, down]) => down === 1).length)).toHaveLength(2);
    expect(plans[0]?.keymap).not.toBe(plans[1]?.keymap);
    const long = typingPlans("ab".repeat(120));
    expect(long.map((plan) => plan.strokes.length)).toEqual([200, 200, 80]);
    expect(new Set(long.map((plan) => plan.keymap)).size).toBe(1);
    expect(typingPlans("")).toEqual([]);
});

test("a chord holds its modifiers round its key, Shift too where the key itself needs it", () => {
    expect(chordPlan("ctrl+c").strokes).toEqual([[29, 1, 0], ...tap(46, 4), [29, 0, 4]]);
    expect(chordPlan("ctrl+shift+Tab").strokes).toEqual([[29, 1, 0], [42, 1, 4], ...tap(15, 5), [42, 0, 5], [29, 0, 4]]);
    expect(chordPlan("ctrl++").strokes).toEqual([[29, 1, 0], [42, 1, 4], ...tap(13, 5), [42, 0, 5], [29, 0, 4]]);
    expect(chordPlan("Return").strokes).toEqual(tap(28));
    expect(chordPlan("super").strokes).toEqual(tap(125));
    expect(chordPlan("F11").strokes).toEqual(tap(87));
    expect(() => chordPlan("ctrl+NoSuchKey")).toThrow("is not a key this desktop knows");
});
