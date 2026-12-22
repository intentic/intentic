<!-- One Home tile's badge: what its sandbox holds for its reader, or that it was made while its reader was elsewhere and
     is ready. Its attributes (a size, a place on the tile) go to the chip. -->
<script setup lang="ts">
import type { ViewBadge } from "@intentic/extension-api";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAttentionMine } from "../../models/home/useAttentionMine";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";
import { readySandboxes } from "./newSandbox/newSandbox";

// The sandbox is read at setup: a tile is keyed by its sandbox, so one badge never changes which it speaks of.
const { sandboxId, name } = defineProps<{ sandboxId: string; name: string }>();
const t = useT();
const { query } = useAttentionMine(sandboxId);

const badge = computed((): ViewBadge | undefined => {
    const count = query.data.value?.needsYou ?? 0;
    if (count > 0) {
        return { count, tooltip: t(`home.sandboxAttention`, { name, count }) };
    }
    // Made while its reader was in another sandbox's chat: it says it is ready until it is opened.
    return readySandboxes.value.has(sandboxId) ? { mark: `check`, tone: `info` } : undefined;
});
</script>

<template>
    <ViewBadgeChip :badge="badge" />
</template>
