import "@intentic/testing/dom";
import { SETTLES_MS, Small, type Turn } from "./small.js";

/* The test's page has no picture-in-picture: this is one, as far as it is asked about here. */

let inWindow: Element | null = null;
const film = (size = { width: 640, height: 360 }, of: { paused?: boolean; disablePictureInPicture?: boolean } = {}): HTMLVideoElement => {
    const made = document.body.appendChild(document.createElement(`video`));
    made.getBoundingClientRect = () => new DOMRect(0, 0, size.width, size.height);
    const state = { paused: false, disablePictureInPicture: false, ...of };
    Object.defineProperty(made, `paused`, {
        get: () => state.paused,
        set: (is: boolean) => {
            state.paused = is;
        },
    });
    made.disablePictureInPicture = state.disablePictureInPicture;
    made.requestPictureInPicture = async () => {
        inWindow = made;
        made.dispatchEvent(new Event(`enterpictureinpicture`));
        return {} as PictureInPictureWindow;
    };
    return made;
};
const leaves = (): void => {
    const was = inWindow;
    inWindow = null;
    was?.dispatchEvent(new Event(`leavepictureinpicture`));
};
const small = () => {
    const said: Turn[] = [];
    return { said, small: new Small((turn) => said.push(turn)) };
};

beforeAll(() => {
    Object.defineProperties(document, {
        pictureInPictureEnabled: { configurable: true, value: true },
        pictureInPictureElement: { configurable: true, get: () => inWindow },
        fullscreenElement: { configurable: true, value: null },
        exitPictureInPicture: { configurable: true, value: async () => leaves() },
    });
});
beforeEach(() => {
    jest.useFakeTimers();
    inWindow = null;
    document.body.replaceChildren();
});
afterEach(() => {
    jest.useRealTimers();
});

it(`puts a film there and takes it back as its page is in sight again`, async () => {
    const { said, small: one } = small();
    const watched = film();
    one.knows(watched);
    await one.out(watched);
    expect(inWindow).toBe(watched);
    await one.back();
    jest.advanceTimersByTime(SETTLES_MS);
    expect(said).toEqual([`out`, `in`]);
});

it.each([
    [`small`, { width: 120, height: 68 }, {}],
    [`its page wants nowhere else`, undefined, { disablePictureInPicture: true }],
])(`leaves one be that is %s`, async (_what, size, of) => {
    const { small: one } = small();
    await one.out(film(size, of));
    expect(inWindow).toBeNull();
});

it(`tells one the person closed from one they went back to`, async () => {
    for (const [paused, turn] of [
        [true, `closed`],
        [false, `back`],
    ] as const) {
        const { said, small: one } = small();
        const watched = film(undefined, { paused });
        one.knows(watched);
        await one.out(watched);
        leaves();
        expect(said).toEqual([`out`]);
        jest.advanceTimersByTime(SETTLES_MS);
        expect(said).toEqual([`out`, turn]);
    }
});

it(`lets a film be that the site put there itself`, async () => {
    const { said, small: one } = small();
    const own = film();
    one.knows(own);
    await own.requestPictureInPicture();
    await one.back();
    expect(inWindow).toBe(own);
    leaves();
    expect(said).toEqual([`out`, `in`]);
});
