<script setup lang="ts">
import { Avatar, Button, ui, useDevice } from "@intentic/ui";
import type { S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { formatDayHeading, formatDayHeadingShort } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { joinCall, mayCall, readyToCall, startCall, useCalls } from "../../../models/calls/useCalls";
import type { ChatPartner } from "../../../models/contacts/conversations";
import type { partnerAvatar } from "../../../models/contacts/sandboxFace";
import { tipWithShortcut } from "../../../workbench/commands/useCommands";
import FollowPress from "../chats/FollowPress.vue";

// WHO THE CONVERSATION IS WITH, AND WHERE THE READER IS IN IT, on one line: the conversation's segment of the window's top bar (`.view-header`), blended,
// at the height and on the centre line of the agent chat's own (ChatTabs.vue), which often stands right beside it. It keeps
// to the messages' column, its face over their faces and its name over their words, so the two read as one. Only the name
// is said, and that somebody there is writing while they are; the address, whom it speaks for and when it was last heard
// from are Info's (ContactInfo.vue), a press on the name or on the (i) away. Until 2026-12-24 a second line said all three
// at all times, under a page's padding, and took 80px off the top of every conversation.
//
// The middle is the timeline's: the day whose messages are at the top of it, in the place of the heading that has just gone
// up under the bar and for as long as those messages are there, at the newest one too. Finding words takes the day's place.
// Neither covers a message; until 2026-12-25 both floated over the first of them, the day only while the reader scrolled.
// Where the column is narrow the day is written short beside the presses, and the search has the whole bar. A phone's bar with
// somebody to call has no room for the day beside the name, and the name stays.

const props = defineProps<{
    partner: ChatPartner;
    face: ReturnType<typeof partnerAvatar>;
    /** The list is not beside it: the way back is drawn here. */
    compact?: boolean;
    /** Somebody there is writing now. */
    writes: boolean;
    /** There are words to search. */
    searchable: boolean;
    finding: boolean;
    /** The day whose messages are at the top of the timeline; none while a day's own heading is there. */
    day?: number | undefined;
    infoOpen: boolean;
    /** The contact's threads, where chats here can follow it; none where the sandbox is too old for it. */
    threads?: readonly S2sThreadSummary[] | undefined;
}>();
const emit = defineEmits<{ back: []; find: []; info: [] }>();
defineSlots<{ /** The search, while it is open. */ find?: () => unknown }>();

const t = useT();
const { mobile } = useDevice();
// A phone's bar is a row to press with a thumb, as the chat's is there (ChatTabsMobile.vue).
const press = computed(() => (mobile.value ? `xl` : `md`));
/* CALLING, where the two may write to each other (models/calls/). One going on with them that this window is not in is joined;
   while this window is in any, neither is offered. */
const { served, current, goingOn } = useCalls();
const callable = computed(() => served.value && current.value === undefined && mayCall(props.partner.contact));
const going = computed(() => (callable.value ? goingOn.value.get(props.partner.id) : undefined));
// So that the ring goes out at the press, and not once a way to them is found.
watch(
    () => (callable.value ? props.partner.id : undefined),
    (contact) => contact !== undefined && readyToCall(contact),
    { immediate: true },
);
const join = (): void => {
    const sandbox = activeSandboxId.value;
    if (sandbox !== undefined && going.value !== undefined) {
        void joinCall(sandbox, going.value, false);
    }
};

const findTip = computed(() => tipWithShortcut(t(`sandbox.contacts.chat.find`), `messages.find`));
</script>

<template>
    <!-- It keeps the room the timeline's scrollbar takes, on both sides as the timeline does, so the two columns stand on the
         same lines whatever a browser's bar measures. Under the desktop window's buttons (`data-window-corner`) the right end
         gives up their width: the left gives as much, as far as the column's own margin goes, so it stays over the messages. -->
    <header
        class="view-header view-header-blend relative z-10 overflow-hidden px-[calc(var(--ui-page-padding)-6px)] [scrollbar-gutter:stable_both-edges] [&[data-window-corner=width]]:pl-[max(calc(var(--ui-page-padding)-6px),min(var(--window-controls-width),calc((100cqw-44.5rem)/2-6px)))]"
        :class="mobile ? `h-12` : ``"
        data-conversation-bar
    >
        <div class="@container mx-auto flex h-full w-full max-w-[44.5rem] items-center gap-1">
            <div class="flex min-w-0 items-center gap-1" :class="finding ? `max-w-2/5 @max-md:hidden` : `flex-1`">
                <button v-if="compact" type="button" :class="ui.iconButton({ size: press }, mobile ? `-ml-2.5` : `-ml-1.5`)" :aria-label="t(`sandbox.contacts.chat.back`)" @click="emit(`back`)">
                    <Icon name="arrow-left" />
                </button>
                <h2 class="flex min-w-0">
                    <button
                        type="button"
                        class="ui-row-select flex min-w-0 items-center gap-3 rounded-full text-left"
                        :class="mobile ? `h-10` : `h-7 pr-3`"
                        :aria-expanded="infoOpen"
                        data-conversation-who
                        @click="emit(`info`)"
                    >
                        <Avatar :size="28" :name="partner.name" v-bind="face" aria-hidden="true" />
                        <span class="flex min-w-0 items-baseline gap-2">
                            <span class="truncate text-sm font-medium text-content" v-tooltip.bottom.overflow="partner.name">{{ partner.name }}</span>
                            <span v-if="writes" class="shrink-0 text-xs font-normal text-link" data-writes>{{ t(`sandbox.contacts.chat.writing`) }}</span>
                        </span>
                    </button>
                </h2>
            </div>
            <div v-if="finding" class="min-w-0 flex-1"><slot name="find" /></div>
            <!-- On the column's centre, as the headings are: both sides of it are given the same room. -->
            <div v-else-if="!mobile || !callable" class="shrink-0">
                <Transition enter-active-class="transition-opacity duration-150" leave-active-class="transition-opacity duration-150" enter-from-class="opacity-0" leave-to-class="opacity-0">
                    <p v-if="day !== undefined" class="px-1 text-2xs font-medium text-muted @md:px-2" data-day-at-top>
                        <span class="hidden first-letter:uppercase @md:block">{{ formatDayHeading(day) }}</span>
                        <span class="block first-letter:uppercase @md:hidden">{{ formatDayHeadingShort(day) }}</span>
                    </p>
                </Transition>
            </div>
            <div class="flex items-center justify-end gap-1" :class="finding ? `@max-md:hidden` : `@md:flex-1`">
                <Button v-if="going !== undefined" size="small" tier="accent" class="mr-1" :label="t(`calls.join`)" data-call-join @click="join" />
                <template v-else-if="callable">
                    <button type="button" :class="ui.iconButton({ size: press })" :aria-label="t(`calls.voiceCall`)" v-tooltip.bottom="t(`calls.voiceCall`)" data-call-voice @click="startCall([partner.id], false)">
                        <Icon name="phone" />
                    </button>
                    <button type="button" :class="ui.iconButton({ size: press })" :aria-label="t(`calls.videoCall`)" v-tooltip.bottom="t(`calls.videoCall`)" data-call-video @click="startCall([partner.id], true)">
                        <Icon name="video" />
                    </button>
                </template>
                <button
                    v-if="searchable && !finding"
                    type="button"
                    :class="ui.iconButton({ size: press })"
                    :aria-label="t(`sandbox.contacts.chat.find`)"
                    v-tooltip.bottom="findTip"
                    data-find
                    @click="emit(`find`)"
                >
                    <Icon name="search" />
                </button>
                <!-- On a phone these are Info's: the bar has no room for a fifth press. -->
                <FollowPress v-if="!mobile && threads !== undefined && partner.contact !== undefined" :partner="partner" :threads="threads" :size="press" />
                <!-- On a phone the name is the way to Info where calls take the room. -->
                <button
                    v-if="!mobile || (!callable && going === undefined)"
                    type="button"
                    :class="ui.iconButton({ size: press, on: infoOpen })"
                    :aria-label="t(`sandbox.contacts.chat.info`)"
                    :aria-pressed="infoOpen"
                    v-tooltip.bottom="t(`sandbox.contacts.chat.info`)"
                    data-contact-info
                    @click="emit(`info`)"
                >
                    <Icon name="info-circle" />
                </button>
            </div>
        </div>
    </header>
</template>
