import { chatsGranted, type S2sContact, type S2sFollow } from "@intentic/sandbox-contract/schemas/s2s";
import { t } from "@intentic/ui/i18n";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { useTier } from "../../../client/sandbox/useTier";
import { S2S_FOLLOWS } from "../../../lib/queryKeys";
import { operationKey, startOperation, useOperation } from "../../../workbench/operations/operations";
import { type MessagesApi, useMessagesApi } from "../messagesApi";
import { followsChanged } from "../useMessages";

// THE CHATS HERE THAT FOLLOW A CONTACT (2026-12-31): each hears every message it sends and starts working on it, beside the
// chat a message answers, which hears it with nothing set. A person sets one from the contact (its conversation's bar, its
// Info, its row's menu) or from the chat's own menu, or asks the chat's agent to, which sets it for itself (`contacts follow`).

/** Whether the daemon has chats hear messages at all: one from before it files them, and nothing of this is offered. */
export const followsServed = (): boolean => supportsRoute(`messages.follows`);

/** Every follow the reader may know of, oldest first. Read again on the push that says a message or a contact moved. */
export const useFollows = (enabled: MaybeRefOrGetter<boolean> = true) => {
    const api = useMessagesApi();
    const { isGuest } = useTier();
    const { query, loaded } = useSandboxQuery({
        queryKey: S2S_FOLLOWS.of(),
        queryFn: async () => (await api.follows()).follows,
        enabled: computed(() => toValue(enabled) && !isGuest.value && followsServed()),
    });
    return { loaded, follows: computed((): readonly S2sFollow[] => query.data.value ?? []) };
};

/** Whether a contact's messages may reach a chat here, so whether one can follow it. */
export const reachesChats = (contact: Pick<S2sContact, `state` | `grants`> | undefined): boolean =>
    contact?.state === `accepted` && chatsGranted(contact.grants) !== `off`;

const followWork = operationKey<void>()((contact: string) => `contacts/follows/${contact}`);

const written = (contact: string, api: MessagesApi, write: (api: MessagesApi) => Promise<unknown>) =>
    startOperation(followWork(contact), {
        what: t(`sandbox.contacts.follows.title`),
        quiet: true,
        busy: `queue`,
        failed: t(`sandbox.contacts.follows.failed`),
        task: async () => {
            await write(api);
            await followsChanged();
        },
    });

/** Has a chat follow a contact, or changes what it is to do with the messages. */
export const setFollow = (api: MessagesApi, { contact, chat, thread }: Pick<S2sFollow, `contact` | `chat` | `thread`>, ask?: string) => {
    const words = ask?.trim() ?? ``;
    return written(contact, api, (to) =>
        to.follow({ contact, chat, ...(thread === undefined ? {} : { thread }), ...(words === `` ? {} : { ask: words }) }),
    );
};

export const endFollow = (api: MessagesApi, { contact, id }: Pick<S2sFollow, `contact` | `id`>) => written(contact, api, (to) => to.unfollow(id));

/** The chats that follow one contact, and what changes them. */
export const useContactFollows = (contact: () => string) => {
    const api = useMessagesApi();
    const { follows, loaded } = useFollows();
    const work = useOperation(() => followWork(contact()));
    return {
        loaded,
        follows: computed(() => follows.value.filter((follow) => follow.contact === contact())),
        busy: work.busy,
        failure: work.failure,
        add: (chat: string) => setFollow(api, { contact: contact(), chat }),
        ask: (follow: S2sFollow, words: string) => setFollow(api, follow, words),
        end: (follow: S2sFollow) => endFollow(api, follow),
    };
};
