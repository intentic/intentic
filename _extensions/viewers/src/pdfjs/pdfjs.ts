/* pdf.js, loaded once the first PDF opens and shared by every PDF pane after it.

   The legacy build: the same pdf.js with the newest language features polyfilled, since a Linux desktop's WebKitGTK
   and an older iPhone's WebKit trail the browsers pdf.js's modern build is written for.

   Parsing runs in pdf.js's own worker, and drawing pages in its renderer worker where the webview has OffscreenCanvas
   (pages fall back to the main thread where it does not). Its viewer layer reads the library from `globalThis.pdfjsLib`,
   so that is set before the viewer module is imported.

   The data pdf.js fetches on demand (CJK character maps, the standard fonts a PDF names without embedding, the image
   decoders' WebAssembly) is bundled as the build's own assets, each under a hashed name. pdf.js asks for them by
   directory and file name, so the factory below answers from a name-to-address table instead; it runs on the page, which
   hands the bytes to the worker. Only the decoders' no-WebAssembly fallbacks stay out of reach (pdf.js imports those by
   directory), which matters only in a webview with no WebAssembly at all.

   The viewer's stylesheet goes in once, on the first PDF, rather than into the app's single stylesheet every visit
   loads. */

type PdfjsLib = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
type PdfjsViewer = typeof import("pdfjs-dist/legacy/web/pdf_viewer.mjs");
export type PdfDocument = import("pdfjs-dist/legacy/build/pdf.mjs").PDFDocumentProxy;

export interface Pdfjs {
    readonly lib: PdfjsLib;
    readonly viewer: PdfjsViewer;
}

// Each bundled file's address, keyed `<pdf.js directory>/<file>`: the glob's keys are paths, and only the last two parts
// name the file the way pdf.js asks for it. The options are plain string literals on purpose: Vite 8's glob transform
// reads no template literal there, and drops every option it cannot read (the build then imports each .bcmap as code).
const BUNDLED: ReadonlyMap<string, string> = new Map(
    Object.entries(
        import.meta.glob<string>(
            [
                `../../node_modules/pdfjs-dist/cmaps/*.bcmap`,
                `../../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}`,
                `../../node_modules/pdfjs-dist/wasm/*.wasm`,
            ],
            { eager: true, query: "?url", import: "default", exhaustive: true },
        ),
    ).map(([path, url]) => [path.split(`/`).slice(-2).join(`/`), url]),
);

// The getDocument option each kind of data comes under, and the package directory that holds it.
const DIRECTORY = { cMapUrl: `cmaps`, standardFontDataUrl: `standard_fonts`, wasmUrl: `wasm` } as const;
const isDataKind = (kind: string): kind is keyof typeof DIRECTORY => Object.hasOwn(DIRECTORY, kind);

// pdf.js's BinaryDataFactory shape: constructed with the URL options (unused here), asked by kind and file name.
class BundledData {
    async fetch({ kind, filename }: { readonly kind: string; readonly filename: string }): Promise<Uint8Array> {
        const url = isDataKind(kind) ? BUNDLED.get(`${DIRECTORY[kind]}/${filename}`) : undefined;
        if (url === undefined) {
            throw new Error(`pdf.js data not bundled: ${kind} ${filename}`);
        }
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`pdf.js data ${filename} answered ${response.status}`);
        }
        return new Uint8Array(await response.arrayBuffer());
    }
}

// The options every document opens with: the bundled data above, and nothing that runs the PDF's own scripts.
export const DOCUMENT_OPTIONS = { BinaryDataFactory: BundledData, useWorkerFetch: false, enableXfa: false } as const;

// One load for the window, shared by all who ask. A failed one (a chunk gone after a redeploy, a dropped connection) is not
// kept, so the next PDF tries again.
const once = <T>(load: () => Promise<T>): (() => Promise<T>) => {
    let loaded: Promise<T> | undefined;
    return () => {
        if (loaded === undefined) {
            const attempt = load();
            loaded = attempt;
            attempt.then(undefined, () => {
                if (loaded === attempt) {
                    loaded = undefined;
                }
            });
            return attempt;
        }
        return loaded;
    };
};

// The workers and the stylesheet come in as addresses and text, imported here rather than at the top so none of it is
// in the chunk that only registers the viewer.

/** The 2 MB library alone, for who draws the pages themselves. */
export const loadPdfjsLib = once(async (): Promise<PdfjsLib> => {
    const [lib, { default: workerUrl }, { default: rendererUrl }] = await Promise.all([
        import(`pdfjs-dist/legacy/build/pdf.mjs`),
        import(`pdfjs-dist/legacy/build/pdf.worker.min.mjs?url`),
        import(`pdfjs-dist/legacy/build/pdf.renderer.min.mjs?url`),
    ]);
    lib.GlobalWorkerOptions.workerSrc = workerUrl;
    lib.GlobalWorkerOptions.rendererSrc = rendererUrl;
    return lib;
});

export const loadPdfjs = once(async (): Promise<Pdfjs> => {
    const [lib, { default: viewerCss }] = await Promise.all([loadPdfjsLib(), import(`pdfjs-dist/legacy/web/pdf_viewer.css?inline`)]);
    Object.assign(globalThis, { pdfjsLib: lib });
    const viewer = await import(`pdfjs-dist/legacy/web/pdf_viewer.mjs`);
    const style = document.createElement(`style`);
    style.dataset[`pdfjs`] = lib.version;
    // Its `:root` rules (custom properties) are pointed at the reader's root instead, so they reach the pages and nothing
    // else; its `color-scheme: light dark` is dropped, which would draw the reader's scrollbars by the system's
    // light or dark rather than the app's.
    style.textContent = viewerCss.replaceAll(`:root`, `.pdf-reader`).replaceAll(/color-scheme:\s*light dark;/g, ``);
    document.head.append(style);
    return { lib, viewer };
});
