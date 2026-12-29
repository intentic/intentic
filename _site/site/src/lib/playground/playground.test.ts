import { strFromU8, unzipSync } from "fflate";
import { readSheet, sampleCsv, summarize } from "./dashboard";
import { report } from "./chart";
import { archive, organize } from "./organize";
import { website } from "./website";

describe("playground reports", () => {
    it("aggregates quoted, multiline and UTF-8 data with missing values", () => {
        const sheet = readSheet('\uFEFFCity,Sales,Note\r\n"Łódź, PL","$1,100.45","A\n""B"""\r\n"Łódź, PL",-100.45,\nNew York,,n/a\n');
        expect(sheet.measures).toEqual([1]);
        expect(sheet.rows[0]?.[2]).toBe('A\n"B"');
        expect(summarize(sheet, 0, 1)).toEqual([
            { label: "Łódź, PL", value: 1000 },
            { label: "New York", value: 0 },
        ]);
        expect(summarize(sheet, 0, -1)[0]?.value).toBe(2);
    });

    it("handles TSV, semicolons, duplicate headers and categorical data", () => {
        const sheet = readSheet('Part;Part;\r"one;two";large;yes\r');
        expect(sheet.headers).toEqual(["Part", "Part (2)", "Column 3"]);
        expect(sheet.measures).toEqual([]);
        expect(readSheet("User\tTime\nSam\t5").measures).toEqual([1]);
        expect(summarize(readSheet(sampleCsv), 0, 2)[0]).toEqual({ label: "Harbor", value: 738 });
    });

    it("rejects malformed or empty data instead of shifting columns", () => {
        for (const bad of ["", "header", "a,b\nx", 'a\n"unclosed', 'a\n"abc"x', "a\n\0"]) {
            expect(() => readSheet(bad)).toThrow();
        }
    });

    it("keeps other columns out and treats input as text even in an exported document", () => {
        const sheet = readSheet("Team,Points,Note\n</title><script>bad()</script>,12,private-text");
        const html = report(sheet, 0, 1);
        expect(html).toContain("&lt;script&gt;");
        expect(html).not.toContain("<script>bad()");
        expect(html).not.toContain("private-text");
        expect(html).toContain("default-src 'none'");
    });
});

describe("folder previews and archives", () => {
    const files = ["A/intro.txt", "B/INTRO.TXT", "C/intro (2).txt", "C/空.jpg", "D/noextension"].map((path, i) => ({
        path,
        file: new File([i === 3 ? "" : path], path.split("/").pop()!),
    }));

    it("keeps every file and writes exactly the reviewed names and bytes", async () => {
        const moves = organize(files, false);
        expect(moves.map((move) => move.destination)).toEqual([
            "Documents/intro.txt",
            "Documents/INTRO (2).TXT",
            "Documents/intro (2) (2).txt",
            "Images/空.jpg",
            "Other/noextension",
        ]);
        const blob = await archive(moves, () => undefined);
        const contents = unzipSync(new Uint8Array(await blob.arrayBuffer()));
        expect(Object.keys(contents)).toEqual(moves.map((move) => move.destination));
        for (const move of moves) {
            expect(strFromU8(contents[move.destination]!)).toBe(await move.file.text());
        }
        expect(organize(files, true)[0]?.destination).toBe("TXT/intro.txt");
    });

    it("never carries directory traversal or reserved file names into ZIP entries", () => {
        const inputs = ["..", "aux.txt", "..\\name.html", "file.CON", "a:b.svg"];
        for (const byExtension of [true, false]) {
            for (const { destination } of organize(
                inputs.map((path) => ({ path, file: new File([], path) })),
                byExtension,
            )) {
                expect(destination.split("/")).toHaveLength(2);
                expect(destination).not.toMatch(/[:\\]|(^|\/)(aux|con|\.\.)(\.|\/|$)/iu);
            }
        }
    });
});

describe("website templates", () => {
    it("escapes all fields and exports no executable code", () => {
        for (const template of ["profile", "studio", "poster"] as const) {
            const payload = '</title><script>alert("x")</script>';
            const html = website({ name: payload, headline: payload, description: "<img src=bad>", email: 'a"@example.com', template });
            expect(html).toContain(`class="${template}"`);
            expect(html).toContain("mailto:a%22@example.com");
            expect(html).not.toContain("<script>");
            expect(html).not.toContain("<img");
        }
    });
});
