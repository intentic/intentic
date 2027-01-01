import { isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { Router } from "vue-router";
import { senderContact } from "../../../../models/contacts/senderContact";
import { useContacts } from "../../../../models/contacts/useMessages";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import type { ChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { useAgents } from "../../../../models/fleet/useAgents";
import { landOfRow } from "../../../../models/home/homeCommits";
import { boardRoute, deviceRoute } from "../../../../models/sandbox/devices/deviceLinks";
import { contactsPath } from "../../../../models/sandbox/sandboxNav";
import { noticeActionOf } from "../../transcript/notices/noticeActions";
import NoticeHomeCommit from "../../transcript/notices/NoticeHomeCommit.vue";
import { noticeWaitIn } from "../../transcript/notices/noticeWait";

type RowSurface = Required<
    Pick<ChatSurface, `home` | `jobs` | `noticeWait` | `noticeActions` | `conversationTitle` | `peekConversation` | `openDevices` | `useWordsSender`>
>;

// What a pane's rows ask of their conversation as it stands now, beside what its cards reach (paneSurface.ts). Read off the
// pane's own conversation rather than its parent's, so a subagent's record answers for itself.
export const rowSurface = (conversation: () => Conversation, router: Router): RowSurface => {
    const { agentById, show } = useAgents();
    const home = (): boolean => isHomeConversationId(conversation().conversationId);
    return {
        home,
        jobs: () => agentById(conversation().conversationId)?.jobs,
        noticeWait: noticeWaitIn(conversation),
        noticeActions: (row) => {
            const action = noticeActionOf(row);
            return [...(action === undefined ? [] : [action]), ...(home() && landOfRow(row) !== undefined ? [NoticeHomeCommit] : [])];
        },
        conversationTitle: (id) => {
            const card = agentById(id);
            return card === undefined ? undefined : (card.title ?? id);
        },
        peekConversation: (id) => {
            const card = agentById(id);
            if (card !== undefined) {
                show(card, `peek`);
            }
        },
        openDevices: (runner) => void router.push(runner === undefined ? boardRoute() : deviceRoute(runner)),
        useWordsSender: () => {
            const { contacts } = useContacts();
            return (words) => {
                const contact = senderContact(contacts.value, words);
                return contact === undefined ? undefined : { fingerprint: contact.fingerprint, route: contactsPath(contact.id) };
            };
        },
    };
};
