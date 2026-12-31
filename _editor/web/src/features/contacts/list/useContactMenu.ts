import type { ContextMenu } from "@intentic/ui";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref, shallowRef, useTemplateRef } from "vue";
import { useRouter } from "vue-router";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { here, page } from "../../../lib/routes/links";
import { mayCall, startCall, useCalls } from "../../../models/calls/useCalls";
import { chatsToPick, namedChat } from "../../../models/contacts/chats/chatsHere";
import { endFollow, reachesChats, setFollow, useFollows } from "../../../models/contacts/chats/follows";
import type { ChatPartner } from "../../../models/contacts/conversations";
import { useMessagesApi } from "../../../models/contacts/messagesApi";
import { useAgents } from "../../../models/fleet/useAgents";
import { contactMenuItems } from "./contactMenu";

// The one menu the contacts' rows open (contactMenu.ts), for whichever row was pressed. `menu` is the template's own
// ref="menu" on its <ContextMenu>.
export const useContactMenu = () => {
    const router = useRouter();
    const api = useMessagesApi();
    const { can } = useAccess();
    const { fleet } = useAgents();
    const { follows } = useFollows();
    const { served, current } = useCalls();

    const menu = useTemplateRef<InstanceType<typeof ContextMenu>>(`menu`);
    const on = shallowRef<ChatPartner>();
    const shown = ref(false);
    const items = computed((): MenuItem[] => {
        const partner = on.value;
        if (partner === undefined || !shown.value) {
            return [];
        }
        const settable = reachesChats(partner.contact) && can(`messages.follow`);
        return contactMenuItems(
            {
                follows: settable ? follows.value.filter((follow) => follow.contact === partner.id && follow.thread === undefined) : undefined,
                chats: chatsToPick(fleet.value).map(({ id }) => namedChat(id)),
                titleOf: (chat) => namedChat(chat).title,
                callable: served.value && current.value === undefined && mayCall(partner.contact),
            },
            {
                follow: (chat) => void setFollow(api, { contact: partner.id, chat }),
                unfollow: (follow) => void endFollow(api, follow),
                info: () => void router.push(here(page.contacts(partner.id, { query: { info: `1` } }))),
                call: (video) => void startCall([partner.id], video),
            },
        );
    });
    const open = (partner: ChatPartner, event: Event): void => {
        on.value = partner;
        shown.value = true;
        menu.value?.show(event);
    };
    return { items, open, name: computed(() => on.value?.name), closed: () => (shown.value = false) };
};
