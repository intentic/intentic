import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// What nginx.conf's response headers must still allow, each one a feature that failed for everybody with nothing on
// screen to say why. Header lines only: the file's own comments quote the values these replaced.

const directives = readFileSync(resolve(import.meta.dirname, `../nginx.conf`), `utf8`)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith(`add_header `));

const valueOf = (header: string): string => {
    const line = directives.find((directive) => directive.startsWith(`add_header ${header} `));
    expect(line, `nginx.conf sets no ${header}`).toEqual(expect.any(String));
    return /"([^"]*)"/.exec(line ?? ``)?.[1] ?? ``;
};

const sources = (directive: string): string[] => (new RegExp(`${directive} ([^;]*)`).exec(valueOf(`Content-Security-Policy`))?.[1] ?? ``).split(` `);

// `same-origin` sounds like a lesser restriction, but it blocks every cross-origin request, Google's included.
it(`sends the origin cross-origin, or Google refuses the sign-in client`, () => {
    expect([`no-referrer`, `same-origin`]).not.toContain(valueOf(`Referrer-Policy`).toLowerCase());
});

it.each([
    [`Google's sign-in script`, `script-src`, [`https://accounts.google.com`]],
    [`Google's button and the sandbox's previews in a frame`, `frame-src`, [`'self'`, `https:`]],
    // Print hands a PDF to Chromium's own viewer on a blob URL, which it loads again in a frame of its own.
    [`the browser's PDF viewer to print a blob`, `frame-src`, [`blob:`]],
    [`the browser's PDF viewer to load that blob`, `object-src`, [`blob:`]],
    // JPEG 2000 and JBIG2 decoders are WebAssembly: without it a scanned PDF opens with blank pages.
    [`the PDF reader's image decoders`, `script-src`, [`'wasm-unsafe-eval'`]],
    // Its public https address, a certified loopback name, or plain 127.0.0.1.
    [`video and audio from the sandbox, wherever the editor reaches it`, `media-src`, [`https:`, `http://127.0.0.1:*`, `blob:`]],
])(`allows %s`, (_what, directive, allowed) => {
    expect(sources(directive)).toEqual(expect.arrayContaining(allowed));
});

it(`never lets a page evaluate strings`, () => {
    expect(sources(`script-src`)).not.toContain(`'unsafe-eval'`);
});

// `microphone=()` had every Chromium refuse getUserMedia before any prompt, so "Talk hands-free" failed on every press.
it(`lets the page itself record, and nothing else`, () => {
    expect(valueOf(`Permissions-Policy`).split(/,\s*/)).toEqual(expect.arrayContaining([`microphone=(self)`, `camera=(self)`, `display-capture=(self)`, `geolocation=()`]));
});
