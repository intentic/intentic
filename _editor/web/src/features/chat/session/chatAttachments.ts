import { type Ref, watchEffect } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { conversations } from "../../../models/conversations/tabs/useChat-tabs";
import { attachmentsWaiting, takeQueuedAttachments } from "../drafts/pendingAttachments";
import { useChatAttachments } from "../drafts/useChatAttachments";

// A handoff can arrive while a different pane is on screen. Take it as soon as its conversation exists and the
// sandbox answers. Pull the batch before staging anything so a second reader cannot take the same file.
export const startQueuedAttachments = (
    open: () => readonly Pick<Conversation, "conversationId" | "attachments" | "box">[] = () => conversations.value,
    reachable: Ref<boolean> = useSandbox().reachable,
): void => {
    watchEffect(() => {
        if (!attachmentsWaiting() || !reachable.value) {
            return;
        }
        for (const chat of open()) {
            const queued = takeQueuedAttachments(chat.conversationId);
            if (queued.length === 0) {
                continue;
            }
            // Only a drop needs an agent account. A handoff, like the paperclip, needs the sandbox alone.
            const { attach } = useChatAttachments({ attachments: chat.attachments, at: chat.box, reachable, connected: reachable });
            for (const entry of queued) {
                attach(entry.file);
                entry.taken?.();
            }
        }
    });
};
