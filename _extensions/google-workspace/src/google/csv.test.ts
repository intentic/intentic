import { parseCsv, toCsv } from "./csv.js";

describe("parseCsv", () => {
    it.each([
        ["a,b\r\nc,d\r\n", [["a", "b"], ["c", "d"]]],
        ["a\n", [["a"]]],
        ["", []],
        ["a,,c", [["a", "", "c"]]],
    ])("reads %j", (text, rows) => {
        expect(parseCsv(text)).toEqual(rows);
    });
});

describe("toCsv", () => {
    it("writes an empty cell for a missing value rather than the word undefined", () => {
        expect(toCsv([["a", undefined, null]])).toBe("a,,");
    });

    it("quotes only what has to be, and reads back what it wrote", () => {
        const rows = [["plain", "with,comma", 'said "yes", twice', "line\nbreak"]];
        expect(toCsv(rows)).toBe('plain,"with,comma","said ""yes"", twice","line\nbreak"');
        expect(parseCsv(toCsv(rows))).toEqual(rows);
    });

});
