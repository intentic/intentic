<script setup lang="ts">
import { type IconName, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useCopied } from "@intentic/ui/src/lib/clipboard.js";

// A mark in the column's right gutter that copies what it stands beside, where the chat keeps the presses a reader has on a
// message (its pencil, its fork mark): unseen until the pointer is there, dimmed on a phone, where nothing hovers.

const { icon, label, text } = defineProps<{
    icon: IconName;
    label: string;
    text: () => string;
    // How it comes up under a pointer: the class that lights it from what it belongs to.
    lit: string;
}>();
const t = useT();
const { mobile } = useDevice();
const { copied, copy } = useCopied();
</script>

<template>
    <!-- allow(recipes): as wide as the gutter, whose column it is -->
    <button
        type="button"
        :class="ui.iconButton({ size: `md`, tone: `subtle` }, `w-[var(--chat-gutter)] transition`, copied ? `opacity-100` : mobile ? `opacity-40` : lit)"
        v-tooltip.left="copied ? t(`ui.action.copied`) : label"
        :aria-label="copied ? t(`ui.action.copied`) : label"
        @click.stop="copy(text(), $event.currentTarget as HTMLElement)"
    >
        <Icon :name="copied ? `check` : icon" class="text-2xs" :class="copied && `text-success`" />
    </button>
</template>
