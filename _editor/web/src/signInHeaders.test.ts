import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Pins that nginx.conf's response headers don't break Google sign-in: Referrer-Policy must still send Origin to
// accounts.google.com's cross-origin request, and CSP must still allow its script and frame. And that the CSP still
// lets a PDF open in the browser's own viewer, and video and audio stream from the sandbox.

const here = import.meta.dirname;
const nginxConf = readFileSync(resolve(here, `../nginx.conf`), `utf8`);

// Header lines only: nginx.conf's own comments already document these values, including `no-referrer`.
const directives = nginxConf
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith(`add_header `));

const valueOf = (header: string): string => {
    const line = directives.find((directive) => directive.toLowerCase().startsWith(`add_header ${header.toLowerCase()} `));
    expect(line, `nginx.conf sets no ${header}`).toEqual(expect.any(String));
    return /"([^"]*)"/.exec(line ?? ``)?.[1] ?? ``;
};

describe(`deployed web headers`, () => {
    // `same-origin` sounds like a lesser restriction, but it blocks every cross-origin request, Google's included.
    const withholdsOrigin = [`no-referrer`, `same-origin`];

    it(`sends the origin cross-origin, or Google refuses the sign-in client`, () => {
        const policy = valueOf(`Referrer-Policy`).toLowerCase();
        expect(withholdsOrigin, `Referrer-Policy "${policy}" hides this app's origin from Google's button endpoint`).not.toContain(policy);
    });

    it(`still lets Google's script and secure preview frames load at all`, () => {
        const csp = valueOf(`Content-Security-Policy`);
        const directive = (name: string): string => new RegExp(`${name} [^;]*`).exec(csp)?.[0] ?? ``;
        expect(directive(`script-src`)).toContain(`https://accounts.google.com`);
        expect(directive(`frame-src`)).toBe(`frame-src 'self' https: blob:`);
    });

    // Print sends a PDF to the browser's own PDF viewer in a hidden frame on a blob URL, and Chromium's viewer loads that
    // blob again in a frame of its own: refuse either and a PDF prints nothing.
    it(`lets the browser's own PDF viewer print a blob`, () => {
        const csp = valueOf(`Content-Security-Policy`);
        const sources = (name: string): string[] => (new RegExp(`${name} ([^;]*)`).exec(csp)?.[1] ?? ``).split(` `);
        expect(sources(`object-src`)).toContain(`blob:`);
        expect(sources(`frame-src`)).toContain(`blob:`);
    });

    // The PDF reader's JPEG 2000 and JBIG2 decoders are WebAssembly: without it a scanned PDF opens with blank pages.
    // Compiling WebAssembly is all this allows; eval stays refused.
    it(`lets the PDF reader compile its image decoders, and nothing evaluates strings`, () => {
        const csp = valueOf(`Content-Security-Policy`);
        const sources = (name: string): string[] => (new RegExp(`${name} ([^;]*)`).exec(csp)?.[1] ?? ``).split(` `);
        expect(sources(`script-src`)).toContain(`'wasm-unsafe-eval'`);
        expect(sources(`script-src`)).not.toContain(`'unsafe-eval'`);
    });

    // A video or recording streams straight from the sandbox (GET /workspace/media, a shown page's GET /pages/media):
    // its public https address, a certified loopback name, or plain 127.0.0.1. Refuse those and every player shows
    // "This format can't be played in the browser", and a chat page's players sit at 0:00 (its srcdoc frame inherits
    // this policy).
    it(`lets video and audio stream from the sandbox, wherever the editor reaches it`, () => {
        const csp = valueOf(`Content-Security-Policy`);
        const sources = (name: string): string[] => (new RegExp(`${name} ([^;]*)`).exec(csp)?.[1] ?? ``).split(` `);
        expect(sources(`media-src`)).toEqual(expect.arrayContaining([`https:`, `http://127.0.0.1:*`, `blob:`]));
    });
});
