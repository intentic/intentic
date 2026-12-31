import type { VoiceSettings } from "@intentic/sandbox-contract/schemas/voice";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, onBeforeUnmount, type Ref, watch } from "vue";
import type { ChatMessage } from "../../../models/conversations/transcript/transcript";
import { type SpeechPlayer, useSpeechPlayer } from "../../../models/voice/speechPlayer";
import { type CardsAloud, saidLast } from "./answerAloud";
import { finalReplyOf, type SpokenCard } from "./voiceCards";

// The other half of hands-free voice: the agent answering out loud. While the composer's mic is armed (useComposerVoice),
// a turn that finishes is answered with a few spoken sentences (the sandbox's `reply` speech: the spoken-reply job, or
// the reply's own opening), and a turn that stops on a card puts the card to the person, whose next words answer it
// rather than queue behind it. The mic rests while the voice speaks, so the speakers are not heard as the person; with
// `interrupt` on it stays open instead, and talking over the voice stops it.
//
// NEVER OVER THE PERSON (2026-12-15): a turn that ends while the person is already saying the next thing to the agent
// (the wake listener caught its name) waits for them to finish. Said at once, the mic went deaf mid-sentence and the
// request it was hearing was thrown away, with the screen glowing "listening" one moment and blank the next.
//
// NOR AFTER THEM (2026-12-31). A reply took up to fourteen seconds to be put into spoken words, the mic deaf all the while,
// and was then said over the next turn, whose request it knew nothing of. The mic rests only while there is sound to mistake
// for the person; one who speaks before the voice does is heard out first, and what was to be said is said after them only
// if they have not moved on: the turn still over, the card still waiting. What is said of a card answered meanwhile stops.

/** The slice of the composer's voice this drives. */
export interface TalkingVoice {
    readonly on: ComputedRef<boolean>;
    readonly speaking: Ref<boolean>;
    readonly rest: (deaf: boolean) => void;
    /**
     * The person is mid-sentence to the agent, or their words are about to go: what it has to say waits until they are done.
     * Left out by a mic that cannot tell the agent from the room, which then rests from the moment there is something to say.
     */
    readonly listening?: Ref<boolean>;
}

export interface VoiceTalkPane {
    readonly voice: TalkingVoice;
    readonly messages: Ref<readonly ChatMessage[]>;
    readonly streaming: Ref<boolean>;
    readonly awaitingDecision: Ref<boolean>;
    readonly conversationId: () => string;
    /** The cards the conversation waits on, put aloud and answered the way their own buttons do. */
    readonly cards: CardsAloud;
    /** The sandbox's voice settings, or undefined until they are read (then replies are on and interrupt off). */
    readonly settings: Ref<VoiceSettings | undefined>;
    readonly player?: SpeechPlayer;
}

export interface VoiceTalk {
    /** Takes words the mic heard when they answer the card being waited on; false leaves them to the composer. */
    readonly intercept: (heard: string) => boolean;
    /** The card waiting on the person, as it is put to them now. */
    readonly asking: ComputedRef<SpokenCard | undefined>;
    /** The composer's hint while the voice speaks. */
    readonly hint: ComputedRef<string | undefined>;
}

// The person's last words before the reply: what a spoken answer is matched to, in their language.
const lastAsked = (messages: readonly ChatMessage[]): string | undefined => messages.findLast((message) => message.role === `user`)?.text;

// Something to say, and whether it is still worth saying once the person has finished.
interface Line {
    readonly say: () => void;
    readonly stands: () => boolean;
}

const keyOf = ({ requestId, step }: SpokenCard): string => `card:${requestId}:${step}`;

export const useVoiceTalk = (pane: VoiceTalkPane): VoiceTalk => {
    const player = pane.player ?? useSpeechPlayer();
    const replies = (): boolean => pane.settings.value?.replies ?? true;
    const interrupts = (): boolean => pane.settings.value?.interrupt ?? false;
    // What this pane has already said, so a re-render or a reconnect never says it twice.
    const said = new Set<string>();
    // Keys this pane started, so it rests only for its own voice, not a reply read aloud by a press elsewhere.
    const own = (key: string): string => `talk:${pane.conversationId()}:${key}`;
    const mine = (key: string | undefined): boolean => key !== undefined && key.startsWith(own(``));
    const audible = (): boolean => player.state.value === `speaking`;

    // The card waiting on the person, a question at a time.
    const asking = computed(() => (pane.awaitingDecision.value && pane.voice.on.value ? pane.cards.card() : undefined));
    const askingKey = (): string | undefined => (asking.value === undefined ? undefined : keyOf(asking.value));

    // What is being said, and what waits for the person to finish; only the latest, as saying something new stops what was
    // being said anyway.
    let line: Line | undefined;
    let held: Line | undefined;
    const listening = (): boolean => pane.voice.listening?.value === true;
    const yields = (): boolean => pane.voice.listening !== undefined && pane.voice.speaking.value;

    const speak = (key: string, text: string, as: `plain` | `reply`, stands: () => boolean): void => {
        if (said.has(key)) {
            return;
        }
        said.add(key);
        const asked = as === `reply` ? lastAsked(pane.messages.value) : undefined;
        const next: Line = {
            stands,
            say: () => {
                line = next;
                void player.say(text, { key: own(key), as, lang: navigator.language, conversationId: pane.conversationId(), asked, yields });
            },
        };
        if (listening()) {
            held = next;
            return;
        }
        next.say();
    };
    watch(listening, (now) => {
        if (now) {
            // Still being made ready: the person was first.
            if (mine(player.speaking.value) && !audible()) {
                held = line;
                player.stop();
            }
            return;
        }
        const waited = held;
        held = undefined;
        if (waited?.stands() === true) {
            waited.say();
        }
    });

    // A finished turn, while the mic is armed: its reply, said short.
    watch(pane.streaming, (now, before) => {
        if (before !== true || now || !pane.voice.on.value || !replies()) {
            return;
        }
        const last = pane.messages.value.findLast((message) => message.role === `assistant` && message.text.trim() !== ``);
        const reply = finalReplyOf(pane.messages.value);
        if (last !== undefined && reply !== undefined) {
            speak(`reply:${last.id}`, reply, `reply`, () => !pane.streaming.value);
        }
    });

    // A card waiting, while the mic is armed: said, and the next words heard are its answer. One of several questions is asked
    // once the one before it was answered aloud; picked by hand, the rest are the reader's to go through as they like.
    let letGo = (): void => {};
    watch(
        () => asking.value?.requestId,
        () => {
            letGo();
            letGo = asking.value === undefined ? () => {} : pane.cards.hold(asking.value);
        },
        { immediate: true },
    );
    let before: SpokenCard | undefined;
    // A card already waiting as this exchange began stands on screen, so it is gone on with only once it was spoken to.
    let met = asking.value?.requestId;
    watch(
        askingKey,
        () => {
            const [card, was] = [asking.value, before];
            before = card;
            if (was !== undefined && player.speaking.value === own(keyOf(was))) {
                player.stop();
            }
            if (card === undefined || card.text === `` || !replies()) {
                return;
            }
            const goesOn = saidLast.value?.requestId === card.requestId && (was?.requestId !== card.requestId || was.step === saidLast.value.step);
            const fresh = was?.requestId !== card.requestId && met !== card.requestId;
            met = undefined;
            if (fresh || goesOn) {
                speak(keyOf(card), card.text, `plain`, () => askingKey() === keyOf(card));
            }
        },
        { immediate: true },
    );

    // The mic rests while this pane's voice speaks, unless talking over it is how it is stopped.
    watch(
        () => mine(player.speaking.value) && !interrupts() && (pane.voice.listening === undefined || audible()),
        (deaf) => pane.voice.rest(deaf),
        { immediate: true },
    );
    watch(pane.voice.speaking, (talking) => {
        if (talking && interrupts() && mine(player.speaking.value)) {
            player.stop();
        }
    });
    onBeforeUnmount(() => {
        held = undefined;
        letGo();
        pane.voice.rest(false);
        if (mine(player.speaking.value)) {
            player.stop();
        }
    });

    return {
        asking,
        intercept: (heard) => {
            const card = asking.value;
            if (card === undefined) {
                return false;
            }
            if (pane.cards.answer(heard) === undefined) {
                speak(`unclear:${card.requestId}:${said.size}`, t(`chat.voiceCards.notUnderstood`), `plain`, () => asking.value !== undefined);
                return true;
            }
            if (mine(player.speaking.value)) {
                player.stop();
            }
            return true;
        },
        hint: computed(() => (mine(player.speaking.value) ? `${t(`chat.voiceReply.speaking`)} · ${t(`chat.voiceReply.stopHint`)}` : undefined)),
    };
};
