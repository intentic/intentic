import type { VoiceId } from "@intentic/sandbox-contract/schemas/voice";
import { useLoadingReveal } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onScopeDispose, type Ref, shallowRef, watch } from "vue";
import { type SpeechPlayerState, useSpeechPlayer } from "../../../../../models/voice/speechPlayer";
import { sampleSentence } from "./voiceChoices";

// Hearing a voice before choosing it, from a language's line or from the list of voices it can be given. The page has one
// player, so a sample stops a reply being read, and the other way round. Every place that draws the same voice for the same
// language draws the same sample: picked in the list while it speaks, it goes on under the line.

/** One voice saying the sample of one language. */
interface Sample {
    readonly language: string;
    readonly voice: VoiceId;
}

/** Why the last sample was not heard as asked, in the player's own words. */
interface Trouble extends Sample {
    readonly words: string;
}

export interface VoicePreview {
    readonly stageOf: (language: string, voice: VoiceId | undefined) => SpeechPlayerState;
    /** How much of the voice is here, in percent, while it downloads. */
    readonly percent: Ref<number | undefined>;
    /** The wait in words, once it is one worth reading about. */
    readonly wait: Ref<string | undefined>;
    readonly troubleOf: (language: string) => string | undefined;
    /** Says the sample, or stops it. */
    readonly toggle: (language: string, voice: VoiceId) => void;
    /** Stops a sample nothing on the page still shows: any but this one. */
    readonly stopUnless: (language: string, voice: VoiceId | undefined) => void;
}

// A voice already loaded speaks within a second: the ring on the button is enough said about that, and words would only blink.
const WORTH_WORDS_MS = 700;

export const useVoicePreview = (arrived: () => void): VoicePreview => {
    const t = useT();
    const player = useSpeechPlayer();
    const asked = shallowRef<Sample>();
    const failed = shallowRef<Trouble>();

    const keyOf = ({ language, voice }: Sample): string => `preview:${language}:${voice}`;
    const isAsked = (language: string, voice: VoiceId | undefined): boolean => asked.value?.language === language && asked.value.voice === voice;
    const stage = computed((): SpeechPlayerState =>
        asked.value !== undefined && player.speaking.value === keyOf(asked.value) ? player.state.value : `idle`,
    );

    const percent = computed(() => (stage.value === `downloading` ? Math.round((player.progress.value ?? 0) * 100) : undefined));
    const long = useLoadingReveal(
        computed(() => stage.value === `preparing` || stage.value === `downloading`),
        computed(() => (asked.value === undefined ? `` : keyOf(asked.value))),
        () => 0,
        () => WORTH_WORDS_MS,
    );
    const wait = computed(() => {
        if (percent.value !== undefined) {
            return t(`sandbox.agentVoice.downloading`, { percent: percent.value });
        }
        return stage.value === `preparing` && long.value ? t(`sandbox.agentVoice.preparing`) : undefined;
    });

    const stop = (): void => {
        if (stage.value !== `idle`) {
            player.stop();
        }
    };

    const play = async (sample: Sample): Promise<void> => {
        asked.value = sample;
        failed.value = undefined;
        const end = await player.say(sampleSentence(sample.language), { key: keyOf(sample), voice: sample.voice, as: `plain`, lang: sample.language });
        // Another sample, or a reply read aloud, took the player: what it says now is not about this one.
        if (end !== `stopped` && asked.value === sample && player.notice.value !== undefined) {
            failed.value = { ...sample, words: player.notice.value };
        }
    };

    // The first sample of a voice may download its model, which the list then stops offering as a download: once it is here, not
    // once the sample is over.
    watch(stage, (now, before) => {
        if (before === `downloading` || now === `speaking`) {
            arrived();
        }
    });

    // A page left mid-sample would go on talking with nothing on screen to stop it.
    onScopeDispose(stop);

    return {
        stageOf: (language, voice) => (isAsked(language, voice) ? stage.value : `idle`),
        percent,
        wait,
        troubleOf: (language) => {
            // Said while it speaks too: a provider that failed over is heard in another voice than the one pressed.
            if (stage.value !== `idle` && asked.value?.language === language) {
                return player.notice.value;
            }
            return failed.value?.language === language ? failed.value.words : undefined;
        },
        toggle: (language, voice) => {
            if (isAsked(language, voice) && stage.value !== `idle`) {
                stop();
                return;
            }
            void play({ language, voice });
        },
        stopUnless: (language, voice) => {
            if (!isAsked(language, voice)) {
                stop();
            }
        },
    };
};
