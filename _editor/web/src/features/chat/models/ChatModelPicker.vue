<script setup lang="ts">
import { computed, shallowRef } from "vue";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { alsoStart, dropStart, rowStart, type RowStart, startOn, startOnly, STARTS_MAX, startsOf, takesSeveral } from "../../../models/conversations/session/picks/severalStarts";
import { AUTO_KEY, autoEntry, type PickerEntry } from "../../../models/conversations/accounts/modelPickerState";
import { providerLock } from "../../../models/conversations/accounts/signInPick";
import ChatPickerFooter from "./ChatPickerFooter.vue";
import ModelPicker from "./ModelPicker.vue";
import StartChips from "./several/StartChips.vue";
import { computerAgents } from "../../../client/sandbox/useDaemonRoutes";
import { accessKnown, anyProviderReady } from "../../../models/providers/access";
import { SectionHeader } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

// Chat's binding of the shared model picker: the list, then a footer every picker draws in the same three parts
// (ChatPickerFooter). Edits the given conversation, not the active tab, so a proposed session's picker can be re-pointed
// before it starts. A row's press picks that model alone; its mark (RowStartMark) adds it to the ones a new chat's message
// starts on, each set up in the same footer.

const t = useT();

const emit = defineEmits<{ selected: [] }>();
const { conversation, opensAt } = defineProps<{
    conversation: Conversation;
    /** The start whose settings it opens on, of a new chat on several models. */
    opensAt?: Conversation;
}>();

// Destructured once; every host remounts this component (v-if) rather than swapping the prop in place.
const { provider, model, auto, autoOpen } = conversation.selection;
const { box, begun } = conversation;

// Gated by no setting: which model a chat runs on is a per-chat question, and a mode that only appears once you have
// found a switch on a settings page is a mode nobody finds. Which model does the reading IS a setting (the
// New chat routing job under Models), and that is the only part a sandbox configures.
// Pickable exactly where the reading can happen, which is chatRoute.ts's own rule: a chat of this sandbox's with
// nothing sent yet. A chat already under way has a model, and it is running — an armed Auto there would disarm itself
// at the next send, which is a control that lies. So would one on a chat whose first message is already booked or
// held: that message went to the sandbox with its model, and no reading reaches it (autoOpen).
// Listed there all the same, refused with the way to it (unpickable below): withdrawn, the row simply vanished, and a
// member who opened the picker on a chat under way and searched "auto" was told no such model exists, which read as
// Auto being withheld from them (2026-11-04).
const autoOpenHere = computed(() => !begun.value && autoOpen.value);
// Auto reads a new chat's first message with a model of the sandbox's: there is none such on this computer.
const leadRows = computed(() =>
    box.value === undefined && !computerAgents.value ? [autoEntry(t(`chat.words.autoLabel`), t(`chat.chatModelPicker.autoDescription`))] : [],
);
const leadSelected = computed(() => (auto.value ? AUTO_KEY : undefined));

// Mid-stream, only a same-provider model swap is allowed (a provider switch retires the session). Refused with its reason,
// said where the row's description would be: a greyed provider with no reason read as one that was not connected.
// Auto on a chat past its first message, since the reading only ever happens there, said with the way to it.
// Auto, likewise, with nothing connected here: it picks among the models this sandbox can run, and with none of them a
// press on it armed a mode that changed nothing on screen and could never run (2026-10-25).
const unpickable = (entry: PickerEntry): string | false => {
    if (entry.key === AUTO_KEY && !autoOpenHere.value) {
        return t(`chat.chatModelPicker.autoNewChatOnly`);
    }
    if (entry.key === AUTO_KEY && accessKnown.value && !anyProviderReady()) {
        return t(`chat.chatModelPicker.autoNeedsModel`);
    }
    return providerLock(conversation, entry.provider) ?? false;
};

const pick = (entry: PickerEntry): void => {
    startOnly(conversation, entry);
    emit(`selected`);
};

// Not among this computer's own agents, which have no copy of the files to give each start.
const several = computed(() => !computerAgents.value && takesSeveral(conversation));
const starts = computed(() => startsOf(conversation));
const startOf = (entry: PickerEntry): RowStart => rowStart(conversation, entry);

// The start the footer sets up: the last one added or pressed, while it is one of the set; else the chat's own.
const chosen = shallowRef<Conversation | undefined>(opensAt);
const settled = computed(() => starts.value.find((start) => start === chosen.value) ?? conversation);
const also = (entry: PickerEntry): void => {
    const on = startOn(conversation, entry);
    if (on === undefined) {
        chosen.value = alsoStart(conversation, entry);
        return;
    }
    dropStart(conversation, on);
};
</script>

<template>
    <!-- A chat that runs on this computer picks among the coding agents installed here, each with its own models, in the same
         picker (pickerSource.ts): what unlocks a lane is the agent's own set up or sign in, pressed in place, not a page. -->
    <ModelPicker
        :provider="provider"
        :model="model"
        :unpickable="unpickable"
        :lead-rows="leadRows"
        :lead-selected="leadSelected"
        :start-of="several ? startOf : undefined"
        @pick="pick"
        @also="also"
        @close="emit(`selected`)"
    >
        <template #footer>
            <!-- What a press on Send starts, over the settings of the lit one. On a phone it stays in sight over the list, which
                 the sheet scrolls whole. -->
            <div
                v-if="starts.length > 1"
                class="flex shrink-0 flex-col gap-1.5 border-t border-line px-3 py-2 max-md:sticky max-md:bottom-0 max-md:z-10 max-md:bg-card"
                data-several
            >
                <SectionHeader :label="t(`chat.several.starts`, { count: starts.length })" density="dense" aria-live="polite">
                    <template v-if="starts.length >= STARTS_MAX" #actions>
                        <span class="text-2xs text-subtle">{{ t(`chat.several.atMost`, { max: STARTS_MAX }) }}</span>
                    </template>
                </SectionHeader>
                <StartChips :conversation="conversation" :at="settled" @open="chosen = $event" />
            </div>
            <ChatPickerFooter
                :key="`${settled.conversationId}:${starts.length > 1}`"
                :conversation="settled"
                :effort-row="starts.length > 1"
                @selected="emit(`selected`)"
            />
        </template>
    </ModelPicker>
</template>
