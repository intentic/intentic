import type { SavedFile } from "./files";
import { zipped } from "./files";
import { escapeXml, NUMBERING, type NumberedList, numberingXml, STYLES, WORD_SPACES } from "./wordParts";

/* THE ARTICLE AS A WORD DOCUMENT: its headings, lists, tables, code, links and pictures as Word's own, so a reader can edit
   it in Word, Google Docs or Pages rather than look at a picture of it. Written here, piece by piece, since what the
   libraries for it weigh is more than the page they would be part of. */

export interface WordPicture {
    // Only what every Word opens; anything else is redrawn as a PNG before it comes here (wordPictures.ts).
    readonly type: "png" | "jpeg" | "gif";
    readonly bytes: Uint8Array;
    readonly width: number;
    readonly height: number;
}

// What a run of words looks like, taken from the tags it stands in.
interface RunLook {
    readonly bold?: boolean;
    readonly italic?: boolean;
    readonly strike?: boolean;
    readonly code?: boolean;
    readonly quiet?: boolean;
    readonly link?: boolean;
    readonly colour?: string;
    readonly raised?: "superscript" | "subscript";
}

// Where a block stands: how deep in lists, in a quote, in a table's cell.
interface Place {
    readonly style?: string;
    readonly list?: { readonly num: number; readonly level: number };
    // A list item's later paragraphs: set in as its first, with no mark of their own.
    readonly inset?: number;
    readonly align?: "right" | "center";
    readonly look?: RunLook;
    // The paragraph Word's navigation pane lists, for a prompt.
    readonly outlined?: boolean;
    readonly tinted?: boolean;
}

// A4 inside 2.5 cm margins, in English Metric Units, 914,400 to an inch.
const COLUMN_EMU = 5_760_000;
const TALLEST_EMU = 7_900_000;
const EMU_PER_PIXEL = 9525;
const TINT = `F4F1EC`;

const runLook = (look: RunLook): string => {
    const marks = [
        look.link === true ? `<w:rStyle w:val="Hyperlink"/>` : ``,
        look.code === true ? `<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>` : ``,
        look.bold === true ? `<w:b/>` : ``,
        look.italic === true ? `<w:i/>` : ``,
        look.strike === true ? `<w:strike/>` : ``,
        look.colour !== undefined ? `<w:color w:val="${look.colour}"/>` : look.quiet === true ? `<w:color w:val="6B6762"/>` : ``,
        look.code === true ? `<w:sz w:val="19"/>` : ``,
        look.raised === undefined ? `` : `<w:vertAlign w:val="${look.raised}"/>`,
    ].join(``);
    return marks === `` ? `` : `<w:rPr>${marks}</w:rPr>`;
};

// A tab and a line's end are elements of a run, never characters in it.
const run = (text: string, look: RunLook): string => {
    if (text === ``) {
        return ``;
    }
    const held = text
        .split(/(\n|\t)/u)
        .map((piece) => (piece === `\n` ? `<w:br/>` : piece === `\t` ? `<w:tab/>` : piece === `` ? `` : `<w:t xml:space="preserve">${escapeXml(piece)}</w:t>`))
        .join(``);
    return `<w:r>${runLook(look)}${held}</w:r>`;
};

const paragraph = (place: Place, held: string): string => {
    const marks = [
        place.style === undefined ? `` : `<w:pStyle w:val="${place.style}"/>`,
        place.list === undefined ? `` : `<w:numPr><w:ilvl w:val="${Math.min(8, place.list.level)}"/><w:numId w:val="${place.list.num}"/></w:numPr>`,
        place.tinted === true ? `<w:shd w:val="clear" w:color="auto" w:fill="${TINT}"/>` : ``,
        place.inset === undefined ? `` : `<w:ind w:left="${(place.inset + 1) * 420}"/>`,
        place.align === undefined ? `` : `<w:jc w:val="${place.align}"/>`,
        place.outlined === true ? `<w:outlineLvl w:val="0"/>` : ``,
    ].join(``);
    return `<w:p>${marks === `` ? `` : `<w:pPr>${marks}</w:pPr>`}${held}</w:p>`;
};

// A code's colour as the page drew it, in the light look the paper of a document is.
const HEX = /(?:^|;)\s*color:\s*#([0-9a-f]{6})/iu;
const RGB = /(?:^|;)\s*color:\s*rgb\((\d+),\s*(\d+),\s*(\d+)\)/iu;
const colourOf = (element: Element): string | undefined => {
    const style = element.getAttribute(`style`) ?? ``;
    const hex = HEX.exec(style)?.[1];
    if (hex !== undefined) {
        return hex.toUpperCase();
    }
    const parts = RGB.exec(style)?.slice(1);
    return parts === undefined ? undefined : parts.map((part) => Number(part).toString(16).padStart(2, `0`)).join(``).toUpperCase();
};

const BLOCKS: ReadonlySet<string> = new Set(
    `ADDRESS ARTICLE ASIDE BLOCKQUOTE DD DETAILS DIV DL DT FIGCAPTION FIGURE FOOTER H1 H2 H3 H4 H5 H6 HEADER HR LI NAV OL P PRE SECTION SUMMARY TABLE UL`.split(` `),
);
const isBlock = (node: Node): node is HTMLElement => node instanceof Element && BLOCKS.has(node.tagName);

const LOOKS: Readonly<Record<string, RunLook>> = {
    B: { bold: true },
    STRONG: { bold: true },
    TH: { bold: true },
    EM: { italic: true },
    I: { italic: true },
    DEL: { strike: true },
    S: { strike: true },
    CODE: { code: true },
    KBD: { code: true },
    SMALL: { quiet: true },
    TIME: { quiet: true },
    SUP: { raised: `superscript` },
    SUB: { raised: `subscript` },
};

class WordWriter {
    private readonly relations: string[] = [];
    private readonly media: SavedFile[] = [];
    private readonly lists: NumberedList[] = [];
    private readonly links = new Map<string, string>();
    private drawings = 0;
    private bookmarks = 0;

    constructor(private readonly pictures: ReadonlyMap<string, WordPicture>) {}

    private related(type: string, target: string, outside: boolean): string {
        const id = `rId${this.relations.length + 10}`;
        this.relations.push(
            `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${escapeXml(target)}"${outside ? ` TargetMode="External"` : ``}/>`,
        );
        return id;
    }

    private linked(address: string, held: string): string {
        if (address.startsWith(`#`)) {
            return `<w:hyperlink w:anchor="${escapeXml(address.slice(1))}" w:history="1">${held}</w:hyperlink>`;
        }
        const id = this.links.get(address) ?? this.related(`hyperlink`, address, true);
        this.links.set(address, id);
        return `<w:hyperlink r:id="${id}" w:history="1">${held}</w:hyperlink>`;
    }

    private picture(element: HTMLImageElement, widest: number): string {
        const held = this.pictures.get(element.dataset[`path`] ?? ``);
        if (held === undefined) {
            return run(element.alt, { italic: true, quiet: true });
        }
        const scale = Math.min(1, widest / (held.width * EMU_PER_PIXEL), TALLEST_EMU / (held.height * EMU_PER_PIXEL));
        const [cx, cy] = [Math.round(held.width * EMU_PER_PIXEL * scale), Math.round(held.height * EMU_PER_PIXEL * scale)];
        this.drawings += 1;
        const number = this.drawings;
        const name = `media/picture${number}.${held.type}`;
        this.media.push({ name: `word/${name}`, bytes: held.bytes });
        const id = this.related(`image`, name, false);
        const alt = escapeXml(element.alt);
        return (
            `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
            `<wp:docPr id="${number}" name="${alt}" descr="${alt}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
            `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>` +
            `<pic:nvPicPr><pic:cNvPr id="${number}" name="${alt}"/><pic:cNvPicPr/></pic:nvPicPr>` +
            `<pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
            `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
            `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
        );
    }

    /** What stands in a line: words in their looks, links, pictures, a task's box. */
    private inline(nodes: Iterable<Node>, look: RunLook, asTyped: boolean): string {
        let held = ``;
        for (const node of nodes) {
            if (node instanceof Text) {
                held += run(asTyped ? node.data : node.data.replaceAll(/\s+/gu, ` `), look);
            } else if (node instanceof HTMLElement) {
                held += this.element(node, look, asTyped);
            }
        }
        return held;
    }

    private element(element: HTMLElement, look: RunLook, asTyped: boolean): string {
        switch (element.tagName) {
            case `BR`:
                return `<w:r><w:br/></w:r>`;
            case `INPUT`:
                return run((element as HTMLInputElement).hasAttribute(`checked`) ? `☑ ` : `☐ `, look);
            case `IMG`:
                return this.picture(element as HTMLImageElement, COLUMN_EMU);
            case `A`: {
                const address = element.getAttribute(`href`) ?? ``;
                const inside = this.inline(element.childNodes, address.startsWith(`#`) ? look : { ...look, link: true }, asTyped);
                return address === `` ? inside : this.linked(address, inside);
            }
            default: {
                const colour = colourOf(element);
                return this.inline(element.childNodes, { ...look, ...LOOKS[element.tagName], ...(colour === undefined ? {} : { colour }) }, asTyped);
            }
        }
    }

    private list(element: HTMLElement, place: Place): string {
        const ordered = element.tagName === `OL`;
        const level = (place.list?.level ?? place.inset ?? -1) + 1;
        const start = Number(element.getAttribute(`start`) ?? `1`);
        this.lists.push({ ordered, level, start: Number.isInteger(start) && start >= 0 ? start : 1 });
        const num = this.lists.length + NUMBERING.first - 1;
        return [...element.children]
            .filter((item) => item.tagName === `LI`)
            .map((item) => {
                // A task's box stands for the bullet.
                const task = item.querySelector(`:scope > input, :scope > p:first-child > input`) !== null;
                const marked: Place = { ...place, style: `ListParagraph`, ...(task ? { inset: level } : { list: { num, level } }) };
                return this.blocks(item.childNodes, task ? without(marked, `list`) : without(marked, `inset`), { ...without(place, `list`), style: `ListParagraph`, inset: level });
            })
            .join(``);
    }

    private table(element: HTMLElement): string {
        const rows = [...element.querySelectorAll<HTMLTableRowElement>(`tr`)];
        const columns = Math.max(1, ...rows.map((row) => row.cells.length));
        const width = Math.floor(9070 / columns);
        const drawn = rows.map((row) => {
            const cells = [...row.cells].map((cell) => {
                const align = cell.getAttribute(`align`);
                const head = cell.tagName === `TH`;
                const place: Place = { style: `TableText`, ...(align === `right` || align === `center` ? { align } : {}), ...(head ? { look: { bold: true } } : {}) };
                const held = this.blocks(cell.childNodes, place);
                return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${head ? `<w:shd w:val="clear" w:color="auto" w:fill="${TINT}"/>` : ``}</w:tcPr>${held === `` ? paragraph(place, ``) : held}</w:tc>`;
            });
            const missing = Array.from({ length: columns - row.cells.length }, () => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr><w:p/></w:tc>`);
            return `<w:tr><w:trPr><w:cantSplit/>${row.parentElement?.tagName === `THEAD` ? `<w:tblHeader/>` : ``}</w:trPr>${cells.join(``)}${missing.join(``)}</w:tr>`;
        });
        // Word joins two tables that touch, and a cell or a document may not end on one.
        return `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblW w:w="0" w:type="auto"/><w:tblLook w:val="0420"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(columns)}</w:tblGrid>${drawn.join(``)}</w:tbl>${paragraph({ style: `After` }, ``)}`;
    }

    private block(element: HTMLElement, place: Place, later: Place): string {
        const held = (style: string, look: RunLook = {}): string =>
            paragraph({ ...place, style }, this.inline(element.childNodes, { ...place.look, ...look }, false));
        switch (element.tagName) {
            case `H1`:
            case `H2`:
            case `H3`:
            case `H4`:
            case `H5`:
            case `H6`:
                return element.closest(`header`) === null ? held(`Heading${element.tagName.slice(1)}`) : held(`Title`);
            case `P`:
                return this.line(element, place);
            case `PRE`:
                return paragraph({ style: `Code`, ...(later.inset === undefined ? {} : { inset: later.inset }) }, this.inline(element.childNodes, { code: true }, true).replace(/<w:br\/>(<\/w:r>)$/u, `$1`));
            case `BLOCKQUOTE`:
                return this.blocks(element.childNodes, { ...without(later, `list`), style: `Quote` });
            case `UL`:
            case `OL`:
                return this.list(element, place.list === undefined ? later : place);
            case `TABLE`:
                return this.table(element);
            case `HR`:
                return paragraph({ style: `Rule` }, ``);
            case `SECTION`:
                return this.section(element);
            default:
                return element.classList.contains(`pictures`) ? this.gallery(element, place.tinted === true) : this.blocks(element.childNodes, place, later);
        }
    }

    // The article's own lines are told apart by what they are; a message's paragraphs take the place they stand in.
    private line(element: HTMLElement, place: Place): string {
        const typed = element.parentElement?.classList.contains(`typed`) === true;
        const styles = { who: `Speaker`, facts: `Facts`, aside: `Aside`, "step-line": `Step` } as const;
        const own = Object.entries(styles).find(([name]) => element.classList.contains(name))?.[1];
        return paragraph(own === undefined ? place : { ...place, style: own }, this.inline(element.childNodes, place.look ?? {}, typed));
    }

    private section(element: HTMLElement): string {
        const answer = element.classList.contains(`agent`);
        const place: Place = answer ? {} : { tinted: true };
        this.bookmarks += 1;
        const mark = element.id === `` ? `` : `<w:bookmarkStart w:id="${this.bookmarks}" w:name="${escapeXml(element.id)}"/><w:bookmarkEnd w:id="${this.bookmarks}"/>`;
        let outlined = answer;
        const drawn = [...element.children].map((child) => {
            // A prompt's first line is what Word's navigation pane goes by.
            const first = outlined || !child.classList.contains(`words`) ? undefined : child.firstElementChild;
            if (first === undefined || first === null) {
                return this.block(child as HTMLElement, place, place);
            }
            outlined = true;
            return [...child.children].map((block) => this.block(block as HTMLElement, block === first ? { ...place, outlined: true } : place, place)).join(``);
        });
        const held = drawn.join(``);
        return mark === `` ? held : held.replace(/(<\/w:pPr>)/u, `$1${mark}`);
    }

    private gallery(element: HTMLElement, tinted: boolean): string {
        const pictures = [...element.querySelectorAll(`img`)];
        const widest = pictures.length === 1 ? COLUMN_EMU : Math.floor(COLUMN_EMU / 2) - 90_000;
        return paragraph({ style: `Pictures`, tinted }, pictures.map((picture) => this.picture(picture, widest)).join(run(` `, {})));
    }

    /** What stands under one another; loose words between blocks are a paragraph of their own. */
    private blocks(nodes: Iterable<Node>, first: Place, later: Place = first): string {
        let held = ``;
        let loose: Node[] = [];
        let place = first;
        const flush = (): void => {
            const words = this.inline(loose, place.look ?? {}, false);
            if (loose.some((node) => (node.textContent ?? ``).trim() !== `` || (node instanceof Element && (node.matches(`img, input`) || node.querySelector(`img`) !== null)))) {
                held += paragraph(place, words);
                place = later;
            }
            loose = [];
        };
        for (const node of nodes) {
            if (isBlock(node)) {
                flush();
                held += this.block(node, place, later);
                place = later;
            } else {
                loose.push(node);
            }
        }
        flush();
        return held;
    }

    write(article: HTMLElement, title: string): Uint8Array {
        const body = this.blocks(article.childNodes, {});
        const text = (name: string, xml: string): SavedFile => ({ name, bytes: new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${xml}`) });
        const types = [...new Set(this.media.map((file) => file.name.split(`.`).at(-1)!))];
        const office = `http://schemas.openxmlformats.org/officeDocument/2006/relationships`;
        const word = `application/vnd.openxmlformats-officedocument.wordprocessingml`;
        const kind = (extension: string, type: string): string => `<Default Extension="${extension}" ContentType="${type}"/>`;
        const part = (path: string, type: string): string => `<Override PartName="/${path}" ContentType="${type}"/>`;
        const relations = (held: string): string => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${held}</Relationships>`;
        return zipped([
            text(
                `[Content_Types].xml`,
                `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${[
                    kind(`rels`, `application/vnd.openxmlformats-package.relationships+xml`),
                    kind(`xml`, `application/xml`),
                    ...types.map((type) => kind(type, `image/${type}`)),
                    part(`word/document.xml`, `${word}.document.main+xml`),
                    part(`word/styles.xml`, `${word}.styles+xml`),
                    part(`word/numbering.xml`, `${word}.numbering+xml`),
                    part(`docProps/core.xml`, `application/vnd.openxmlformats-package.core-properties+xml`),
                ].join(``)}</Types>`,
            ),
            text(
                `_rels/.rels`,
                relations(
                    `<Relationship Id="rId1" Type="${office}/officeDocument" Target="word/document.xml"/>` +
                        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`,
                ),
            ),
            text(
                `docProps/core.xml`,
                `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(title)}</dc:title></cp:coreProperties>`,
            ),
            text(
                `word/_rels/document.xml.rels`,
                relations(
                    `<Relationship Id="rId1" Type="${office}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${office}/numbering" Target="numbering.xml"/>${this.relations.join(``)}`,
                ),
            ),
            text(`word/styles.xml`, STYLES),
            text(`word/numbering.xml`, numberingXml(this.lists)),
            text(
                `word/document.xml`,
                `<w:document ${WORD_SPACES}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
            ),
            ...this.media,
        ]);
    }
}

const without = <K extends keyof Place>(place: Place, key: K): Omit<Place, K> => {
    const { [key]: _left, ...rest } = place;
    return rest;
};

export const wordDocumentOf = (article: HTMLElement, title: string, pictures: ReadonlyMap<string, WordPicture>): Uint8Array =>
    new WordWriter(pictures).write(article, title);
