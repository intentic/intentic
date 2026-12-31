import { z } from "zod";
import { saveBlob } from "../../lib/files/saveBlob";

// Prints what a reading surface shows (a document's pages, a picture, rendered markdown, a web page, a PDF) from a
// document of its own in a hidden frame, so the app around it never reaches the paper and nothing the file carries
// runs: the copy keeps no script, no handler, no frame, and its frame is sandboxed without scripts, under a policy
// that loads nothing from outside this app but a web page's own pictures, styles and fonts, which it names at their
// addresses. A PDF goes to the browser's own PDF printing instead.
//
// ON INTENTIC OS the browser asks for a printer over the page, and lays a page out as a whole, never one frame of it (the
// app's browser/engine/prints.rs). It says so in `intenticPrints`, and the document is printed from a window of its own that
// nobody sees; a PDF is handed over as it is.
declare global {
    interface Window {
        readonly intenticPrints?: true;
    }
}

// What the app knows the two by, each in prints.rs too: a PDF by how its name begins, the window by its address, which
// ends in the second where the document lies on its side.
const HANDED = `intentic-print~`;
const UNSEEN = `about:blank#intentic-print`;
const ACROSS = `-across`;

// Out of sight but laid out, so the browser has a page to print.
const HIDDEN = `position:fixed;width:1px;height:1px;left:-10000px;top:0;border:0`;
// How long a web page's frame has to answer with what it shows now; one whose scripts are off never answers, and its
// page is printed as it was handed to the frame.
const ANSWER_MS = 2_000;
// A frame the browser never reported done printing is taken away regardless.
const LEFT_MS = 60_000;
// Styles and pictures from this app or carried inline; nothing from the internet, and no script at all.
const PRINT_POLICY = `default-src 'none'; style-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' data: blob:`;
// A web page's copy names its pictures, styles and fonts where it loaded them (beside it on the daemon, or a CDN), so
// those may load too; still no script.
const WEB_PAGE_PRINT_POLICY = `default-src 'none'; style-src 'self' 'unsafe-inline' data: blob: https:; img-src 'self' data: blob: https:; font-src 'self' data: blob: https:; media-src 'self' data: blob: https:`;

// The frame a web page's preview draws in (HtmlPreview.vue), whether it holds a sealed document or loads the page.
const PAGE_FRAME = `iframe[data-print-page]`;

// A page frame's answer, parsed where it arrives: the page's own scripts can post anything.
const PrintAnswerSchema = z.object({ intenticPrintHtml: z.string() });

// The page each preview frame was handed, sealed but before any shell that writes it in (sizedFirst), set by the frame's
// owner (HtmlPreview.vue): what prints when the frame cannot answer, rather than a shell with nothing in it once its
// script is stripped. Keyed by the element, so a frame that is gone takes its entry with it.
const handedPages = new WeakMap<HTMLIFrameElement, string>();

export const recordPrintSource = (frame: HTMLIFrameElement, page: string): void => {
    handedPages.set(frame, page);
};

// How often a page frame is asked while it has not answered: a preview may replace its frame as it settles.
const ASK_EVERY_MS = 250;

// What the web page in `host` shows right now, scripts' work included (htmlDocument.ts answers `intenticPrint`), asked of
// whichever frame is there at the time; or the page that frame was handed where none answers in time (a page whose
// scripts are off never does).
const pageSnapshot = (host: HTMLElement): Promise<string> =>
    new Promise((resolve) => {
        const current = (): HTMLIFrameElement | null => host.querySelector<HTMLIFrameElement>(PAGE_FRAME);
        const finish = (html: string): void => {
            clearTimeout(timer);
            clearInterval(asking);
            window.removeEventListener(`message`, receive);
            resolve(html);
        };
        const receive = (event: MessageEvent): void => {
            const answer = PrintAnswerSchema.safeParse(event.data);
            const frame = current();
            if (frame !== null && event.source === frame.contentWindow && answer.success) {
                finish(answer.data.intenticPrintHtml);
            }
        };
        const handed = (): string => {
            const frame = current();
            return frame === null ? `` : (handedPages.get(frame) ?? frame.srcdoc);
        };
        const ask = (): void => current()?.contentWindow?.postMessage({ intenticPrint: true }, `*`);
        const timer = setTimeout(() => finish(handed()), ANSWER_MS);
        // allow(product-polling): asks a frame that may not have its listener yet, and postMessage has no delivery signal; the ANSWER_MS deadline ends it
        const asking = setInterval(ask, ASK_EVERY_MS);
        window.addEventListener(`message`, receive);
        ask();
    });

// The picture a viewer shows (@intentic/ui's ImageView), which is printed as it is and not as it is zoomed there.
const PICTURE = `img[data-print-picture]`;

// The source as a document fit for paper: everything that could act stripped, the policy first in its head, and pages
// laid one per sheet where the surface drew a document's pages.
export const printableDocument = (source: string, webPage = false): string => {
    const parsed = new DOMParser().parseFromString(source, `text/html`);
    for (const node of parsed.querySelectorAll(`script,noscript,button,[role="toolbar"],iframe,frame,object,embed,base,meta[http-equiv]`)) {
        node.remove();
    }
    for (const element of parsed.querySelectorAll(`*`)) {
        // Names first: removing from the live attribute list while walking it would skip the one after each removal.
        for (const name of element.getAttributeNames()) {
            const lower = name.toLowerCase();
            if (lower.startsWith(`on`) || ((lower === `href` || lower === `src` || lower === `action`) && /^\s*javascript:/i.test(element.getAttribute(name) ?? ``))) {
                element.removeAttribute(name);
            }
        }
    }
    const policy = parsed.createElement(`meta`);
    policy.setAttribute(`http-equiv`, `Content-Security-Policy`);
    policy.setAttribute(`content`, webPage ? WEB_PAGE_PRINT_POLICY : PRINT_POLICY);
    // A document's pages have margins of their own, and a picture has only what a printer cannot reach.
    const margin = parsed.querySelector(`.docx-wrapper, .odf-page`) !== null ? `0` : parsed.querySelector(PICTURE) === null ? `15mm` : `5mm`;
    const style = parsed.createElement(`style`);
    style.textContent = `html,body{height:auto!important;overflow:visible!important;background:white!important;color:black}
        *{max-height:none!important;overflow:visible!important}
        .docx-wrapper{padding:0!important;background:white!important;zoom:1!important}
        section.docx,.odf-page{transform:none!important;zoom:1!important;margin:0!important;box-shadow:none!important;break-after:page}
        section.docx:last-child,.odf-page:last-child{break-after:auto}
        img{max-width:100%} ${PICTURE}{display:block;max-height:99vh!important;margin:auto} @page{margin:${margin}}`;
    parsed.head.prepend(policy);
    parsed.head.append(style);
    return `<!doctype html>${parsed.documentElement.outerHTML}`;
};

// Laid out as it will be printed, and not before its letters and pictures are there.
const isDrawn = async (inside: Document): Promise<void> => {
    await inside.fonts.ready;
    // a picture that cannot decode prints as the browser draws it; waiting on it was only for timing.
    await Promise.all([...inside.images].map((image) => image.decode().catch(() => undefined)));
};

const printInWindow = async (page: string, name: string, across: boolean): Promise<void> => {
    const own = window.open(`${UNSEEN}${across ? ACROSS : ``}`, ``, `popup`);
    if (own === null) {
        throw new Error(`there is no window to print from`);
    }
    try {
        own.document.write(page);
        own.document.close();
        // What the job is called: a web page by its own title, and anything else by the file's name.
        own.document.title ||= name;
        if (own.document.readyState !== `complete`) {
            await new Promise<void>((resolve) => own.addEventListener(`load`, () => resolve(), { once: true }));
        }
        await isDrawn(own.document);
        own.print();
    } finally {
        // The app keeps it for as long as its pages are asked for.
        own.close();
    }
};

const printDocument = async (source: string, name: string, { webPage = false, across = false } = {}): Promise<void> => {
    const page = printableDocument(source, webPage);
    if (window.intenticPrints === true) {
        await printInWindow(page, name, across);
        return;
    }
    const frame = document.createElement(`iframe`);
    // Same origin without scripts: this window can call print() on it, and nothing inside it can run.
    frame.setAttribute(`sandbox`, `allow-same-origin allow-modals`);
    frame.setAttribute(`aria-hidden`, `true`);
    frame.style.cssText = HIDDEN;
    frame.srcdoc = page;
    const loaded = new Promise<void>((resolve) => frame.addEventListener(`load`, () => resolve(), { once: true }));
    document.body.append(frame);
    await loaded;
    if (frame.contentDocument !== null) {
        await isDrawn(frame.contentDocument);
    }
    const remove = (): void => frame.remove();
    frame.contentWindow?.addEventListener(`afterprint`, remove, { once: true });
    setTimeout(remove, LEFT_MS);
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
};

// The PDF's own bytes, retyped so the frame can only ever draw them as a PDF, in the browser's PDF viewer.
const printPdf = async (source: string, name: string): Promise<void> => {
    const pdf = new Blob([await (await fetch(source)).blob()], { type: `application/pdf` });
    if (window.intenticPrints === true) {
        saveBlob(pdf, `${HANDED}${name}`);
        return;
    }
    const url = URL.createObjectURL(pdf);
    const frame = document.createElement(`iframe`);
    frame.setAttribute(`aria-hidden`, `true`);
    frame.style.cssText = HIDDEN;
    const remove = (): void => {
        frame.remove();
        URL.revokeObjectURL(url);
    };
    frame.addEventListener(
        `load`,
        () => {
            frame.contentWindow?.focus();
            frame.contentWindow?.print();
        },
        { once: true },
    );
    frame.src = url;
    document.body.append(frame);
    setTimeout(remove, LEFT_MS);
};

// Prints a file's words, whose editor draws only the lines in view.
export const printText = (text: string, name: string): Promise<void> => {
    const words = document.createElement(`pre`);
    words.style.cssText = `margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:9pt/1.45 monospace`;
    words.textContent = text;
    return printDocument(words.outerHTML, name);
};

// Prints the surface mounted in `host`, whichever it is, of the file called `name`.
export const printRendered = async (host: HTMLElement, name: string): Promise<void> => {
    if (host.querySelector(PAGE_FRAME) !== null) {
        await printDocument(await pageSnapshot(host), name, { webPage: true });
        return;
    }
    const picture = host.querySelector<HTMLImageElement>(PICTURE);
    if (picture !== null) {
        const alone = document.createElement(`img`);
        alone.src = picture.src;
        alone.dataset[`printPicture`] = `true`;
        await printDocument(alone.outerHTML, name, { across: picture.naturalWidth > picture.naturalHeight });
        return;
    }
    // The PDF reader (the viewers extension's PdfViewer) names its document's own bytes on its root once it has opened.
    const pdf = host.querySelector<HTMLElement>(`[data-print-pdf]`)?.dataset[`printPdf`];
    if (pdf !== undefined && pdf !== ``) {
        await printPdf(pdf, name);
        return;
    }
    const styles = [...document.querySelectorAll(`style,link[rel="stylesheet"]`)].map((node) => node.outerHTML).join(``);
    await printDocument(`<html><head>${styles}</head><body>${host.innerHTML}</body></html>`, name);
};
