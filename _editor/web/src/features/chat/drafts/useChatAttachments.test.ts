import { resetSandboxScope } from "@intentic/extension-api";
import { ref } from "vue";
import type { PendingAttachment } from "./useChatAttachments";

const sandboxUpload = jest.fn<(route: string, body: Blob, options?: unknown) => Promise<void>>(async () => undefined);
jest.doMock("../../../client/sandbox/sandboxClient", () => ({ sandboxUpload, sandboxBlob: jest.fn() }));
const { useChatAttachments } = await import("./useChatAttachments");
const { sandboxIs } = await import("../../../testing/sandboxAnswering");

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));
const composer = (at?: string) => {
    const attachments = ref<PendingAttachment[]>([]);
    return { attachments, ...useChatAttachments({ attachments, connected: ref(true), at: ref(at) }) };
};
const uploaded = (): readonly string[] => sandboxUpload.mock.calls.map(([route]) => route);
const placesOf = (staged: readonly PendingAttachment[]): readonly string[] => staged.map(({ path }) => `/workspace/upload?path=${encodeURIComponent(path)}`);

afterEach(() => {
    sandboxIs(`idle`);
    sandboxUpload.mockClear();
});

// The picker is emptied, so picking the same file again is still a pick.
it(`uploads every picked file to a place of its own, and empties the picker`, () => {
    const { attachments, onPick } = composer();
    const picker = { files: [`notes.txt`, `todo.txt`].map((name) => new File([`bytes`], name)), value: `C:\\fakepath\\todo.txt` };
    onPick({ target: picker } as unknown as Event);
    expect([attachments.value.map(({ name }) => name), picker.value]).toEqual([[`notes.txt`, `todo.txt`], ``]);
    expect(uploaded()).toEqual(placesOf(attachments.value));
});

it(`stages a file while the sandbox is away, and sends its bytes once it answers, unless it was taken off meanwhile`, async () => {
    sandboxIs(`away`);
    const { attachments, attach, remove } = composer();
    attach(new File([`bytes`], `notes.txt`));
    attach(new File([`bytes`], `dropped.txt`));
    expect(attachments.value.map(({ name, status }) => [name, status])).toEqual([[`notes.txt`, `uploading`], [`dropped.txt`, `uploading`]]);
    remove(attachments.value[1]!);
    await settle();
    expect(uploaded()).toEqual([]);
    sandboxIs(`online`);
    await settle();
    expect(uploaded()).toEqual(placesOf(attachments.value));
    expect(attachments.value.map(({ name, status }) => [name, status])).toEqual([[`notes.txt`, `done`]]);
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
