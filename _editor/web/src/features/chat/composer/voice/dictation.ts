import { sandboxValue } from "@intentic/extension-api";
import { effectScope, type Ref, watch } from "vue";
import { useVoiceInput, type VoiceInput } from "../../../../models/voice/useVoiceInput";

interface Listener {
    readonly grew: () => void;
    readonly intercept: (text: string) => boolean;
    readonly heard: () => void;
}

const joinWords = (before: string, after: string): string => (before.length > 0 ? `${before} ${after}` : after);

// The link belongs to the conversation's draft. Only live speech may answer a card or arm a send in the capturing
// pane. Once it leaves, the remaining finals still replace the guess in this draft, even if a different chat is open.
const createDictation = (draft: Ref<string>, input: VoiceInput) => {
    let owner: Listener | undefined;
    let beforeGuess: string | undefined;
    const showGuess = (guess: string): void => {
        if (guess !== ``) {
            beforeGuess ??= draft.value.trim();
            draft.value = joinWords(beforeGuess, guess);
        } else if (beforeGuess !== undefined) {
            draft.value = beforeGuess;
            beforeGuess = undefined;
        }
        owner?.grew();
    };
    // A phrase's final replaces its guess before the next guess appears. This watch lives with the input.
    effectScope(true).run(() => watch(input.interim, showGuess, { flush: `sync` }));
    return {
        input,
        start: (listener: Listener): void => {
            owner = listener;
            input.start((text, { live }) => {
                const committed = beforeGuess ?? draft.value.trim();
                beforeGuess = undefined;
                const intercepted = live && owner?.intercept(text) === true;
                draft.value = intercepted ? committed : joinWords(committed, text);
                owner?.grew();
                if (live && !intercepted) {
                    owner?.heard();
                }
            });
        },
        leave: (listener: Listener): void => {
            if (owner === listener) {
                owner = undefined;
                if (input.state.value !== `idle`) {
                    input.stop();
                }
            }
        },
        quit: (): void => {
            // Typing accepts the running guess as written text.
            beforeGuess = undefined;
            owner = undefined;
            input.abandon();
        },
    };
};

const links = sandboxValue(() => new WeakMap<Ref<string>, ReturnType<typeof createDictation>>());
export const dictationFor = (draft: Ref<string>, input?: VoiceInput) => {
    const held = links.value.get(draft);
    if (held !== undefined) {
        return held;
    }
    const link = createDictation(draft, input ?? useVoiceInput());
    links.value.set(draft, link);
    return link;
};
