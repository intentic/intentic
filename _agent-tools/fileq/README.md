# fileq

A CLI that shows an agent the contents of binary workspace files (Office documents, PDFs, images, audio, archives) as markdown cut to a token budget, cached by content, and checks and draws the documents an agent makes.

Plain text files and web pages ([webq](../webq)) are out of scope.

## Rules

- Renderings are cached by the file's content hash and the reader's version, never its path.
- Each workspace document also gets a text copy under `.intentic/local/cache/derived/`, so plain `rg` can search it (`bin/fileq-rg-pre`). Never put these beside the originals.
- The sandbox imports `./formats` and `./sidecar`, so both sides agree on which files can be read.
- The daemon reads the failure reason from the wording `cannot read <path>: <reason>`.
- OCR runs are limited machine-wide, since each takes about 1.5 GB.
- `fileq render` needs LibreOffice and poppler, which come from the optional `office` image pack.

## Usage

```sh
fileq report.docx                    # the text, up to 4000 tokens
fileq read deck.pptx --budget 8000
fileq check deck.pptx                # problems; exit 1 on an error
fileq render deck.pptx --pages 1-3   # PNGs of pages or slides
```

## Key files

- [src/app.ts](src/app.ts): the commands and their help.
- [src/lib/derive.ts](src/lib/derive.ts): how a file becomes text.
- [src/lib/formats.ts](src/lib/formats.ts): format detection.
- [src/lib/sidecar.ts](src/lib/sidecar.ts): the text copies and when they are fresh.
- [src/lib/check/check.ts](src/lib/check/check.ts): `fileq check`.
- [NOTICE](NOTICE): code and rules adapted from others.
