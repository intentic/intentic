import { lookOf, setOut, wordsIn } from "./messageFiles";

const file = (name: string, size = 2_000) => ({ name, size });
const trusted = { opens: true, viewed: true };

describe(`how a message's file is drawn`, () => {
    it(`opens a page or a document only from a contact this sandbox accepted, and a document only where a viewer draws it`, () => {
        expect([`report.html`, `contract.pdf`, `brief.docx`].map((name) => lookOf(file(name), trusted))).toEqual([`page`, `document`, `document`]);
        // From anyone else a page is its source, which is only text, and a document is a name to download.
        expect([`report.html`, `contract.pdf`].map((name) => lookOf(file(name), { opens: false, viewed: true }))).toEqual([`text`, `bytes`]);
        expect(lookOf(file(`contract.pdf`), { opens: true, viewed: false })).toBe(`bytes`);
    });
});

describe(`a file's words`, () => {
    it(`are read from bytes that are text, whatever the line ends, and from no others`, async () => {
        expect(await wordsIn(new Blob([`a\r\nb\rc`]))).toBe(`a\nb\nc`);
        expect(await wordsIn(new Blob([new Uint8Array([0x50, 0x4b, 0x00, 0x04])]))).toBeUndefined();
        // UTF-16 with its mark, as a spreadsheet exports it, is full of zero bytes and is text all the same.
        expect(await wordsIn(new Blob([new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00])]))).toBe(`hi`);
    });

    it(`set out JSON sent on one long line, and nothing else`, () => {
        const long = JSON.stringify({ name: `checkout-header`, steps: [`basket`, `shipping`, `payment`, `done`], breakpoints: { compact: 480, wide: 1180 } });
        expect(setOut(`a.json`, long).split(`\n`).length).toBeGreaterThan(5);
        expect(setOut(`a.json`, `{"a":1}`)).toBe(`{"a":1}`);
        expect(setOut(`a.log`, long)).toBe(long);
        expect(setOut(`a.json`, `${long} trailing`)).toBe(`${long} trailing`);
    });
});
