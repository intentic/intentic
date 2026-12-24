import { useDevice } from "@intentic/ui";
import { ref, type Ref, watch } from "vue";
import type { Conversation } from "../../../../models/conversations/session/conversation";

/**
 * The model picker's open flag. It opens by itself as a stop hands the words back before anything of them was sent: a
 * turn stopped that early was about to go to the wrong place, and picking the right one is what comes next. Sending from
 * there closes it. Not on a phone, whose sheet would cover the words and the note that nothing was sent.
 */
export const useModelOpen = (conversation: () => Conversation): Ref<boolean> => {
    const open = ref(false);
    const { mobile } = useDevice();
    watch(
        () => [conversation(), conversation().turn.back.calledBack.value] as const,
        ([chat, called], [before, calledBefore]) => {
            // Another chat shown in this pane is not a stop pressed in it.
            if (chat === before && !mobile.value && (called?.here ?? calledBefore?.here) === true) {
                open.value = called !== undefined;
            }
        },
    );
    return open;
};
