// Needs jsdom: a page is built by parsing its document.
import "@intentic/testing/dom";
import { PAGE_FALLBACK_THEMES, SEALED_PAGE_POLICY } from "@intentic/sandbox-contract/text/pages";
import { buildMessagePage, isPageFile, PAGE_FILE_MAX, pagesOf } from "./messagePages";

const file = (name: string, size = 2_000) => ({ name, size });

describe(`a page a message carries`, () => {
    it(`is a web page among its files, small enough to hold whole`, () => {
        expect([`report.html`, `Dashboard.HTM`].map((name) => isPageFile(file(name)))).toEqual([true, true]);
        expect([`report.pdf`, `chart.svg`, `notes.md`, `.html`].map((name) => isPageFile(file(name)))).toEqual([false, false, false, false]);
        expect(isPageFile(file(`huge.html`, PAGE_FILE_MAX + 1))).toBe(false);
    });

    it(`opens from an accepted contact and from here, and is only a file from anyone else`, () => {
        const attachments = [file(`report.html`), file(`data.csv`)];
        expect(pagesOf({ direction: `in`, attachments }, true).map((page) => page.name)).toEqual([`report.html`]);
        expect(pagesOf({ direction: `in`, attachments }, false)).toEqual([]);
        expect(pagesOf({ direction: `out`, attachments }, false).map((page) => page.name)).toEqual([`report.html`]);
    });

    it(`is sealed, themed and carries only the message's own files`, async () => {
        const asked: string[] = [];
        const load = (path: string): Promise<Blob | undefined> => {
            asked.push(path);
            return Promise.resolve(path === `chart.png` ? new Blob([`png`], { type: `image/png` }) : undefined);
        };
        const built = await buildMessagePage(
            `<html><head><script src="https://cdn.example/lib.js"></script></head><body><img src="chart.png"><img src="https://evil.example/pixel.png"><img src="../secrets.png"></body></html>`,
            `report.html`,
            load,
            PAGE_FALLBACK_THEMES.light,
        );
        // The document rides inside the shell that holds it until its frame has a size, as JSON.
        const page = JSON.parse(built.slice(built.indexOf(`var page=`) + `var page=`.length, built.indexOf(`,done=false`))) as string;
        expect(page).toContain(SEALED_PAGE_POLICY);
        expect(page).toContain(`id="intentic-theme"`);
        expect(page).toContain(`data:image/png;base64,`);
        // Nothing off the message is read on the page's behalf: not the internet, not a path outside it.
        expect(asked).toEqual([`chart.png`]);
    });
});
