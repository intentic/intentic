<!-- The rollouts a turn left, said on the Landed line beside the change they wait to deploy: how many, and each on hover. -->
<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

const { items } = defineProps<{ items: readonly LeftOpenItem[] }>();

const t = useT();
const list = computed(() => items.map((item) => item.text).join(`\n`));
</script>

<template>
    <!-- Focusable, so the list is a key away as well as a hover. -->
    <span v-if="items.length > 0" tabindex="0" class="flex items-baseline gap-1 rounded-sm focus-visible:outline-2 focus-visible:outline-link" v-tooltip.top.lines="list" data-landed-rollouts>
        <Icon name="upload" aria-hidden="true" />{{ t(`chat.chatLeftOpen.toRollOut`, { count: items.length }) }}
    </span>
</template>
