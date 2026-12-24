import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";

const arrive = jest.fn();
jest.doMock("./localHandoffArrival", () => ({ startLocalHandoff: arrive }));

const { HANDOFF_KEY, HANDOFF_STALE_MS, handoffWaiting, keepHandoff, parseHandoff, receiveHandoff, takeHandoff } = await import("./localHandoff");

// A file on the reader's own computer, handed over on a link anyone can write: only the app's own file server, only a
// plain name, its bearer out of the address at once, and brought in once.
const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), `utf8`).toString(`base64url`);
const FILE = `http://127.0.0.1:47123/workspace/raw?path=Reports%2FQ3.docx`;
const handoff = { url: FILE, token: `aB3_-`.repeat(8), name: `Q3.docx` };
const signedIn = (): boolean => true;
// The arrival is a chunk of its own, imported as it starts.
const arrivals = async (): Promise<number> => {
    await new Promise((resolve) => setTimeout(resolve));
    return arrive.mock.calls.length;
};
const at = (path: string, query: Record<string, string> = {}) => ({ path, query, hash: `` });

beforeEach(() => {
    sessionStorage.clear();
    arrive.mockClear();
    window.__INTENTIC_LOCAL__ = undefined;
});

it(`reads the file, its bearer and its name in any script, padded or not`, () => {
    expect(parseHandoff(encode(handoff))).toEqual(handoff);
    const named = { ...handoff, url: `http://127.0.0.1:9/workspace/raw?path=a`, name: `Zażółć gęślą.xlsx` };
    const padded = Buffer.from(JSON.stringify(named), `utf8`).toString(`base64`).replaceAll(`+`, `-`).replaceAll(`/`, `_`);
    expect(padded.endsWith(`=`)).toBe(true);
    expect(parseHandoff(padded)).toEqual(named);
    for (const edge of [{ token: `a`.repeat(32) }, { token: `a`.repeat(128) }, { name: `a`.repeat(255) }]) {
        expect(parseHandoff(encode({ ...handoff, ...edge }))).toEqual({ ...handoff, ...edge });
    }
});

it.each([
    ...[
        `http://localhost:47123/workspace/raw?path=a`,
        `http://127.0.0.1:47123/workspace/tree`,
        `https://127.0.0.1:47123/workspace/raw?path=a`,
        `http://example.com/workspace/raw?path=a`,
        `http://127.0.0.2:47123/workspace/raw?path=a`,
        `http://[::1]:47123/workspace/raw?path=a`,
        `http://user:secret@127.0.0.1:47123/workspace/raw?path=a`,
        `file:///etc/passwd`,
        `not a url`,
    ].map((url) => ({ url })),
    ...[`a`.repeat(31), `a`.repeat(129), `${`a`.repeat(40)}+`, ``].map((token) => ({ token })),
    ...[``, `.`, `..`, `../Q3.docx`, `Reports\\Q3.docx`, `Q3\u0000.docx`, `Q3\n.docx`, `a`.repeat(256), undefined].map((name) => ({ name })),
])(`takes nothing off a link with %j`, (wrong) => {
    expect(parseHandoff(encode({ ...handoff, ...wrong }))).toBeUndefined();
});

it.each([`!!!`, Buffer.from(`not json`).toString(`base64url`), encode([handoff]), ``])(`reads nothing out of %s`, (raw) => {
    expect(parseHandoff(raw)).toBeUndefined();
});

it(`hands a kept one over once while it is fresh, and drops a stale or unreadable one`, () => {
    keepHandoff(handoff, 1_000);
    expect(handoffWaiting(1_000 + HANDOFF_STALE_MS)).toBe(true);
    expect([takeHandoff(1_000 + HANDOFF_STALE_MS), takeHandoff(1_000)]).toEqual([handoff, undefined]);
    keepHandoff(handoff, 1_000);
    expect([handoffWaiting(1_001 + HANDOFF_STALE_MS), takeHandoff(1_001 + HANDOFF_STALE_MS)]).toEqual([false, undefined]);
    expect(sessionStorage.getItem(HANDOFF_KEY)).toBeNull();
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ ...handoff, url: `https://example.com/x`, at: 1_000 }));
    expect(takeHandoff(1_000)).toBeUndefined();
});

it(`keeps a handoff and takes it out of the address, every other key riding along`, async () => {
    const to = { path: `/workspace`, query: { handoff: encode(handoff), sandbox: `box-2` }, hash: `#top` };
    expect(receiveHandoff(to, signedIn)).toEqual({ path: `/workspace`, query: { sandbox: `box-2` }, hash: `#top`, replace: true });
    expect([takeHandoff(), await arrivals()]).toEqual([handoff, 1]);
    expect(receiveHandoff(at(`/`, { handoff: `!!!` }), signedIn)).toEqual({ ...at(`/`), replace: true });
    expect([handoffWaiting(), await arrivals()]).toEqual([false, 1]);
});

// The desktop sign-in's own `handoff` was once taken off its landing, and no desktop sign-in could finish.
const LANDING = at(`/desktop-auth/complete`, { handoff: `cm1row0id`, verifier: `v`.repeat(64) });

it(`leaves alone a plain navigation, the desktop sign-in's landing, and a local window`, async () => {
    expect([receiveHandoff(at(`/workspace`, { sandbox: `box-2` }), signedIn), receiveHandoff(LANDING, signedIn)]).toEqual([true, true]);
    window.__INTENTIC_LOCAL__ = { daemonUrl: `http://127.0.0.1:4100`, token: `t`, id: `f`, name: `notes`, path: `/home/me/notes` };
    expect(receiveHandoff(at(`/local`, { handoff: encode(handoff) }), signedIn)).toBe(true);
    expect([handoffWaiting(), await arrivals()]).toEqual([false, 0]);
});

it(`looks once, on the first navigation past a sign-in, for a handoff kept before a reload`, async () => {
    const reloaded = await freshImport<typeof import("./localHandoff")>(`./localHandoff`, import.meta.url);
    reloaded.keepHandoff(handoff);
    reloaded.receiveHandoff(LANDING, signedIn);
    expect(await arrivals()).toBe(0);
    reloaded.receiveHandoff(at(`/`), signedIn);
    reloaded.receiveHandoff(at(`/chat`), signedIn);
    expect(await arrivals()).toBe(1);
});
