<!-- "from <repo> · <branch>": where a conversation's branch was started from, and so where its land commits; nothing for the
     main line. -->
<script setup lang="ts">
import type { RepoBranch } from "@intentic/sandbox-contract/schemas/shared";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { startedFrom } from "../../../../models/fleet/branches/branchLanding";

const { from } = defineProps<{ from: readonly RepoBranch[] | undefined }>();

const t = useT();
const label = computed(() => startedFrom(from));
</script>

<template>
    <span
        v-if="label !== undefined"
        v-tooltip.top="{ title: t(`agents.branchStart.fromTitle`), note: t(`agents.branchStart.fromNote`) }"
        class="block min-w-0 truncate font-mono text-2xs text-subtle"
        data-from-branch
        >{{ label }}</span
    >
</template>
