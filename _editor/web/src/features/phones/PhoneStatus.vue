<!-- Whether the phone is holding its rules, said first: one row, the state, what to do about it, and when it was last heard from. -->
<script setup lang="ts">
import type { PhoneRulesState } from "@intentic/sandbox-contract/schemas/phone-rules";
import { type IconName, Row, RowGroup } from "@intentic/ui";
import { formatDateTime, timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { embedded } from "../../app/environments/nativeApp";
import { holdingDetail, holdingOf, type HoldingState, type HoldingTone, holdingWords } from "../../models/phone-rules/holding";

const t = useT();
const { phone, store, now } = defineProps<{
    phone: PhoneRulesState;
    /** The app on it came from Google Play, whose build cannot hold rules. */
    store: boolean;
    now: number;
}>();

const holding = computed(() => holdingOf(phone, now));
const detail = computed(() => holdingDetail(holding.value.state, store, embedded()));

const TONE = { success: `success`, warning: `warning`, neutral: `default` } as const satisfies Record<HoldingTone, string>;
const GLYPH: Readonly<Record<HoldingState, IconName>> = {
    unsupported: `exclamation-triangle`,
    unheard: `mobile`,
    silent: `link-broken`,
    releasing: `clock`,
    pending: `clock`,
    declined: `exclamation-triangle`,
    idle: `mobile`,
    off: `exclamation-triangle`,
    basic: `check-circle`,
    held: `check-circle`,
};
</script>

<template>
    <RowGroup>
        <Row :icon="GLYPH[holding.state]" :tone="TONE[holding.tone]" :data-holding="holding.state">
            <!-- The page's first answer, so it wraps rather than ending in an ellipsis on a phone. -->
            <template #title>{{ holdingWords(holding.state) }}</template>
            <template v-if="detail !== undefined || holding.unsent" #description>
                <span v-if="detail !== undefined" class="block">{{ detail }}</span>
                <span v-if="holding.unsent" class="block">{{ t(`phoneRules.holding.unsent`) }}</span>
            </template>
            <template v-if="phone.heardAt !== undefined" #meta>
                <span class="text-2xs text-subtle" :title="formatDateTime(phone.heardAt)">{{
                    t(`phoneRules.holding.heard`, { ago: timeAgo(phone.heardAt, { now }) })
                }}</span>
            </template>
        </Row>
    </RowGroup>
</template>
