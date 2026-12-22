import { figureColumns, leadOf, lookOf, mediaType, readsAsText, setOut, showsLeads, wordsIn } from "./messageFiles";

const file = (name: string, size = 2_000) => ({ name, size });
const trusted = { opens: true, viewed: true };

describe(`how a message's file is drawn`, () => {
    it(`draws media in place and reads what is text`, () => {
        const looks = [`shot.png`, `flow.webm`, `IMG_1.MOV`, `note.m4a`, `rates.csv`, `notes.md`, `tokens.json`, `run.log`, `LICENSE`].map((name) => lookOf(file(name), trusted));
        expect(looks).toEqual([`picture`, `video`, `video`, `sound`, `table`, `prose`, `text`, `text`, `text`]);
    });

    it(`opens a page or a document only from a contact this sandbox accepted, and a document only where a viewer draws it`, () => {
        expect([`report.html`, `contract.pdf`, `brief.docx`].map((name) => lookOf(file(name), trusted))).toEqual([`page`, `document`, `document`]);
        // From anyone else a page is its source, which is only text, and a document is a name to download.
        expect([`report.html`, `contract.pdf`].map((name) => lookOf(file(name), { opens: false, viewed: true }))).toEqual([`text`, `bytes`]);
        expect(lookOf(file(`contract.pdf`), { opens: true, viewed: false })).toBe(`bytes`);
    });

    it(`leaves what nothing here draws as a name to download`, () => {
        expect([`backup.zip`, `setup.exe`].map((name) => lookOf(file(name), { opens: true, viewed: false }))).toEqual([`bytes`, `bytes`]);
        expect(readsAsText(`bytes`) || readsAsText(`document`)).toBe(false);
    });

    it(`tells a player the type its name means, a phone's .mov as the MP4 it is`, () => {
        expect([`a.svg`, `a.mov`, `a.opus`, `a.bin`].map(mediaType)).toEqual([`image/svg+xml`, `video/mp4`, `audio/ogg`, `application/octet-stream`]);
    });

    it(`shows first lines for a file or two, and lists more than that`, () => {
        expect([1, 2, 3].map((count) => showsLeads(Array.from({ length: count }, (_, at) => file(`${at}.md`))))).toEqual([true, true, false]);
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

    it(`give their first lines and say how many there are, a closing newline not one of them`, () => {
        expect(leadOf(`a\nb\nc\n`, 2)).toEqual({ text: `a\nb`, total: 3 });
        expect(leadOf(`a`, 5)).toEqual({ text: `a`, total: 1 });
    });

    it(`set a column of figures to the right and one with a word in it to the left`, () => {
        const rows = [
            [`tier`, `rate`, `change`, `total`, `note`],
            [`pro`, `9.5%`, `+3.7`, `€1,204.50`, ``],
            [`team`, `2.9 %`, `-0.1`, `12`, ``],
            [`free`, ``, `0`, `n/a`, ``],
        ];
        expect(figureColumns(rows)).toEqual([false, true, true, false, false]);
    });
});
