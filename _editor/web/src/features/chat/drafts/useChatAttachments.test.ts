import { ref } from "vue";
import { resetSandboxScope } from "@intentic/extension-api";
import type { PendingAttachment } from "./useChatAttachments";

// Pins the paperclip's road in: every picked file is staged and sent up to its own place under the attachments tree,
// and the picker is emptied, so picking the same file again is still a pick. The bytes' own upload is stood in for.

const sandboxUpload = jest.fn<(route: string, body: Blob, options?: unknown) => Promise<void>>(async () => undefined);
jest.doMock("../../../client/sandbox/sandboxClient", () => ({ sandboxUpload, sandboxBlob: jest.fn() }));
const { useChatAttachments } = await import("./useChatAttachments");

// A file input's change as the browser dispatches it: the files picked, and the value naming the last of them.
const picked = (...names: string[]) => {
    const picker = { files: names.map((name) => new File([`bytes`], name, { type: `text/plain` })), value: `C:\\fakepath\\${names.at(-1)}` };
    return { picker, event: { target: picker } as unknown as Event };
};

it(`stages every picked file for upload and empties the picker`, () => {
    const attachments = ref<PendingAttachment[]>([]);
    const staging = useChatAttachments({ attachments, reachable: ref(true), connected: ref(true), at: ref(`box-2`) });
    const { picker, event } = picked(`notes.txt`, `todo.txt`);

    staging.onPick(event);

    expect(attachments.value.map((attachment) => [attachment.name, attachment.status])).toEqual([
        [`notes.txt`, `uploading`],
        [`todo.txt`, `uploading`],
    ]);
    expect(sandboxUpload.mock.calls.map(([route]) => route)).toEqual(
        attachments.value.map((attachment) => `/workspace/upload?path=${encodeURIComponent(attachment.path)}`),
    );
    expect(picker.value).toBe(``);
});

it(`stages nothing with no daemon to hold the bytes, and still empties the picker`, () => {
    const attachments = ref<PendingAttachment[]>([]);
    const staging = useChatAttachments({ attachments, reachable: ref(false), connected: ref(true), at: ref(undefined) });
    const { picker, event } = picked(`notes.txt`);

    staging.onPick(event);

    expect(attachments.value).toEqual([]);
    expect(picker.value).toBe(``);
});

// An object URL keeps its bytes until it is revoked. Once the file is on the sandbox's disk the message can be drawn from
// there, so the window's own copy is let go under the picture cache's budget, ninety-six megabytes.
describe(`a sent picture's own bytes`, () => {
    const landing = (at: string | undefined) => {
        let made = 0;
        globalThis.URL.createObjectURL = jest.fn(() => `blob:sent-${(made += 1)}`);
        const revoked: string[] = [];
        globalThis.URL.revokeObjectURL = jest.fn((url: string) => void revoked.push(url));
        let now = 0;
        jest.spyOn(performance, `now`).mockImplementation(() => now);
        const attachments = ref<PendingAttachment[]>([]);
        const staging = useChatAttachments({ attachments, reachable: ref(true), connected: ref(true), at: ref(at) });
        return {
            attachments,
            staging,
            revoked,
            // Forty megabytes each, ten minutes apart, and sent: the composer is empty again once each has landed.
            send: async (): Promise<void> => {
                now += 10 * 60_000;
                staging.attach(new File([new Uint8Array(40 * 1024 * 1024)], `shot.png`, { type: `image/png` }));
                await new Promise((resolve) => setTimeout(resolve));
                expect(attachments.value.map(({ status }) => status)).toEqual([`done`]);
                attachments.value = [];
            },
        };
    };
    afterEach(() => {
        document.body.replaceChildren();
        resetSandboxScope();
        jest.restoreAllMocks();
    });

    it(`goes once nothing shows it and the pictures held are past their budget`, async () => {
        const { send, revoked } = landing(undefined);
        await send();
        const shown = document.createElement(`img`);
        shown.src = `blob:sent-1`;
        document.body.append(shown);
        await send();
        expect(revoked).toEqual([]);

        await send();
        expect(revoked).toEqual([`blob:sent-2`]);
    });

    it(`stays for a file on another sandbox, which this one's daemon could not give back`, async () => {
        const { send, revoked } = landing(`box-2`);
        await send();
        await send();
        await send();
        expect(revoked).toEqual([]);
    });

    it(`goes at once where its upload lands after the sandbox changed`, async () => {
        const { staging, revoked } = landing(undefined);
        staging.attach(new File([`x`], `shot.png`, { type: `image/png` }));
        resetSandboxScope();
        await new Promise((resolve) => setTimeout(resolve));
        expect(revoked).toEqual([`blob:sent-1`]);
    });
});
