// The Vite import forms the PDF reader's loader uses (pdfjs.ts), typed here because this package's own typecheck does
// not load vite/client; the editor app's does, and declares the same shapes.

declare module "*?url" {
    const url: string;
    export default url;
}

declare module "*?inline" {
    const content: string;
    export default content;
}

interface ImportMeta {
    glob<T>(patterns: string | readonly string[], options: { readonly eager: true; readonly query: string; readonly import: string; readonly exhaustive?: boolean }): Record<string, T>;
}
