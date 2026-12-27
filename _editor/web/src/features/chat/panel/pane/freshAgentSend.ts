import { computed, type Ref } from "vue";
import type { SendIntent } from "../../composer/composerIntent";
import type { InputHistory } from "../../drafts/inputHistory";
import { startAgent } from "../../../../models/fleet/agentActions";
import type { ConversationView } from "../../../../models/conversations/panel/useChat-view";
import { stagedFiles, uploading } from "../../drafts/useChatAttachments";

// Cmd/Ctrl+Enter: the draft opens a new agent instead of joining this conversation, as if typed into "New agent". The
// words and staged files leave this box for the new agent's first message, and the caret follows them there. A sandbox that
// does not answer changes nothing but when: the message waits in the new agent's outbox, as any does (turnOutbox.ts).

export interface FreshAgentHost {
    readonly view: ConversationView;
    readonly history: Readonly<Ref<InputHistory | undefined>>;
    // What a plain Send means here; only a message of the person's own may leave for another agent.
    readonly intent: Readonly<Ref<SendIntent>>;
    // Why Send refuses (a file still uploading or failed); the same refusal holds for the new agent.
    readonly refusal: Readonly<Ref<string | undefined>>;
}

// Words that belong to this conversation's own state: placed as the agent's, an armed edit, notes on a pending plan.
const BOUND_HERE: ReadonlySet<SendIntent> = new Set([`place`, `edit`, `plan`]);

export const useFreshAgentSend = (host: FreshAgentHost) => {
    const { view } = host;
    const { draft, attachments } = view;
    // A chat with nothing sent yet already is a new agent, so the key just sends there; another box's chat would open
    // its new agent in this browser's box, so it sends there too.
    const offered = computed(() => {
        const chat = view.conversation.value;
        const started = chat.registered.value || chat.session.value !== undefined || view.messages.value.length > 0;
        return (
            started &&
            chat.box.value === undefined &&
            view.connected.value &&
            draft.value.trim().length > 0 &&
            host.refusal.value === undefined &&
            !BOUND_HERE.has(host.intent.value)
        );
    });
    return {
        offered,
        // Whether the draft went to a new agent; false leaves the key to the ordinary send.
        start: (): boolean => {
            if (!offered.value) {
                return false;
            }
            const chat = view.conversation.value;
            const go = (opening: { readonly caret?: false } = {}): void => {
                const text = chat.draft.value.trim();
                const files = stagedFiles(chat.attachments.value);
                // allow(agent-runs): sent from a composer, which says its model
                startAgent(text, undefined, undefined, { ...opening, ...(files.length > 0 ? { files } : {}) });
                host.history.value?.record(text);
                chat.draft.value = ``;
                chat.attachments.value = [];
            };
            // Files still going up are this box's to wait for: the new agent's message can only name them once they are there.
            // By then the reader may be typing elsewhere, so the caret stays with them.
            if (uploading(attachments.value)) {
                chat.held.hold(() => go({ caret: false }));
            } else {
                go();
            }
            return true;
        },
    };
};
