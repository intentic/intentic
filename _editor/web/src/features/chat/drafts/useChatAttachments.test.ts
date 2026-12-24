import { resetSandboxScope } from "@intentic/extension-api";
import { ref } from "vue";
import type { PendingAttachment } from "./useChatAttachments";

const sandboxUpload = jest.fn<(route: string, body: Blob, options?: unknown) => Promise<void>>(async () => undefined);
jest.doMock("../../../client/sandbox/sandboxClient", () => ({ sandboxUpload, sandboxBlob: jest.fn() }));
const { useChatAttachments } = await import("./useChatAttachments");

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));
const composer = (at?: string, reachable = true) => {
    const attachments = ref<PendingAttachment[]>([]);
    return { attachments, ...useChatAttachments({ attachments, reachable: ref(reachable), connected: ref(true), at: ref(at) }) };
};

// The picker is emptied, so picking the same file again is still a pick.
it.each([
    [`uploads every picked file to a place of its own`, true, [`notes.txt`, `todo.txt`]],
    [`stages nothing with no daemon to hold the bytes`, false, []],
])(`%s, and empties the picker`, (_name, reachable, staged) => {
    sandboxUpload.mockClear();
    const { attachments, onPick } = composer(undefined, reachable);
    const picker = { files: [`notes.txt`, `todo.txt`].map((name) => new File([`bytes`], name)), value: `C:\\fakepath\\todo.txt` };
    onPick({ target: picker } as unknown as Event);
    expect([attachments.value.map(({ name }) => name), picker.value]).toEqual([staged, ``]);
    expect(sandboxUpload.mock.calls.map(([route]) => route)).toEqual(attachments.value.map(({ path }) => `/workspace/upload?path=${encodeURIComponent(path)}`));
});

// An object URL keeps its bytes until it is revoked. Once the file is on the sandbox's disk the message can be drawn from
// there, so the window's own copy is let go under the picture cache's budget, ninety-six megabytes.
describe(`a sent picture's own bytes`, () => {
    let revoked: string[] = [];
    let now = 0;
    beforeEach(() => {
        let made = 0;
        revoked = [];
        URL.createObjectURL = () => `blob:sent-${(made += 1)}`;
        URL.revokeObjectURL = (url) => void revoked.push(url);
        jest.spyOn(performance, `now`).mockImplementation(() => now);
    });
    afterEach(() => {
        document.body.replaceChildren();
        resetSandboxScope();
        jest.restoreAllMocks();
    });
    // Forty megabytes, ten minutes after the last one, and sent: the composer is empty again once it has landed.
    const send = async ({ attach, attachments }: ReturnType<typeof composer>): Promise<void> => {
        now += 600_000;
        attach(new File([new Uint8Array(40 * 1024 * 1024)], `shot.png`, { type: `image/png` }));
        await settle();
        attachments.value = [];
    };

    it(`goes once nothing shows it and the pictures held are past their budget`, async () => {
        const chat = composer();
        await send(chat);
        document.body.innerHTML = `<img src="blob:sent-1">`;
        await send(chat);
        expect(revoked).toEqual([]);
        await send(chat);
        expect(revoked).toEqual([`blob:sent-2`]);
    });

    it(`stays for a file on another sandbox, which this one's daemon could not give back`, async () => {
        const chat = composer(`box-2`);
        await send(chat);
        await send(chat);
        await send(chat);
        expect(revoked).toEqual([]);
    });

    it(`goes at once where its upload lands after the sandbox changed`, async () => {
        composer().attach(new File([`x`], `shot.png`, { type: `image/png` }));
        resetSandboxScope();
        await settle();
        expect(revoked).toEqual([`blob:sent-1`]);
    });
});
