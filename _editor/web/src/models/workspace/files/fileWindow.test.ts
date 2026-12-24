import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";

const file = jest.fn();
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: { workspace: { file } } }));

const { readFileWindow, warmFileWindow } = await import("./fileWindow");
const { markWorkspaceChanged } = await import("../changes/useWorkspaceLive");

beforeEach(() => {
    resetSandboxScope();
    file.mockReset();
    file.mockImplementation(({ path }: { path: string }) => Promise.resolve({ present: true, path, content: `read ${file.mock.calls.length}` }));
});

it(`hands the open the read already made for it, once, and asks again for any other`, async () => {
    warmFileWindow(`a.ts`);
    warmFileWindow(`a.ts`);
    expect(await readFileWindow(`a.ts`)).toMatchObject({ content: `read 1` });
    expect(await readFileWindow(`a.ts`)).toMatchObject({ content: `read 2` });
    warmFileWindow(`a.ts`);
    expect(await readFileWindow(`a.ts`, { offset: 10 })).toMatchObject({ content: `read 4` });
    expect(await readFileWindow(`b.ts`)).toMatchObject({ path: `b.ts` });
});

it(`never answers with a file as it was before a change, nor with another sandbox's`, async () => {
    warmFileWindow(`a.ts`);
    markWorkspaceChanged([`a.ts`]);
    expect(await readFileWindow(`a.ts`)).toMatchObject({ content: `read 2` });
    warmFileWindow(`a.ts`);
    resetSandboxScope();
    expect(await readFileWindow(`a.ts`)).toMatchObject({ content: `read 4` });
});

it(`reads again where the read ahead failed, and gives it up with the open that took it`, async () => {
    file.mockImplementationOnce(() => Promise.reject(new Error(`a blip`)));
    warmFileWindow(`a.ts`);
    expect(await readFileWindow(`a.ts`)).toMatchObject({ content: `read 2` });

    warmFileWindow(`a.ts`);
    const opening = new AbortController();
    void readFileWindow(`a.ts`, { signal: opening.signal });
    opening.abort();
    expect(file.mock.calls.at(-1)?.[1].signal.aborted).toBe(true);
});
