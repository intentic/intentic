<script setup lang="ts">
import type { CheckoutUsage } from "@intentic/sandbox-contract/schemas/metrics";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { checkoutParts, checkoutTotal } from "../../../sandbox/overview/storage/checkoutsView";
import { checkoutPartLabel } from "../../../sandbox/overview/storage/checkoutLabels";
import { STORAGE_ANCHOR } from "../../../sandbox/overview/storage/storageAnchor";
import { here, page } from "../../../../lib/routes/links";

// How much disk this conversation's checkout held at the last scan, linking to the Disk card where it can be freed. The
// card reads the scan and draws this once it is worth a look (a Rust target alone is 10-30 GB), as one of its notices
// (AgentCard, cardNotice.ts).

const t = useT();
const props = defineProps<{ row: CheckoutUsage }>();
const total = computed(() => checkoutTotal(props.row));
// One line per part under when it was measured, for the tooltip's `lines` form.
const detail = computed(() => [t(`agents.cardDiskUse.lastScan`), ...checkoutParts(props.row).map(checkoutPartLabel)].join(`\n`));
</script>

<template>
    <RouterLink
        :to="here(page.sandboxSettings(undefined, { hash: STORAGE_ANCHOR }))"
        class="flex min-w-0 items-center gap-1.5 self-start text-2xs text-muted hover:text-content"
        data-disk-use
        v-tooltip.top.lines="detail"
        @click.stop
    >
        <Icon name="database" class="shrink-0 text-2xs" />
        <span class="tabular-nums">{{ t(`agents.cardDiskUse.onDisk`, { bytes: formatBytes(total) }) }}</span>
    </RouterLink>
</template>
