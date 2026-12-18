/* Every deriver against a real file its real parser accepts, in a temp tree. */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { requires } from "@intentic/testing/requires";
import { onPath } from "./lib/tools.js";
import { archiveDeriver } from "./lib/derivers/archive.js";
import { mammothInput } from "./lib/derivers/docx-math.js";
import { docxDeriver } from "./lib/derivers/docx.js";
import { epubDeriver } from "./lib/derivers/epub.js";
import { htmlDeriver } from "./lib/derivers/html.js";
import { imageDeriver } from "./lib/derivers/image.js";
import { ipynbDeriver } from "./lib/derivers/ipynb.js";
import { mediaDeriver } from "./lib/derivers/media.js";
import { odpDeriver } from "./lib/derivers/odp.js";
import { odsDeriver } from "./lib/derivers/ods.js";
import { odfToHtml, odtDeriver } from "./lib/derivers/odt.js";
import { ocrAvailable, pdfDeriver } from "./lib/derivers/pdf.js";
import { pptxDeriver } from "./lib/derivers/pptx.js";
import { profileDeriver } from "./lib/derivers/profile.js";
import { rtfDeriver, rtfParagraphs } from "./lib/derivers/rtf.js";
import { xlsxDeriver } from "./lib/derivers/xlsx.js";
import { trimWorkbook } from "./lib/derivers/xlsx-trim.js";
import { detectFormat } from "./lib/formats.js";
import {
    docxBodyBytes,
    docxBytes,
    epubBytes,
    gzipBytes,
    ipynbText,
    odpBytes,
    odsBytes,
    odtBytes,
    pdfBytes,
    pngBytes,
    pptxBytes,
    rtfBytes,
    tarBytes,
    wavBytes,
    workbookBytes,
    zipBytes,
} from "./testing.js";

// Whether python3 can draw a scan: the OCR fixtures are Pillow's pages.
const pillow = (): boolean => spawnSync("python3", ["-c", "import PIL"], { stdio: "ignore" }).status === 0;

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

describe("docx", () => {
    test("headings and paragraphs come through as markdown", async () => {
        const path = fixture("plan.docx", docxBytes("Quarterly plan", ["Ship the derivers.", "Then the sweep."]));
        const doc = await docxDeriver.derive(path);
        expect(doc.markdown).toContain("# Quarterly plan");
        expect(doc.markdown).toContain("Ship the derivers.");
    });

    test("magic bytes recognize the container", async () => {
        const path = fixture("plan2.docx", docxBytes("T", ["x"]));
        expect(await detectFormat(path)).toBe("docx");
    });

    // The equations of markitdown's equations.docx (tests/test_files, MIT), one inline and two display, as Word writes
    // them, its run properties left out.
    const r = (text: string): string => `<m:r><m:t>${text}</m:t></m:r>`;
    const fraction = (num: string, den: string): string => `<m:f><m:fPr/><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
    const EQUATIONS = [
        `<w:p><w:r><w:t xml:space="preserve">For </w:t></w:r><m:oMath>${r("m")}${r("=1")}</m:oMath><w:r><w:t>,</w:t></w:r></w:p>`,
        `<w:p><m:oMathPara><m:oMath>${r("sin\u2061")}${r("θ")}${r("=")}${fraction(r("mλ"), r("a"))}${r("=")}${fraction(
            `${r("(1)")}<m:d><m:dPr/><m:e>${r("550×")}<m:sSup><m:e>${r("10")}</m:e><m:sup>${r("-6")}</m:sup></m:sSup>${r(" mm")}</m:e></m:d>`,
            r("2.5 mm"),
        )}</m:oMath></m:oMathPara></w:p>`,
        `<w:p><w:r><w:t xml:space="preserve">The angle is </w:t></w:r><m:oMath>${r("θ=")}<m:sSup><m:e>${r("sin")}</m:e><m:sup>${r("-1")}</m:sup></m:sSup>${r("(2.2×10)")}</m:oMath><w:r><w:t>.</w:t></w:r></w:p>`,
    ].join("");

    test("equations read as LaTeX, $…$ inline and $$…$$ on their own, where mammoth alone dropped them", async () => {
        const doc = await docxDeriver.derive(fixture("equations.docx", docxBodyBytes(EQUATIONS)));
        expect(doc.markdown).toContain("For $m=1$,");
        expect(doc.markdown).toContain("$$sinθ=\\frac{mλ}{a}=\\frac{(1)\\left(550×10^{-6} mm\\right)}{2.5 mm}$$");
        expect(doc.markdown).toContain("The angle is $θ=sin^{-1}(2.2×10)$.");
        expect(doc.notes.join(" ")).not.toContain("oMath");
    });

    test("a document without an equation reaches mammoth by its path, so it converts exactly as it always did", async () => {
        const path = fixture("no-math.docx", docxBytes("Plain", ["No equations, though m=1 is written here."]));
        expect(await mammothInput(path)).toEqual({ path });
    });
});

describe("pptx", () => {
    test("one section per slide, in slide order", async () => {
        const path = fixture("deck.pptx", pptxBytes([["Title slide", "A subtitle"], ["Second slide"]]));
        const doc = await pptxDeriver.derive(path);
        expect(doc.markdown).toContain("## Slide 1");
        expect(doc.markdown).toContain("Title slide");
        expect(doc.markdown.indexOf("Second slide")).toBeGreaterThan(doc.markdown.indexOf("A subtitle"));
    });
});

describe("xlsx", () => {
    // A cell as the sheet XML saves it: an inline string, or a value of the given type (n: number, e: an error).
    const text = (ref: string, value: string): string => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
    const saved = (ref: string, value: string, type: "n" | "e"): string => `<c r="${ref}" t="${type}"><v>${value}</v></c>`;
    const row = (index: number, cells: string): string => `<row r="${index}">${cells}</row>`;

    test("sheets become capped markdown tables", async () => {
        const rows = [row(1, text("A1", "item") + text("B1", "price")), row(2, text("A2", "widget") + saved("B2", "4", "n")), row(3, text("A3", "gadget") + saved("B3", "7", "n"))];
        const doc = await xlsxDeriver.derive(fixture("costs.xlsx", workbookBytes([{ name: "Costs", rows: rows.join("") }])));
        expect(doc.markdown).toContain("## Costs");
        expect(doc.markdown).toContain("| widget | 4 |");
        expect(doc.notes).toEqual([]); // nothing was cut, so nothing claims to be
    });

    // The reader pads the gap between two filled rows into rows of empty cells; they are not rows of the sheet.
    test("the empty rows between filled ones are neither shown nor counted against the cap", async () => {
        const filled = Array.from({ length: 205 }, (_, index) => row(index * 3 + 1, text(`A${index * 3 + 1}`, `line ${index}`)));
        const doc = await xlsxDeriver.derive(fixture("gaps.xlsx", workbookBytes([{ name: "Gaps", rows: filled.join("") }])));
        const tableRows = doc.markdown.split("\n").filter((line) => line.startsWith("|"));
        expect(tableRows).toHaveLength(201); // the header row, its rule, and 199 rows more of the 200 shown
        expect(tableRows.some((line) => /^\|[\s|]*$/.test(line))).toBe(false);
        expect(doc.notes).toEqual(['sheet "Gaps": showing 200 of 205 rows']);
    });

    // An error's saved value is dropped by the reader (lib/derivers/xlsx.ts); `fileq check` is what reports it.
    test("every sheet is its own section, an empty one says so, and a saved error reads as an empty cell", async () => {
        const bytes = workbookBytes([
            { name: "Totals", rows: row(1, text("A1", "ratio") + saved("B1", "#DIV/0!", "e") + text("C1", "end")) },
            { name: "Spare", rows: "" },
        ]);
        const doc = await xlsxDeriver.derive(fixture("totals.xlsx", bytes));
        expect(doc.markdown).toContain("## Totals");
        expect(doc.markdown).not.toContain("#DIV/0!");
        expect(doc.markdown).toContain("## Spare\n\n(empty sheet)");
    });

    // The reader parses every row of a sheet before it returns any, so it is handed the workbook cut after the rows
    // shown (lib/derivers/xlsx-trim.ts); a part of the cut workbook, as the reader gets it.
    const trimmedPart = async (path: string, part: string): Promise<string> => {
        const trimmed = await trimWorkbook(path, 200);
        const bytes = trimmed === undefined ? undefined : unzipSync(trimmed.bytes)[part];
        return bytes === undefined ? "" : strFromU8(bytes);
    };

    test("a long sheet reaches the reader cut after the rows shown, and the notes still count all of it", async () => {
        // Column AH (the 34th) is filled only past the cut, as it would be in a sheet whose late rows grew a column.
        const filled = Array.from({ length: 260 }, (_, index) => row(index + 1, text(`A${index + 1}`, `line ${index + 1}`) + (index >= 230 ? text(`AH${index + 1}`, "late") : "")));
        const path = fixture("long.xlsx", workbookBytes([{ name: "Long", rows: filled.join("") }]));
        const doc = await xlsxDeriver.derive(path);
        expect(doc.notes).toEqual(['sheet "Long": showing 200 of 260 rows', 'sheet "Long": showing 30 of 34 columns']);
        const tableRows = doc.markdown.split("\n").filter((line) => line.startsWith("|"));
        expect(tableRows).toHaveLength(201);
        expect(tableRows[0]?.split("|")).toHaveLength(32); // 30 columns: the width of the whole sheet, capped
        const sheet = await trimmedPart(path, "xl/worksheets/sheet1.xml");
        expect(sheet).toContain('<row r="200">');
        expect(sheet).not.toContain('<row r="201">');
        expect(sheet.endsWith("</sheetData></worksheet>")).toBe(true);
    });

    test("rows the reader reads as empty do not use up the cut", async () => {
        // Every other row holds only an error or blank text, which the reader reads as an empty row.
        const rows = Array.from({ length: 460 }, (_, index) => {
            const r = index + 1;
            if (r % 2 === 0) {
                return row(r, text(`A${r}`, `line ${r}`));
            }
            return row(r, r % 4 === 1 ? saved(`A${r}`, "#N/A", "e") : text(`A${r}`, "   "));
        });
        const doc = await xlsxDeriver.derive(fixture("sparse.xlsx", workbookBytes([{ name: "Sparse", rows: rows.join("") }])));
        expect(doc.notes).toEqual(['sheet "Sparse": showing 200 of 230 rows']);
        expect(doc.markdown).toContain("| line 400 |");
        expect(doc.markdown).not.toContain("line 402");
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
        const path = fixture("words.xlsx", bytes);
        const doc = await xlsxDeriver.derive(path);
        expect(doc.notes).toEqual(['sheet "Words": showing 200 of 300 rows']);
        expect(doc.markdown).toContain("| text 199 |");
        expect(doc.markdown).not.toContain("text 200");
        const table = await trimmedPart(path, "xl/sharedStrings.xml");
        expect(table).toContain("<x:t>text 199</x:t>");
        expect(table).not.toContain("text 200");
        expect(table.endsWith("</x:sst>")).toBe(true);
    });
});

// markitdown's own PDF test files (fixtures/markitdown/ATTRIBUTION), read against the expectations of its
// tests/test_pdf_tables.py and test_pdf_masterformat.py.
const markitdown = (name: string): string => fileURLToPath(new URL(`../fixtures/markitdown/${name}`, import.meta.url));

// Each of `needles` found, in the order given.
const inOrder = (text: string, needles: readonly string[]): number[] => needles.map((needle) => text.indexOf(needle));

describe("pdf tables (markitdown's fixtures)", () => {
    test("a borderless table keeps every value in its own column, between the prose around it", async () => {
        const { markdown } = await pdfDeriver.derive(markitdown("SPARSE-2024-INV-1234_borderless_table.pdf"));
        for (const header of ["Report ID: SPARSE-2024-INV-1234", "Warehouse: Distribution Center East", "Prepared By: Sarah Martinez"]) {
            expect(markdown).toContain(header);
        }
        // Page 1's sparse rows: which column a value sits in is the whole of what it means.
        expect(markdown).toContain(
            [
                "| Product Code | Location | Expected | Actual | Variance | Status |",
                "| --- | --- | --- | --- | --- | --- |",
                "| SKU-8847 | A-12 | 450 |  |  |  |",
                "|  | B-07 |  | 289 | -23 |  |",
                "| SKU-9201 |  | 780 | 778 |  | OK |",
                "|  | C-15 |  |  | +15 |  |",
            ].join("\n"),
        );
        // Page 2: "Critical" is a note, not a last audit date.
        expect(markdown).toContain("| SKU-4563 | Software | $120.00 | $18,720.00 |  | Critical |");
        expect(markdown).toContain("| SKU-6678 | Software | $200.00 | $42,000.00 | 2024-10-25 | High Value |");
        const positions = inOrder(markdown, [
            "INVENTORY RECONCILIATION REPORT",
            "| Product Code | Location",
            "Variance Analysis:",
            "## Page 2",
            "Extended Inventory Review:",
            "| Product Code | Category",
            "Recommendations:",
        ]);
        expect(positions.every((position) => position >= 0)).toBe(true);
        expect(positions).toEqual(positions.toSorted((a, b) => a - b));
        expect(markdown.split("SKU-8847").length - 1).toBeLessThanOrEqual(4);
    });

    test("a booking order's tables come out whole, a wrapped title and a footer drawn across rows included", async () => {
        const { markdown } = await pdfDeriver.derive(markitdown("movie-theater-booking-2024.pdf"));
        for (const expected of ["BOOKING ORDER", "2024-12-5678", "Holiday Movie Marathon Package", "12/20/2024 - 12/31/2024", "CUST-98765", "December 2024"]) {
            expect(markdown).toContain(expected);
        }
        expect(markdown).toContain("| Start Date | End Date | # Shows | Gross Amount | Net Amount |\n| --- | --- | --- | --- | --- |\n| 12/20/24 | 12/31/24 | 48 | $12,500.00 | $11,250.00 |");
        expect(markdown).toContain("| 1 | SCR-1 | 12/20/24 | 12/25/24 | Holiday Spectacular | IMAX 3D | 7:00 PM | Daily | 12 | $250 | PM | $3,000 |");
        expect(markdown).toContain("|  |  |  |  | (Runtime: 142 min); Holiday Season Premium |  |  |  |  |  |  |  |");
        expect(markdown).toContain(
            [
                "| 1 | SCR-1 | 12/20-12/25 | Holiday Spectacular | 7:00 PM | Daily | PM | $250 | $3,000 |",
                "| 2 | SCR-2 | 12/20-12/31 | Winter Wonderland | 4:30 PM | Daily | MT | $150 | $3,600 |",
                "| 3 | SCR-1 | 12/26-12/31 | New Year Mystery | 9:30 PM | Daily | PM | $300 | $3,600 |",
            ].join("\n"),
        );
        expect(markdown).toContain("This booking order is subject to cinema availability and standard terms.");
    });

    test("a receipt's formatted text stays text, in reading order", async () => {
        const { markdown } = await pdfDeriver.derive(markitdown("RECEIPT-2024-TXN-98765_retail_purchase.pdf"));
        expect(markdown).not.toContain("|");
        const positions = inOrder(markdown, ["TECHMART ELECTRONICS", "TXN: TXN-98765-2024", "Wireless Noise-Cancelling", "SUBTOTAL", "PAYMENT METHOD", "REWARDS MEMBER", "RETURN POLICY"]);
        expect(positions.every((position) => position >= 0)).toBe(true);
        expect(positions).toEqual(positions.toSorted((a, b) => a - b));
    });

    test("partial numbering stays on the line it numbers", async () => {
        const { markdown } = await pdfDeriver.derive(markitdown("masterformat_partial_numbering.pdf"));
        expect(markdown).toContain(".1 The intent of this Request for Proposal");
        expect(markdown.split("\n").filter((each) => /^\.\d+$/.test(each.trim()))).toEqual([]);
        expect(markdown).not.toContain("|");
    });
});

describe("pdf", () => {
    test("the text layer is the markdown", async () => {
        const path = fixture("hello.pdf", pdfBytes("Hello from the text layer of this fixture document"));
        const doc = await pdfDeriver.derive(path);
        expect(doc.markdown).toContain("Hello from the text layer");
        expect(doc.notes).toEqual([]);
    });

    test("a page with no usable text says scan, not silence (no ocr on PATH)", async () => {
        const path = fixture("scan.pdf", pdfBytes("x"));
        const previousPath = process.env["PATH"];
        process.env["PATH"] = "/nonexistent";
        try {
            expect(pdfDeriver.name).toBe("pdf");
            const doc = await pdfDeriver.derive(path);
            expect(doc.markdown).toBe("");
            expect(doc.notes.join(" ")).toContain("OCR is not part of this tier");
        } finally {
            process.env["PATH"] = previousPath;
        }
    });

    // A stand-in `ocr` on PATH, speaking the real one's protocol (_sandbox/ocr/src/cli.ts): `--check` answers
    // whether it can read, and a run prints each image's text with a form feed line between images, leaving an image
    // it could not read empty and exiting 1.
    // Each run also logs how many images it was handed and how many drawings sat beside them, to `runs.log` in its bin.
    const standIn = (check: number): string => {
        const bin = mkdtempSync(join(tmpdir(), "fileq-ocr-bin-"));
        writeFileSync(
            join(bin, "ocr"),
            [
                "#!/bin/sh",
                `if [ "$1" = "--check" ]; then exit ${check}; fi`,
                `echo "$# $(ls "$(dirname "$1")" | wc -l)" >> ${bin}/runs.log`,
                "status=0",
                "first=1",
                'for image in "$@"; do',
                "  [ $first = 1 ] || printf '\\f\\n'",
                "  first=0",
                '  case "$image" in',
                "    *page-1.tif) status=1 ;;",
                '    *) printf \'TOTAL DUE ON %s\\n\' "$(basename "$image" .tif)" ;;',
                "  esac",
                "done",
                "exit $status",
                "",
            ].join("\n"),
            { mode: 0o755 },
        );
        return bin;
    };
    const runsOf = (bin: string): string[] => readFileSync(join(bin, "runs.log"), "utf8").trim().split("\n");
    const withPath = async <T>(bin: string, body: (bin: string) => Promise<T>): Promise<T> => {
        const previousPath = process.env["PATH"];
        process.env["PATH"] = `${bin}:${previousPath ?? ""}`;
        try {
            return await body(bin);
        } finally {
            process.env["PATH"] = previousPath;
            rmSync(bin, { recursive: true, force: true });
        }
    };
    // A scan, two pages unless asked for more, drawn by Pillow: pages of pixels, no text layer.
    const scan = (name: string, pages = 2): string => {
        const path = join(root, name);
        execFileSync("python3", [
            "-c",
            [
                "import sys",
                "from PIL import Image, ImageDraw",
                "pages = [Image.new('RGB', (850, 1100), 'white') for _ in range(int(sys.argv[2]))]",
                "for page in pages: ImageDraw.Draw(page).rectangle((100, 100, 700, 160), fill='black')",
                "pages[0].save(sys.argv[1], save_all=True, append_images=pages[1:], resolution=100.0)",
            ].join("\n"),
            path,
            String(pages),
        ]);
        return path;
    };

    /* fileq's half of the OCR tier, wherever poppler and Pillow are (ci-base carries both): the pages drawn and handed
       to `ocr` a chunk at a time, each page keeping its own text, an unreadable page left empty in its place. */
    const poppler = requires(onPath("pdftoppm") && pillow(), "pdftoppm on PATH and python3 with Pillow");
    test.skipIf(!poppler.runs)(poppler.title("a scan's pages go to ocr together, and each keeps its own text"), async () => {
        const path = scan("two-pages.pdf");
        await withPath(standIn(0), async (bin) => {
            expect(pdfDeriver.name).toBe("pdf+ppocr");
            const doc = await pdfDeriver.derive(path);
            expect(doc.markdown).toBe("## Page 1\n\n(no text on this page)\n\n## Page 2\n\nTOTAL DUE ON page-2");
            expect(doc.notes.join(" ")).toContain("recognised by OCR (PaddleOCR) on 2 of 2 pages");
            expect(runsOf(bin)).toEqual(["2 2"]);
        });
    });

    test.skipIf(!poppler.runs)(poppler.title("a long scan is read eight pages a run, in order, with one chunk's drawings on disk at a time"), async () => {
        const path = scan("eleven-pages.pdf", 11);
        await withPath(standIn(0), async (bin) => {
            const doc = await pdfDeriver.derive(path);
            const pageTexts = [...doc.markdown.matchAll(/^TOTAL DUE ON (page-\d+)$/gm)].map((match) => match[1]);
            expect(pageTexts).toEqual(Array.from({ length: 11 }, (_, index) => `page-${String(index + 1).padStart(2, "0")}`));
            expect(doc.markdown).toContain("## Page 11\n\nTOTAL DUE ON page-11");
            expect(runsOf(bin)).toEqual(["8 8", "3 3"]);
        });
    });

    test.skipIf(!poppler.runs)(poppler.title("an ocr that cannot read (no models) leaves the scan unread, and says so"), async () => {
        const path = scan("unread.pdf");
        await withPath(standIn(2), async () => {
            expect(pdfDeriver.name).toBe("pdf");
            const doc = await pdfDeriver.derive(path);
            expect(doc.markdown).toBe("");
            expect(doc.notes.join(" ")).toContain("OCR is not part of this tier");
        });
    });

    /* The OCR tier for real, where the image carries the reader: the sandbox's `ocr` with the privacy pack's models. */
    const DEJAVU = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
    const ocr = requires(ocrAvailable() && existsSync(DEJAVU), `an ocr command that can read (the privacy pack's models), and the DejaVu font at ${DEJAVU}`, {
        absentOnCi:
            "ocr is the sandbox image's own command (_sandbox/ocr/src/cli.ts); CI proves that reader against the same models in the sandbox's readers suite",
    });
    test.skipIf(!ocr.runs)(ocr.title("a scan is recognised by PaddleOCR when the image carries it, and says so"), async () => {
        const path = join(root, "receipt.pdf");
        execFileSync("python3", [
            "-c",
            [
                "import sys",
                "from PIL import Image, ImageDraw, ImageFont",
                "img = Image.new('RGB', (1400, 300), 'white')",
                `ImageDraw.Draw(img).text((40, 100), 'TOTAL DUE 1845 DOLLARS', fill='black', font=ImageFont.truetype(sys.argv[2], 72))`,
                "img.save(sys.argv[1], resolution=200.0)",
            ].join("\n"),
            path,
            DEJAVU,
        ]);
        expect(pdfDeriver.name).toBe("pdf+ppocr");
        const doc = await pdfDeriver.derive(path);
        expect(doc.markdown).toMatch(/TOTAL DUE 1845/);
        expect(doc.notes.join(" ")).toContain("recognised, not exact");
    });
});

describe("ipynb", () => {
    test("markdown cells pass through, code is fenced in the kernel language, text outputs follow, rich ones are counted", async () => {
        const path = fixture("analysis.ipynb", ipynbText("Churn analysis", "print(df.shape)", ["(1200, 14)"]));
        const doc = await ipynbDeriver.derive(path);
        expect(doc.title).toBe("Churn analysis");
        expect(doc.markdown).toContain("# Churn analysis");
        expect(doc.markdown).toContain("```python\nprint(df.shape)\n```");
        expect(doc.markdown).toContain("(1200, 14)");
        expect(doc.markdown).toContain("[image/png output omitted]");
        expect(doc.notes.join(" ")).toContain("1 rich output");
    });

    test("a runaway output is cut at the cap and the cut is announced", async () => {
        const path = fixture(
            "loop.ipynb",
            ipynbText(
                "Loop",
                "for i in range(100): print(i)",
                Array.from({ length: 100 }, (_, i) => String(i)),
            ),
        );
        const doc = await ipynbDeriver.derive(path);
        // 100 stream lines plus the fixture's one rich-output marker: 101 lines, 40 kept.
        expect(doc.markdown).toContain("… 61 more output lines");
        expect(doc.notes.join(" ")).toContain("output cut at 40 lines");
    });

    test("the extension is the recognition: JSON has no magic", async () => {
        expect(await detectFormat(fixture("nb.ipynb", ipynbText("T", "x", [])))).toBe("ipynb");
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
        const path = fixture("CPU.20260924.cpuprofile", JSON.stringify(cpu));
        expect(await detectFormat(path)).toBe("profile");
        const doc = await profileDeriver.derive(path);
        expect(doc.title).toBe("CPU profile: 0.4 ms over 4 samples");
        // hashPassword owns three samples (the last one timed at the mean gap); handle owns one and sits under all four.
        expect(doc.markdown).toContain("| 0.3 ms | 75.0% | 0.3 ms | 75.0% | `hashPassword /work/app/server.js:42` |");
        expect(doc.markdown).toContain("| 0.1 ms | 25.0% | 0.4 ms | 100.0% | `handle /work/app/server.js:10` |");
        expect(doc.notes).toEqual([]);
    });

    test("a heap profile ranks allocation sites by bytes here and below", async () => {
        const heap = {
            head: {
                callFrame: { functionName: "(root)", url: "" },
                selfSize: 0,
                children: [{ callFrame: frame("load"), selfSize: 1_024, children: [{ callFrame: frame("parse", 7), selfSize: 3_072, children: [] }] }],
            },
        };
        const doc = await profileDeriver.derive(fixture("Heap.heapprofile", JSON.stringify(heap)));
        expect(doc.title).toBe("Heap profile: 4.0 KB sampled as allocated");
        expect(doc.markdown).toContain("| 3.0 KB | 75.0% | 3.0 KB | 75.0% | `parse /work/app/server.js:8` |");
        expect(doc.markdown).toContain("| 1.0 KB | 25.0% | 4.0 KB | 100.0% | `load /work/app/server.js:1` |");
    });

    test("JSON that is neither profile shape says so instead of rendering an empty table", async () => {
        const doc = await profileDeriver.derive(fixture("other.cpuprofile", JSON.stringify({ hello: "world" })));
        expect(doc.markdown).toBe("");
        expect(doc.notes).toEqual(["not a V8 CPU or heap profile: neither `nodes` with start and end times, nor a `head` node"]);
    });
});

describe("odt", () => {
    test("headings, paragraphs, lists and tables come through webq's writer; comments do not", async () => {
        const path = fixture("letter.odt", odtBytes("Notice of intent", ["We will ship the derivers.", "Then the sweep."]));
        expect(await detectFormat(path)).toBe("odt");
        const doc = await odtDeriver.derive(path);
        expect(doc.title).toBe("Notice of intent");
        expect(doc.markdown).toContain("# Notice of intent");
        expect(doc.markdown).toContain("We will ship the derivers.");
        expect(doc.markdown).toMatch(/^- first item$/m);
        expect(doc.markdown).toMatch(/^- second item$/m); // <text:s text:c="2"/> became spaces, which the writer collapses like any HTML
        expect(doc.markdown).toMatch(/\| cell a \| cell b \|/);
        expect(doc.markdown).not.toContain("reviewer's comment");
    });

    test("the ODF → HTML rewrite unwraps what it does not name rather than swallowing it", () => {
        const html = odfToHtml(
            '<office:text><text:section text:name="s"><text:p>kept <text:span text:style-name="T1">inline</text:span></text:p></text:section><text:soft-page-break/><text:h text:outline-level="2">Two</text:h></office:text>',
        );
        expect(html).toBe("<p>kept <span>inline</span></p><h2>Two</h2>");
    });
});

describe("ods", () => {
    test("each sheet becomes a markdown table, without the padding ODF fills a sheet out with", async () => {
        const path = fixture(
            "budget.ods",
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
        );
        expect(await detectFormat(path)).toBe("ods");
        const doc = await odsDeriver.derive(path);
        expect(doc.markdown).toContain("## Q1");
        expect(doc.markdown).toMatch(/\| Item \| Cost \|/);
        expect(doc.markdown).toMatch(/\| Paper \| 12 \|/);
        expect(doc.markdown).toContain("## Q2");
        // A real sheet carries a thousand repeated empty cells and a million empty rows after its data.
        expect(doc.markdown).not.toMatch(/\|\s+\|\s+\|\s+\|/);
        expect(doc.notes).toEqual([]);
    });
});

describe("odp", () => {
    test("each page becomes a slide section, with the speaker's notes quoted under it", async () => {
        const path = fixture(
            "pitch.odp",
            odpBytes([
                { name: "Title", lines: ["Our plan", "In three parts"], note: "Smile here." },
                { name: "Detail", lines: ["Part one"] },
            ]),
        );
        expect(await detectFormat(path)).toBe("odp");
        const doc = await odpDeriver.derive(path);
        expect(doc.markdown).toContain("## Slide 1: Title");
        expect(doc.markdown).toContain("In three parts");
        expect(doc.markdown).toContain("> Smile here.");
        expect(doc.markdown).toContain("## Slide 2: Detail");
        // The note belongs to the slide that carries it, not to the next one.
        expect(doc.markdown.indexOf("> Smile here.")).toBeLessThan(doc.markdown.indexOf("## Slide 2"));
    });
});

describe("rtf", () => {
    test("paragraphs and table cells come through; the font table and an ignorable group do not", async () => {
        const path = fixture("memo.rtf", rtfBytes(["A plain paragraph.", "Another one."]));
        expect(await detectFormat(path)).toBe("rtf");
        const doc = await rtfDeriver.derive(path);
        expect(doc.markdown).toContain("A plain paragraph.");
        expect(doc.markdown).toContain("Another one.");
        expect(doc.markdown).toContain("left | right");
        expect(doc.markdown).not.toContain("Times New Roman");
        expect(doc.markdown).not.toContain("Not text");
    });

    test("reads a byte through the code page and a \\u escape without its fallback character", () => {
        expect(rtfParagraphs(`{\\rtf1\\ansi caf\\'e9 \\u233?\\par}`)).toEqual(["café é"]);
    });
});

describe("epub", () => {
    test("chapters land in spine order under their own headings; the nav document is not a chapter", async () => {
        const path = fixture(
            "novel.epub",
            epubBytes("A Fixture Novel", [
                { title: "Chapter One", body: "It was a dark and stormy fixture." },
                { title: "Chapter Two", body: "The derivers were tested." },
            ]),
        );
        expect(await detectFormat(path)).toBe("epub");
        const doc = await epubDeriver.derive(path);
        expect(doc.title).toBe("A Fixture Novel");
        expect(doc.markdown).toContain("# Chapter One");
        expect(doc.markdown.indexOf("The derivers were tested.")).toBeGreaterThan(doc.markdown.indexOf("stormy fixture"));
        expect(doc.markdown).not.toContain("Contents");
        expect(doc.notes).toEqual([]);
    });

    test("a zip that is not really an EPUB says what is missing", async () => {
        const path = fixture("hollow.epub", zipSync({ mimetype: [strToU8("application/epub+zip"), { level: 0 }], "a.txt": strToU8("x") }));
        const doc = await epubDeriver.derive(path);
        expect(doc.markdown).toBe("");
        expect(doc.notes.join(" ")).toContain("container.xml");
    });
});

describe("image", () => {
    test("dimensions land, and the missing caption announces itself as ungenerated", async () => {
        const path = fixture("pixel.png", pngBytes());
        const doc = await imageDeriver.derive(path);
        expect(doc.markdown).toContain("1×1");
        expect(doc.notes.join(" ")).toContain("captioning");
    });
});

describe("media", () => {
    test("duration lands, and the missing transcript announces itself as ungenerated", async () => {
        const path = fixture("silence.wav", wavBytes());
        const doc = await mediaDeriver.derive(path);
        expect(doc.markdown).toContain("Duration: 1s");
        expect(doc.notes.join(" ")).toContain("transcription");
    });
});

describe("html", () => {
    test("webq's writer renders it, title and all", async () => {
        const path = fixture("page.html", "<html><head><title>Local report</title></head><body><h1>Findings</h1><p>All good.</p></body></html>");
        const doc = await htmlDeriver.derive(path);
        expect(doc.title).toBe("Local report");
        expect(doc.markdown).toContain("# Findings");
    });
});

describe("archive", () => {
    test("a zip's shadow is its manifest, and says the members' contents are not in it", async () => {
        const path = fixture("bundle.zip", zipBytes({ "README.md": "# Bundle", "src/app.ts": "export const go = () => 1;\n".repeat(30) }));
        const doc = await archiveDeriver.derive(path);
        expect(doc.markdown).toContain("- Archive: zip");
        expect(doc.markdown).toContain("- Members: 2 files");
        expect(doc.markdown).toContain("| src/app.ts |");
        expect(doc.markdown).not.toContain("export const go");
        expect(doc.notes.join(" ")).toContain("member listing only");
    });

    test("magic routes a zip to the archive deriver while a docx stays a document", async () => {
        expect(await detectFormat(fixture("bundle2.zip", zipBytes({ "a.txt": "a" })))).toBe("archive");
        expect(await detectFormat(fixture("report.docx", docxBytes("T", ["x"])))).toBe("docx");
    });

    test("a renamed archive is recognized by its bytes, not its name", async () => {
        expect(await detectFormat(fixture("mystery.bin", zipBytes({ "a.txt": "a" })))).toBe("archive");
    });

    test("a tar lists members in archive order", async () => {
        const path = fixture("backup.tar", tarBytes({ "notes.txt": "hello", "data/rows.csv": "a,b\n1,2\n" }));
        const doc = await archiveDeriver.derive(path);
        expect(doc.markdown).toContain("- Archive: tar");
        expect(doc.markdown.indexOf("notes.txt")).toBeLessThan(doc.markdown.indexOf("data/rows.csv"));
    });

    test("a gzipped tar is listed as the tar inside it", async () => {
        const path = fixture("release.tgz", gzipBytes("release.tar", tarBytes({ "bin/tool": "#!/bin/sh\n" })));
        const doc = await archiveDeriver.derive(path);
        expect(doc.markdown).toContain("| bin/tool |");
        expect(doc.notes.join(" ")).toContain("gzip-compressed tar");
    });

    test("a single compressed file carries its text, since there the archive is the document", async () => {
        const path = fixture("server.log.gz", gzipBytes("server.log", "GET /健康 200\nGET /orders 500\n"));
        const doc = await archiveDeriver.derive(path);
        expect(doc.markdown).toContain("- Member: server.log");
        expect(doc.markdown).toContain("GET /orders 500");
    });

    test("a compressed binary says so instead of printing bytes", async () => {
        const path = fixture("pixel.png.gz", gzipBytes("pixel.png", pngBytes()));
        const doc = await archiveDeriver.derive(path);
        expect(doc.markdown).not.toContain("PNG");
        expect(doc.notes.join(" ")).toContain("not text");
    });

    test("an empty archive says it holds nothing rather than reading as one", async () => {
        const doc = await archiveDeriver.derive(fixture("empty.zip", zipBytes({})));
        expect(doc.notes.join(" ")).toContain("holds nothing");
    });

    test("a file that is no archive at all fails loudly", async () => {
        await expect(archiveDeriver.derive(fixture("notes.zip", "plain text wearing a zip extension"))).rejects.toThrow(/not an archive/);
    });
});
