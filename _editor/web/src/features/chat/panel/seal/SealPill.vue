<!-- WHO READS THIS CONVERSATION, as a value pressed where it is read: "Private · you and Ola", or "Shared". The press opens
     the one choice anchored to it (SealChoice), a popover on a pointer and a sheet on a phone. Drawn at the head of a
     reader's own conversation (ChatSealHead); before its first message the answer is the composer's (composerSet.ts). -->
<script setup lang="ts">
import type { SealPerson } from "@intentic/sandbox-contract/schemas/seal";
import { ResponsiveOverlay, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import SealChoice from "./SealChoice.vue";

const t = useT();

const {
    label,
    private: closed,
    readers = [],
    busy = false,
    error,
} = defineProps<{
    label: string;
    private: boolean;
    readers?: readonly SealPerson[];
    busy?: boolean;
    error?: string | undefined;
}>();
const emit = defineEmits<{ change: [next: { readonly private: boolean; readonly readers: readonly string[] }] }>();

const open = ref(false);
const pill = ref<HTMLElement>();
</script>

<template>
    <button
        ref="pill"
        type="button"
        data-seal-pill
        :class="ui.textButton({ tone: `quiet`, size: `xs` }, `min-w-0 font-medium`)"
        :aria-expanded="open"
        aria-haspopup="dialog"
        :aria-label="t(`chat.seal.whoReads`, { label })"
        @click="open = !open"
    >
        <!-- The lock says private where the words alone would be read past. -->
        <Icon v-if="closed" name="lock" class="shrink-0 text-2xs text-link" />
        <span class="min-w-0 truncate">{{ label }}</span>
        <Icon name="chevron-down" class="shrink-0 text-2xs text-subtle" />
    </button>
    <ResponsiveOverlay v-model="open" :anchor="pill" :header="t(`chat.seal.who`)" panel-class="w-80">
        <SealChoice :private="closed" :readers="readers" :busy="busy" :error="error" @change="(next) => emit(`change`, next)" />
    </ResponsiveOverlay>
</template>
