import { stubGlobal } from "@intentic/testing/bun";
import type { WebchatMessage } from "@intentic/sandbox-contract/schemas/automations";
import { EmbedError } from "@intentic/sandbox-contract/embed";
import { fetchPending, sendMessage } from "./transport.js";

const ENDPOINT = { base: "https://sandbox-abc.example", automationId: "support" };
const MESSAGE: WebchatMessage = { conversationId: "v-1", content: "hello" };

// A body that hands its bytes over in exactly the chunks given, so a test can put the split anywhere.
const bodyOf = (chunks: string[], end: `close` | `error` = `close`): ReadableStream<Uint8Array> => {
    const encoder = new TextEncoder();
    const left = [...chunks];
    return new ReadableStream<Uint8Array>({
        pull(controller) {
            const chunk = left.shift();
            if (chunk !== undefined) {
                controller.enqueue(encoder.encode(chunk));
            } else if (end === `close`) {
                controller.close();
            } else {
                controller.error(new TypeError(`network error`));
            }
        },
    });
};

const collect = async (chunks: string[], end?: `close` | `error`): Promise<{ text: string; pending: string[]; failed: string[]; seqs: number[]; cut: boolean }> => {
    stubGlobal(
        `fetch`,
        jest.fn(async () => new Response(bodyOf(chunks, end), { status: 200 })),
    );
    let text = ``;
    const pending: string[] = [];
    const failed: string[] = [];
    const seqs: number[] = [];
    let cut = false;
    await sendMessage(ENDPOINT, MESSAGE, {
        seq: (seq) => seqs.push(seq),
        delta: (part) => (text += part),
        pending: (notice) => pending.push(notice),
        failed: (notice) => failed.push(notice),
        cut: () => (cut = true),
    });
    return { text, pending, failed, seqs, cut };
};

const PLAIN = { text: ``, pending: [], failed: [], seqs: [], cut: false };

test.each([
    [`keeps everything past the single framing space`, [`event: delta\ndata:   indented\n\nevent: done\ndata: \n\n`], `  indented`],
    [`rejoins a payload sent as one data line per line`, [`event: delta\ndata: a\ndata: \ndata: b\n\nevent: done\ndata: \n\n`], `a\n\nb`],
    [`skips a keepalive comment`, [`: keepalive\n\nevent: delta\ndata: hi\n\nevent: done\ndata: \n\n`], `hi`],
    [`takes a proxy's \\r\\n, split across chunks included`, [`event: delta\r\ndata: one\r\n\r`, `\nevent: done\r\ndata: \r\n\r\n`], `one`],
    [`reassembles deltas split mid-frame`, [`event: delta\ndata: Hel`, `lo the`, `re\n\nevent: delta\ndata:  world\n\nevent: done\ndata: \n\n`], `Hello there world`],
])(`%s`, async (_name, chunks, text) => {
    expect(await collect(chunks)).toEqual({ ...PLAIN, text });
});

test(`a held message and a failed turn each reach the visitor as such, with no text invented for them`, async () => {
    expect(await collect([`event: pending\ndata: A human will review it.\n\nevent: done\ndata: \n\n`])).toEqual({ ...PLAIN, pending: [`A human will review it.`] });
    expect(await collect([`event: error\ndata: Sorry.\n\nevent: done\ndata: \n\n`])).toEqual({ ...PLAIN, failed: [`Sorry.`] });
    expect(await collect([`event: seq\ndata: 3\n\nevent: delta\ndata: hi\n\nevent: seq\ndata: 4\n\nevent: done\ndata: \n\n`])).toEqual({ ...PLAIN, text: `hi`, seqs: [3, 4] });
});

test.each([`close`, `error`] as const)(`an answer cut off by a stream that ends in %s keeps what arrived, and is told apart from one that failed`, async (end) => {
    expect(await collect([`event: delta\ndata: partial\n\n`], end)).toEqual({ ...PLAIN, text: `partial`, cut: true });
});

const SILENT = { seq: () => undefined, delta: () => undefined, pending: () => undefined, failed: () => undefined, cut: () => undefined };
const VISITOR = { conversationId: `v 1/2`, key: `browser-secret-0001` };

test.each([
    [`the server's own sentence`, JSON.stringify({ error: `origin not allowed` }), 403, `origin not allowed`],
    [`its status when the body says nothing`, `<html>502</html>`, 502, expect.stringContaining(`502`)],
])(`a refused message or poll carries %s`, async (_name, body, status, message) => {
    stubGlobal(
        `fetch`,
        jest.fn(async () => new Response(body, { status })),
    );
    for (const call of [sendMessage(ENDPOINT, MESSAGE, SILENT), fetchPending(ENDPOINT, VISITOR, 0, 0)]) {
        const error = await call.catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(EmbedError);
        expect(error).toMatchObject({ status, message });
    }
});

test(`the poll names the visitor's thread and its cursor, so one browser never collects another's replies`, async () => {
    const urls: string[] = [];
    stubGlobal(
        `fetch`,
        jest.fn(async (url: string) => {
            urls.push(url);
            return new Response(JSON.stringify({ replies: [{ seq: 3, at: 1, text: `a person wrote back`, from: `person` }], cursor: 3 }), { status: 200 });
        }),
    );
    const pending = await fetchPending(ENDPOINT, VISITOR, 2, 5);
    expect(pending.replies).toEqual([{ seq: 3, at: 1, text: `a person wrote back`, from: `person` }]);
    expect(pending.cursor).toBe(3);
    // The conversation id is a stored value, not a literal: an unescaped one would address a different thread.
    expect(urls).toEqual([`https://sandbox-abc.example/door/intentic.visitor-chat/support/messages?conversation=v%201%2F2&visitor=browser-secret-0001&after=2&rev=5`]);
});

test(`a message goes to the chat's door, and one carrying a proof of work to the route that checks it, in its headers`, async () => {
    const calls: { url: string; pow: string | null; caller: string | null; body: string }[] = [];
    stubGlobal(
        `fetch`,
        jest.fn(async (url: string, init: RequestInit) => {
            const headers = new Headers(init.headers);
            calls.push({ url, pow: headers.get(`x-intentic-pow`), caller: headers.get(`x-intentic-pow-caller`), body: String(init.body) });
            return new Response(bodyOf([`event: done\ndata: \n\n`]), { status: 200 });
        }),
    );
    await sendMessage(ENDPOINT, MESSAGE, SILENT);
    await sendMessage(ENDPOINT, { ...MESSAGE, powNonce: `salt:42` }, SILENT);
    expect(calls).toEqual([
        { url: `https://sandbox-abc.example/door/intentic.visitor-chat/support/message`, pow: null, caller: null, body: JSON.stringify(MESSAGE) },
        { url: `https://sandbox-abc.example/door/intentic.visitor-chat/support/proven`, pow: `salt:42`, caller: `v-1`, body: JSON.stringify(MESSAGE) },
    ]);
});
