import { sandboxScopeGuard } from "@intentic/extension-api";
import type { S2sThread } from "@intentic/sandbox-contract/schemas/s2s";
import { computed, onScopeDispose, type Ref, shallowReactive, watch } from "vue";
import { onScreen } from "../../workbench/window/onScreen";
import { unreadThreadsOf } from "./conversations";
import { useMessagesApi } from "./messagesApi";
import { threadsChanged } from "./useMessages";

// The conversation may be mounted under the Info pane. It registers what is actually showing and the window
// runner also requires the document and desktop window to be on screen before acknowledging an arrival.
interface Timeline {
    readonly threads: Readonly<Ref<readonly S2sThread[]>>;
    readonly visible: Readonly<Ref<boolean>>;
    readonly current: () => boolean;
    readonly markRead: (id: string) => Promise<void>;
}

// allow(module-state): the timelines mounted in this window; removed on disposal and gated by their sandbox generation
const timelines = shallowReactive(new Set<Timeline>());

export const showTimeline = (threads: Timeline[`threads`], visible: Timeline[`visible`]): void => {
    const timeline = { threads, visible, current: sandboxScopeGuard(), markRead: useMessagesApi().markRead };
    timelines.add(timeline);
    onScopeDispose(() => timelines.delete(timeline));
};

export const startMessageReads = (): void => {
    const shown = computed(() => {
        const unread = new Map<string, { last: string; markRead: Timeline[`markRead`] }>();
        if (onScreen.value) {
            for (const view of timelines) {
                if (!view.visible.value || !view.current()) {
                    continue;
                }
                for (const { id, last } of unreadThreadsOf(view.threads.value)) {
                    unread.set(id, { last, markRead: view.markRead });
                }
            }
        }
        return unread;
    });
    let seen = new Map<string, string>();
    watch(
        () => JSON.stringify([...shown.value].map(([id, entry]) => [id, entry.last])),
        () => {
            const next = new Map<string, string>();
            const writes: Promise<void>[] = [];
            for (const [id, { last, markRead }] of shown.value) {
                next.set(id, last);
                if (seen.get(id) !== last) {
                    writes.push(markRead(id));
                }
            }
            seen = next;
            if (writes.length > 0) {
                // A failed acknowledgement stays unread and can be retried on the next visit.
                void Promise.allSettled(writes).then((answers) => {
                    if (answers.some((answer) => answer.status === `fulfilled`)) {
                        void threadsChanged();
                    }
                });
            }
        },
        { immediate: true, flush: `post` },
    );
};
