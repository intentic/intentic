<!-- What the update puts in beside the release (updateBrings.ts), under the version it brings: the approved tools by their
     marks, read rather than pressed as the environment's own staples are, and the change that would be left behind, with the
     way to decide on it first. -->
<script setup lang="ts">
import type { EnvironmentItem } from "@intentic/sandbox-contract/schemas/environment";
import { BrandMark, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../../lib/routes/links";
import { environmentVisual } from "../../environment/environmentVisual";

defineProps<{
    /** An approved environment goes in with this update. */
    brings: boolean;
    /** The tools it adds; empty where it only takes some out, or before they are read. */
    adds: readonly EnvironmentItem[];
    /** A change still waiting for the reader's yes. */
    asking: boolean;
}>();

const t = useT();
</script>

<template>
    <div class="flex min-w-0 flex-col gap-2">
        <div v-if="brings && adds.length > 0" class="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs" data-update-brings>
            <span class="text-muted">{{ t(`sandbox.sandboxUpdateCard.alsoAdds`) }}</span>
            <span v-for="item in adds" :key="item.id" class="inline-flex min-w-0 items-center gap-1.5">
                <BrandMark plain :size="16" :name="item.name" :logo="environmentVisual(item).logo" :icon="environmentVisual(item).icon" />
                <span class="truncate font-medium text-content">{{ item.name }}</span>
            </span>
        </div>
        <p v-else-if="brings" class="text-xs text-muted" data-update-brings>{{ t(`sandbox.sandboxUpdateCard.alsoEnvironment`) }}</p>
        <p v-if="asking" class="text-xs text-muted" data-update-asking>
            {{ t(`sandbox.sandboxUpdateCard.approveFirst`) }}
            <RouterLink :to="here(page.sandboxSettings(`environment`))" :class="ui.textButton({ inline: true }, `font-medium`)">{{
                t(`sandbox.sandboxUpdateCard.reviewChange`)
            }}</RouterLink>
        </p>
    </div>
</template>
