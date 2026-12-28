import { computed, type Ref, watch } from "vue";
import type { SendLater } from "../../../../models/conversations/drafts/sendLater";
import type { Conversation } from "../../../../models/conversations/session/conversation";

// The send's caret menu at work (ChatPane's split send): a pick in it is the send itself, booked for when it says. On an
// empty box over a paused chat the pick books the Continue instead. Words that came back from the queue with their time
// have it on the press, so the menu is then the one place that sends them now (2026-12-28).

export interface SendCaretHost {
    readonly conversation: () => Conversation;
    // The caret's menu, and whether the caret stands at all.
    readonly open: Ref<boolean>;
    readonly shown: Readonly<Ref<boolean>>;
    readonly staged: Readonly<Ref<boolean>>;
    readonly continueLaterOffered: Readonly<Ref<boolean>>;
    readonly continueLater: (later: SendLater) => void;
    readonly submit: () => void;
}

/**
 * Whether the menu sends the words now: they came back with a time of their own (composerSend's `scheduledKind`). Not on a
 * spent account, where the press without its time waits for the reopen instead. Apart from the menu, which stands by it.
 */
export const useSendsNow = (on: {
    readonly staged: Readonly<Ref<boolean>>;
    readonly scheduledKind: Readonly<Ref<`picked` | `reopen` | undefined>>;
    readonly spentUntil: Readonly<Ref<number | undefined>>;
}) => computed(() => on.staged.value && on.scheduledKind.value === `picked` && on.spentUntil.value === undefined);

export const useSendCaret = (host: SendCaretHost) => {
    // A caret that leaves takes its menu with it, so nothing floats over a composer gone back to a plain Send.
    watch(host.shown, (shown) => {
        if (!shown) {
            host.open.value = false;
        }
    });
    return {
        sendNow: (): void => {
            host.open.value = false;
            host.conversation().sendLater.value = undefined;
            host.submit();
        },
        sendAt: (later: SendLater): void => {
            host.open.value = false;
            if (!host.staged.value && host.continueLaterOffered.value) {
                host.continueLater(later);
                return;
            }
            host.conversation().sendLater.value = later;
            host.submit();
        },
    };
};
