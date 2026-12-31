import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FakeExtension } from "@intentic/extension-api/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { z } from "zod";
import { FILE_BYTES_MAX } from "../../limits.js";
import { ID, KEY, page, press, send, SHOP, start, stopAll } from "../server.testing.js";
import { FILES_DIR } from "./files.js";

// What a visitor sends beside words, and what each side does to a message once it is there, over the same doors as
// server.integration.test.ts.

afterEach(stopAll);

const post = (ext: FakeExtension, path: string, body: object, verified = {}) =>
    ext.publicRoute(path, { method: `POST`, body: JSON.stringify(body) }, { origin: SHOP, ...verified });
const begin = (ext: FakeExtension, about: object, route = `upload`, verified = {}) => post(ext, `chat/${route}`, { conversationId: `c1`, key: KEY, type: `text/plain`, ...about }, verified);
const part = (ext: FakeExtension, id: string, at: number, text: string) => ext.publicRoute(`chat/part/${id}?at=${at}`, { method: `POST`, body: text }, { origin: SHOP });
const Begun = z.object({ id: z.string() });
const put = async (ext: FakeExtension, name: string, text: string): Promise<string> => {
    const { id } = Begun.parse(await (await begin(ext, { name, size: text.length })).json());
    expect(await (await part(ext, id, 0, text)).json()).toEqual({ offset: text.length });
    return id;
};
const wrote = (ext: FakeExtension, body: object) => send(ext, { conversationId: `c1`, key: KEY, content: ``, speaks: 2, ...body });
const fetched = (ext: FakeExtension, id: string, key = KEY, headers = {}) => ext.publicRoute(`chat/file/${id}?conversation=c1&visitor=${key}`, { headers }, { origin: SHOP });
const Poll = z.object({ replies: z.array(z.object({ seq: z.number(), text: z.string() }).loose()), rev: z.number(), read: z.number(), typing: z.boolean().optional() }).loose();
const poll = async (ext: FakeExtension, after = 0, rev = 0) => Poll.parse(await (await ext.publicRoute(`chat/messages?conversation=c1&visitor=${KEY}&after=${after}&rev=${rev}`, {}, { origin: SHOP })).json());
const act = (ext: FakeExtension, what: object, key = KEY) => post(ext, `chat/act`, { conversationId: `c1`, key, act: what });

test(`a file goes with its message: the agent reads it, both sides fetch it, another browser does not, and it goes with the chat`, async () => {
    const { extension: ext, dispatched } = await start();
    const id = await put(ext, `../../build.log`, `error: no such module`);
    expect(await (await wrote(ext, { files: [id] })).text()).toContain(`Hello`);
    expect(dispatched[0]?.body).toMatchObject({
        content: `[build.log]`,
        extra: { attachments: [{ name: `build.log`, type: `text/plain`, size: 21, path: expect.stringContaining(FILES_DIR), text: `error: no such module` }] },
    });
    expect((await poll(ext)).replies[0]).toMatchObject({ from: `visitor`, text: ``, files: [{ id, name: `build.log`, size: 21 }] });

    const mine = await fetched(ext, id);
    expect([await mine.text(), mine.headers.get(`content-type`), mine.headers.get(`x-content-type-options`)]).toEqual([`error: no such module`, `application/octet-stream`, `nosniff`]);
    expect((await fetched(ext, id, `another-browser-0002`)).status).toBe(403);
    expect(await (await ext.route(`visitors/${encodeURIComponent(ID)}/files/${id}`)).text()).toBe(`error: no such module`);

    await ext.route(`visitors/${encodeURIComponent(ID)}`, { method: `DELETE` });
    expect((await fetched(ext, id)).status).toBe(404);
    expect(await readdir(join(ext.api.workspaceRoot, FILES_DIR))).toEqual([]);
});

test(`a player is handed the part of a file it asks for`, async () => {
    const { extension: ext } = await start();
    const id = await put(ext, `clip.mp4`, `0123456789`);
    await (await wrote(ext, { files: [id] })).text();
    const asked = async (range: string) => {
        const answer = await fetched(ext, id, KEY, { range });
        return [answer.status, answer.headers.get(`content-range`), await answer.text()];
    };
    expect(await asked(`bytes=0-1`)).toEqual([206, `bytes 0-1/10`, `01`]);
    expect(await asked(`bytes=7-`)).toEqual([206, `bytes 7-9/10`, `789`]);
    expect(await asked(`bytes=-3`)).toEqual([206, `bytes 7-9/10`, `789`]);
    expect(await asked(`bytes=4-400`)).toEqual([206, `bytes 4-9/10`, `456789`]);
    expect(await asked(`bytes=50-60`)).toEqual([200, null, `0123456789`]);
});

test(`a long log is told to the agent by its start and its end`, async () => {
    const { extension: ext, dispatched } = await start();
    const id = await put(ext, `long.log`, `ran here\n${`x`.repeat(200_000)}\nTypeError: undefined`);
    await (await wrote(ext, { content: `It broke`, files: [id] })).text();
    const [attached] = z.object({ attachments: z.array(z.object({ text: z.string() })) }).parse(dispatched[0]?.body[`extra`]).attachments;
    expect(attached?.text).toStartWith(`ran here`);
    expect(attached?.text).toEndWith(`TypeError: undefined`);
    expect(attached?.text.length).toBeLessThan(9_000);
});

test(`a part sent twice or out of turn is told where the file stands, and what never arrived whole goes with no message`, async () => {
    const { extension: ext } = await start();
    const { id } = Begun.parse(await (await begin(ext, { name: `a.txt`, size: 6 })).json());
    await part(ext, id, 0, `abc`);
    const twice = await part(ext, id, 0, `abc`);
    expect([twice.status, await twice.json()]).toEqual([409, expect.objectContaining({ code: `resume`, offset: 3 })]);
    const short = await wrote(ext, { files: [id] });
    expect([short.status, await short.json()]).toEqual([409, expect.objectContaining({ code: `gone` })]);
    expect((await part(ext, id, 3, `defghi`)).status).toBe(413);
    expect(await (await part(ext, id, 3, `def`)).json()).toMatchObject({ code: `gone` });
});

test(`what may be put down is counted: one file's size, how many wait for a message, and what a conversation sends in a day`, async () => {
    const { extension: ext } = await start();
    const heavy = await begin(ext, { name: `film.mp4`, size: FILE_BYTES_MAX + 1 });
    expect([heavy.status, await heavy.json()]).toEqual([413, expect.objectContaining({ code: `large` })]);
    const answers: unknown[] = [];
    for (let each = 0; each < 7; each += 1) {
        answers.push(await (await begin(ext, { name: `film.mp4`, size: FILE_BYTES_MAX })).json());
    }
    expect(answers.at(5)).toMatchObject({ id: expect.any(String) });
    expect(answers.at(6)).toMatchObject({ code: `today` });
});

test(`a check passed by a file stands for the message it is on, and for no other conversation`, async () => {
    const { extension: ext } = await start({ webchat: { antiBot: `pow` } });
    expect((await begin(ext, { name: `a.txt`, size: 1 })).status).toBe(403);
    const { id } = Begun.parse(await (await begin(ext, { name: `a.txt`, size: 1 }, `upload-proven`, { proofOfWork: { caller: `c1` } })).json());
    await part(ext, id, 0, `a`);
    expect((await wrote(ext, { files: [id] })).status).toBe(200);
    expect((await wrote(ext, { conversationId: `c2`, content: `hi` })).status).toBe(403);
});

test(`a message sent twice over a bad connection is filed once and starts one agent`, async () => {
    const { extension: ext, dispatched } = await start();
    const nonce = `nonce-0000001`;
    await (await wrote(ext, { content: `hi`, nonce })).text();
    expect(await (await wrote(ext, { content: `hi`, nonce })).text()).toBe(`event: seq\ndata: 1\n\nevent: done\ndata: \n\n`);
    expect(dispatched).toHaveLength(1);
    expect((await poll(ext)).replies).toHaveLength(2);
});

test(`a visitor who writes faster than anybody types is told when to come back, and others are not held up by them`, async () => {
    const { extension: ext } = await start({ webchat: { answeredBy: `person` } });
    for (let each = 0; each < 10; each += 1) {
        expect((await wrote(ext, { content: `spam` })).status).toBe(200);
    }
    const over = await wrote(ext, { content: `spam` });
    expect([over.status, await over.json()]).toEqual([429, expect.objectContaining({ code: `slow`, retryAfter: expect.any(Number) })]);
    expect((await wrote(ext, { conversationId: `c2`, content: `hello` })).status).toBe(200);
});

test(`past a dozen visitors answered at once a new one waits in their own page, and one already being answered does not`, async () => {
    const { promise: working, resolve: finish } = Promise.withResolvers<void>();
    const { extension: ext, dispatched } = await start({ working });
    const open: Response[] = [];
    for (let each = 0; each < 12; each += 1) {
        open.push(await wrote(ext, { conversationId: `v${each}`, content: `hi` }));
    }
    await waitFor(() => expect(dispatched).toHaveLength(12), SETTLES);
    const over = await wrote(ext, { conversationId: `late`, content: `hi` });
    expect([over.status, await over.json()]).toEqual([429, expect.objectContaining({ code: `busy`, retryAfter: 8 })]);
    open.push(await wrote(ext, { conversationId: `v0`, content: `and this` }));
    finish();
    await Promise.all(open.map((answer) => answer.text()));
    expect((await wrote(ext, { conversationId: `late`, content: `hi` })).status).toBe(200);
});

test(`reactions, quotes and new words reach the other side, by the count of changes a page already has`, async () => {
    const { extension: ext, dispatched } = await start({ webchat: { answeredBy: `person` } });
    await wrote(ext, { content: `Is the blue one bak?` });
    expect((await act(ext, { kind: `edit`, seq: 1, text: `Is the blue one back?` })).status).toBe(200);
    expect((await page(ext)).messages[0]).toMatchObject({ text: `Is the blue one back?`, edited: expect.any(Number) });
    await press(ext, `react`, { seq: 1, emoji: `👍`, on: true });
    await press(ext, `reply`, { text: `On Monday`, answers: 1 });

    const seen = await poll(ext, 1, 1);
    expect(seen.replies).toMatchObject([{ seq: 1, reactions: { team: [`👍`] } }, { seq: 2, text: `On Monday`, answers: 1 }]);
    expect(seen).toMatchObject({ rev: 2, read: 2 });
    expect((await poll(ext, 2, seen.rev)).replies).toEqual([]);
    // Answered, so its words stand.
    expect((await act(ext, { kind: `edit`, seq: 1, text: `Never mind` })).status).toBe(409);
    expect((await act(ext, { kind: `react`, seq: 2, emoji: `❤️`, on: true })).status).toBe(200);
    expect((await act(ext, { kind: `react`, seq: 2, emoji: `❤️`, on: true }, `another-browser-0002`)).status).toBe(403);
    expect((await page(ext)).messages[1]).toMatchObject({ reactions: { visitor: [`❤️`] } });
    await press(ext, `edit`, { seq: 2, text: `On Tuesday` });
    expect((await poll(ext, 2, seen.rev)).replies).toMatchObject([{ seq: 2, text: `On Tuesday` }]);

    await press(ext, `hand`);
    await (await wrote(ext, { content: `And that one?`, answers: 2 })).text();
    expect(dispatched.at(-1)?.body).toMatchObject({ content: `And that one?`, extra: { replyTo: { from: `person`, text: `On Tuesday` } } });
});

test(`each side sees the other writing, until they have written`, async () => {
    const { extension: ext } = await start({ webchat: { answeredBy: `person` } });
    await wrote(ext, { content: `hi` });
    const live = async () => (await ext.route(`visitors/${encodeURIComponent(ID)}/live`)).json();
    expect(await live()).toEqual({ writing: false });
    await act(ext, { kind: `writing` });
    expect(await live()).toEqual({ writing: true });
    await wrote(ext, { content: `still there?` });
    expect(await live()).toEqual({ writing: false });
    await ext.route(`visitors/${encodeURIComponent(ID)}/writing`, { method: `POST` });
    expect((await poll(ext)).typing).toBe(true);
    await press(ext, `reply`, { text: `Yes` });
    expect((await poll(ext)).typing).toBeUndefined();
});

test(`a reply carries files too, put down whole first`, async () => {
    const { extension: ext } = await start({ webchat: { answeredBy: `person` } });
    await wrote(ext, { content: `Do you have the invoice?` });
    const pdf = new Uint8Array(3 * 1024 * 1024).fill(7);
    const { id } = Begun.parse(await (await ext.route(`visitors/${encodeURIComponent(ID)}/files?name=invoice.pdf&type=application/pdf&size=${pdf.length}`, { method: `POST`, body: pdf })).json());
    expect((await press(ext, `reply`, { text: ``, files: [id] })).messages.at(-1)).toMatchObject({ from: `person`, text: ``, files: [{ id, name: `invoice.pdf`, size: pdf.length }] });
    expect(new Uint8Array(await (await fetched(ext, id)).arrayBuffer())).toEqual(pdf);
});

test(`the panel's script is a browser's to keep for good under the build the chat's settings name, and asked about under any other`, async () => {
    const extensionDir = await mkdtemp(join(tmpdir(), `visitor-chat-`));
    await mkdir(join(extensionDir, `dist`));
    await writeFile(join(extensionDir, `dist`, `panel.js`), `panel()`);
    const { extension: ext } = await start({ extensionDir });
    const { panel } = z.object({ panel: z.string() }).loose().parse(await (await ext.publicRoute(`chat/config`, {}, { origin: SHOP })).json());
    const named = await ext.publicRoute(`panel.js?v=${panel}`);
    expect([await named.text(), named.headers.get(`cache-control`)]).toEqual([`panel()`, `public, max-age=31536000, immutable`]);
    const other = await ext.publicRoute(`panel.js?v=older`);
    expect(other.headers.get(`cache-control`)).toBe(`no-cache`);
    expect((await ext.publicRoute(`panel.js`, { headers: { "if-none-match": other.headers.get(`etag`) ?? `` } })).status).toBe(304);
});
