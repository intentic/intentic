/* Every deriver against a real file its real parser accepts, in a temp tree. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { requires } from "@intentic/testing/requires";
import { onPath } from "./lib/tools.js";
import { archiveDeriver } from "./lib/derivers/archive.js";
import { docxDeriver } from "./lib/derivers/docx.js";
import type { Deriver } from "./lib/derivers/deriver.js";
import { epubDeriver } from "./lib/derivers/epub.js";
import { htmlDeriver } from "./lib/derivers/html.js";
import { imageDeriver } from "./lib/derivers/image.js";
import { ipynbDeriver } from "./lib/derivers/ipynb.js";
import { mediaDeriver } from "./lib/derivers/media.js";
import { odpDeriver } from "./lib/derivers/odp.js";
import { odsDeriver } from "./lib/derivers/ods.js";
import { odtDeriver } from "./lib/derivers/odt.js";
import { pdfDeriver } from "./lib/derivers/pdf.js";
import { pptxDeriver } from "./lib/derivers/pptx.js";
import { profileDeriver } from "./lib/derivers/profile.js";
import { rtfDeriver } from "./lib/derivers/rtf.js";
import { xlsxDeriver } from "./lib/derivers/xlsx.js";
import { trimWorkbook } from "./lib/derivers/xlsx-trim.js";
import { detectFormat, type Format } from "./lib/formats.js";
import {
    deckBytes,
    docxBodyBytes,
    docxBytes,
    epubBytes,
    gzipBytes,
    ipynbText,
    odpBytes,
    odsBytes,
    odtBytes,
    pdfBytes,
    pdfPagesBytes,
    pngBytes,
    rtfBytes,
    tarBytes,
    textBox,
    wavBytes,
    workbookBytes,
    zipBytes,
} from "./testing.js";

let root: string;
const fixture = (name: string, bytes: Uint8Array | string): string => {
    const path = join(root, name);
    writeFileSync(path, bytes);
    return path;
};

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "fileq-derivers-"));
});
afterAll(() => {
    rmSync(root, { recursive: true, force: true });
});

/** The file as its deriver reads it: `text` is title, body and notes together. */
const derive = async (deriver: Deriver, name: string, bytes: Uint8Array | string) => {
    const doc = await deriver.derive(fixture(name, bytes));
    return { ...doc, text: [doc.title ?? "", doc.markdown, ...doc.notes].join("\n") };
};

// What the text reads wrong: `holds` belong in it in this order, `lacks` nowhere.
const misread = (text: string, holds: readonly string[], lacks: readonly string[] = []): string[] => {
    let from = 0;
    const missing = holds.filter((needle) => {
        const at = text.indexOf(needle, from);
        from = at === -1 ? from : at + needle.length;
        return at === -1;
    });
    return [...missing.map((needle) => `missing: ${needle}`), ...lacks.filter((needle) => text.includes(needle)).map((needle) => `holds: ${needle}`)];
};

interface Reading {
    readonly name: string;
    readonly bytes: () => Uint8Array | string;
    readonly format: Format;
    readonly deriver: Deriver;
    readonly holds: readonly string[];
    readonly lacks?: readonly string[];
}

const MANY_LINES = Array.from({ length: 100 }, (_, index) => String(index));
const readings: Reading[] = [
    {
        name: "plan.docx",
        bytes: () => docxBytes("Quarterly plan", ["Ship the derivers."]),
        format: "docx",
        deriver: docxDeriver,
        holds: ["# Quarterly plan", "Ship the derivers."],
    },
    {
        name: "deck.pptx",
        bytes: () => deckBytes({ slides: [["Title slide", "A subtitle"], ["Second slide"]].map((lines) => ({ drawings: [textBox("Text", { x: 1, y: 1, w: 4, h: 1 }, lines)] })) }),
        format: "pptx",
        deriver: pptxDeriver,
        holds: ["## Slide 1", "Title slide", "A subtitle", "## Slide 2", "Second slide"],
    },
    {
        name: "analysis.ipynb",
        bytes: () => ipynbText("Churn analysis", "print(df.shape)", ["(1200, 14)", ...MANY_LINES]),
        format: "ipynb",
        deriver: ipynbDeriver,
        // 101 stream lines plus the fixture's one rich-output marker: 102 lines, 40 kept.
        holds: ["Churn analysis", "# Churn analysis", "```python\nprint(df.shape)\n```", "(1200, 14)", "… 62 more output lines", "output cut at 40 lines"],
    },
    {
        name: "letter.odt",
        bytes: () => odtBytes("Notice of intent", ["We will ship the derivers."]),
        format: "odt",
        deriver: odtDeriver,
        // The section is unwrapped, not swallowed, and <text:s text:c="2"/> is the space it stands for.
        holds: ["Notice of intent", "# Notice of intent", "We will ship the derivers.", "kept inline", "\n- first item\n", "- second item\n", "| cell a | cell b |"],
        lacks: ["reviewer's comment"],
    },
    {
        name: "budget.ods",
        bytes: () =>
            odsBytes([
                {
                    name: "Q1",
                    rows: [
                        ["Item", "Cost"],
                        ["Paper", "12"],
                    ],
                },
                { name: "Q2", rows: [["Item", "Cost"]] },
            ]),
        format: "ods",
        deriver: odsDeriver,
        holds: ["## Q1", "| Item | Cost |", "| Paper | 12 |", "## Q2"],
        // A real sheet carries a thousand repeated empty cells and a million empty rows after its data.
        lacks: ["|  |", "showing"],
    },
    {
        name: "pitch.odp",
        bytes: () =>
            odpBytes([
                { name: "Title", lines: ["Our plan", "In three parts"], note: "Smile here." },
                { name: "Detail", lines: ["Part one"] },
            ]),
        format: "odp",
        deriver: odpDeriver,
        holds: ["## Slide 1: Title", "In three parts", "> Smile here.", "## Slide 2: Detail", "Part one"],
    },
    {
        name: "memo.rtf",
        bytes: () => rtfBytes(["A plain paragraph.", "Another one."]),
        format: "rtf",
        deriver: rtfDeriver,
        holds: ["A plain paragraph.", "Another one.", "left | right"],
        lacks: ["Times New Roman", "Not text"],
    },
    {
        name: "novel.epub",
        bytes: () =>
            epubBytes("A Fixture Novel", [
                { title: "Chapter One", body: "It was a dark and stormy fixture." },
                { title: "Chapter Two", body: "The derivers were tested." },
            ]),
        format: "epub",
        deriver: epubDeriver,
        holds: ["A Fixture Novel", "# Chapter One", "stormy fixture", "# Chapter Two", "were tested"],
        lacks: ["Contents"],
    },
    { name: "pixel.png", bytes: pngBytes, format: "image", deriver: imageDeriver, holds: ["1×1", "captioning"] },
    { name: "silence.wav", bytes: wavBytes, format: "media", deriver: mediaDeriver, holds: ["Container: WAVE (PCM)", "Duration: 1s", "8000 Hz, 1ch", "transcription"] },
    {
        name: "page.html",
        bytes: () => "<html><head><title>Local report</title></head><body><h1>Findings</h1><p>All good.</p></body></html>",
        format: "html",
        deriver: htmlDeriver,
        holds: ["Local report", "# Findings", "All good."],
    },
    {
        name: "renamed.bin",
        bytes: () => zipBytes({ "README.md": "# Bundle", "src/app.ts": "export const go = () => 1;\n".repeat(30) }),
        format: "archive",
        deriver: archiveDeriver,
        holds: ["- Archive: zip", "- Members: 2 files", "| src/app.ts |", "member listing only"],
        lacks: ["export const go"],
    },
    {
        name: "backup.tar",
        bytes: () => tarBytes({ "notes.txt": "hello", "data/rows.csv": "a,b\n1,2\n" }),
        format: "archive",
        deriver: archiveDeriver,
        holds: ["- Archive: tar", "| notes.txt | 5 B |", "| data/rows.csv | 8 B |"],
    },
    {
        name: "release.tgz",
        bytes: () => gzipBytes("release.tar", tarBytes({ "bin/tool": "#!/bin/sh\n" })),
        format: "archive",
        deriver: archiveDeriver,
        holds: ["| bin/tool |", "gzip-compressed tar"],
    },
    {
        name: "server.log.gz",
        bytes: () => gzipBytes("server.log", "GET /健康 200\nGET /orders 500\n"),
        format: "archive",
        deriver: archiveDeriver,
        holds: ["- Member: server.log", "GET /健康 200\nGET /orders 500"],
    },
    { name: "pixel.png.gz", bytes: () => gzipBytes("pixel.png", pngBytes()), format: "archive", deriver: archiveDeriver, holds: ["not text"], lacks: ["PNG"] },
    { name: "empty.zip", bytes: () => zipBytes({}), format: "archive", deriver: archiveDeriver, holds: ["holds nothing"] },
];

test.each(readings)("$name is recognised as $format and read", async ({ name, bytes, format, deriver, holds, lacks }) => {
    const { text } = await derive(deriver, name, bytes());
    expect(await detectFormat(join(root, name))).toBe(format);
    expect(misread(text, holds, lacks)).toEqual([]);
});

test("a file that is not what its name says answers why, with nothing invented", async () => {
    await expect(archiveDeriver.derive(fixture("notes.zip", "plain text wearing a zip extension"))).rejects.toThrow(/not an archive/);
    const hollow = zipSync({ mimetype: [strToU8("application/epub+zip"), { level: 0 }], "a.txt": strToU8("x") });
    expect(await derive(epubDeriver, "hollow.epub", hollow)).toMatchObject({ markdown: "", notes: [expect.stringContaining("container.xml")] });
    expect(await derive(profileDeriver, "other.cpuprofile", JSON.stringify({ hello: "world" }))).toMatchObject({ markdown: "", notes: [expect.stringContaining("not a V8")] });
    expect((await derive(mediaDeriver, "truncated.wav", wavBytes().subarray(0, 20))).markdown).toBe("- Container: WAVE");
    expect((await derive(mediaDeriver, "unrecognized.wav", "this is not an audio container")).markdown).toBe("");
});

test("rtf reads a byte through the code page and a \\u escape without its fallback character", async () => {
    expect((await derive(rtfDeriver, "cafe.rtf", `{\\rtf1\\ansi caf\\'e9 \\u233?\\par}`)).markdown).toBe("café é");
});

// The equations of markitdown's equations.docx (tests/test_files, MIT), one inline and one display, as Word writes them,
// its run properties left out.
test("Word's equations read as LaTeX, $…$ inline and $$…$$ on their own, where mammoth alone drops them", async () => {
    const r = (text: string): string => `<m:r><m:t>${text}</m:t></m:r>`;
    const fraction = (num: string, den: string): string => `<m:f><m:fPr/><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
    const body = [
        `<w:p><w:r><w:t xml:space="preserve">For </w:t></w:r><m:oMath>${r("m")}${r("=1")}</m:oMath><w:r><w:t>,</w:t></w:r></w:p>`,
        `<w:p><m:oMathPara><m:oMath>${r("sin\u2061")}${r("θ")}${r("=")}${fraction(r("mλ"), r("a"))}${r("=")}${fraction(
            `${r("(1)")}<m:d><m:dPr/><m:e>${r("550×")}<m:sSup><m:e>${r("10")}</m:e><m:sup>${r("-6")}</m:sup></m:sSup>${r(" mm")}</m:e></m:d>`,
            r("2.5 mm"),
        )}</m:oMath></m:oMathPara></w:p>`,
    ].join("");
    const { text } = await derive(docxDeriver, "equations.docx", docxBodyBytes(body));
    expect(misread(text, ["For $m=1$,", "$$sinθ=\\frac{mλ}{a}=\\frac{(1)\\left(550×10^{-6} mm\\right)}{2.5 mm}$$"], ["oMath"])).toEqual([]);
});

describe("xlsx", () => {
    // A cell as the sheet XML saves it: an inline string, or a value of the given type (n: number, e: an error).
    const text = (ref: string, value: string): string => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
    const saved = (ref: string, value: string, type: "n" | "e"): string => `<c r="${ref}" t="${type}"><v>${value}</v></c>`;
    const row = (index: number, cells: string): string => `<row r="${index}">${cells}</row>`;
    const tableRows = (markdown: string): string[] => markdown.split("\n").filter((line) => line.startsWith("|"));

    // An error's saved value is dropped by the reader (lib/derivers/xlsx.ts); `fileq check` is what reports it.
    test("each sheet is a table of its own, an empty one says so, and a saved error reads as an empty cell", async () => {
        const doc = await derive(
            xlsxDeriver,
            "costs.xlsx",
            workbookBytes([
                { name: "Costs", rows: row(1, text("A1", "item") + text("B1", "price")) + row(2, text("A2", "widget") + saved("B2", "4", "n")) + row(3, text("A3", "gadget") + saved("B3", "#DIV/0!", "e")) },
                { name: "Spare", rows: "" },
            ]),
        );
        expect(misread(doc.markdown, ["## Costs", "| item | price |", "| widget | 4 |", "| gadget |  |", "## Spare\n\n(empty sheet)"])).toEqual([]);
        expect(doc.notes).toEqual([]); // nothing was cut, so nothing claims to be
    });

    // The reader parses every row of a sheet before it returns any, so it is handed the workbook cut after the rows
    // shown (lib/derivers/xlsx-trim.ts); a part of the cut workbook, as the reader gets it.
    const trimmedPart = async (name: string, part: string): Promise<string> => {
        const trimmed = await trimWorkbook(join(root, name), 200);
        const bytes = trimmed === undefined ? undefined : unzipSync(trimmed.bytes)[part];
        return bytes === undefined ? "" : strFromU8(bytes);
    };

    test("a long sheet reaches the reader cut after the rows shown, and the notes still count all of it", async () => {
        // Column AH (the 34th) is filled only past the cut, as it would be in a sheet whose late rows grew a column.
        const filled = Array.from({ length: 260 }, (_, index) => row(index + 1, text(`A${index + 1}`, `line ${index + 1}`) + (index >= 230 ? text(`AH${index + 1}`, "late") : "")));
        const doc = await derive(xlsxDeriver, "long.xlsx", workbookBytes([{ name: "Long", rows: filled.join("") }]));
        expect(doc.notes).toEqual(['sheet "Long": showing 200 of 260 rows', 'sheet "Long": showing 30 of 34 columns']);
        expect(tableRows(doc.markdown)).toHaveLength(201);
        expect(tableRows(doc.markdown)[0]?.split("|")).toHaveLength(32); // 30 columns: the width of the whole sheet, capped
        const sheet = await trimmedPart("long.xlsx", "xl/worksheets/sheet1.xml");
        expect(misread(sheet, ['<row r="200">', "</sheetData></worksheet>"], ['<row r="201">'])).toEqual([]);
    });

    // The reader pads the gap between two filled rows into rows of empty cells; they are not rows of the sheet, and
    // neither is a row holding only an error or blank text.
    test("rows the reader reads as empty are neither shown nor counted against the cut", async () => {
        const rows = Array.from({ length: 460 }, (_, index) => {
            const r = index * 2 + 1;
            if (index % 2 === 1) {
                return row(r, text(`A${r}`, `line ${index}`));
            }
            return row(r, index % 4 === 0 ? saved(`A${r}`, "#N/A", "e") : text(`A${r}`, "   "));
        });
        const doc = await derive(xlsxDeriver, "sparse.xlsx", workbookBytes([{ name: "Sparse", rows: rows.join("") }]));
        expect(doc.notes).toEqual(['sheet "Sparse": showing 200 of 230 rows']);
        expect(tableRows(doc.markdown)).toHaveLength(201);
        expect(misread(doc.markdown, ["| line 1 |", "| line 399 |"], ["line 401"])).toEqual([]);
    });

    // Text as spreadsheet programs save it: in one shared table, numbered by first use. Here the table comes ahead of
    // the sheet in the zip, and both put every element under a namespace prefix.
    test("the shared strings are cut to the entries the kept rows read", async () => {
        const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        const strings = Array.from({ length: 300 }, (_, index) => `<x:si><x:t>text ${index}</x:t></x:si>`);
        const rows = Array.from({ length: 300 }, (_, index) => `<x:row r="${index + 1}"><x:c r="A${index + 1}" t="s"><x:v>${index}</x:v></x:c></x:row>`);
        const bytes = zipSync({
            "xl/sharedStrings.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>\n<x:sst xmlns:x="${MAIN}" count="300" uniqueCount="300">${strings.join("")}</x:sst>`),
            ...unzipSync(workbookBytes([{ name: "Words", rows: "" }])),
            "xl/worksheets/sheet1.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>\n<x:worksheet xmlns:x="${MAIN}"><x:sheetData>${rows.join("")}</x:sheetData></x:worksheet>`),
        });
        const doc = await derive(xlsxDeriver, "words.xlsx", bytes);
        expect(doc.notes).toEqual(['sheet "Words": showing 200 of 300 rows']);
        expect(misread(doc.markdown, ["| text 199 |"], ["text 200"])).toEqual([]);
        expect(misread(await trimmedPart("words.xlsx", "xl/sharedStrings.xml"), ["<x:t>text 199</x:t>", "</x:sst>"], ["text 200"])).toEqual([]);
    });
});

describe("pdf", () => {
    // markitdown's own PDF test files (fixtures/markitdown/ATTRIBUTION), read against the expectations of its
    // tests/test_pdf_tables.py and test_pdf_masterformat.py.
    test.each([
        {
            name: "SPARSE-2024-INV-1234_borderless_table.pdf",
            holds: [
                "INVENTORY RECONCILIATION REPORT",
                // Which column a value sits in is the whole of what it means.
                [
                    "| Product Code | Location | Expected | Actual | Variance | Status |",
                    "| --- | --- | --- | --- | --- | --- |",
                    "| SKU-8847 | A-12 | 450 |  |  |  |",
                    "|  | B-07 |  | 289 | -23 |  |",
                    "| SKU-9201 |  | 780 | 778 |  | OK |",
                    "|  | C-15 |  |  | +15 |  |",
                ].join("\n"),
                "Variance Analysis:",
                "## Page 2",
                "Extended Inventory Review:",
                // "Critical" is a note, not a last audit date.
                "| SKU-4563 | Software | $120.00 | $18,720.00 |  | Critical |",
                "Recommendations:",
            ],
        },
        {
            name: "movie-theater-booking-2024.pdf",
            holds: [
                "BOOKING ORDER",
                "| 12/20/24 | 12/31/24 | 48 | $12,500.00 | $11,250.00 |",
                "| 1 | SCR-1 | 12/20/24 | 12/25/24 | Holiday Spectacular | IMAX 3D | 7:00 PM | Daily | 12 | $250 | PM | $3,000 |",
                "|  |  |  |  | (Runtime: 142 min); Holiday Season Premium |  |  |  |  |  |  |  |",
                "| 3 | SCR-1 | 12/26-12/31 | New Year Mystery | 9:30 PM | Daily | PM | $300 | $3,600 |",
                "This booking order is subject to cinema availability and standard terms.",
            ],
        },
        {
            name: "RECEIPT-2024-TXN-98765_retail_purchase.pdf",
            holds: ["TECHMART ELECTRONICS", "TXN: TXN-98765-2024", "Wireless Noise-Cancelling", "SUBTOTAL", "PAYMENT METHOD", "RETURN POLICY"],
            lacks: ["|"],
        },
        { name: "masterformat_partial_numbering.pdf", holds: [".1 The intent of this Request for Proposal"], lacks: ["|"] },
    ])("$name keeps its tables as tables and its prose in reading order", async ({ name, holds, lacks }) => {
        const { markdown } = await pdfDeriver.derive(fileURLToPath(new URL(`../fixtures/markitdown/${name}`, import.meta.url)));
        expect(misread(markdown, holds, lacks)).toEqual([]);
    });

    test("one page's text layer is the markdown, with no page heading", async () => {
        const doc = await derive(pdfDeriver, "hello.pdf", pdfBytes("Hello from the text layer of this fixture document"));
        expect(doc).toMatchObject({ markdown: "Hello from the text layer of this fixture document", notes: [] });
    });

    const withPath = async <T>(path: string, body: () => Promise<T>): Promise<T> => {
        const previous = process.env["PATH"];
        process.env["PATH"] = path;
        try {
            return await body();
        } finally {
            process.env["PATH"] = previous;
        }
    };
    // Pages of pixels, no text layer.
    const scan = (pages: number): Uint8Array => pdfPagesBytes(Array.from({ length: pages }, () => ({ content: "0 0 1 rg 100 100 400 60 re f" })));
    // A stand-in `ocr`, speaking the real one's protocol (_sandbox/ocr/src/cli.ts): `--check` answers whether it can
    // read, and a run prints each image's text with a form feed line between images, leaving an image it could not read
    // empty and exiting 1. Each run also logs how many images it was handed and how many drawings sat beside them.
    const standIn = (name: string, check: number): string => {
        const bin = mkdtempSync(join(root, name));
        writeFileSync(
            join(bin, "ocr"),
            `#!/bin/sh
if [ "$1" = "--check" ]; then exit ${check}; fi
echo "$# $(ls "$(dirname "$1")" | wc -l)" >> ${bin}/runs.log
status=0; first=1
for image in "$@"; do
  [ $first = 1 ] || printf '\\f\\n'
  first=0
  case "$image" in
    *page-01.tif) status=1 ;;
    *) printf 'TOTAL DUE ON %s\\n' "$(basename "$image" .tif)" ;;
  esac
done
exit $status
`,
            { mode: 0o755 },
        );
        return bin;
    };

    test("a scan nothing here can read says so, whether ocr is missing or has no models", async () => {
        for (const path of ["/nonexistent", `${standIn("ocr-no-models-", 2)}:${process.env["PATH"] ?? ""}`]) {
            await withPath(path, async () => {
                expect(pdfDeriver.name).toBe("pdf");
                expect(await derive(pdfDeriver, "unread.pdf", scan(1))).toMatchObject({ markdown: "", notes: [expect.stringContaining("OCR is not part of this tier")] });
            });
        }
    });

    const poppler = requires(onPath("pdftoppm"), "pdftoppm on PATH");
    test.skipIf(!poppler.runs)(poppler.title("a scan is read eight pages a run, each page keeping its own text and an unreadable one its place"), async () => {
        const bin = standIn("ocr-", 0);
        await withPath(`${bin}:${process.env["PATH"] ?? ""}`, async () => {
            expect(pdfDeriver.name).toBe("pdf+ppocr");
            const doc = await derive(pdfDeriver, "eleven-pages.pdf", scan(11));
            expect(doc.markdown).toBe(
                ["(no text on this page)", ...Array.from({ length: 10 }, (_, index) => `TOTAL DUE ON page-${String(index + 2).padStart(2, "0")}`)]
                    .map((text, index) => `## Page ${index + 1}\n\n${text}`)
                    .join("\n\n"),
            );
            expect(doc.notes).toEqual([expect.stringContaining("recognised by OCR (PaddleOCR) on 11 of 11 pages")]);
            // One chunk's drawings on disk at a time.
            expect(readFileSync(join(bin, "runs.log"), "utf8")).toBe("8 8\n3 3\n");
        });
    });
});

describe("profile", () => {
    const frame = (functionName: string, lineNumber = 0) => ({ functionName, url: "file:///work/app/server.js", lineNumber, columnNumber: 0 });

    test("a CPU profile ranks functions by self and total time, one row per function however many call paths it has", async () => {
        const cpu = {
            nodes: [
                { id: 1, callFrame: { functionName: "(root)", url: "" }, children: [2] },
                { id: 2, callFrame: frame("handle", 9), children: [3] },
                { id: 3, callFrame: frame("hashPassword", 41), children: [] },
            ],
            startTime: 0,
            endTime: 400,
            samples: [3, 3, 2, 3],
            timeDeltas: [0, 100, 100, 100],
        };
        const { text } = await derive(profileDeriver, "CPU.20260924.cpuprofile", JSON.stringify(cpu));
        expect(await detectFormat(join(root, "CPU.20260924.cpuprofile"))).toBe("profile");
        // hashPassword owns three samples (the last one timed at the mean gap); handle owns one and sits under all four.
        expect(misread(text, [
            "CPU profile: 0.4 ms over 4 samples",
            "| 0.3 ms | 75.0% | 0.3 ms | 75.0% | `hashPassword /work/app/server.js:42` |",
            "| 0.1 ms | 25.0% | 0.4 ms | 100.0% | `handle /work/app/server.js:10` |",
        ])).toEqual([]);
    });

    test("a heap profile ranks allocation sites by bytes here and below", async () => {
        const heap = {
            head: {
                callFrame: { functionName: "(root)", url: "" },
                selfSize: 0,
                children: [{ callFrame: frame("load"), selfSize: 1_024, children: [{ callFrame: frame("parse", 7), selfSize: 3_072, children: [] }] }],
            },
        };
        const { text } = await derive(profileDeriver, "Heap.heapprofile", JSON.stringify(heap));
        expect(misread(text, [
            "Heap profile: 4.0 KB sampled as allocated",
            "| 3.0 KB | 75.0% | 3.0 KB | 75.0% | `parse /work/app/server.js:8` |",
            "| 1.0 KB | 25.0% | 4.0 KB | 100.0% | `load /work/app/server.js:1` |",
        ])).toEqual([]);
    });
});
