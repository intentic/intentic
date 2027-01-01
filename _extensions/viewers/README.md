# viewers

Read-only viewers for the workspace files that are not source text: images (TIFF and HEIC included), SVG, PDF, audio and video, Word, spreadsheets, slides, RTF and EPUB.

Built into the editor. Everything is parsed in the browser. None of them writes a file: an editing viewer that claims the same extension wins, which is how [onlyoffice](../onlyoffice) takes over office formats. On a phone, where nothing is edited, these win.

## Rules

- PDF is drawn by pdf.js, not the browser's plugin, because WebKitGTK and Android webviews have none.
- No HEIC decoder ships, for licence and patent reasons. HEIC needs Safari or a WebP the sandbox makes.
- A file rewritten while open keeps the last good rendering until the new one is whole (`load/`).

## Key files

- [intentic-extension.json](intentic-extension.json): every viewer, its extensions and how its file is fetched.
- [src/extension.ts](src/extension.ts): registers the viewers.
- [src/load/useViewerLoad.ts](src/load/useViewerLoad.ts): loading and redrawing in place.
- [src/picture/pictureSteps.ts](src/picture/pictureSteps.ts): the ways a TIFF or HEIC is tried.
- [src/pdfjs/pdfjs.ts](src/pdfjs/pdfjs.ts): how pdf.js and its workers load.
- [src/media/fullScreen.ts](src/media/fullScreen.ts): full screen, and which way the phone turns for it.
- [src/media/looseKeys.ts](src/media/looseKeys.ts): the player's keys while nothing on the page has the keyboard.
