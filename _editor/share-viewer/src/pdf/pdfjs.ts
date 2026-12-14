/* pdf.js, loaded the first time a shared PDF opens: the same version and the same legacy build the editor's viewers
   use (_extensions/viewers/src/pdfjs/pdfjs.ts), for the same reason: a recipient's in-app browser trails the ones pdf.js's
   modern build is written for.

   Under this page's CSP: the workers come from /assets (worker-src 'self'), nothing is compiled with eval
   (isEvalSupported: false), and the data pdf.js fetches on demand (character maps, standard fonts) is bundled into
   /assets and handed over by name through BundledData. The image decoders' WebAssembly is bundled too, and the CSP
   carries 'wasm-unsafe-eval' for them (the platform's share-host.ts), which compiles WebAssembly and never a string. */

type PdfjsLib = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
type PdfjsViewer = typeof import("pdfjs-dist/legacy/web/pdf_viewer.mjs");

export interface Pdfjs {
    readonly lib: PdfjsLib;
    readonly viewer: PdfjsViewer;
}

// Each bundled file's address, keyed `<pdf.js directory>/<file>`, the way pdf.js asks for it.
const BUNDLED: ReadonlyMap<string, string> = new Map(
    Object.entries(
        import.meta.glob<string>(
            [`../../node_modules/pdfjs-dist/cmaps/*.bcmap`, `../../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}`, `../../node_modules/pdfjs-dist/wasm/*.wasm`],
            { eager: true, query: "?url", import: "default", exhaustive: true },
        ),
    ).map(([path, url]) => [path.split(`/`).slice(-2).join(`/`), url]),
);

const DIRECTORY = { cMapUrl: `cmaps`, standardFontDataUrl: `standard_fonts`, wasmUrl: `wasm` } as const;
const isDataKind = (kind: string): kind is keyof typeof DIRECTORY => Object.hasOwn(DIRECTORY, kind);

// pdf.js's BinaryDataFactory shape: asked by kind and file name.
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

// Nothing that runs the PDF's own scripts, and nothing pdf.js would compile at run time.
export const DOCUMENT_OPTIONS = { BinaryDataFactory: BundledData, useWorkerFetch: false, enableXfa: false, isEvalSupported: false } as const;

// allow(module-state): one load of a 2 MB library for the page; cleared when it fails, so the next PDF tries again.
let loaded: Promise<Pdfjs> | undefined;

const load = async (): Promise<Pdfjs> => {
    const [lib, { default: workerUrl }, { default: rendererUrl }, { default: viewerCss }] = await Promise.all([
        import(`pdfjs-dist/legacy/build/pdf.mjs`),
        import(`pdfjs-dist/legacy/build/pdf.worker.min.mjs?url`),
        import(`pdfjs-dist/legacy/build/pdf.renderer.min.mjs?url`),
        import(`pdfjs-dist/legacy/web/pdf_viewer.css?inline`),
    ]);
    lib.GlobalWorkerOptions.workerSrc = workerUrl;
    lib.GlobalWorkerOptions.rendererSrc = rendererUrl;
    Object.assign(globalThis, { pdfjsLib: lib });
    const viewer = await import(`pdfjs-dist/legacy/web/pdf_viewer.mjs`);
    const style = document.createElement(`style`);
    style.dataset[`pdfjs`] = lib.version;
    // Its `:root` custom properties are pointed at the reader instead, so they reach the pages and nothing else.
    style.textContent = viewerCss.replaceAll(`:root`, `.pdf-reader`).replaceAll(/color-scheme:\s*light dark;/g, ``);
    document.head.append(style);
    return { lib, viewer };
};

export const loadPdfjs = (): Promise<Pdfjs> => {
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
