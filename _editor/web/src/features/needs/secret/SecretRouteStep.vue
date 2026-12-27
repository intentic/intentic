<!-- One stop on a secret's way (where it is kept, where it may go), read as a few words and changed where it is read: the
     press opens its choices in a panel hanging off it, a sheet on a phone. `fixed` where there is nothing to choose. -->
<script setup lang="ts">
import { type IconName, ResponsiveOverlay } from "@intentic/ui";
import { ref } from "vue";

const {
    icon,
    text,
    header,
    warning = undefined,
    fixed = false,
} = defineProps<{
    icon: IconName;
    text: string;
    /** What is being chosen, as the panel's heading. */
    header: string;
    /** What a reader should know before they save, in a word after the text; the glyph wears it too. */
    warning?: string | undefined;
    fixed?: boolean;
}>();

const open = ref(false);
const anchor = ref<HTMLElement>();
const close = (): void => {
    open.value = false;
};
</script>

<template>
    <span class="flex min-w-0">
        <component
            :is="fixed ? `span` : `button`"
            ref="anchor"
            :type="fixed ? undefined : `button`"
            class="flex min-w-0 items-center gap-1.5 py-1 text-left text-xs text-content/85"
            :class="
                fixed
                    ? ``
                    : `touch-target -mx-1.5 cursor-pointer rounded-md px-1.5 transition-colors hover:bg-content/5 hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent`
            "
            :aria-haspopup="fixed ? undefined : `dialog`"
            :aria-expanded="fixed ? undefined : open"
            @click="open = !fixed && !open"
        >
            <Icon :name="icon" class="shrink-0" :class="warning === undefined ? `text-subtle` : `text-warning`" aria-hidden="true" />
            <!-- Broken rather than cut: a host shown short is how a lookalike gets through. The chevron follows its last word. -->
            <span class="min-w-0 [overflow-wrap:anywhere]"
                >{{ text }}<span v-if="warning" class="text-warning"> · {{ warning }}</span
                ><Icon v-if="!fixed" name="chevron-down" class="ml-1.5 text-2xs text-subtle" aria-hidden="true"
            /></span>
        </component>
        <ResponsiveOverlay v-if="!fixed" v-model="open" :anchor="anchor" :header="header" side="bottom" panel-class="w-pop-sm" padded titled>
            <slot :close="close" />
        </ResponsiveOverlay>
    </span>
</template>
