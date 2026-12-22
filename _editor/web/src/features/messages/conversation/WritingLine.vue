<script setup lang="ts">
import { Avatar } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

// SOMEBODY AT THE CONTACT IS WRITING, where what they write will stand: its face in the margin its messages hang from, and
// three dots.

defineProps<{ contactName: string; face: { readonly src?: string | undefined } }>();

const t = useT();
</script>

<template>
    <div class="mt-5 flex items-center gap-x-3" role="status" :aria-label="t(`sandbox.messages.chat.isWriting`, { name: contactName })" data-writing>
        <span class="flex w-7 shrink-0 justify-end"><Avatar :size="28" :name="contactName" v-bind="face" /></span>
        <span class="flex h-7 items-center gap-1" aria-hidden="true">
            <span v-for="dot in 3" :key="dot" class="size-1.5 rounded-full bg-muted motion-safe:animate-pulse" :style="{ animationDelay: `${(dot - 1) * 220}ms` }" />
        </span>
    </div>
</template>
