import type { WorkspaceFile } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { ref } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";

const readWindow = jest.fn<(path: string, opts?: { offset?: number; limit?: number }) => Promise<WorkspaceFile>>();
jest.doMock("../../../models/workspace/files/fileWindow", () => ({ readFileWindow: readWindow }));
jest.doMock("../../../client/endpoint/useEndpoint", () => ({ useEndpoint: () => ({ daemonBase: ref(`https://sandbox-1.example`) }) }));

const { attachmentQuickLook } = await import("./attachmentQuickLooks");

// The two reads behind a file chip: never the same bytes twice, never a second request for a file the first finished,
// never lines drawn from bytes that are not text.

let counter = 0;
/** The chip's look at a file these windows serve, head first, and the windows asked for. */
const look = async (windows: readonly WorkspaceFile[], extension = `log`) => {
    readWindow.mockReset();
    windows.forEach((window) => readWindow.mockResolvedValueOnce(window));
    readWindow.mockRejectedValue(new SandboxHttpError(400, `no more windows here`));
    const path = `attachments/u${++counter}/run.${extension}`;
    expect(attachmentQuickLook(path)).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve));
    return { look: attachmentQuickLook(path), asked: readWindow.mock.calls.map(([, window]) => window) };
};
const served = (content: string, size = content.length): WorkspaceFile => ({ present: true, path: `x`, content, size, offset: 0, bytes: content.length, shared: true });

it.each([
    [`only what the head missed`, 8_200, 8],
    [`no more than a window of a big file`, 4_000_000, 8_192],
])(`reads the head, then %s, showing neither end's cut line`, async (_name, size, tail) => {
    const head = `${`head line\n`.repeat(819)}pa`;
    expect(await look([served(head, size), served(`t\ngave up`, size)])).toEqual({
        look: expect.objectContaining({ present: true, size, head: head.slice(0, -3), tail: `gave up`, binary: false }),
        asked: [{ limit: 8_192 }, { offset: -tail, limit: tail }],
    });
});

it.each([
    [`a file the head finished`, served(`one\ntwo`), { head: `one\ntwo`, binary: false }],
    [`bytes that aren't text`, served(`PK\u0000\u0000`, 900_000), { head: ``, binary: true }],
    [`an attachment that is gone`, { present: false, path: `x` } as const, { present: false }],
])(`spends one read on %s`, async (_name, window, expected) => {
    const { look: seen, asked } = await look([window]);
    expect(seen).toMatchObject(expected);
    expect(seen?.tail).toBeUndefined();
    expect(asked).toHaveLength(1);
});

it(`reads nothing of a picture or a sound, which draw themselves`, async () => {
    expect((await look([], `png`)).asked).toEqual([]);
    expect((await look([], `m4a`)).asked).toEqual([]);
});
