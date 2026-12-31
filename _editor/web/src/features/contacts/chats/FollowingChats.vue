<script setup lang="ts">
import type { S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { Button, Icon, Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, shallowRef } from "vue";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { namedChat } from "../../../models/contacts/chats/chatsHere";
import { reachesChats, useContactFollows } from "../../../models/contacts/chats/follows";
import type { ChatPartner } from "../../../models/contacts/conversations";
import { showById } from "../../../models/fleet/useAgents-actions";
import ChatPick from "./ChatPick.vue";
import FollowAsk from "./FollowAsk.vue";

// THE CHATS THAT FOLLOW A CONTACT, each with what it is to do with the messages, changed where it is read. The conversation's
// bar opens it as a panel and the contact's Info holds it. A chat is added in one press; its words can wait, since a chat
// with none reads the message and decides, as it does one a person sends it. A chat's name opens it.

const { partner, threads } = defineProps<{
    partner: ChatPartner;
    /** The contact's threads, for the topic of a follow that is of one alone. */
    threads: readonly S2sThreadSummary[];
}>();

const t = useT();
const { can } = useAccess();
const { follows, busy, failure, add, ask, end } = useContactFollows(() => partner.id);

const reaches = computed(() => reachesChats(partner.contact));
const changes = computed(() => can(`messages.follow`));
const rows = computed(() =>
    follows.value.map((follow) => ({
        follow,
        chat: namedChat(follow.chat),
        topic: follow.thread === undefined ? undefined : (threads.find(({ id }) => id === follow.thread)?.subject ?? t(`sandbox.contacts.follows.oneThread`)),
    })),
);
const whole = computed(() => follows.value.filter(({ thread }) => thread === undefined).map(({ chat }) => chat));

const picking = ref(false);
const from = shallowRef<HTMLElement>();
const openPick = async (event: MouseEvent): Promise<void> => {
    from.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
    await nextTick();
    picking.value = true;
};
</script>

<template>
    <div class="flex flex-col gap-3" data-following-chats>
        <p class="text-xs text-muted">
            {{ !reaches ? t(`sandbox.contacts.follows.off`) : rows.length === 0 ? t(`sandbox.contacts.follows.none`, { name: partner.name }) : t(`sandbox.contacts.follows.what`, { name: partner.name }) }}
        </p>
        <ul v-if="rows.length > 0" class="flex flex-col gap-3">
            <li v-for="{ follow, chat, topic } in rows" :key="follow.id" class="flex items-start gap-2" :data-follow="follow.chat">
                <Icon
                    :name="chat.standing?.icon ?? `comments`"
                    :spin="chat.standing?.spin === true"
                    class="w-4 shrink-0 text-xs"
                    :class="chat.standing?.class ?? `text-subtle`"
                    :aria-label="chat.standing?.label"
                />
                <div class="flex min-w-0 flex-1 flex-col">
                    <button type="button" class="max-w-full cursor-pointer self-start truncate text-left text-xs font-medium text-content hover:underline" v-tooltip.bottom.overflow="chat.title" @click="showById(follow.chat)">
                        {{ chat.title }}
                    </button>
                    <span v-if="topic" class="text-2xs text-subtle" data-follow-topic>{{ t(`sandbox.contacts.follows.onlyIn`, { topic }) }}</span>
                    <FollowAsk :ask="follow.ask" :chat="chat.title" :editable="changes && reaches" @keep="ask(follow, $event)" />
                </div>
                <button
                    v-if="changes"
                    type="button"
                    :class="ui.iconButton({ size: `sm` })"
                    :disabled="busy"
                    :aria-label="t(`sandbox.contacts.follows.end`, { chat: chat.title })"
                    v-tooltip.left="t(`ui.action.remove`)"
                    data-unfollow
                    @click="end(follow)"
                >
                    <Icon name="times" class="text-xs" />
                </button>
            </li>
        </ul>
        <Notice v-if="failure" :of="failure" />
        <div v-if="changes && reaches">
            <Button :label="t(`sandbox.contacts.follows.add`)" size="small" tier="boring" :disabled="busy" data-add-follow @click="openPick">
                <template #icon><Icon name="plus" /></template>
            </Button>
        </div>
        <ChatPick v-if="from" v-model="picking" :anchor="from" :header="t(`sandbox.contacts.follows.add`)" :without="whole" @pick="add" />
    </div>
</template>
