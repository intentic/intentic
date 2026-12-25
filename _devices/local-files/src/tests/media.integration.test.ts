import { closeSync, mkdtempSync, openSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync, ftruncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Grants } from "../grants.js";
import { rangeOf } from "../media.js";
import { APP, type Ask, askerOf, localServer } from "../testing.js";

// A folder's big files, as a window reads them: any size through /workspace/raw, and a recording streamed in the ranges
// a player asks for, on a ticket its address carries in place of the window's bearer.

const TOKEN = `f`.repeat(64);
// Past the 25 MiB the raw read once refused: a scanned book, a film.
const LARGE = 30 * 1024 * 1024;
const CLIP = Buffer.from(`0123456789abcdef`);

let dir: string;
let outside: string;
let grants: Grants;
let ask: (path: string, init?: Ask) => Promise<Response>;
beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), `local-files-media-`)));
    outside = realpathSync(mkdtempSync(join(tmpdir(), `local-files-media-outside-`)));
    writeFileSync(join(dir, `clip.mp4`), CLIP);
    writeFileSync(join(dir, `notes.txt`), `notes`);
    writeFileSync(join(outside, `secret.mp4`), `secret`);
    // Sparse, so the suite writes no 30 MB to disk.
    const handle = openSync(join(dir, `book.pdf`), `w`);
    ftruncateSync(handle, LARGE);
    closeSync(handle);
    grants = new Grants();
    grants.add({ token: TOKEN, id: `w1`, root: dir, name: `project` });
    ask = askerOf(localServer(grants));
});
afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
});

const ticketFor = async (path: string, token = TOKEN): Promise<Response> =>
    ask(`/workspace/media-ticket`, { method: `POST`, token, origin: APP, body: JSON.stringify({ path }), headers: { "content-type": `application/json` } });

const minted = async (path: string): Promise<string> => {
    const answer = await ticketFor(path);
    expect(answer.status).toBe(200);
    // SAFETY: the contract's WorkspaceMediaTicket, of which only the ticket is read; a missing one fails the URL below.
    return ((await answer.json()) as { ticket: string }).ticket;
};

// A player's read: no bearer, and no Origin, which a media element does not send.
const play = (path: string, ticket: string, init: Ask = {}): Promise<Response> =>
    ask(`/workspace/media?${new URLSearchParams({ path, ticket }).toString()}`, init);

describe(`a recording streamed to its window's player`, () => {
    it(`answers the whole file, then the ranges the player asks for`, async () => {
        const ticket = await minted(`clip.mp4`);
        const whole = await play(`clip.mp4`, ticket);
        expect(whole.status).toBe(200);
        expect(whole.headers.get(`content-type`)).toBe(`video/mp4`);
        expect(whole.headers.get(`accept-ranges`)).toBe(`bytes`);
        expect(Buffer.from(await whole.arrayBuffer())).toEqual(CLIP);

        const part = await play(`clip.mp4`, ticket, { headers: { range: `bytes=2-5` } });
        expect(part.status).toBe(206);
        expect(part.headers.get(`content-range`)).toBe(`bytes 2-5/16`);
        expect(await part.text()).toBe(`2345`);

        const tail = await play(`clip.mp4`, ticket, { headers: { range: `bytes=-3` } });
        expect([tail.status, await tail.text()]).toEqual([206, `def`]);

        const past = await play(`clip.mp4`, ticket, { headers: { range: `bytes=99-` } });
        expect([past.status, past.headers.get(`content-range`)]).toEqual([416, `bytes */16`]);
    });

    it(`reads a file of any size, whole by the raw read and in ranges by a player`, async () => {
        const read = await ask(`/workspace/raw?path=book.pdf`, { token: TOKEN, origin: APP });
        expect([read.status, read.headers.get(`content-length`)]).toEqual([200, String(LARGE)]);
        await read.body?.cancel();
        const part = await play(`book.pdf`, await minted(`book.pdf`), { headers: { range: `bytes=0-1023` } });
        expect([part.status, part.headers.get(`content-range`)]).toEqual([206, `bytes 0-1023/${String(LARGE)}`]);
        expect((await part.arrayBuffer()).byteLength).toBe(1024);
    });

    it(`opens only the file its ticket was minted for`, async () => {
        const ticket = await minted(`clip.mp4`);
        expect((await play(`notes.txt`, ticket)).status).toBe(404);
        expect((await play(`clip.mp4`, `x`.repeat(43))).status).toBe(401);
        expect((await play(`clip.mp4`, ``)).status).toBe(401);
    });

    it(`mints nothing for a path outside the folder, or for a window it never granted`, async () => {
        expect((await ticketFor(`../secret.mp4`)).status).toBe(400);
        expect((await ticketFor(`missing.mp4`)).status).toBe(404);
        expect((await ticketFor(`clip.mp4`, `x`.repeat(64))).status).toBe(401);
    });

    it(`stops opening the file once a link is put in its place that leads out of the folder`, async () => {
        const ticket = await minted(`clip.mp4`);
        unlinkSync(join(dir, `clip.mp4`));
        symlinkSync(join(outside, `secret.mp4`), join(dir, `clip.mp4`));
        expect((await play(`clip.mp4`, ticket)).status).not.toBe(200);
    });

    it(`is refused to another site's page, and once the window's grant has ended`, async () => {
        const ticket = await minted(`clip.mp4`);
        expect((await play(`clip.mp4`, ticket, { origin: `https://evil.example` })).status).toBe(403);
        expect((await play(`clip.mp4`, ticket, { origin: APP })).status).toBe(200);
        grants.revoke(TOKEN);
        expect((await play(`clip.mp4`, ticket)).status).toBe(401);
    });
});

describe(`rangeOf`, () => {
    it.each([
        [null, 10, { start: 0, end: 9, partial: false }],
        [`bytes=0-0,5-6`, 10, { start: 0, end: 9, partial: false }],
        [`bytes=4-`, 10, { start: 4, end: 9, partial: true }],
        [`bytes=4-400`, 10, { start: 4, end: 9, partial: true }],
        [`bytes=-4`, 10, { start: 6, end: 9, partial: true }],
        [`bytes=-40`, 10, { start: 0, end: 9, partial: true }],
        [`bytes=10-`, 10, `unsatisfiable`],
        [`bytes=5-4`, 10, `unsatisfiable`],
        [`bytes=-0`, 10, `unsatisfiable`],
        [`bytes=0-`, 0, `unsatisfiable`],
    ] as const)(`reads %p of %d bytes`, (header, size, range) => {
        expect(rangeOf(header, size)).toEqual(range);
    });
});
