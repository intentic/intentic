import { langFor, rendererFor, TEXT_VIEW_MAX_BYTES } from "./renderers";

// Which view a shared file opens in: by the type the sandbox named, then by its name where the type says nothing.

const kind = (path: string, type: string, size = 100): string => rendererFor({ path, type, size });

it(`draws each kind of file by its media type`, () => {
    expect(kind(`plan.pdf`, `application/pdf`)).toBe(`pdf`);
    expect(kind(`a.png`, `image/png`)).toBe(`image`);
    expect(kind(`a.svg`, `image/svg+xml`)).toBe(`image`);
    expect(kind(`clip.mp4`, `video/mp4`)).toBe(`video`);
    expect(kind(`talk.m4a`, `audio/mp4`)).toBe(`audio`);
    expect(kind(`README`, `text/markdown`)).toBe(`markdown`);
    expect(kind(`index.html`, `text/html; charset=utf-8`)).toBe(`html`);
    expect(kind(`data.json`, `application/json`)).toBe(`text`);
    expect(kind(`main.rs`, `text/x-rust`)).toBe(`text`);
});

it(`falls back to the name when the type is a guess`, () => {
    expect(kind(`notes.md`, `text/plain`)).toBe(`markdown`);
    expect(kind(`notes.md`, `application/octet-stream`)).toBe(`markdown`);
    expect(kind(`photo.JPG`, ``)).toBe(`image`);
    expect(kind(`page.htm`, `application/octet-stream`)).toBe(`html`);
    expect(kind(`main.go`, `application/octet-stream`)).toBe(`text`);
    expect(kind(`Dockerfile`, ``)).toBe(`text`);
});

it(`offers a download for what it cannot draw, and for text too long to draw`, () => {
    expect(kind(`archive.zip`, `application/zip`)).toBe(`download`);
    expect(kind(`photo.heic`, `image/heic`)).toBe(`download`);
    expect(kind(`sheet.xlsx`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`)).toBe(`download`);
    expect(kind(`huge.log`, `text/plain`, TEXT_VIEW_MAX_BYTES + 1)).toBe(`download`);
});

it(`colours code by its name`, () => {
    expect(langFor(`src/app.ts`)).toBe(`typescript`);
    expect(langFor(`Makefile`)).toBe(`make`);
    expect(langFor(`notes.txt`)).toBeUndefined();
});
