import { computed, readonly, ref } from "vue";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { assistantSandbox, assistantUnsaid, ownSandboxes } from "./assistantSandbox";

// WHEN THE QUESTION WHERE THE ASSISTANT LIVES IS UP (features/home/room/offer/AssistantOffer.vue): once the person has a second sandbox of their own,
// until they answered it, and again while they are moving it (features/home/room/reach/HomeReach.vue).

const { sandboxes } = useSandbox();

// the person pressed "Move it", in this window
const moving = ref(false);
// what the yes just given set going, said in the question's place until it is put away; this window's
const answered = ref(false);

export const assistantMoving = readonly(moving);
export const assistantAnswered = readonly(answered);

/** Whether the question is up, for either reason. */
export const assistantAsked = computed(
    () => (moving.value && assistantSandbox.value !== undefined) || (assistantUnsaid.value && ownSandboxes(sandboxes.value).length > 1),
);

export const askToMoveAssistant = (): void => {
    answered.value = false;
    moving.value = true;
};

/** The question is answered, or put away. */
export const assistantAnswer = (yes: boolean): void => {
    moving.value = false;
    answered.value = yes;
};
