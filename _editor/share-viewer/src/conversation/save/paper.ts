import { PAPER_DRESS } from "./dress";

/* WHAT A PRINTER, OR "SAVE AS PDF", GETS: the article laid out for paper, never the page on screen, which scrolls inside
   itself and printed as its one visible screenful (three answers of forty). It stands beside the app in the document,
   sealed from its styles, and is seen by the printer alone. */

const SHEET = `data-share-paper`;

// CSS text in quotes: the title comes from the conversation.
const quoted = (text: string): string => `"${text.replaceAll(/[\\"]/gu, `\\$&`).replaceAll(/\s+/gu, ` `)}"`;

// The margins name the document and count its pages. Filled, they also take the place of the browser's own header and
// footer, which would print the link and the key in it on every page.
const rules = (title: string): string => `
@page { margin: 18mm 17mm 20mm;
    @top-left { content: ""; } @top-center { content: ""; } @top-right { content: ""; }
    @bottom-left { content: ${quoted(title)}; font: 7.5pt system-ui, sans-serif; color: #6b6762; }
    @bottom-right { content: counter(page) " / " counter(pages); font: 7.5pt system-ui, sans-serif; color: #6b6762; } }
@media screen {
    [${SHEET}] { position: fixed; top: 0; left: -200vw; width: 176mm; visibility: hidden; pointer-events: none; }
    [${SHEET}="done"] { display: none; } }
@media print {
    html, body { display: block !important; height: auto !important; min-height: 0 !important; overflow: visible !important; background: #fff !important; color-scheme: light; }
    body > :not([${SHEET}]) { display: none !important; }
}`;

export interface Paper {
    readonly lay: (article: HTMLElement, title: string) => void;
    /** Printed: it costs the page nothing more, and a browser still drawing its pages has it. */
    readonly rest: () => void;
    readonly clear: () => void;
}

export const createPaper = (): Paper => {
    let laid: readonly HTMLElement[] = [];
    const clear = (): void => {
        for (const element of laid) {
            element.remove();
        }
        laid = [];
    };
    return {
        clear,
        rest: () => laid.at(-1)?.setAttribute(SHEET, `done`),
        lay: (article, title) => {
            clear();
            const style = document.createElement(`style`);
            style.textContent = rules(title);
            const sheet = document.createElement(`div`);
            sheet.setAttribute(SHEET, ``);
            sheet.setAttribute(`aria-hidden`, `true`);
            const dress = document.createElement(`style`);
            dress.textContent = PAPER_DRESS;
            sheet.attachShadow({ mode: `open` }).append(dress, article);
            document.head.append(style);
            document.body.append(sheet);
            laid = [style, sheet];
        },
    };
};

/** Resolves once every picture in the article can be drawn; one that never can is left to its words. */
export const picturesReady = async (article: HTMLElement): Promise<void> => {
    await Promise.allSettled([...article.querySelectorAll(`img`)].map((picture) => picture.decode()));
};
