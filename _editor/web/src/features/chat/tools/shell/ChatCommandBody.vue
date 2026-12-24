<script setup lang="ts">
import ChatCommandLines from "./ChatCommandLines.vue";
import ChatCommandSection from "./ChatCommandSection.vue";
import type { ShellReading } from "./shellOutput";

// A shell call opened: what the agent said it was doing, then one inset holding the command (ChatCommandLines) and each piece of its output in the shape it has (ChatCommandSection), bands ruled apart
// rather than boxed.

defineProps<{
    shell: ShellReading;
    // The agent's own words for the command (Bash's `description`).
    description?: string | undefined;
    openFile?: ((path: string, line?: number) => void) | undefined;
}>();
</script>

<template>
    <div class="ml-[var(--chat-hang)] flex min-w-0 flex-col gap-1">
        <p v-if="description" class="text-xs text-muted">{{ description }}</p>
        <div v-if="shell.rows.length > 0 || shell.sections.length > 0" class="chat-inset min-w-0 overflow-hidden">
            <ChatCommandLines
                v-if="shell.rows.length > 0"
                :cwd="shell.cwd"
                :rows="shell.rows"
                class="px-2.5 py-1.5"
                :class="{ 'chat-inset-rule': shell.sections.length > 0 }"
            />
            <ChatCommandSection
                v-for="(section, index) in shell.sections"
                :key="index"
                :section="section"
                :open-file="openFile"
                :class="{ 'chat-inset-rule': index < shell.sections.length - 1 }"
            />
        </div>
    </div>
</template>
