<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

// The agent is writing this file this moment, said where the file's place or kind otherwise stands.
const t = useT();
</script>

<template>
    <span class="flex items-center gap-1 text-2xs text-info"><Icon name="spinner" spin class="text-2xs" aria-hidden="true" />{{ t(`chat.chatTurnDeliverables.writing`) }}</span>
</template>
