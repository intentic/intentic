import "@intentic/testing/dom";
import { cutCards } from "../cornerCut";

// A line of what was done on a yes, opened to its report at Finished's foot: whatever of it is drawn yet, and whatever it
// holds on the way, the cards over it are the ones drawn while it was shut.

const ROW = 24;
const WORDS = 16;
interface Line {
    readonly titleRows?: number;
    readonly report?: number;
    // Its fold on the way: as tall as it is now, and as it set off to be.
    readonly going?: readonly [now: number, to: number];
    // The picture of the report a fold shutting has let go of.
    readonly picture?: number;
    // A fold in the report on its way, likewise.
    readonly inside?: readonly [now: number, to: number];
}

const answered = ({ titleRows = 1, report = 0, going, picture, inside }: Line): { readonly html: string; readonly height: number } => {
    const press = ROW + (titleRows - 1) * WORDS;
    const rows = press + report;
    const height = going?.[0] ?? rows;
    const folding = inside === undefined ? `` : `<div data-h="${inside[0]}" data-folds-to="${inside[1]}"></div>`;
    const open = report === 0 ? `` : `<div data-answered-open data-h="${report}">${folding}</div>`;
    const title = `<button aria-expanded="${report > 0}" data-h="${press}"><span data-answered-title data-h="${titleRows * WORDS}" style="line-height: ${WORDS}px"></span></button>`;
    const gone = picture === undefined ? `` : `<div data-fold-picture><div>${title}<div data-answered-open data-h="${picture}"></div></div></div>`;
    return {
        html: `<li data-answered-ask data-h="${height}"><div data-h="${height}" ${going === undefined ? `` : `data-folds-to="${going[1]}"`}><div data-h="${rows}">${title}${open}</div>${gone}</div></li>`,
        height,
    };
};

// Three cards 100 tall, the routines' head 40 under them, and under that the panel of what was done: a head 40 tall and its lines.
const HEAD = 40;
const cut = (line: Line) => {
    const { html, height } = answered(line);
    document.body.innerHTML = `<section data-lane="finished"><div data-box data-h="0">${[0, 100, 200].map((top) => `<div data-fold-unit data-top="${top}" data-h="100"></div>`).join(``)}<div data-routines data-top="300" data-h="${HEAD}"></div><div data-routines data-top="${300 + HEAD}" data-h="${HEAD + height}">${html}</div></div></section>`;
    // Room for two of the cards over the two panels, every line shut, to the pixel.
    const { keep, gives } = cutCards(document.querySelector<HTMLElement>(`[data-box]`)!, { full: 200 + 2 * HEAD + ROW + 10 - 1, slim: 2_000 }, false, false, new Set());
    return { keep, gives };
};

describe(`a line opened at Finished's foot`, () => {
    beforeEach(() => {
        const of = (el: Element, name: string): number => Number(el.getAttribute(name) ?? 0);
        jest.spyOn(HTMLElement.prototype, `offsetHeight`, `get`).mockImplementation(function (this: HTMLElement) {
            return Math.round(of(this, `data-h`));
        });
        jest.spyOn(HTMLElement.prototype, `offsetTop`, `get`).mockImplementation(function (this: HTMLElement) {
            return of(this, `data-top`);
        });
        jest.spyOn(HTMLElement.prototype, `offsetParent`, `get`).mockReturnValue(null);
        jest.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(function (this: Element) {
            const [top, height] = [of(this, `data-top`), of(this, `data-h`)];
            return { left: 0, top, right: 100, bottom: top + height, width: 100, height, x: 0, y: top, toJSON: () => ({}) };
        });
    });
    afterEach(() => {
        jest.restoreAllMocks();
        document.body.innerHTML = ``;
    });

    it(`cuts the same cards open as shut, its title wrapped to rows of its own and all`, () => {
        expect(cut({})).toEqual({ keep: 2, gives: false });
        expect(cut({ report: 500 })).toEqual({ keep: 2, gives: true });
        expect(cut({ report: 500, titleRows: 3 })).toEqual({ keep: 2, gives: true });
        expect(cut({ report: 500.4, titleRows: 2 })).toEqual({ keep: 2, gives: true });
    });

    it(`gives no card back while it shuts, whose picture still holds the report`, () => {
        expect(cut({ going: [524, ROW], picture: 500 })).toEqual({ keep: 2, gives: false });
        expect(cut({ going: [140.4, ROW], picture: 500 })).toEqual({ keep: 2, gives: false });
    });

    it(`takes the report it has loaded since it set off as what it opens to`, () => {
        expect(cut({ report: 500, going: [30, 56] })).toEqual({ keep: 2, gives: true });
    });

    it(`cuts nothing for a fold in the report on its way`, () => {
        expect(cut({ report: 300, inside: [80, 280] })).toEqual({ keep: 2, gives: true });
        expect(cut({ report: 300, inside: [280, 80] })).toEqual({ keep: 2, gives: true });
    });
});
