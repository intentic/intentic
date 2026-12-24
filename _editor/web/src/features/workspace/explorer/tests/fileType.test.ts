import { rendersAsBytes, resolveFile, TEXT_EDIT_MAX_BYTES } from "../../../../models/workspace/tree/fileType";

it.each([
    // An empty text file stays editable; an empty binary one says so.
    [`new.ts`, 0, { mode: `code`, lang: `typescript` }],
    [`logo.png`, 0, { mode: `empty` }],
    [`notes.markdown`, 1000, { mode: `markdown`, lang: `markdown` }],
    // SVG is text here: the picture is a viewers extension's job, the markup is the core's.
    [`icon.svg`, 1000, { mode: `code`, lang: `xml` }],
    // No usable extension: matched by name.
    [`.env.local`, 100, { mode: `code`, lang: `dotenv` }],
    [`.dockerignore`, 100, { mode: `code`, lang: `gitignore` }],
    [`Makefile`, 100, { mode: `code`, lang: `make` }],
    [`.foorc`, 100, { mode: `code`, lang: undefined }],
    // Formats a viewers extension renders: opaque to the core, and no size gate on what streams.
    [`doc.pdf`, 1000, { mode: `binary` }],
    [`film.mp4`, 2_000_000_000, { mode: `binary` }],
    // Text is text at any size, less its tokenizer past the highlight cap; an unknown size is read optimistically.
    [`app.ts`, TEXT_EDIT_MAX_BYTES * 60, { mode: `code` }],
    [`huge.md`, 1_000_000, { mode: `markdown` }],
    [`mystery.log`, undefined, { mode: `code`, lang: `log` }],
])(`resolves %s of %p bytes`, (path, size, resolved) => {
    expect(resolveFile(path, size)).toEqual(resolved as never);
});

// The daemon's `binary` flag decides for extension-less files; the path decides when that flag misses, e.g. a big
// screenshot reported `truncated`, not `binary`.
it.each([
    [`data`, true, true],
    [`shots/rg-2.png`, undefined, true],
    [`clip.mp4`, undefined, true],
    [`src/main.ts`, undefined, false],
    [`icon.svg`, undefined, false],
    [`LICENSE`, undefined, false],
])(`diffs %s (binary: %p) as bytes: %p`, (path, binary, bytes) => {
    expect(rendersAsBytes(path, binary)).toBe(bytes);
});
