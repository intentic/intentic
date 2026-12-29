import type { ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import { shallowRef } from "vue";

/**
 * A conversation's queue as the sandbox last told this window. It is told on several roads at once (the roster, the answer
 * to every press, a booking drawn ahead of both) and they arrive in any order, so there is one way in, and of two copies
 * the one written last stands: a card read late must not undo a change made here.
 */
export class HeardQueue {
    private readonly newest = shallowRef<ConversationQueue | undefined>();

    constructor(queue?: ConversationQueue) {
        this.hear(queue);
    }

    get value(): ConversationQueue | undefined {
        return this.newest.value;
    }

    hear(queue: ConversationQueue | undefined): void {
        const held = this.newest.value;
        if (queue !== undefined && (held === undefined || held.revision <= queue.revision)) {
            this.newest.value = queue;
        }
    }

    /** The conversation is gone. The next one under this chat counts its queue from the start, so no revision is kept. */
    forget(): void {
        this.newest.value = undefined;
    }
}
