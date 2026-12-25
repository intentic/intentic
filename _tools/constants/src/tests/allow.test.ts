import { allowingLine, allowTrailers, pragmaReason } from "../allow.mjs";

test.each<[text: string, reason: string | undefined]>([
    ["x(); // allow(tones): gone already", "gone already"],
    ["/* allow(tones): one per window */", "one per window"],
    [" * allow(tones): continued", "continued"],
    ["    <!--allow(tones): a meter's track-->", "a meter's track"],
    ["{/* allow(tones): half the dot */}", "half the dot"],
    ["    sleep 5  # allow(tones): docker has no event", "docker has no event"],
    // No reason, another check, or outside a comment.
    ["// allow(tones):   ", undefined],
    ["<!-- allow(tones): -->", undefined],
    ["// allow(tones-more): why", undefined],
    [`const s = "allow(tones): why";`, undefined],
    ["this.#allow(tones): x", undefined],
])("the pragma in %s says %p", (text, reason) => {
    expect(pragmaReason(text, "tones")).toBe(reason);
});

test.each<[where: string, lines: string[], site: number, pragma: number | undefined]>([
    ["on the site's own line", ["x(); // allow(tones): own line"], 1, 1],
    ["anywhere in the comment block above", ["// allow(tones): the app's own", "// a second line of reason", "x();"], 3, 1],
    ["in a markup comment that spans lines", ["<!-- allow(tones): a seam,", "     welded to its caret -->", "<Button"], 3, 1],
    ["in a block of `#` comments", ["#", "## allow(tones): a header", "#", "until ready; do"], 4, 2],
    ["past a blank line", ["// allow(tones): x", "", "x();"], 3, undefined],
    ["past code", ["// allow(tones): x", "y();", "x();"], 3, undefined],
    ["past code that starts with `#`", ["// allow(tones): x", "#count = 0;", "x();"], 3, undefined],
    ["past an attribute", ["// allow(tones): x", "#[derive(Debug)]", "struct A;"], 3, undefined],
])("a pragma %s", (_where, lines, site, pragma) => {
    expect(allowingLine(lines, site, "tones")).toBe(pragma);
});

test("every Allow trailer with a reason is read, whatever dash separates them", () => {
    const message = "feat: x\n\nAllow: layout — one set\nAllow: paths - a fixture root  \nTest-Note: n\nAllow: vocabulary: quoted\nAllow: tones —\nAllow: tones\n";
    expect(allowTrailers(message)).toEqual([
        { check: "layout", reason: "one set" },
        { check: "paths", reason: "a fixture root" },
        { check: "vocabulary", reason: "quoted" },
    ]);
});
