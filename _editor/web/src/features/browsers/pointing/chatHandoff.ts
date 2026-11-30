import { shallowRef } from "vue";

// Where Point mode's "Send to chat" goes: the composer of the conversation whose agent opened the window, or for a window
// no agent opened (the person's own), the chat they have in focus. The composer and the board live in features/chat and
// models/fleet, which reach this feature the other way round, so the shell hands the way in from above
// (shell/browserAgents.ts), as it does the agents' turns (agentTurns.ts).

// The conversation a window's picks go to, named for the button that sends them.
export interface ChatTarget {
    readonly id: string;
    readonly title: string | undefined;
}

// What is put in the composer: text added to the draft, files staged as a drop or a paste would stage them. Nothing is
// sent; the person reads it over and sends it.
export interface ChatDraft {
    readonly text: string;
    readonly files: readonly File[];
}

export interface ChatHandoff {
    readonly target: (owner: string | undefined) => ChatTarget | undefined;
    readonly deliver: (target: ChatTarget, draft: ChatDraft) => void;
}

// Until the shell says otherwise there is no chat to send to, and the button says so rather than dropping the picks.
// allow(module-state): handed in once by the runtime above every route, as functions reading the chat panel, which follows the current sandbox itself
const handoff = shallowRef<ChatHandoff>({ target: () => undefined, deliver: () => undefined });

export const provideChatHandoff = (next: ChatHandoff): void => {
    handoff.value = next;
};

export const chatTarget = (owner: string | undefined): ChatTarget | undefined => handoff.value.target(owner);
export const deliverToChat = (target: ChatTarget, draft: ChatDraft): void => handoff.value.deliver(target, draft);
