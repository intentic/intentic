import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { FakeStream, FakeTrack } from "./calls.testing";
import { createOwnMedia, type OpenMedia } from "./ownMedia";

// What this browser says and shows: let go of the moment it is put away, and honest about a microphone that did not open.

const refused = Object.assign(new Error(`no`), { name: `NotAllowedError` });
const stream = (...tracks: FakeTrack[]): MediaStream => new FakeStream(tracks) as unknown as MediaStream;
const none = async (): Promise<never> => {
    throw refused;
};
const own = (open: Partial<OpenMedia>) => {
    const changed = jest.fn();
    return { media: createOwnMedia(changed, { mic: none, camera: none, screen: none, ...open }), changed };
};

beforeEach(() => stubGlobal(`MediaStream`, FakeStream));
afterEach(unstubAllGlobals);

test(`a microphone that did not open is said to be one, until it does`, async () => {
    let answer: OpenMedia[`mic`] = none;
    const { media } = own({ mic: () => answer() });
    await expect(media.openVoice()).rejects.toBe(refused);
    expect([media.unheard.value, media.shows().voice]).toEqual([true, false]);
    answer = async () => stream(new FakeTrack(`audio`));
    await media.openVoice();
    expect([media.unheard.value, media.shows().voice]).toEqual([false, true]);
});

test(`muted before it opens, it opens muted; one unplugged is followed by the next`, async () => {
    const mics: FakeTrack[] = [];
    const { media } = own({
        mic: async () => {
            mics.push(new FakeTrack(`audio`));
            return stream(mics.at(-1)!);
        },
    });
    media.mute(true);
    await media.openVoice();
    expect([mics[0]?.enabled, media.shows().voice]).toEqual([false, false]);
    mics[0]?.emit(`ended`);
    await Promise.resolve();
    await Promise.resolve();
    expect(mics).toHaveLength(2);
    expect(media.tracks().voice).toBe(mics[1] as never);
});

test(`a camera allowed only after hanging up is let go of at once`, async () => {
    const track = new FakeTrack(`video`);
    let allow = (_: MediaStreamTrack): void => undefined;
    const { media } = own({ camera: () => new Promise((resolve) => (allow = resolve)) });
    const showing = media.showCamera(true);
    media.close();
    allow(track as unknown as MediaStreamTrack);
    await showing;
    expect(track.readyState).toBe(`ended`);
    expect(media.camera.value).toBeUndefined();
});

test(`the phone's other camera: one at a time, and the first again where the other will not open`, async () => {
    const opened: FakeTrack[] = [];
    let back = true;
    const { media } = own({
        camera: async (facing) => {
            if (facing === `environment` && !back) {
                throw refused;
            }
            expect(opened.every((track) => track.readyState === `ended`)).toBe(true);
            opened.push(new FakeTrack(`video`, facing ?? `front`));
            return opened.at(-1) as unknown as MediaStreamTrack;
        },
    });
    await media.showCamera(true);
    await media.turnCamera(`environment`);
    expect(opened.map((track) => track.label)).toEqual([`front`, `environment`]);
    await media.turnCamera(`user`);
    back = false;
    await media.turnCamera(`environment`);
    expect([media.facing.value, opened.at(-1)?.label, media.shows().camera]).toEqual([`user`, `user`, true]);
});

test(`sharing stopped from the browser's own bar puts the sound away with the picture`, async () => {
    const [picture, sound] = [new FakeTrack(`video`), new FakeTrack(`audio`)];
    const { media, changed } = own({ screen: async () => stream(picture, sound) });
    await media.shareScreen(true);
    expect(media.tracks()).toMatchObject({ screen: picture, screenSound: sound });
    changed.mockClear();
    picture.emit(`ended`);
    expect(media.tracks()).toMatchObject({ screen: null, screenSound: null });
    expect(sound.readyState).toBe(`ended`);
    expect(changed).toHaveBeenCalledTimes(1);
});

test(`a camera a phone holds still, unlooked at or by its own system, is no picture until it moves again`, async () => {
    const track = Object.assign(new FakeTrack(`video`), { muted: false });
    const { media, changed } = own({ camera: async () => track as unknown as MediaStreamTrack });
    await media.showCamera(true);
    const sent = () => [media.shows().camera, media.tracks().camera !== null];
    media.stepAway(true);
    expect(sent()).toEqual([false, false]);
    // Still switched on, and still one's own to see.
    expect(media.camera.value).toBe(track as never);
    media.stepAway(false);
    expect(sent()).toEqual([true, true]);
    changed.mockClear();
    track.muted = true;
    track.emit(`mute`);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([false, false]);
});
