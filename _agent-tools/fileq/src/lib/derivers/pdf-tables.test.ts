import { type PositionedItem, pageText } from "./pdf-tables.js";

// pdf.js text items as a page hands them over, built by position: each glyph run is half its font size wide per
// character, the width pdf.js reports for a typical proportional font near enough for gaps to read as they would.
interface At {
    readonly size?: number;
    readonly eol?: boolean;
    readonly width?: number;
    readonly rotated?: boolean;
}

const item = (str: string, x: number, y: number, at: At = {}): PositionedItem => {
    const size = at.size ?? 10;
    return {
        str,
        transform: at.rotated === true ? [0, size, -size, 0, x, y] : [size, 0, 0, size, x, y],
        width: at.width ?? str.length * size * 0.5,
        height: size,
        hasEOL: at.eol ?? false,
    };
};

// One visual line of prose as one item ending the line, the way most producers draw running text.
const line = (text: string, x: number, y: number, at: At = {}): PositionedItem => item(text, x, y, { eol: true, ...at });

// A row of cells, `|` between them, at the given x positions, the last one ending the line; an empty cell draws nothing.
const row = (y: number, columns: readonly number[], cells: string): PositionedItem[] => {
    const texts = cells.split("|").map((cell) => cell.trim());
    return texts.flatMap((text, index) => (text === "" ? [] : [item(text, columns[index] ?? 0, y, { eol: index === texts.length - 1 })]));
};

// The page as it read before tables: items in drawing order, a break where pdf.js saw one, spaces folded.
const plainJoin = (items: readonly PositionedItem[]): string =>
    items
        .map((each) => each.str + (each.hasEOL ? "\n" : ""))
        .join("")
        .replaceAll(/[ \t]+/g, " ")
        .trim();

const THREE = [80, 200, 300];

describe("a page with no table reads as its items joined in drawing order", () => {
    test.each([
        {
            what: "prose, one line of it in two items",
            items: [line("Quarterly results", 72, 720, { size: 14 }), item("Revenue grew ", 72, 690), line("in every region", 137, 690), line("", 72, 666), line("Outlook  remains   steady.", 72, 654)],
        },
        { what: "a two-field form: three columns must recur", items: [...row(700, [72, 180], "Name:|Universal Studios"), ...row(688, [72, 180], "Category:|Film"), ...row(676, [72, 180], "Customer ID:|CUST-98765")] },
        {
            what: "margin line numbers beside two columns of prose",
            items: Array.from({ length: 8 }, (_, index) => {
                const y = 700 - index * 12;
                return [
                    item(String(160 + index), 40, y),
                    item(`The method converges for every input we tried and is ${index}`, 72, y, { width: 220 }),
                    line(`Results in Table 2 hold across the three data sets we ${index}`, 310, y, { width: 220 }),
                ];
            }).flat(),
        },
    ])("$what", ({ items }) => {
        expect(pageText(items)).toBe(plainJoin(items));
    });
});

test("a borderless table drawn column by column comes back row by row, each value under its own header", () => {
    const COLUMNS = [80, 170, 240, 310, 380];
    const byColumn = [
        ["SKU-1", 0, 596],
        ["SKU-2", 0, 572],
        ["A-12", 1, 596],
        ["450", 2, 596],
        ["780", 2, 572],
        ["778", 3, 572],
        ["OK", 4, 572],
    ] as const;
    const items = [
        line("Inventory", 72, 660),
        ...row(620, COLUMNS, "SKU|Bin|Expected|Actual|Status"),
        ...byColumn.map(([text, column, y]) => item(text, COLUMNS[column] ?? 0, y, { eol: text === "OK" })),
        line("Signed off by the warehouse lead.", 72, 540),
    ];
    expect(pageText(items)).toBe(
        [
            "Inventory",
            "",
            "| SKU | Bin | Expected | Actual | Status |",
            "| --- | --- | --- | --- | --- |",
            "| SKU-1 | A-12 | 450 |  |  |",
            "| SKU-2 |  | 780 | 778 | OK |",
            "",
            "Signed off by the warehouse lead.",
        ].join("\n"),
    );
});

test("the table sits where the drawing order first reaches it, and the prose around it keeps its order", () => {
    // The closing line is drawn first though it sits lowest on the page.
    const items = [line("Thank you for your order.", 72, 300), line("Order 1182", 72, 560), ...row(500, THREE, "Item|Qty|Price"), ...row(486, THREE, "Bolt|4|$1.00")];
    expect(pageText(items)).toBe("Thank you for your order.\nOrder 1182\n\n| Item | Qty | Price |\n| --- | --- | --- |\n| Bolt | 4 | $1.00 |");
});

test("a cell's second line joins the table as its own row, and a line drawn over the gap between two rows stays out", () => {
    const COLUMNS = [50, 100, 260, 330];
    const items = [
        ...row(400, COLUMNS, "Ln|Title|Format|Rate"),
        ...row(388, COLUMNS, "1|Holiday Spectacular|IMAX 3D|$250"),
        line("(Runtime: 142 min)", 100, 378, { size: 8 }),
        ...row(364, COLUMNS, "2|Winter Wonderland|Standard|$150"),
        ...row(352, COLUMNS, "3|New Year Mystery|4DX|$300"),
        // A footer printed across the table, between rows 2 and 3.
        line("All showtimes are approximate and subject to change.", 50, 358, { size: 6 }),
    ];
    expect(pageText(items)).toBe(
        [
            "| Ln | Title | Format | Rate |",
            "| --- | --- | --- | --- |",
            "| 1 | Holiday Spectacular | IMAX 3D | $250 |",
            "|  | (Runtime: 142 min) |  |  |",
            "| 2 | Winter Wonderland | Standard | $150 |",
            "| 3 | New Year Mystery | 4DX | $300 |",
            "",
            "All showtimes are approximate and subject to change.",
        ].join("\n"),
    );
});

test("a heading spanning a label and its value does not merge their columns", () => {
    const COLUMNS = [77, 158, 310, 370];
    const items = [
        ...row(500, [100, 380], "Customer Information|Vehicle Information"),
        ...row(486, COLUMNS, "Insured name|Gabriel Diaz|Year|2022"),
        ...row(472, COLUMNS, "Claim #|SF-1008|Make|Jeep"),
    ];
    // A spanning cell goes to the column it overlaps most.
    expect(pageText(items)).toStartWith("|  | Customer Information |  | Vehicle Information |\n| --- | --- | --- | --- |\n| Insured name | Gabriel Diaz | Year | 2022 |");
});

test("right-aligned amounts of different lengths share their column", () => {
    // Each amount ends at x = 400, so where it starts depends on how many digits it has.
    const items = [
        [300, "Account|Region|", "Balance"],
        [288, "Cash|EU|", "1,250,000.00"],
        [276, "Bonds|US|", "75.10"],
    ].flatMap(([y, cells, amount]) => [...row(Number(y), THREE, String(cells)), line(String(amount), 400 - String(amount).length * 5, Number(y))]);
    expect(pageText(items)).toBe("| Account | Region | Balance |\n| --- | --- | --- |\n| Cash | EU | 1,250,000.00 |\n| Bonds | US | 75.10 |");
});

test("on a two-column page a table in one column takes none of the other column's lines", () => {
    const COLUMNS = [320, 400, 460];
    const left = Array.from({ length: 10 }, (_, index) => line(`Line ${index} of the left column runs on for quite a while here`, 54, 700 - index * 12, { width: 230 }));
    const right = [
        ...Array.from({ length: 6 }, (_, index) => line(`Right column line ${index} carries ordinary prose text too`, 310, 700 - index * 12, { width: 230 })),
        ...row(628, COLUMNS, "Set|Naive|Flexible"),
        ...row(616, COLUMNS, "Breast|95.9|96.7"),
        ...row(604, COLUMNS, "Glass|61.9|83.8"),
    ];
    const text = pageText([...left, ...right]);
    expect(text).toStartWith(plainJoin(left));
    expect(text).toContain("| Set | Naive | Flexible |\n| --- | --- | --- |\n| Breast | 95.9 | 96.7 |\n| Glass | 61.9 | 83.8 |");
    expect(text).not.toContain("| Line 6");
});

test("a pipe inside a cell is escaped, and rotated text takes no part in a table", () => {
    const options = [...row(300, THREE, "Flag|Meaning|Default"), item("DRAFT", 30, 294, { rotated: true }), item("-a|-b", 80, 288), item("either", 200, 288), line("off", 300, 288)];
    expect(pageText(options)).toBe("| Flag | Meaning | Default |\n| --- | --- | --- |\n| -a\\|-b | either | off |\n\nDRAFT");
});
