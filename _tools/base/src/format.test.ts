import { plural, sizeLabel } from "./format.js";

test.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1.0 KB"],
    [1536, "1.5 KB"],
    [1024 ** 3, "1.0 GB"],
    // Past GB the label keeps counting in it rather than reaching for a unit nobody has intuition for.
    [4 * 1024 ** 4, "4096.0 GB"],
])("%d bytes read as %s", (bytes, label) => {
    expect(sizeLabel(bytes)).toBe(label);
});

test("plural suffixes by the word's ending unless told the plural", () => {
    expect([plural(1, "file"), plural(0, "file"), plural(2, "match"), plural(3, "advisory", "advisories")]).toEqual([
        "1 file",
        "0 files",
        "2 matches",
        "3 advisories",
    ]);
});
