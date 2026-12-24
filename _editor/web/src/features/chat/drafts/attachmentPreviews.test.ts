import { ref } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";

const blob = jest.fn<(path: string) => Promise<Blob>>();
jest.doMock("../../../client/sandbox/sandboxClient", () => ({ sandboxBlob: blob }));
jest.doMock("../../../client/endpoint/useEndpoint", () => ({ useEndpoint: () => ({ daemonBase: ref(`https://sandbox-1.example`) }) }));

const { attachmentAudio, attachmentPreview, forgetMedia, rememberMedia } = await import("./attachmentPreviews");

// Which element an attachment's bytes go to, and when they are asked for at all. The retries through a sandbox's boot,
// and what counts as a refusal, are lazyByPath's.
const looks = (path: string) => ({ image: attachmentPreview(path), audio: attachmentAudio(path) });
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));
let fetched = 0;

beforeEach(() => {
    blob.mockReset();
    blob.mockResolvedValue(new Blob([`x`]));
    URL.createObjectURL = () => `blob:fetched-${(fetched += 1)}`;
});

// A sound handed to an `<img>` would draw a broken picture, and a picture to a player nothing.
it.each([
    [`a/shot.png`, { image: expect.any(String), audio: undefined }, 1],
    [`a/voice.m4a`, { image: undefined, audio: expect.any(String) }, 1],
    [`a/notes.pdf`, { image: undefined, audio: undefined }, 0],
] as const)(`fetches %s once, for the one element that draws it`, async (path, drawn, asked) => {
    expect(looks(path)).toEqual({ image: undefined, audio: undefined });
    looks(path);
    await settle();
    expect(looks(path)).toEqual(drawn);
    expect(blob).toHaveBeenCalledTimes(asked);
});

// The composer types staged bytes by MIME, so a `.bin` the browser called audio/* still plays. Its URL is revoked on
// removal, and the cache must drop it too or hand out a dead one.
it(`draws a staged file from its own bytes, by its own kind, until its chip is removed`, async () => {
    rememberMedia(`b/clip.bin`, `audio`, `blob:recorded`);
    rememberMedia(`b/shot.png`, `image`, `blob:pasted`);
    expect([looks(`b/clip.bin`), looks(`b/shot.png`)]).toEqual([{ image: undefined, audio: `blob:recorded` }, { image: `blob:pasted`, audio: undefined }]);
    expect(blob).not.toHaveBeenCalled();
    forgetMedia(`b/shot.png`);
    expect(attachmentPreview(`b/shot.png`)).toBeUndefined();
    await settle();
    expect(attachmentPreview(`b/shot.png`)).toMatch(/^blob:fetched/u);
});

it(`asks again for a path that was refused before its bytes existed, once it is forgotten`, async () => {
    blob.mockRejectedValueOnce(new SandboxHttpError(404, `Not found`));
    attachmentPreview(`c/shot.png`);
    await settle();
    expect(attachmentPreview(`c/shot.png`)).toBeUndefined();
    expect(blob).toHaveBeenCalledTimes(1);
    forgetMedia(`c/shot.png`);
    attachmentPreview(`c/shot.png`);
    await settle();
    expect(attachmentPreview(`c/shot.png`)).toMatch(/^blob:fetched/u);
});
