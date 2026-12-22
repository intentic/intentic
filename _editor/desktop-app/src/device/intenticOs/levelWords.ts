import { t } from "@intentic/ui/i18n";

// THE WORDS OF A LEVEL'S CONTROLS (LevelControls.vue), the speaker's and the microphone's: the slider's name, the press
// that turns it off and on, and what the list of places picks between.

export interface LevelWords {
    readonly volume: string;
    readonly mute: string;
    readonly unmute: string;
    readonly places: string;
}

export const speakerWords = (): LevelWords => ({
    volume: t(`desktop.os.sound.volume`),
    mute: t(`desktop.os.sound.mute`),
    unmute: t(`desktop.os.sound.unmute`),
    places: t(`desktop.os.sound.playsOn`),
});

export const microphoneWords = (): LevelWords => ({
    volume: t(`desktop.os.sound.microphoneLevel`),
    mute: t(`desktop.os.sound.muteMicrophone`),
    unmute: t(`desktop.os.sound.unmuteMicrophone`),
    places: t(`desktop.os.sound.hearsThrough`),
});
