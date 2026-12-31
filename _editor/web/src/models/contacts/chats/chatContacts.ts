import { computed } from "vue";
import { useAuth } from "../../../client/auth/useAuth";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import type { ChatContacts } from "../../fleet/presses/agentMenu";
import { useMessagesApi } from "../messagesApi";
import { useContacts } from "../useMessages";
import { endFollow, followsServed, reachesChats, setFollow, useFollows } from "./follows";

/**
 * The contacts a chat's own menu offers it to follow, and the press that starts or ends one. Each surface that draws the
 * menu hands it in (useAgentMenu), because the fleet's models may not read the contacts'.
 */
export const useChatContacts = (): ChatContacts => {
    const { user } = useAuth();
    const { can } = useAccess();
    const messages = useMessagesApi();
    const mayFollow = computed(() => followsServed() && can(`messages.follow`));
    const { contacts } = useContacts(mayFollow);
    const { follows } = useFollows(mayFollow);
    // A person's contact is that person's alone to be told of.
    const followable = computed(() =>
        mayFollow.value
            ? contacts.value.filter((contact) => reachesChats(contact) && (contact.scope.kind === `sandbox` || contact.scope.person === user.value?.email))
            : [],
    );
    return {
        contacts: (agent) =>
            followable.value.map(({ id, name }) => ({
                id,
                name,
                follow: follows.value.find((follow) => follow.chat === agent.id && follow.contact === id && follow.thread === undefined),
            })),
        follow: (agent, { id, follow }) => void (follow === undefined ? setFollow(messages, { contact: id, chat: agent.id }) : endFollow(messages, follow)),
    };
};
