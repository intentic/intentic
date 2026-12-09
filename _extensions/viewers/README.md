# viewers

Read-only viewers for the workspace files that are not source text: images (TIFF and HEIC included), SVG, PDF, audio and video, Word, spreadsheets, slides, RTF and EPUB.

```mermaid
flowchart LR
    file["Workspace file<br/>or file diff"] --> host["Editor app<br/>viewer registry"]
    host -->|"text · blob · url"| ext(["viewers<br/>browser"])
    ext -->|"xlsx · ods"| worker["Sheet worker"]
    ext --> pane["Rendered in the pane"]
    office["onlyoffice<br/>editing viewer"] -.->|"wins for office files"| host
```

- Runs in the browser, compiled into the editor app as a builtin. The host picks a viewer by file extension, fetches
  the file the way the manifest says (`text`, `blob` or a streaming `url`), and the lazy-loaded component only
  renders it.
- All parsing happens client-side. Word goes through `docx-preview`; PowerPoint, OpenDocument, RTF and EPUB have
  parsers of their own under `src/pptx`, `src/odf`, `src/rtf` and `src/epub`. Spreadsheets parse in a Web Worker that
  reads the format from the bytes, so a misnamed file still opens.
- PDF is drawn by pdf.js (`src/PdfViewer.vue`), not the browser's plugin, so it reads the same in every webview,
  WebKitGTK and Android included, which have no plugin. Its controls (page, zoom, fit, find) sit in one bar over the
  pages, so the pane has no second toolbar. Only the pages near the screen are drawn; parsing runs in pdf.js's worker
  and drawing in its renderer worker. A password-protected PDF asks for its password. Print still hands the PDF's own
  bytes to the browser's PDF printing.
- TIFF and HEIC, which only Safari's own `<img>` decodes, open in `src/picture/PictureViewer.vue`, which tries one way of
  drawing them after another (`src/picture/pictureSteps.ts`). A TIFF is decoded in JavaScript first (UTIF.js in a
  worker, `src/picture/tiff.ts`: LZW, deflate, PackBits, JPEG and CCITT fax scans, CMYK, 16-bit), so it draws in every
  webview, offline and in a folder on this computer too. Then the file as it is, which Safari draws, then a WebP the
  daemon makes of it (`GET /workspace/media?playable`, where the sandbox has the tools). A HEIC skips the first step:
  its HEVC decoders are LGPL and the codec patent-encumbered, so none ships in the app. A multi-page TIFF shows its
  first page.
- A picture nothing could draw (a format this webview lacks, damaged bytes) says so over a Download button instead of
  leaving the pane empty.
- Word files also compare: the file diff draws both versions as one document with insertions and deletions marked
  (`src/docxRedline.ts`).
- A PowerPoint deck also presents: Present shows one slide at a time on the whole screen, moved by arrow keys, Space,
  Page Up/Down or a click, and ended by Escape.
- None of these write the file. An editing viewer claiming the same extension wins, which is how
  [../onlyoffice](../onlyoffice) takes over office formats.
- The `./docx-compare` and `./testing` exports let the editor app's tests drive the Word compare in a DOM.
- A document rewritten while it is open (an agent writing it) redraws in place: the new rendering is built aside and
  swapped in whole, so a file read mid-write keeps its last good rendering, marked as an earlier version
  (`src/load/useViewerLoad.ts`). The reader's scroll stays, changed blocks flash, and the first is scrolled into view
  where an ancestor carries `data-follow-edits="true"`. The `./live-swap` export (`src/load/liveSwap.ts`) is how the
  editor's own code and Markdown surfaces do the same.

## Key files

- [intentic-extension.json](intentic-extension.json) — every viewer id, its file extensions and its fetch mode.
- [src/extension.ts](src/extension.ts) — registers each viewer's component.
- [src/sheetWorker.ts](src/sheetWorker.ts) — spreadsheet parsing off the main thread.
- [src/docxRedline.ts](src/docxRedline.ts) — two Word documents merged into one marked-up document.
- [src/pptx/deck.ts](src/pptx/deck.ts) — a PowerPoint file read into drawable slides.
- [src/picture/tiff.ts](src/picture/tiff.ts) — the TIFF decoder, and what it refuses rather than draw wrong.
- [src/pdfjs/pdfjs.ts](src/pdfjs/pdfjs.ts) — pdf.js loaded once per window, its workers, and the fonts, character maps
  and decoders it fetches on demand, bundled as assets.

## Commands

```sh
pnpm --filter @intentic/ext-viewers test
```
