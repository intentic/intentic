import { t } from "@intentic/ui/i18n";
import { composingConversation } from "../../conversations/panel/useChat-reveal";
import { offerWords } from "../../conversations/drafts/offeredWords";
import { showComposer } from "../agentActions";
import type { FleetAgent } from "../useAgents-fleet";

// A NEW CHAT THAT FOLLOWS ANOTHER: an ordinary agent on the main line, whose first words name the chat it follows, for the
// reader to finish and send. Its agent looks that chat up by the name (`agents show`), so nothing of it is copied in. It
// used to be typed by hand: copy the name, open a new chat, write "As a follow-up to" (83 chats in 60 days, 2026-12-29).
// Not a fresh session (freshSession.ts), which opens on the other's copy, hangs under its card and lands back into it.

/** Opens it with its opening words in the composer, in the role and project of the chat it follows. Pressed on another chat
 *  before anything was added, it follows that one instead. */
export const draftFollowUp = (origin: Pick<FleetAgent, "id" | "actsAs" | "startIn">): void => {
    const conversation = composingConversation();
    conversation.selection.apply({ kind: `set`, picks: { actsAs: origin.actsAs, startIn: origin.startIn } });
    offerWords(conversation, `${t(`agents.agentSessionMenu.followUpOpening`, { name: origin.id })} `);
    showComposer(conversation);
};
