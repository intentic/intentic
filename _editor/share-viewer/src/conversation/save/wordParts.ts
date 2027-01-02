// The parts of a Word document that are the same in every one: its styles, and how its lists count (word.ts).

// Characters XML has no way to write at all, which a terminal's output is full of.
const UNWRITABLE = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;
const ENTITIES: Readonly<Record<string, string>> = { "&": `&amp;`, "<": `&lt;`, ">": `&gt;`, '"': `&quot;` };

export const escapeXml = (text: string): string => text.replaceAll(UNWRITABLE, ``).replaceAll(/[&<>"]/gu, (character) => ENTITIES[character]!);

export const WORD_SPACES =
    `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
    `xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
    `xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"`;

interface Style {
    readonly id: string;
    readonly name: string;
    // Inside the style's paragraph and run marks.
    readonly paragraph?: string;
    readonly run?: string;
}

const spacing = (before: number, after: number): string => `<w:spacing w:before="${before}" w:after="${after}"/>`;
const heading = (level: number, size: number): Style => ({
    id: `Heading${level}`,
    name: `heading ${level}`,
    paragraph: `<w:keepNext/>${spacing(280, 100)}<w:outlineLvl w:val="${level}"/>`,
    run: `<w:b/><w:sz w:val="${size}"/>`,
});
const QUIET = `<w:color w:val="6B6762"/><w:sz w:val="18"/>`;
const edge = (side: string, size: number, space: number): string => `<w:${side} w:val="single" w:sz="${size}" w:space="${space}" w:color="DEDAD4"/>`;

const PARAGRAPHS: readonly Style[] = [
    { id: `Title`, name: `Title`, paragraph: spacing(0, 60), run: `<w:b/><w:sz w:val="40"/>` },
    { id: `Facts`, name: `Facts`, paragraph: spacing(0, 360), run: QUIET },
    { id: `Speaker`, name: `Speaker`, paragraph: `<w:keepNext/>${spacing(320, 60)}`, run: `<w:sz w:val="19"/>` },
    { id: `Aside`, name: `Aside`, paragraph: spacing(0, 140), run: QUIET },
    { id: `Step`, name: `Step`, paragraph: `<w:keepNext/>${spacing(0, 110)}`, run: `<w:sz w:val="19"/>` },
    ...[32, 28, 25, 22, 22, 22].map((size, index) => heading(index + 1, size)),
    { id: `ListParagraph`, name: `List Paragraph`, paragraph: spacing(0, 60) },
    { id: `TableText`, name: `Table Text`, paragraph: spacing(40, 40), run: `<w:sz w:val="20"/>` },
    { id: `After`, name: `After a table`, paragraph: spacing(0, 60), run: `<w:sz w:val="12"/>` },
    { id: `Quote`, name: `Quote`, paragraph: `<w:pBdr>${edge(`left`, 18, 10)}</w:pBdr>${spacing(0, 140)}<w:ind w:left="240"/>`, run: `<w:color w:val="6B6762"/>` },
    {
        id: `Code`,
        name: `Code`,
        paragraph: `<w:pBdr>${[`top`, `left`, `bottom`, `right`].map((side) => edge(side, 4, 6)).join(``)}</w:pBdr><w:spacing w:before="60" w:after="180" w:line="250" w:lineRule="auto"/><w:ind w:left="120" w:right="120"/>`,
        run: `<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:noProof/><w:sz w:val="18"/>`,
    },
    { id: `Rule`, name: `Rule`, paragraph: `<w:pBdr>${edge(`bottom`, 6, 1)}</w:pBdr>${spacing(0, 200)}` },
    { id: `Pictures`, name: `Pictures`, paragraph: spacing(80, 160) },
];

const styleXml = ({ id, name, paragraph = ``, run = `` }: Style): string =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:qFormat/>${paragraph === `` ? `` : `<w:pPr>${paragraph}</w:pPr>`}${run === `` ? `` : `<w:rPr>${run}</w:rPr>`}</w:style>`;

export const STYLES =
    `<w:styles ${WORD_SPACES}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>` +
    `<w:style w:type="table" w:styleId="Grid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>${[`top`, `left`, `bottom`, `right`, `insideH`, `insideV`].map((side) => edge(side, 4, 0)).join(``)}</w:tblBorders>` +
    `<w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>` +
    `${PARAGRAPHS.map(styleXml).join(``)}</w:styles>`;

export interface NumberedList {
    readonly ordered: boolean;
    readonly level: number;
    readonly start: number;
}

// Two ways of marking a list, and then one count per list, so each starts at its own first number.
const BULLETS = 1;
const NUMBERS = 2;
export const NUMBERING = { first: 1 };

const LEVELS = [0, 1, 2, 3, 4, 5, 6, 7, 8];
const MARKS = [`•`, `◦`, `▪`];
const COUNTS = [`decimal`, `lowerLetter`, `lowerRoman`];
const level = (at: number, format: string, text: string): string =>
    `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${(at + 1) * 420}" w:hanging="320"/></w:pPr></w:lvl>`;

const counting = (list: NumberedList, index: number): string => {
    const at = Math.min(8, list.level);
    const counted = list.ordered ? `<w:lvlOverride w:ilvl="${at}"><w:startOverride w:val="${list.start}"/></w:lvlOverride>` : ``;
    return `<w:num w:numId="${index + NUMBERING.first}"><w:abstractNumId w:val="${list.ordered ? NUMBERS : BULLETS}"/>${counted}</w:num>`;
};

const shape = (id: number, levels: readonly string[]): string =>
    `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>${levels.join(``)}</w:abstractNum>`;

export const numberingXml = (lists: readonly NumberedList[]): string => {
    const shapes = [
        shape(BULLETS, LEVELS.map((at) => level(at, `bullet`, MARKS[at % 3]!))),
        shape(NUMBERS, LEVELS.map((at) => level(at, COUNTS[at % 3]!, `%${at + 1}.`))),
    ];
    return `<w:numbering ${WORD_SPACES}>${[...shapes, ...lists.map(counting)].join(``)}</w:numbering>`;
};
