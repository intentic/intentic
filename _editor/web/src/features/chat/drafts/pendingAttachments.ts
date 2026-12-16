import { sandboxShallowRef } from "@intentic/extension-api";

export interface QueuedAttachment {
    readonly conversationId: string;
    readonly file: File;
    // Told once the composer has taken the file, so the arrival can say so only when it is true.
    readonly taken?: () => void;
}

// One sandbox's conversations' files, so a switch lets go of any the old sandbox's composers never took.
const queue = sandboxShallowRef<readonly QueuedAttachment[]>(() => []);

/** Queues a file for the composer of `conversationId`. */
export const queueAttachment = (entry: QueuedAttachment): void => {
    queue.value = [...queue.value, entry];
};

/** The files queued for `conversationId`, in the order they came, taken out of the queue. */
export const takeQueuedAttachments = (conversationId: string): readonly QueuedAttachment[] => {
    const taken = queue.value.filter((entry) => entry.conversationId === conversationId);
    if (taken.length > 0) {
        queue.value = queue.value.filter((entry) => entry.conversationId !== conversationId);
    }
    return taken;
};

export const attachmentsWaiting = (): boolean => queue.value.length > 0;
