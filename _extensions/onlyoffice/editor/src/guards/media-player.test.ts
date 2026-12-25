// SPDX-License-Identifier: AGPL-3.0-only
import type { MediaProblem } from "../../../src/protocol.js";
import { installMediaPlayer, type MediaData, type PlayerApi, type PlayerData, type Slide } from "./media-player.js";

// The player against a scripted presentation editor in this window: what each command shows, where, and what it tells
// the page. Playback itself is the browser's and is checked in a real one (scripts/browser-engine-harness.ts).

const frameRect = { X: 100, Y: 80, W: 320, H: 240 };
const controlRect = { X: 110, Y: 270, W: 300, H: 40 };
// The first slide holds a picture and, in a group, the video; the second holds nothing.
const handle: MediaData = { getDrawing: () => ({ parent: slide }) };
const slide: Slide = {
    cSld: { spTree: [{ isVideo: () => false, getMediaData: () => null }, { spTree: [{ isVideo: () => true, getMediaData: () => handle }] }] },
};
const otherSlide: Slide = {};

// The player's looks at the editor, run by the test instead of the clock.
const looks = new Map<number, () => void>();
const look = (): void => {
    // A look can set the next one going, which is not part of this one.
    Array.from(looks.values()).forEach((run) => run());
};

// A presentation editor whose medium sits on the first slide, and the media its document holds.
const scripted = (overrides: Partial<PlayerData> = {}) => {
    const problems: MediaProblem[] = [];
    const callbacks = new Map<string, () => void>();
    const logic = { CurPage: 0, Slides: [slide, otherSlide] };
    const api: PlayerApi = {
        WordControl: { GetMediaPlayerData: () => undefined, DemonstrationManager: { Mode: false, SlideNum: 0 }, m_oLogicDocument: logic },
        asc_registerCallback: (name, callback) => callbacks.set(name, callback),
        getPlayerData(this: PlayerApi, command: string) {
            return this.mediaData === null || this.mediaData === undefined
                ? { Cmd: command }
                : { Cmd: command, MediaFile: `display8image1.mp4`, FrameRect: frameRect, ControlRect: controlRect, IsVideo: true, Theme: `dark`, ...overrides };
        },
        callMediaPlayerCommand: () => undefined,
    };
    const urls = { getImageUrl: (name: string) => (name === `display8image1.mp4` ? `blob:https://office.example/clip` : undefined) };
    const frame = Object.assign(window, { Asc: { editor: api }, AscCommon: { g_oDocumentUrls: urls } });
    expect(installMediaPlayer(frame, { mediaProblem: (problem) => problems.push(problem), lang: `en` })).toBe(true);
    return { api, logic, problems, callbacks };
};

const bar = (): HTMLElement | null => document.querySelector(`#oo-media-player .bar`);
const stage = (): HTMLElement | null => document.querySelector(`#oo-media-player .stage`);
const video = (): HTMLVideoElement | null => document.querySelector(`#oo-media-player video`);

beforeEach(() => {
    let last = 0;
    jest.spyOn(window, `setInterval`).mockImplementation(((run: () => void) => {
        looks.set(++last, run);
        return last;
    }) as typeof window.setInterval);
    jest.spyOn(window, `clearInterval`).mockImplementation((id) => void looks.delete(Number(id)));
    jest.spyOn(HTMLMediaElement.prototype, `play`).mockImplementation(() => Promise.resolve());
    jest.spyOn(HTMLMediaElement.prototype, `pause`).mockImplementation(() => undefined);
});

afterEach(() => {
    looks.clear();
    jest.restoreAllMocks();
    Reflect.deleteProperty(window, `Asc`);
    Reflect.deleteProperty(window, `AscCommon`);
    document.body.replaceChildren();
});

describe(`installMediaPlayer`, () => {
    it(`plays on the slideshow's command and stops showing when the editor lets go of a paused medium`, () => {
        const { api } = scripted();
        api.callMediaPlayerCommand?.(`play`, handle);
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
        // The stubbed play leaves the medium paused.
        api.callMediaPlayerCommand?.(`hideMediaControl`, null);
        expect(bar()?.style.display).toBe(`none`);
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
        expect(api.mediaData).toBeNull();
    });

    it(`plays on once the pointer leaves a playing medium in a slideshow, and stops when its slide is left`, () => {
        const { api } = scripted();
        const demo = api.WordControl?.DemonstrationManager;
        if (demo !== undefined) {
            demo.Mode = true;
        }
        api.callMediaPlayerCommand?.(`showMediaControl`, handle);
        // Playing a second in, as a browser would say once the stubbed play had started it (jsdom has no media error).
        const media = video();
        if (media !== null) {
            Object.defineProperties(media, { paused: { get: () => false }, currentTime: { get: () => 1, set: () => {} }, error: { get: () => null } });
        }
        api.callMediaPlayerCommand?.(`play`, handle);
        api.callMediaPlayerCommand?.(`hideMediaControl`, null);
        expect(bar()?.style.display).toBe(`none`);
        expect(stage()?.style.display).toBe(`block`);
        expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
        expect(api.mediaData).toBeNull();
        // Still followed where the editor places it, though the editor dropped its handle.
        look();
        expect(stage()?.style.display).toBe(`block`);
        expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
        expect(api.mediaData).toBeNull();
        // Hovered again: the controls come back over the same playback.
        api.callMediaPlayerCommand?.(`showMediaControl`, handle);
        expect(bar()?.style.display).toBe(`flex`);
        expect(bar()?.querySelector(`button`)?.getAttribute(`aria-label`)).toBe(`Pause`);
        api.callMediaPlayerCommand?.(`hideMediaControl`, null);
        if (demo !== undefined) {
            demo.SlideNum = 1;
        }
        look();
        expect(stage()?.style.display).toBe(`none`);
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
    });

    it(`starts a slideshow slide's video once the slide's transition is over`, () => {
        const { api, callbacks } = scripted();
        let transitioning = true;
        const demo = api.WordControl?.DemonstrationManager;
        if (demo !== undefined) {
            Object.assign(demo, { Mode: true, SlideNum: 0, Transition: { IsPlaying: () => transitioning } });
        }
        callbacks.get(`asc_onDemonstrationSlideChanged`)?.();
        look();
        expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
        transitioning = false;
        look();
        expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
        expect(api.mediaData).toBe(handle);
        // Started, not hovered: the controls wait for the pointer.
        expect(bar()?.style.display).toBe(`none`);
    });

    it(`plays on, not over, when the slide's timing plays the video already playing`, () => {
        const { api } = scripted();
        api.callMediaPlayerCommand?.(`showMediaControl`, handle);
        const seeks: number[] = [];
        const media = video();
        if (media !== null) {
            Object.defineProperties(media, {
                paused: { get: () => false },
                currentTime: {
                    get: () => 5,
                    set: (at: number) => {
                        seeks.push(at);
                    },
                },
            });
        }
        api.callMediaPlayerCommand?.(`playFrom(0)`, handle);
        expect(seeks).toEqual([]);
    });

    it(`says once that a medium cannot be played here`, () => {
        const { api, problems } = scripted();
        api.callMediaPlayerCommand?.(`showMediaControl`, handle);
        video()?.dispatchEvent(new Event(`error`));
        video()?.dispatchEvent(new Event(`error`));
        expect(problems).toEqual([`unplayable`]);
        expect(bar()?.querySelector(`button`)?.hasAttribute(`disabled`)).toBe(true);
    });

    it(`lets go once the slideshow it played in ends`, () => {
        const { api } = scripted();
        const demo = api.WordControl?.DemonstrationManager;
        if (demo !== undefined) {
            demo.Mode = true;
        }
        api.callMediaPlayerCommand?.(`showMediaControl`, handle);
        expect(bar()?.style.display).toBe(`flex`);
        if (demo !== undefined) {
            demo.Mode = false;
        }
        look();
        expect(bar()?.style.display).toBe(`none`);
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
        expect(api.mediaData).toBeNull();
    });
});
