// What the timeline draws of a message's picture: the daemon's smaller one, or the file where there is none or no use for one.
import { resetSandboxScope } from "@intentic/extension-api";
import { waitFor } from "@intentic/testing/bun";
import { nextTick } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { messageFilesApi } from "../messageFilesApi";
import type { MessageFile } from "./messageFiles";
import { keepStills } from "./messageStills";

const blob = jest.fn<(path: string, init?: RequestInit) => Promise<Blob>>();
const missing = new Set<string>();
const mediaTicket = jest.fn(async () => ({ ticket: `pass-1` }));
const daemon = messageFilesApi({ blob, supports: (route) => !missing.has(route), mediaTicket, base: () => `https://sandbox-1.example` });
const stills = keepStills(daemon);

const POSTER: MessageFile = { name: `poster.png`, size: 5_000_000 };
const CLIP: MessageFile = { name: `clip.mp4`, size: 2_000_000 };
const PICTURE = `/s2s/messages/m1/pictures/poster.png`;
const FILE = `/s2s/messages/m1/files/poster.png`;

const routes = (): string[] => blob.mock.calls.map(([route]) => route);
const answering = (answers: Readonly<Record<string, Blob | number>>): void => {
    blob.mockImplementation(async (route) => {
        const answer = answers[route] ?? 404;
        if (typeof answer === `number`) {
            throw new SandboxHttpError(answer, `Request failed (${answer}).`);
        }
        return answer;
    });
};
// The still a file comes to, once it has.
const comes = async (file: MessageFile) => {
    stills.get(`m1`, file);
    await waitFor(() => expect(stills.held(`m1`, file)).toMatchObject({ whole: expect.any(Boolean) }));
    return stills.held(`m1`, file);
};

let made: Blob[] = [];
beforeEach(() => {
    made = [];
    globalThis.URL.createObjectURL = jest.fn((each: Blob) => {
        made.push(each);
        return `blob:${made.length}`;
    });
    globalThis.URL.revokeObjectURL = jest.fn();
});
afterEach(() => {
    resetSandboxScope();
    blob.mockReset();
    missing.clear();
});

it(`draws the daemon's smaller picture, asked for once and in the encodings this window draws`, async () => {
    answering({ [PICTURE]: new Blob([`small`]) });
    expect(stills.held(`m1`, POSTER)).toBeUndefined();
    expect(blob).not.toHaveBeenCalled();
    expect(await comes(POSTER)).toEqual({ url: `blob:1`, whole: false });
    stills.get(`m1`, POSTER);
    await nextTick();
    expect(routes()).toEqual([PICTURE]);
    expect(new Headers(blob.mock.calls[0]?.[1]?.headers).get(`accept`)).toBe(`image/webp`);
});

it(`draws the file, typed by its name, where the daemon has nothing smaller or is older than the route`, async () => {
    answering({ [PICTURE]: 415, [FILE]: new Blob([`whole`]) });
    expect(await comes(POSTER)).toEqual({ url: `blob:1`, whole: true });
    expect(made[0]?.type).toBe(`image/png`);
    expect(routes()).toEqual([PICTURE, FILE]);

    resetSandboxScope();
    blob.mockClear();
    missing.add(`GET /s2s/messages/{id}/pictures/{name}`);
    expect(await comes(POSTER)).toMatchObject({ whole: true });
    expect(routes()).toEqual([FILE]);
});

it(`asks for no smaller picture of a small file, a drawing or one that moves`, async () => {
    const files: MessageFile[] = [
        { name: `dot.png`, size: 900 },
        { name: `logo.svg`, size: 90_000 },
        { name: `loop.gif`, size: 900_000 },
    ];
    answering(Object.fromEntries(files.map(({ name }) => [`/s2s/messages/m1/files/${name}`, new Blob([name])])));
    for (const file of files) {
        expect(await comes(file)).toMatchObject({ whole: true });
    }
    expect(routes()).toEqual(files.map(({ name }) => `/s2s/messages/m1/files/${name}`));
});

it(`says there is nothing to draw of a picture that is gone, and never reads a recording for want of a frame`, async () => {
    answering({ [`/s2s/messages/m1/pictures/clip.mp4`]: 415 });
    expect(await comes(POSTER)).toEqual({ url: undefined, whole: false });
    blob.mockClear();
    expect(await comes(CLIP)).toEqual({ url: undefined, whole: false });
    expect(routes()).toEqual([`/s2s/messages/m1/pictures/clip.mp4`]);
});

it(`plays a recording from an address of its own under a pass, and from its bytes where the daemon has none`, async () => {
    expect(await daemon.playedFrom(`m1`, `clip.mp4`)).toBe(`https://sandbox-1.example/s2s/media/pass-1`);
    expect(mediaTicket).toHaveBeenCalledWith({ id: `m1`, name: `clip.mp4` });
    missing.add(`messages.mediaTicket`);
    expect(await daemon.playedFrom(`m1`, `clip.mp4`)).toBeUndefined();
});
