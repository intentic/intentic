// A MESSAGE'S PICTURES AND RECORDINGS in the timeline: read only once near, a recording played only once pressed, and
// what can be neither drawn nor played handed back.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { unstubbed } from "@intentic/testing";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import { MESSAGES_API, type MessagesApi } from "../../../../models/messages/messagesApi";
import type { MessageFile } from "../../../../models/messages/rich/messageFiles";
import { keepStills, MESSAGE_STILLS } from "../../../../models/messages/rich/messageStills";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import { forgetOperations } from "../../../../workbench/operations/operations";
import MessageMedia from "./MessageMedia.vue";

// Everything is on the screen, but only once the test says so.
let arrive: (() => void)[] = [];
class FakeIntersection {
    constructor(private readonly tell: (hits: readonly { readonly target: Element; readonly isIntersecting: boolean }[]) => void) {}
    observe(target: Element): void {
        arrive.push(() => this.tell([{ target, isIntersecting: true }]));
    }
    unobserve(): void {}
}
// The daemon: a small picture of anything unless a test says there is none, every file whole, and passes to play one.
const answer = { picture: true, passes: true };
const picture = jest.fn(async (_message: string, name: string) => (answer.picture ? new Blob([name]) : undefined));
const file = jest.fn(async (_message: string, name: string) => new Blob([name]));
const playedFrom = jest.fn(async (_message: string, _name: string) => {
    if (!answer.passes) {
        throw new Error(`no passes`);
    }
    return `https://sandbox-1.example/s2s/media/pass-1`;
});
const api = unstubbed<MessagesApi>(`messages`, { picture, file, playedFrom });
const stills = keepStills(api);
const asked = { pictures: () => picture.mock.calls.map(([, name]) => name), files: () => file.mock.calls.map(([, name]) => name) };

const FRAME = { width: 1600, height: 900, blur: `UklGRg` };
const POSTER: MessageFile = { name: `poster.png`, size: 5_000_000, frame: FRAME };
const CLIP: MessageFile = { name: `clip.mp4`, size: 5_000_000, frame: { ...FRAME, seconds: 14 } };

const mountMedia = mounting();
const mount = (pictures: readonly MessageFile[], videos: readonly MessageFile[]) => {
    const unreadable: string[] = [];
    const el = mountMedia(MessageMedia, { message: `m1`, pictures, videos, out: false, onUnreadable: (name: string) => unreadable.push(name) }, {
        provides: [provided(MESSAGES_API, api), provided(MESSAGE_STILLS, stills)],
        plugins: [(app) => app.use(PrimeVue)],
    });
    const near = async (): Promise<void> => {
        arrive.forEach((come) => come());
        await nextTick();
    };
    const drawn = (): string | null | undefined => el.querySelector(`img:not([data-blur])`)?.getAttribute(`src`);
    return { el, unreadable, near, drawn };
};
const fire = async (element: Element | null, type: string): Promise<void> => {
    element?.dispatchEvent(new Event(type));
    await nextTick();
};

let urls = 0;
beforeEach(() => {
    urls = 0;
    arrive = [];
    stubGlobal(`IntersectionObserver`, FakeIntersection);
    globalThis.URL.createObjectURL = jest.fn(() => `blob:${(urls += 1)}`);
    globalThis.URL.revokeObjectURL = jest.fn();
    Object.assign(answer, { picture: true, passes: true });
});
afterEach(() => {
    resetSandboxScope();
    forgetOperations();
    unstubAllGlobals();
    jest.clearAllMocks();
});

it(`reads a picture only once it is near, and its whole file only for the full window`, async () => {
    const { el, near, drawn } = mount([POSTER], []);
    expect([asked.pictures(), asked.files()]).toEqual([[], []]);
    await near();
    await waitFor(() => expect(drawn()).toBe(`blob:1`));
    expect(asked.files()).toEqual([]);
    el.querySelector<HTMLElement>(`[data-picture]`)?.click();
    await waitFor(() => expect(asked.files()).toEqual([`poster.png`]));
});

it(`plays a recording from its pass once pressed, and one stopped under way from a new pass`, async () => {
    const { el, near, unreadable } = mount([], [CLIP]);
    await near();
    const play = async (): Promise<void> => {
        await waitFor(() => expect(el.querySelector(`[data-video-play]`)).not.toBeNull());
        el.querySelector<HTMLElement>(`[data-video-play]`)?.click();
        await waitFor(() => expect(el.querySelector(`video`)?.getAttribute(`src`)).toBe(`https://sandbox-1.example/s2s/media/pass-1`));
    };
    await play();
    await fire(el.querySelector(`video`), `loadeddata`);
    await fire(el.querySelector(`video`), `error`);
    expect([el.querySelector(`video`), unreadable]).toEqual([null, []]);
    await play();
    expect(playedFrom).toHaveBeenCalledTimes(2);
    expect(asked.files()).toEqual([]);
});

it(`plays a recording there is no frame of from the start, whole where the daemon has no pass to give`, async () => {
    Object.assign(answer, { picture: false, passes: false });
    const { el, near } = mount([], [{ name: `clip.mp4`, size: 5_000_000 }]);
    await near();
    await waitFor(() => expect(el.querySelector(`video`)?.getAttribute(`src`)).toBe(`blob:1`));
    expect(asked.files()).toEqual([`clip.mp4`]);
});

it(`hands back what it can neither draw nor play`, async () => {
    const { el, near, unreadable, drawn } = mount([POSTER], [CLIP]);
    await near();
    await waitFor(() => expect(drawn()).toBe(`blob:1`));
    await fire(el.querySelector(`[data-picture] img:not([data-blur])`), `error`);
    expect(unreadable).toEqual([`poster.png`]);
    await waitFor(() => expect(el.querySelector(`[data-video-play]`)).not.toBeNull());
    el.querySelector<HTMLElement>(`[data-video-play]`)?.click();
    await waitFor(() => expect(el.querySelector(`video`)).not.toBeNull());
    await fire(el.querySelector(`video`), `error`);
    expect(unreadable).toEqual([`poster.png`, `clip.mp4`]);
});
