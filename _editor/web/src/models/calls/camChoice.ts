import { removeStoredValue, storedValue, storeValue } from "@intentic/ui/storage";
import { ref } from "vue";
import { CAMERA_HEIGHT } from "./quality";

// THE CAMERA, SPEAKER AND PRIVACY OF THIS BROWSER'S CALLS, picked while in one and kept per browser as the microphone is
// (models/voice/micChoice.ts): the ids a browser hands out are its own.

const CAMERA_KEY = `intentic.calls.camera`;
const SPEAKER_KEY = `intentic.calls.speaker`;
const HIDDEN_KEY = `intentic.calls.hideAddress`;

const kept = (key: string) => {
    // this browser's own, the same whichever sandbox is open
    const value = ref<string | undefined>(storedValue(key));
    return {
        value,
        choose: (next: string | undefined): void => {
            if (next === undefined) {
                removeStoredValue(key);
            } else {
                storeValue(key, next);
            }
            value.value = next;
        },
    };
};

export const { value: chosenCamera, choose: chooseCamera } = kept(CAMERA_KEY);
export const { value: chosenSpeaker, choose: chooseSpeaker } = kept(SPEAKER_KEY);
const hidden = kept(HIDDEN_KEY);
/** Calls go only over the relay, so nobody in one learns this computer's address. */
export const addressHidden = hidden.value;
export const hideAddress = (on: boolean): void => hidden.choose(on ? `1` : undefined);

const SIZE = { width: { ideal: Math.round((CAMERA_HEIGHT * 16) / 9) }, height: { ideal: CAMERA_HEIGHT }, frameRate: { ideal: 30, max: 30 } } as const;

/** The picked camera, or the browser's when none is picked or the picked one is gone; `facing` is a phone's other side. */
export const openCamera = async (facing: `user` | `environment` | undefined): Promise<MediaStreamTrack> => {
    const open = async (video: MediaTrackConstraints): Promise<MediaStreamTrack> => {
        const [track] = (await navigator.mediaDevices.getUserMedia({ video: { ...SIZE, ...video } })).getVideoTracks();
        if (track === undefined) {
            throw new DOMException(`no camera`, `NotFoundError`);
        }
        return track;
    };
    if (facing !== undefined || chosenCamera.value === undefined) {
        return open({ facingMode: facing ?? `user` });
    }
    try {
        return await open({ deviceId: { exact: chosenCamera.value } });
    } catch (cause) {
        if (cause instanceof Error && (cause.name === `OverconstrainedError` || cause.name === `NotFoundError`)) {
            return open({});
        }
        throw cause;
    }
};
