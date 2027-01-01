import { t } from "@intentic/ui/i18n";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

// WHETHER A SANDBOX MAY HAVE THE MICROPHONE OR THE CAMERA (src-tauri/src/shell/recording.rs asks it, RecordingAsks.vue draws
// it): on a card no sandbox reaches, the first time a program in one wants either.

/** What is asked (recording.rs `Question`). */
export interface RecordingQuestion {
    readonly slug: string;
    readonly name: string;
    readonly microphone: boolean;
    readonly camera: boolean;
}

declare global {
    interface Window {
        /** This window is that card. */
        __INTENTIC_RECORDING__?: true;
    }
}

export const asksAboutRecording = (): boolean => window.__INTENTIC_RECORDING__ === true;

export const recordingNow = (): Promise<RecordingQuestion | null> => invoke(`recording_now`);
/** The answer to what the card showed when it was pressed: false when that is not what is asked any more, or came too soon. */
export const answerRecording = (question: RecordingQuestion, allows: boolean): Promise<boolean> => invoke(`recording_answer`, { question, allows });
export const onRecording = (handler: (question: RecordingQuestion) => void): Promise<UnlistenFn> =>
    listen<RecordingQuestion>(`desktop://recording`, (event) => handler(event.payload));

export const recordingTitle = ({ name, microphone, camera }: RecordingQuestion): string => {
    if (microphone && camera) {
        return t(`desktop.recording.both`, { name });
    }
    return camera ? t(`desktop.recording.camera`, { name }) : t(`desktop.recording.microphone`, { name });
};
