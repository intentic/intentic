import { SandboxHttpError } from "../../../../../client/sandbox/sandboxHttpError";

// What an app may have done for it, as it leaves the page: in its conversation's copy, and at a site with nothing of its
// reader's.

const readFileWindow = jest.fn(async (_path: string, _opts?: object): Promise<object> => ({ present: true, content: `41`, bytes: 2, size: 2 }));
const sandboxRaw = jest.fn(async (_key: string, _call?: object): Promise<object> => ({ ok: true }));
jest.doMock("../../../../../models/workspace/files/fileWindow", () => ({ readFileWindow }));
jest.doMock("../../../../../client/sandbox/sandboxRaw", () => ({ sandboxRaw }));
const { appDoors } = await import("./appDoors");

const { signal } = new AbortController();
const does = appDoors(() => ({ agent: `c1` }));

it(`reads a file whole or not at all, and writes in the conversation's copy`, async () => {
    expect(await does({ id: `a`, read: `reports/may.csv` }, signal)).toEqual({ text: `41` });
    expect(readFileWindow).toHaveBeenLastCalledWith(`reports/may.csv`, { scope: { agent: `c1` }, signal });
    readFileWindow.mockResolvedValueOnce({ present: false });
    expect(await does({ id: `a`, read: `reports/june.csv` }, signal)).toEqual({ why: `missing` });
    readFileWindow.mockResolvedValueOnce({ present: true, content: `4`, bytes: 1, size: 2 });
    expect(await does({ id: `a`, read: `reports/may.csv` }, signal)).toEqual({ why: `failed` });

    expect(await does({ id: `b`, write: `reports/out.txt`, text: `42` }, signal)).toEqual({ text: `` });
    expect(sandboxRaw).toHaveBeenLastCalledWith(`POST /workspace/upload`, { query: { path: `reports/out.txt`, agent: `c1` }, input: `42`, signal });
    sandboxRaw.mockRejectedValueOnce(new SandboxHttpError(403, `no`));
    expect(await does({ id: `b`, write: `reports/out.txt`, text: `42` }, signal)).toEqual({ why: `failed` });
});

it(`asks a site with nothing of its reader's, and follows it nowhere else`, async () => {
    const asked = jest.spyOn(globalThis, `fetch`).mockImplementation((async () => new Response(`{"ok":true}`)) as unknown as typeof fetch);
    try {
        expect(await does({ id: `c`, post: `https://api.example.com/runs`, body: `{}` }, signal)).toEqual({ text: `{"ok":true}` });
        expect(asked).toHaveBeenCalledWith(`https://api.example.com/runs`, {
            method: `POST`,
            body: `{}`,
            headers: { "content-type": `application/json` },
            signal,
            credentials: `omit`,
            referrerPolicy: `no-referrer`,
            redirect: `error`,
            cache: `no-store`,
        });
        asked.mockImplementation((async () => new Response(new Uint8Array(4 * 1024 * 1024 + 1))) as unknown as typeof fetch);
        expect(await does({ id: `c`, get: `https://api.example.com/all` }, signal)).toEqual({ why: `failed` });
    } finally {
        asked.mockRestore();
    }
});
