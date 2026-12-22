import type { Ref } from "vue";
import { mergeChange, SOUND_SETTLE_MS, soundAfter, type Level, type SoundChange, volumeChange } from "./soundCard";

// ONE LEVEL A SLIDER MOVES, the speaker's or the microphone's (settings.ts makes both): a drag sends its volume once it
// rests, and what shows meanwhile is the change, not the last read, so the slider never jumps back while ic answers.

export interface SoundLevel {
    /** A change is still on its way: a read now would undo it on screen. */
    readonly pending: () => boolean;
    /** The slider moved: sent once it rests. */
    readonly setVolume: (value: number) => void;
    readonly setMuted: (muted: boolean) => void;
}

export const soundLevel = <T extends Level>({
    status,
    error,
    send,
    read,
}: {
    readonly status: Ref<T | undefined>;
    readonly error: Ref<string | undefined>;
    /** Makes the change; the status after it, or null where ic printed none the app could read. */
    readonly send: (change: SoundChange) => Promise<T | null>;
    readonly read: () => Promise<void>;
}): SoundLevel => {
    let waiting: SoundChange | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sending = 0;

    const pending = (): boolean => waiting !== undefined || sending > 0;

    const sendWaiting = async (): Promise<void> => {
        const change = waiting;
        waiting = undefined;
        timer = undefined;
        if (change === undefined) {
            return;
        }
        sending += 1;
        error.value = undefined;
        let after: T | null = null;
        try {
            after = await send(change);
        } catch (failure) {
            error.value = String(failure);
        } finally {
            sending -= 1;
        }
        // A later change is on its way: its own answer says what is true.
        if (pending()) {
            return;
        }
        if (after === null) {
            await read();
        } else {
            status.value = after;
        }
    };

    const change = (made: SoundChange, settle: number): void => {
        if (status.value === undefined) {
            return;
        }
        status.value = soundAfter(status.value, made);
        waiting = mergeChange(waiting, made);
        clearTimeout(timer);
        timer = setTimeout(() => void sendWaiting(), settle);
    };

    return {
        pending,
        setVolume: (value) => {
            if (status.value !== undefined) {
                change(volumeChange(status.value, value), SOUND_SETTLE_MS);
            }
        },
        setMuted: (muted) => change({ muted }, 0),
    };
};
