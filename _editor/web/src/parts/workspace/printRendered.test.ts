// What goes to paper: the surface's own markup, with nothing left in it that could run or reach outside the app.
import "@intentic/testing/dom";
import { printableDocument, printRendered, printText } from "./printRendered";

const parse = (html: string): Document => new DOMParser().parseFromString(html, `text/html`);

describe(`printableDocument`, () => {
    it(`keeps what the page shows and drops scripts, handlers, frames and script links`, () => {
        const printed = parse(
            printableDocument(`<html><head><script>alert(1)</script><base href="https://elsewhere.test/"><meta http-equiv="refresh" content="0;url=https://elsewhere.test"></head>
                <body><h1 onclick="steal()">Pismo</h1><a href="javascript:steal()">link</a><img src="data:image/png;base64,AA" onerror="steal()">
                <iframe src="https://elsewhere.test"></iframe><object data="x.pdf"></object><button>Zamknij</button><p>Treść</p></body></html>`),
        );
        expect(printed.querySelector(`h1`)?.textContent).toBe(`Pismo`);
        expect(printed.querySelector(`p`)?.textContent).toBe(`Treść`);
        expect(printed.querySelectorAll(`script, iframe, object, button, base, meta[http-equiv="refresh"]`)).toHaveLength(0);
        expect(printed.querySelector(`h1`)?.hasAttribute(`onclick`)).toBe(false);
        expect(printed.querySelector(`img`)?.hasAttribute(`onerror`)).toBe(false);
        expect(printed.querySelector(`a`)?.hasAttribute(`href`)).toBe(false);
    });

    it(`opens its head with a policy that loads nothing from outside the app and runs no script`, () => {
        const first = parse(printableDocument(`<p>x</p>`)).head.firstElementChild;
        expect(first?.getAttribute(`http-equiv`)).toBe(`Content-Security-Policy`);
        expect(first?.getAttribute(`content`)).toContain(`default-src 'none'`);
        expect(first?.getAttribute(`content`)).not.toContain(`script-src`);
    });

    it(`prints a document's pages edge to edge, one per sheet, and anything else with a margin`, () => {
        expect(printableDocument(`<div class="docx-wrapper"><section class="docx"></section></div>`)).toContain(`@page{margin:0}`);
        expect(printableDocument(`<article>notes</article>`)).toContain(`@page{margin:15mm}`);
    });
});

describe(`on Intentic OS`, () => {
    const at: string[] = [];
    let printed: { readonly title: string; readonly body: HTMLElement; readonly times: number } | undefined;
    let isOpen = false;

    beforeEach(() => {
        Object.assign(window, { intenticPrints: true });
        at.length = 0;
        printed = undefined;
        jest.spyOn(window, `open`).mockImplementation((url) => {
            at.push(String(url));
            isOpen = true;
            const page = document.implementation.createHTMLDocument(``);
            const inside = {
                write: (html: string) => (page.documentElement.innerHTML = html),
                close: () => undefined,
                fonts: { ready: Promise.resolve() },
                images: [],
                readyState: `complete`,
                get title() {
                    return page.title;
                },
                set title(next) {
                    page.title = next;
                },
            };
            const print = (): void => void (printed = { title: page.title, body: page.body, times: (printed?.times ?? 0) + 1 });
            // SAFETY: the five things a page is written and printed by; the window itself is the browser's.
            return { document: inside, print, close: () => (isOpen = false) } as unknown as Window;
        });
    });
    afterEach(() => {
        jest.restoreAllMocks();
        Reflect.deleteProperty(window, `intenticPrints`);
    });
    const surface = (html: string): HTMLElement => {
        const host = document.createElement(`div`);
        host.innerHTML = html;
        return host;
    };

    it(`prints from a window nobody sees, by the file's name, and lets it go`, async () => {
        await printRendered(surface(`<article><h1>Plan</h1></article><button>Copy</button>`), `plan.md`);
        expect(at).toEqual([`about:blank#intentic-print`]);
        expect([printed?.title, printed?.body.textContent, printed?.times, isOpen]).toEqual([`plan.md`, `Plan`, 1, false]);
    });

    it(`prints a picture alone, on its side where it is wide`, async () => {
        const host = surface(`<div><img data-print-picture style="transform: scale(0.2)" src="data:image/png;base64,AA"><p>1200 × 800</p></div>`);
        Object.defineProperties(host.querySelector(`img`)!, { naturalWidth: { value: 1200 }, naturalHeight: { value: 800 } });
        await printRendered(host, `boat.png`);
        expect(at).toEqual([`about:blank#intentic-print-across`]);
        expect(printed?.body.textContent).toBe(``);
        expect(printed?.body.querySelector(`img`)?.getAttribute(`style`)).toBeNull();
    });

    it(`prints a file's words as they are`, async () => {
        await printText(`if (a < b) {\n  <b>no</b>\n}`, `a.ts`);
        expect(printed?.body.querySelector(`pre`)?.textContent).toBe(`if (a < b) {\n  <b>no</b>\n}`);
    });

    it(`hands a PDF over as it is`, async () => {
        const saved: string[] = [];
        jest.spyOn(URL, `createObjectURL`).mockReturnValue(`blob:bill`);
        jest.spyOn(HTMLAnchorElement.prototype, `click`).mockImplementation(function (this: HTMLAnchorElement) {
            saved.push(this.download);
        });
        await printRendered(surface(`<div data-print-pdf="data:application/pdf;base64,JVBERg=="></div>`), `Bill.pdf`);
        expect([saved, at]).toEqual([[`intentic-print~Bill.pdf`], []]);
    });
});
