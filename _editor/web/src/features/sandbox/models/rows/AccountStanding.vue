<!-- WHERE ONE ACCOUNT STANDS, in one short line: its allowance as the draining meter with what is left of it, or, for one
     that is not serving, why, with the card behind those words. The same line at a row's end on a wide page and under its
     name on a phone (ConnectionRow.vue), so an account reads alike under every provider. -->
<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { computed } from "vue";
import type { AccountHeadroom } from "../../../../models/providers/capacity/heardRunOut";
import { formatRemaining } from "../../../../models/providers/usage/usageStatus";
import UsageMeter from "../../../chat/session/UsageMeter.vue";

const { status, tone, headroom } = defineProps<{
    // Why it is not serving, or good news about it; an account that serves says what it has left instead.
    status?: string | undefined;
    // The status is a live question, which earns it a spinner.
    busy?: boolean;
    tone?: `default` | `warning` | `success`;
    headroom?: AccountHeadroom | undefined;
    // Its own spend, for the meter's card.
    activity?: string | undefined;
}>();

// A pointer crosses the line on its way to the row's buttons: the card is for one that rests on it (Row.vue `#hint`).
const WHY_REST_MS = 250;

// A reading with nothing for the model asked about has no figure to give.
const words = computed(
    () => status ?? (headroom === undefined || headroom.unmetered !== undefined ? undefined : formatRemaining(headroom.percent, headroom.stale)),
);
const ink = computed(() => (tone === `warning` ? `text-warning` : tone === `success` ? `text-success` : `text-muted`));
</script>

<template>
    <span class="flex min-w-0 items-center gap-1.5 tabular-nums" data-account-standing>
        <UsageMeter v-if="headroom" :headroom="headroom" :activity="activity" flank="top" />
        <!-- The dotted line says the words answer, as a row's name does for its hint. -->
        <InfoHint v-if="$slots[`why`] && status" :label="status" :delay="WHY_REST_MS" wide class="max-w-full min-w-0 *:min-w-0">
            <template #trigger>
                <span class="flex min-w-0 items-center gap-1.5" :class="ink">
                    <span class="min-w-0 truncate underline decoration-current/50 decoration-dotted underline-offset-2">{{ status }}</span>
                    <Icon v-if="busy" name="spinner" spin class="shrink-0" />
                </span>
            </template>
            <slot name="why" />
        </InfoHint>
        <template v-else-if="words">
            <span class="min-w-0 truncate" :class="ink" v-tooltip.overflow="words">{{ words }}</span>
            <Icon v-if="busy" name="spinner" spin class="shrink-0 text-subtle" />
        </template>
    </span>
</template>
