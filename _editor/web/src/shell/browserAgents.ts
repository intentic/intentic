import { turnWorking } from "../models/agent-status/agentStatus-standing";
import { agentDisplayTitle } from "../models/agent-status/agentStatus-meta";
import { agentById } from "../models/fleet/useAgents-fleet";
import { openById } from "../models/fleet/useAgents-actions";
import { openConversation, revealConversation } from "../models/fleet/agentActions";
import { summonChat } from "../models/conversations/run/summon";
import { useChat } from "../models/conversations/run/useChat";
import { provideAgentTurns } from "../features/browsers/agentTurns";
import { provideChatHandoff, type ChatDraft, type ChatTarget } from "../features/browsers/pointing/chatHandoff";
import { queueAttachment } from "../features/chat/drafts/pendingAttachments";

// Point mode's picks into a chat's composer: the chat shown with the caret in it, the text after whatever was already
// drafted there, and each image staged as a drop would stage it (pendingAttachments.ts), uploaded by the composer that
// takes it. Nothing is sent.
const deliver = (target: ChatTarget, draft: ChatDraft): void => {
    if (openConversation(target.id) === undefined) {
        openById(target.id, target.title);
    }
    const conversation = openConversation(target.id) ?? useChat().active.value;
    const before = conversation.draft.value.trimEnd();
    conversation.draft.value = before === `` ? draft.text : `${before}\n\n${draft.text}`;
    for (const file of draft.files) {
        queueAttachment({ conversationId: conversation.conversationId, file });
    }
    summonChat({ kind: `reveal`, verb: `show`, entries: [conversation], focus: conversation.conversationId, caret: true });
    revealConversation(conversation);
};

/**
 * Tells the browser view about the agents behind its windows, from the board: whose turn is running and what each
 * conversation is called; and hands it the way into a chat's composer for what the person points at. Wired here, above
 * the features, because they reach each other the other way round.
 */
export const startBrowserAgents = (): void => {
    provideAgentTurns({
        running: (conversation) => {
            const agent = agentById(conversation);
            return agent !== undefined && turnWorking(agent);
        },
        title: (conversation) => agentById(conversation)?.title,
    });
    provideChatHandoff({
        // The window's agent's conversation; a window no agent opened goes to the chat in focus.
        target: (owner) => {
            if (owner !== undefined) {
                const agent = agentById(owner);
                return { id: owner, title: agent === undefined ? undefined : agentDisplayTitle(agent) };
            }
            const focused = useChat().active.value;
            return { id: focused.conversationId, title: focused.title.value ?? undefined };
        },
        deliver,
    });
};
