import { computed, shallowRef } from "vue";
import { openMicStream } from "../voice/micChoice";
import { openCamera } from "./camChoice";
import type { OwnTracks, Shows } from "./callLink";
import { SCREEN_FPS, screenShape } from "./quality";

// WHAT THIS BROWSER SAYS AND SHOWS in a call: its microphone, camera and shared screen, each opened when asked for and let
// go of at once when put away, so the light beside a camera goes out with it. Muting keeps the microphone open and sends
// silence, so the first word after it is not cut.

/** How each is opened: the browser's own, or a test's. */
export interface OpenMedia {
    readonly mic: () => Promise<MediaStream>;
    readonly camera: (facing: `user` | `environment` | undefined) => Promise<MediaStreamTrack>;
    readonly screen: () => Promise<MediaStream>;
}
const SHARED = {
    video: screenShape(SCREEN_FPS),
    audio: true,
    // Not this window over again in itself, and another tab or window can be moved to without sharing anew. Chrome's names
    // for it, ahead of the types.
    selfBrowserSurface: `exclude`,
    surfaceSwitching: `include`,
    systemAudio: `include`,
};
export const browserMedia: OpenMedia = {
    mic: openMicStream,
    camera: openCamera,
    screen: () => navigator.mediaDevices.getDisplayMedia(SHARED),
};

export const canShareScreen = (): boolean => typeof navigator.mediaDevices?.getDisplayMedia === `function`;

export const createOwnMedia = (changed: () => void, open: OpenMedia = browserMedia) => {
    const voice = shallowRef<MediaStreamTrack>();
    const camera = shallowRef<MediaStreamTrack>();
    const screen = shallowRef<MediaStreamTrack>();
    const screenSound = shallowRef<MediaStreamTrack>();
    const muted = shallowRef(false);
    // The microphone was asked for and did not open: nobody hears this side, whatever its switch says.
    const unheard = shallowRef(false);
    const facing = shallowRef<`user` | `environment`>();
    // Nobody looks at this page, on a phone that then holds its camera still: no picture is better than one that froze.
    const away = shallowRef(false);
    let over = false;
    // A phone's own system may hold it still too, which it says of the track.
    const shown = (): MediaStreamTrack | undefined => (away.value || camera.value?.muted === true ? undefined : camera.value);

    const letGo = (held: { value: MediaStreamTrack | undefined }): void => {
        held.value?.stop();
        held.value = undefined;
    };
    // Kept only if the call is still on: a permission answered after hanging up would leave the light on.
    const hold = (into: { value: MediaStreamTrack | undefined }, track: MediaStreamTrack | undefined, ended: () => void): void => {
        letGo(into);
        if (track === undefined) {
            return;
        }
        if (over) {
            track.stop();
            return;
        }
        track.addEventListener(`ended`, () => {
            if (into.value === track) {
                into.value = undefined;
                ended();
            }
        });
        track.addEventListener(`mute`, changed);
        track.addEventListener(`unmute`, changed);
        into.value = track;
    };

    const openVoice = async (): Promise<void> => {
        const opened = await open.mic().catch((error: unknown) => {
            unheard.value = true;
            throw error;
        });
        const [track] = opened.getAudioTracks();
        unheard.value = track === undefined;
        if (track !== undefined) {
            track.enabled = !muted.value;
            track.contentHint = `speech`;
        }
        // Unplugged: whatever the browser hears with now takes its place.
        hold(voice, track, () => void openVoice().catch(changed));
        changed();
    };
    const stopScreen = (): void => {
        letGo(screen);
        letGo(screenSound);
        changed();
    };

    return {
        voice,
        camera,
        screen,
        muted,
        unheard,
        facing,
        tracks: (): OwnTracks => ({ voice: voice.value ?? null, camera: shown() ?? null, screen: screen.value ?? null, screenSound: screenSound.value ?? null }),
        shows: (): Shows => ({ voice: voice.value !== undefined && !muted.value, camera: shown() !== undefined, screen: screen.value !== undefined }),
        /** Its own camera as it goes out, for the tile that shows the reader themselves. */
        face: computed(() => (camera.value === undefined ? undefined : new MediaStream([camera.value]))),
        ownScreen: computed(() => (screen.value === undefined ? undefined : new MediaStream([screen.value]))),
        openVoice,
        mute: (on: boolean): void => {
            muted.value = on;
            if (voice.value !== undefined) {
                voice.value.enabled = !on;
            }
            changed();
        },
        /** The page went out of sight on a phone, or is looked at again. */
        stepAway: (on: boolean): void => {
            if (away.value !== on) {
                away.value = on;
                changed();
            }
        },
        showCamera: async (on: boolean): Promise<void> => {
            if (on) {
                const track = await open.camera(facing.value);
                track.contentHint = `motion`;
                hold(camera, track, changed);
            } else {
                letGo(camera);
            }
            changed();
        },
        /** A phone's other camera, or the picked one opened anew. */
        turnCamera: async (to?: `user` | `environment`): Promise<void> => {
            const before = facing.value;
            facing.value = to;
            if (camera.value !== undefined) {
                // Most phones open one at a time: the old one is let go first, and taken again where the other will not open.
                letGo(camera);
                try {
                    const track = await open.camera(to).catch(() => {
                        facing.value = before;
                        return open.camera(before);
                    });
                    track.contentHint = `motion`;
                    hold(camera, track, changed);
                } finally {
                    changed();
                }
            }
        },
        shareScreen: async (on: boolean): Promise<void> => {
            if (!on) {
                stopScreen();
                return;
            }
            const stream = await open.screen();
            const [picture] = stream.getVideoTracks();
            if (picture !== undefined) {
                // Words and lines, not film: sharpness is what is kept when there is not enough of the network.
                picture.contentHint = `detail`;
            }
            hold(screenSound, stream.getAudioTracks()[0], changed);
            hold(screen, picture, stopScreen);
            changed();
        },
        close: (): void => {
            over = true;
            for (const held of [voice, camera, screen, screenSound]) {
                letGo(held);
            }
        },
    };
};
export type OwnMedia = ReturnType<typeof createOwnMedia>;
