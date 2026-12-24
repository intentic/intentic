import "@intentic/testing/dom";
import { pageHeadingOf } from "./pageHeading";

// What a page calls itself: its title, unless a template wrote it, then its first heading.
it.each([
    [`<title> Link   audit </title><h1>Findings</h1>`, `Link audit`],
    [`<!doctype html><html><head><title>Document</title></head><body><h2>Later</h2><h1>Findings</h1></body></html>`, `Findings`],
    [`<title>Vite + Vue + TS</title><h2>Second <b>half</b></h2>`, `Second half`],
    // A picture's own title is not the page's.
    [`<svg><title>Logo</title></svg><p>text</p>`, undefined],
    [``, undefined],
])(`%s`, (html, heading) => {
    expect(pageHeadingOf(html)).toBe(heading);
});
