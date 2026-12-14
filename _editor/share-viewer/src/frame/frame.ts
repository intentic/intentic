import * as z from "zod/mini";
import {
    type FrameFile,
    type FrameRender,
    type FrameUrls,
    isCssPath,
    isHtmlPath,
    MISSING_ATTRIBUTE,
    MISSING_URL,
    PAGE_ATTRIBUTE,
    resolveRef,
    rewriteCss,
    rewriteDocument,
} from "./rewrite";

// frame.html's bootstrap: the only code that runs in the frame before a shared page does. The frame is sandboxed
// without allow-same-origin, so its origin is opaque: whatever the page's scripts do, they cannot reach the viewer that
// holds the link's key, its storage or the share host's API as the viewer. The viewer posts the decrypted files once;
// this takes the first well-formed message from its parent and nothing after it, makes a blob: URL for each file in
// this frame's own origin, and writes the entry page with its references pointed at them.
//
// document.open() keeps this window (and the fetch and XHR patches below) but drops every listener on it and on the
// document, the message listener with them, so a page cannot be swapped by a later message. The click and history
// listeners go back on after each page is written.

// The set's files as this frame serves them.
interface FileTable {
    readonly urls: FrameUrls;
    // A page of the set as rewritten markup.
    readonly pageHtml: (path: string) => string;
}

const fileTable = (render: FrameRender): FileTable => {
    const files = new Map<string, FrameFile>(render.files.map((file) => [file.path, file]));
    const made = new Map<string, string>();
    // Pages and stylesheets being rewritten right now: an @import or <iframe> cycle ends at the second visit.
    const busy = new Set<string>();
    const decoder = new TextDecoder();

    // Its doctype kept, so a page renders in the mode its author wrote it for.
    const pageHtml = (path: string): string => {
        const file = files.get(path);
        if (file === undefined) {
            return ``;
        }
        busy.add(path);
        const doc = new DOMParser().parseFromString(decoder.decode(file.bytes), `text/html`);
        rewriteDocument(doc, path, urls);
        busy.delete(path);
        const doctype = doc.doctype === null ? `` : `<!DOCTYPE ${doc.doctype.name}>\n`;
        return `${doctype}${doc.documentElement.outerHTML}`;
    };

    // Each file's address in this frame's origin, made the first time something asks for it. A stylesheet is served
    // rewritten relative to its own path; a page an <iframe> embeds is rewritten as a page.
    const blobOf = (path: string, file: FrameFile): Blob => {
        if (isCssPath(path, file.type)) {
            busy.add(path);
            const css = rewriteCss(decoder.decode(file.bytes), path, urls);
            busy.delete(path);
            return new Blob([css], { type: `text/css` });
        }
        if (isHtmlPath(path, file.type)) {
            return new Blob([pageHtml(path)], { type: `text/html` });
        }
        // SAFETY: postMessage's structured clone hands this frame its own copy, over an ordinary ArrayBuffer.
        return new Blob([file.bytes as Uint8Array<ArrayBuffer>], { type: file.type === `` ? `application/octet-stream` : file.type });
    };

    const urls: FrameUrls = {
        isPage: (path) => {
            const file = files.get(path);
            return file !== undefined && isHtmlPath(path, file.type);
        },
        url: (path) => {
            const file = files.get(path);
            if (file === undefined || busy.has(path)) {
                return undefined;
            }
            const url = made.get(path) ?? URL.createObjectURL(blobOf(path, file));
            made.set(path, url);
            return url;
        },
    };
    return { urls, pageHtml };
};

// A relative fetch from the page's scripts resolves against frame.html, which the host knows nothing under; one that
// names a file of the set is answered from it instead, and one naming a file the set lacks is a 404 that never leaves
// the frame. `inSet` gives that file's address (MISSING_URL for a file the set lacks), or undefined.
const answerFromSet = (inSet: (url: string) => string | undefined): void => {
    const nativeFetch = window.fetch.bind(window);
    const fetchFromSet = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = input instanceof Request || input instanceof URL ? undefined : inSet(input);
        if (url === MISSING_URL) {
            return Promise.resolve(new Response(null, { status: 404, statusText: `Not Found` }));
        }
        return nativeFetch(url ?? input, init);
    };
    Object.defineProperty(window, `fetch`, { configurable: true, writable: true, value: fetchFromSet });
    const nativeOpen: (this: XMLHttpRequest, method: string, url: string | URL, async: boolean, username?: string | null, password?: string | null) => void =
        XMLHttpRequest.prototype.open;
    const openFromSet = function open(this: XMLHttpRequest, method: string, url: string | URL, isAsync?: boolean, username?: string | null, password?: string | null): void {
        nativeOpen.call(this, method, url instanceof URL ? url : (inSet(url) ?? url), isAsync ?? true, username, password);
    };
    XMLHttpRequest.prototype.open = openFromSet;
};

// What a click on a link does in a written page: another page of the set renders here, a link out opens a tab.
const linkClick =
    (show: (target: string) => void) =>
    (event: MouseEvent): void => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
            return;
        }
        const anchor = event.target instanceof Element ? event.target.closest(`a, area`) : null;
        if (!(anchor instanceof HTMLAnchorElement || anchor instanceof HTMLAreaElement)) {
            return;
        }
        if (anchor.hasAttribute(MISSING_ATTRIBUTE)) {
            event.preventDefault();
            return;
        }
        const page = anchor.getAttribute(PAGE_ATTRIBUTE);
        if (page !== null) {
            event.preventDefault();
            try {
                history.pushState({ intenticPage: page }, ``);
            } catch {
                // allow(silent-catch): a frame that may not add history still opens the page; Back just leaves it.
            }
            show(page);
            return;
        }
        // Most sites refuse to be drawn inside a frame, so a link out of the set opens a tab of its own; one with a
        // target of its own keeps it.
        if (anchor.target === `` && /^https?:$/u.test(anchor.protocol)) {
            event.preventDefault();
            window.open(anchor.href, `_blank`, `noopener,noreferrer`);
        }
    };

// Every message the frame accepts has this shape; anything else is dropped.
const FrameRenderSchema = z.object({
    entry: z.string(),
    files: z.array(z.object({ path: z.string(), type: z.string(), bytes: z.instanceof(Uint8Array) })),
});

const HistoryStateSchema = z.object({ intenticPage: z.string() });

const start = (render: FrameRender): void => {
    const { urls, pageHtml } = fileTable(render);
    let current = render.entry;
    answerFromSet((url) => {
        const hit = resolveRef(current, url);
        return hit === undefined ? undefined : (urls.url(hit.path) ?? MISSING_URL);
    });

    // `target` is a path in the set, optionally with the `#fragment` the link carried.
    const show = (target: string): void => {
        const hashAt = target.indexOf(`#`);
        const path = hashAt === -1 ? target : target.slice(0, hashAt);
        current = path;
        const html = pageHtml(path);
        document.open();
        document.write(html);
        document.close();
        document.addEventListener(`click`, onClick);
        window.addEventListener(`popstate`, onPopState);
        if (hashAt !== -1) {
            document.getElementById(decodeURIComponent(target.slice(hashAt + 1)))?.scrollIntoView();
        }
    };
    const onClick = linkClick(show);
    const onPopState = (event: PopStateEvent): void => {
        const state = HistoryStateSchema.safeParse(event.state);
        show(state.success ? state.data.intenticPage : render.entry);
    };
    show(render.entry);
};

const onMessage = (event: MessageEvent): void => {
    // location.origin names this document's URL. The sandboxed execution context itself must stay opaque.
    if (window.parent === window || window.origin !== `null` || event.source !== window.parent || event.origin !== window.location.origin) {
        return;
    }
    const parsed = FrameRenderSchema.safeParse(event.data);
    if (!parsed.success) {
        return;
    }
    window.removeEventListener(`message`, onMessage);
    start(parsed.data);
};

window.addEventListener(`message`, onMessage);
