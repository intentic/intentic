import { langFor, type RendererKind, rendererFor, TEXT_VIEW_MAX_BYTES } from "./renderers";

// Which view a shared file opens in: by the type the sandbox named, then by its name where the type is a guess, and a
// download for what it cannot draw and for text too long to draw.
it.each<[string, string, RendererKind]>([
    [`a.svg`, `image/svg+xml`, `image`],
    [`README`, `text/markdown`, `markdown`],
    [`index.html`, `text/html; charset=utf-8`, `html`],
    [`data.json`, `application/json`, `text`],
    [`notes.md`, `text/plain`, `markdown`],
    [`photo.JPG`, ``, `image`],
    [`page.htm`, `application/octet-stream`, `html`],
    [`main.go`, `application/octet-stream`, `text`],
    [`Dockerfile`, ``, `text`],
    [`photo.heic`, `image/heic`, `download`],
    [`archive.zip`, `application/zip`, `download`],
])(`opens %s of type %j as %s`, (path, type, view) => {
    expect(rendererFor({ path, type, size: 100 })).toBe(view);
});

it(`offers a download for text too long to draw`, () => {
    expect(rendererFor({ path: `huge.log`, type: `text/plain`, size: TEXT_VIEW_MAX_BYTES + 1 })).toBe(`download`);
});

it(`colours code by its name`, () => {
    expect([`src/app.ts`, `Makefile`, `notes.txt`].map(langFor)).toEqual([`typescript`, `make`, undefined]);
});
