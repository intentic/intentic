import { nativeKeepsCalls, tellNative } from "./nativeApp";

// WHAT THE PHONE APP DOES FOR A LIVE CALL held by the page in its WebView (models/calls/): it keeps the microphone and the
// camera the page's own while the screen is off or another app is in front, and routes the sound to the phone's earpiece,
// speaker or headset. Nothing outside the app, and nothing in an app build from before calls.

/** The call as the phone needs to know it: who it is with, for its notification, and whether the camera is on. */
export interface NativeCall {
    readonly name: string;
    readonly video: boolean;
}

/** Says a call began, changed or, with none, ended. */
export const tellNativeCall = (call: NativeCall | undefined): void => {
    if (nativeKeepsCalls()) {
        tellNative(call === undefined ? { kind: `callEnded` } : { kind: `call`, name: call.name, video: call.video });
    }
};

const hangUps = new Set<() => void>();

/** Hears Hang up pressed on the app's notification, from now until the function it answers with is called. */
export const onNativeHangUp = (callback: () => void): (() => void) => {
    // Its own entry, so the same callback registered twice is let go of once each.
    const heard = (): void => callback();
    hangUps.add(heard);
    return () => void hangUps.delete(heard);
};

/** Hang up, pressed on the app's notification (`intenticEmbed.hangUp`); false when nobody here holds a call. */
export const nativeHungUp = (): boolean => {
    const heard = [...hangUps];
    heard.forEach((hangUp) => hangUp());
    return heard.length > 0;
};
