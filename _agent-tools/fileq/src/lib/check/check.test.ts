import { strToU8 } from "fflate";
import {
    deckBytes,
    type DeckOptions,
    field,
    inlinePicture,
    para,
    pdfPagesBytes,
    pictureFrame,
    pngOfSize,
    tableFrame,
    textBox,
    wordBytes,
    workbookBytes,
} from "../../testing.js";
import { checkDocx } from "./check-docx.js";
import { type CheckReport, leftoverText } from "./finding.js";
import { checkPdf } from "./check-pdf.js";
import { checkPptx } from "./check-pptx.js";
import { type Paragraph, wrappedLines } from "./text-fit.js";
import { checkXlsx } from "./check-xlsx.js";
import { parseXml } from "./xml-tree.js";

// Every checker against a document built with one known defect, and against a clean one, which must come back with
// nothing: a lint that cries wolf on a well-made deck teaches the agent to ignore it.

const found = (report: CheckReport): string[] => report.findings.map((finding) => [finding.severity, finding.rule, finding.where].filter((part) => part !== "").join(" "));
const messages = (report: CheckReport): string => report.findings.map((finding) => finding.message).join("\n");

interface Case {
    readonly what: string;
    readonly report: () => CheckReport | Promise<CheckReport>;
    /** `<severity> <rule> <where>` per finding, in order; none for a clean document. */
    readonly finds: readonly string[];
    readonly says?: string;
}

const checks = (cases: readonly Case[]): void => {
    test.each([...cases])("$what", async ({ report, finds, says }) => {
        const result = await report();
        expect(found(result)).toEqual([...finds]);
        expect(messages(result)).toContain(says ?? "");
    });
};

const PHOTO = { rels: { rId2: { type: "image", target: "../media/image1.png" } } };
const media = { "image1.png": pngOfSize(400, 300) };
const slide = (drawings: readonly string[], options: Partial<DeckOptions> = {}, extra: Partial<DeckOptions["slides"][number]> = PHOTO) => (): CheckReport =>
    checkPptx(deckBytes({ slides: [{ drawings, ...extra }], media, ...options }));

const LONG = "This is a very long sentence that will surely not fit in a small box of three inches at twenty four points, and it goes on and on.";

describe("pptx", () => {
    checks([
        {
            what: "a well-made deck, its placeholders placed by the layout",
            report: slide([
                textBox("Title 1", undefined, ["Quarterly results"], { ph: { type: "title" } }),
                textBox("Content Placeholder 2", undefined, ["Revenue up 4%", "Costs flat"], { ph: { idx: 1 } }),
                pictureFrame("Picture 3", { x: 8, y: 2, w: 4, h: 3 }, "rId2"),
                textBox("Rounding past the edge", { x: 0, y: 0, w: 13.4, h: 1 }, ["Cover"]),
                pictureFrame("Cropped to its box", { x: 1, y: 3, w: 4, h: 1.5 }, "rId2", { t: 25_000, b: 25_000 }),
                textBox("Grows", { x: 1, y: 5, w: 3, h: 0.5 }, ["A sentence long enough to need three or four lines here."], { autofit: "grow" }),
            ]),
            finds: [],
        },
        {
            what: "slides are numbered in the deck's order, not by their part files",
            report: () =>
                checkPptx(
                    deckBytes({
                        slides: [
                            { drawings: [textBox("Opening", { x: 1, y: 1, w: 4, h: 1 }, ["Hello"])], partNumber: 7 },
                            { drawings: [textBox("Stray", { x: 20, y: 1, w: 2, h: 1 }, ["gone"])], partNumber: 2 },
                        ],
                    }),
                ),
            finds: ['error off-slide slide 2 · "Stray"'],
        },
        {
            what: "a drawing bleeding past an edge",
            report: slide([textBox("Bleed", { x: 12, y: 1, w: 3, h: 1 }, ["partly"])]),
            finds: ['warning off-slide slide 1 · "Bleed"'],
            says: "runs 1.67 in past the right edge of the slide",
        },
        {
            what: "Office's own prompt left as text, a TODO, and an empty placeholder",
            report: slide([
                textBox("Title 1", undefined, ["Click to add title"], { ph: { type: "title" } }),
                textBox("Notes", { x: 1, y: 3, w: 6, h: 1 }, ["TODO: numbers from finance"]),
                textBox("Body", undefined, [], { ph: { idx: 1 } }),
            ]),
            finds: ['error leftover-text slide 1 · "Title 1"', 'warning leftover-text slide 1 · "Notes"', 'warning empty-placeholder slide 1 · "Body"'],
        },
        {
            what: "an image not in the file, one never defined, and one linked from outside",
            report: slide(["rId2", "rId9", "rId3"].map((id) => pictureFrame(id, { x: 1, y: 1, w: 4, h: 3 }, id)), {}, {
                rels: {
                    rId2: { type: "image", target: "../media/missing.png" },
                    rId3: { type: "image", target: "file:///C:/Users/me/logo.png", external: true },
                },
            }),
            finds: ['error missing-image slide 1 · "rId2"', 'error missing-image slide 1 · "rId9"', 'warning linked-image slide 1 · "rId3"'],
            says: "file:///C:/Users/me/logo.png",
        },
        {
            what: "a stretched picture, and a crop that removes it all",
            report: slide([
                pictureFrame("Wide", { x: 1, y: 1, w: 4, h: 1 }, "rId2"),
                pictureFrame("Cropped", { x: 6, y: 1, w: 4, h: 3 }, "rId2", { l: 60_000, r: 40_000 }),
            ]),
            finds: ['error bad-crop slide 1 · "Cropped"', 'warning stretched-image slide 1 · "Wide"'],
            says: "its box is 4.00:1, the image 1.33:1",
        },
        {
            what: "text that cannot fit its box",
            report: slide([textBox("Callout", { x: 1, y: 1, w: 3, h: 0.6 }, [LONG], { size: 24 })]),
            finds: ['warning text-overflow slide 1 · "Callout"'],
            says: "about 7 lines of 24 pt need 2.9 in, the box is 0.6 in tall",
        },
        {
            what: "text PowerPoint only shrinks once it is edited",
            report: slide([textBox("Body", { x: 1, y: 1, w: 3, h: 0.6 }, [LONG], { size: 24, autofit: "shrink" })]),
            finds: ['warning text-overflow slide 1 · "Body"'],
            says: "shrink-on-overflow is on",
        },
        {
            what: "a table whose rows run past the bottom of the slide",
            report: slide([tableFrame("Table 1", { x: 0.5, y: 1.5, w: 12, h: 3 }, Array.from({ length: 16 }, () => ["Region", "A value"]), 0.4)]),
            finds: ['warning table-overflow slide 1 · "Table 1"'],
        },
        { what: "a hidden slide", report: slide([textBox("Backup", { x: 1, y: 1, w: 4, h: 1 }, ["Spare"])], {}, { hidden: true }), finds: ["warning hidden-slide slide 1"] },
        {
            what: "a part with no content type, the damage a hand-zipped deck carries",
            report: slide([pictureFrame("Photo", { x: 1, y: 1, w: 4, h: 3 }, "rId2")], { untypedMedia: true }),
            finds: ["error content-type"],
            says: "ppt/media/image1.png",
        },
        { what: "a file that is not a zip", report: () => checkPptx(strToU8("not a deck")), finds: ["error unreadable"], says: "not a PowerPoint file" },
    ]);
});

const word = (body: readonly string[], options: Partial<Parameters<typeof wordBytes>[0]> = {}) => (): CheckReport => checkDocx(wordBytes({ body, ...options }));
const wordPhoto = { rels: { rId5: { type: "image", target: "media/image1.png" }, rId6: { type: "image", target: "media/missing.png" } }, media };
const link = (anchor: string): string => `<w:p><w:hyperlink w:anchor="${anchor}"><w:r><w:t>see section</w:t></w:r></w:hyperlink></w:p>`;

describe("docx", () => {
    checks([
        {
            what: "a well-made document",
            report: word(
                [
                    para("Report", "berschrift1"),
                    '<w:p><w:bookmarkStart w:id="0" w:name="results"/><w:bookmarkEnd w:id="0"/></w:p>',
                    link("results"),
                    inlinePicture("rId5", 6, 3),
                    field("PAGE", "1"),
                ],
                { ...wordPhoto, rels: { rId5: wordPhoto.rels.rId5 } },
            ),
            finds: [],
        },
        { what: "a link to a bookmark that is not there", report: word([para("Intro"), link("nowhere")]), finds: ['error broken-link paragraph 2 · "see section"'] },
        {
            what: "a cross-reference to a missing bookmark, and a field showing Word's error, each said once",
            report: word([field("PAGEREF _Ref999 \\h", "3"), field("REF _Ref123 \\h", "Error! Reference source not found.")]),
            finds: ['error broken-reference paragraph 1 · "3"', 'error field-error paragraph 2 · "Error! Reference source not found."'],
        },
        { what: "a table of contents with no saved entries", report: word([para("Contents"), field('TOC \\o "1-3" \\h', undefined)]), finds: ["warning empty-toc paragraph 2"] },
        {
            what: "an empty heading, found through the style's name whatever its id, and through basedOn",
            report: word([para("Results", "berschrift1"), para("", "berschrift2"), para("", "Callout"), para("Text.")]),
            finds: ['warning empty-heading paragraph 2 · under "Results"', 'warning empty-heading paragraph 3 · under "Results"'],
        },
        {
            what: "a missing image, and one wider than the text column",
            report: word([inlinePicture("rId5", 9, 3), inlinePicture("rId6", 2, 2)], wordPhoto),
            finds: ["error missing-image paragraph 2", "warning wide-image paragraph 1"],
            says: "9 in wide in a 6.5 in text column",
        },
        {
            what: "what a draft leaves behind",
            report: word(
                [
                    '<w:p><w:ins w:id="1" w:author="a"><w:r><w:t>new words</w:t></w:r></w:ins></w:p>',
                    "<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Click or tap here to enter text.</w:t></w:r></w:p></w:sdtContent></w:sdt>",
                    para("Lorem ipsum dolor sit amet."),
                    para("• first"),
                    para("• second"),
                ],
                { comments: ["check this figure"] },
            ),
            finds: [
                'error placeholder-control paragraph 2 · "Click or tap here to enter text."',
                'error leftover-text paragraph 3 · "Lorem ipsum dolor sit amet."',
                'warning typed-bullets paragraph 4 · "• first"',
                "warning tracked-changes",
                "warning comments",
            ],
            says: "2 paragraphs start with a typed bullet",
        },
    ]);
});

const cell = (ref: string, inner: string, type?: string): string => `<c r="${ref}"${type === undefined ? "" : ` t="${type}"`}>${inner}</c>`;
const sheet = (name: string, cells: readonly string[], options?: Parameters<typeof workbookBytes>[1]) => (): CheckReport =>
    checkXlsx(workbookBytes([{ name, rows: cells.length === 0 ? "" : `<row r="1">${cells.join("")}</row>` }], options));
const UNCACHED = [cell("A1", "<v>1</v>"), cell("B1", "<f>A1+1</f>"), cell("C1", "<f>A1+2</f>")];

describe("xlsx", () => {
    checks([
        { what: "values and computed formulas", report: sheet("Sheet1", [cell("A1", "<v>1</v>"), cell("B1", "<f>A1*2</f><v>2</v>")]), finds: [] },
        {
            what: "an error value, at its cell with its formula, a sheet name with a space quoted",
            report: sheet("Q3 plan", [cell("C4", "<f>A4/B4</f><v>#DIV/0!</v>", "e")]),
            finds: ["error formula-error 'Q3 plan'!C4"],
            says: "shows #DIV/0! from =A4/B4",
        },
        { what: "a formula pointing at a deleted range, though a value is saved", report: sheet("Data", [cell("A1", "<f>SUM(#REF!)</f><v>0</v>")]), finds: ["error formula-error Data!A1"] },
        { what: "formulas saved without a value, once per sheet", report: sheet("Data", UNCACHED), finds: ["warning formula-uncached Data"], says: "2 formulas saved with no value (B1, C1)" },
        {
            what: "the same in a workbook that recalculates on open",
            report: sheet("Data", UNCACHED, { calcPr: '<calcPr fullCalcOnLoad="1"/>' }),
            finds: ["warning formula-uncached Data"],
            says: "the workbook asks to be recalculated on open",
        },
        {
            what: "past ten error cells on a sheet, the rest are counted",
            report: sheet("Data", Array.from({ length: 13 }, (_, index) => cell(`A${index + 1}`, "<v>#N/A</v>", "e"))),
            finds: [...Array.from({ length: 10 }, (_, index) => `error formula-error Data!A${index + 1}`), "error formula-error Data"],
            says: "and 3 more cells with errors on this sheet",
        },
        {
            what: "a defined name pointing at a deleted range, in an empty workbook",
            report: sheet("Data", [], { definedNames: '<definedName name="Total">#REF!$A$1</definedName>' }),
            finds: ["warning no-data", "error broken-name"],
        },
    ]);
});

const TEXT = "BT /F1 12 Tf 72 500 Td (Hello) Tj ET";
const DRAWING = "0 0 1 rg 10 10 100 100 re f";

describe("pdf", () => {
    checks([
        { what: "a page of text in a standard font", report: () => checkPdf(pdfPagesBytes([{ content: TEXT }])), finds: [] },
        {
            what: "a blank page; a page with only a drawing is not one",
            report: () => checkPdf(pdfPagesBytes([{ content: TEXT }, { content: "" }, { content: DRAWING }])),
            finds: ["error blank-page page 2"],
        },
        {
            what: "text in a font the file does not carry",
            report: () => checkPdf(pdfPagesBytes([{ content: TEXT, font: "Calibri" }, { content: TEXT, font: "Calibri" }])),
            finds: ["warning font-not-embedded page 1, 2"],
            says: "Calibri",
        },
        {
            what: "a page of another size",
            report: () => checkPdf(pdfPagesBytes([{ content: TEXT }, { content: TEXT, size: [792, 612] }, { content: TEXT }])),
            finds: ["warning page-size page 2"],
            says: "1 page is 11 × 8.5 in, the rest 8.5 × 11 in",
        },
        {
            what: "a link to a destination the file does not define",
            report: () => checkPdf(pdfPagesBytes([{ content: TEXT, extra: "/Annots [<< /Type /Annot /Subtype /Link /Rect [72 700 200 730] /Dest (results) >>]" }])),
            finds: ["error broken-link page 1"],
        },
        { what: "no text layer at all", report: () => checkPdf(pdfPagesBytes([{ content: DRAWING }])), finds: ["warning no-text-layer"] },
        { what: "bytes that are not a PDF", report: () => checkPdf(strToU8("not a pdf")), finds: ["error unreadable"] },
    ]);
});

test.each([
    ["Click to add subtitle", ["error"]],
    ["Venue: TBD", ["warning"]],
    ["Dear {{first_name}},", ["warning"]],
    ["Click the button to add a row.", []],
    ["A todo list for the team", []],
])("leftover text in %p", (text, severities) => {
    expect(leftoverText(text, "x").map((finding) => finding.severity as string)).toEqual(severities);
});

test("XML reads under the specification's prefixes whatever the file wrote; entities decode, CDATA is text, space counts only inside text", () => {
    const tree = parseXml(
        '<ns0:p xmlns:ns0="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:ns1="http://schemas.openxmlformats.org/officeDocument/2006/relationships">\n  <ns0:t ns1:id="rId1"> A &amp; B </ns0:t><ns0:t><![CDATA[<raw>]]></ns0:t>\n</ns0:p>',
    );
    expect(tree).toEqual({
        name: "w:p",
        attrs: {},
        children: [
            { name: "w:t", attrs: { "r:id": "rId1" }, children: [" A & B "] },
            { name: "w:t", attrs: {}, children: ["<raw>"] },
        ],
    });
});

test("a line that fits is one line; a hard break is another; a word wider than the column breaks", () => {
    const paragraph = (text: string, sizePt = 18): Paragraph => ({ text, sizePt, bold: false, lineSpacing: 1, spaceBeforePt: 0, spaceAfterPt: 0 });
    expect(wrappedLines(paragraph("short"), 200)).toBe(1);
    expect(wrappedLines(paragraph("one\ntwo"), 200)).toBe(2);
    expect(wrappedLines(paragraph("x".repeat(40), 10), 100)).toBe(3);
});
