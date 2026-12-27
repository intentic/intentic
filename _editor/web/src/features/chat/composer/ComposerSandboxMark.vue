<!-- WHICH SANDBOX THIS MESSAGE GOES TO: its logo at the right end of the empty box, part of the placeholder: as dim as its
     words, and gone with them at the first character, so a draft has the whole line (2026-12-27, the owner; one that stayed
     beside the words, in full colour, was sent back as too loud). It stood before the chat's title until then, far from where
     anyone looks while writing. The chat's own sandbox, not the open one: a chat kept past a switch, or one placed elsewhere,
     still sends where it lives. In a window on a folder of this computer the chat talks to no sandbox, so it wears This
     computer's mark, the one its rail tile wears. -->
<script setup lang="ts">
import { Icon, SandboxLogo } from "@intentic/ui";
import { computed } from "vue";
import { localFace } from "../../../app/environments/local";
import { useSandbox } from "../../../client/sandbox/useSandbox";

const { box } = defineProps<{
    /** The sandbox the chat lives in, when that is not the one this window points at (Conversation.box). */
    box: string | undefined;
}>();

const { active, sandboxes } = useSandbox();
const sandbox = computed(() => (box === undefined ? active.value : sandboxes.value.find((row) => row.id === box)));
// Read once: a window is on a folder of this computer from its first paint or never.
const onThisComputer = localFace() !== undefined;
</script>

<template>
    <!-- One text line tall, so it is level with the placeholder whatever the text size; a press on it lands in the box. Shown
         by the textarea before it (`peer`), so no key pressed has to draw this. -->
    <span
        v-if="onThisComputer || sandbox"
        class="pointer-events-none absolute right-4 hidden h-[1lh] items-center leading-relaxed opacity-50 peer-placeholder-shown:flex md:text-xs"
        :data-composer-sandbox="onThisComputer ? `` : sandbox?.name"
    >
        <Icon v-if="onThisComputer" name="desktop" class="text-sm" />
        <SandboxLogo v-else :size="16" :image="sandbox?.image" :name="sandbox?.name" />
    </span>
</template>
