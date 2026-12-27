<!-- The owner's phones on the Devices board, in the shape of the computers over them: a tile each, or on a phone a row. A
     phone that answers, or sleeps until it is woken, is its name, its mark and its battery; words only for what it wants.
     Its screen, its rules and its card are on its own page, which the whole of it opens. -->
<script setup lang="ts">
import { BrandMark, Notice, Row, RowGroup, Section, toneInk, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { usePhoneDoors } from "../../../../models/phone-rules/usePhoneRules";
import { capabilityRoute } from "../../../../models/sandbox/devices/deviceLinks";
import { PHONE_DOOR, usePeerConnect } from "../../../../models/sandbox/devices/usePeerConnect";
import DeviceTile from "../board/DeviceTile.vue";
import StateMark from "../StateMark.vue";
import BatteryBar from "./BatteryBar.vue";
import { batteryWords, phoneRowOf, phoneStateWord } from "./phoneRows";

const t = useT();
const { mobile } = useDevice();

// The phone roster: the shared cache entry, read on open and again whenever a phone connects or drops; never polled.
const { peers, rosterNotice } = usePeerConnect(PHONE_DOOR);
// The phones with a page of their own to open, and how many requests for more time wait on each.
const phones = usePhoneDoors();
const asks = computed(() => new Map(phones.value.map((phone) => [phone.phone, phone.asks.length])));

const rows = computed(() =>
    peers.value.map((peer) => {
        const row = phoneRowOf(peer);
        const waiting = asks.value.get(row.id) ?? 0;
        const wants = waiting > 0 ? t(`phoneRules.door.asks`, { count: waiting }, waiting) : row.wants;
        return {
            ...row,
            wants,
            // A phone that answers and has somebody waiting on it wants a hand, as a computer's amber dot says.
            tone: waiting > 0 && row.tone === `success` ? (`warning` as const) : row.tone,
            to: asks.value.has(row.id) && !row.fixedOnCard ? here(page.phones(row.id)) : capabilityRoute(row.platform, { edit: row.id }),
            away: row.state !== `connected` && row.state !== `paused`,
            said: [
                phoneStateWord(row.state),
                row.battery === undefined ? undefined : `${t(`sandbox.phoneRows.battery`)} ${batteryWords(row.battery)}`,
                wants,
            ]
                .filter((part) => part !== undefined)
                .join(`, `),
        };
    }),
);
</script>

<template>
    <Notice v-if="rosterNotice" tone="warning">{{ rosterNotice }}</Notice>
    <RowGroup v-if="mobile && rows.length > 0" :label="t(`sandbox.phoneRows.phones`)">
        <RouterLink v-for="row in rows" :key="row.id" :to="row.to" class="block" data-phone-row>
            <Row interactive chevron lead="face">
                <template #lead="{ mark }">
                    <StateMark :tone="row.tone" :glyph="row.glyph">
                        <BrandMark :name="row.id" :icon="row.mark.icon" :tint="row.mark.tint" :idle="row.away" :size="mark" />
                    </StateMark>
                </template>
                <template #title>
                    <span class="block truncate" :class="row.away ? `text-muted` : ``">{{ row.id }}</span>
                    <span class="sr-only">{{ phoneStateWord(row.state) }}</span>
                </template>
                <template v-if="row.wants" #description
                    ><span :class="toneInk(`warning`, `block truncate`)">{{ row.wants }}</span></template
                >
                <template v-if="row.battery" #meta><BatteryBar :battery="row.battery" :past="row.away" /></template>
            </Row>
        </RouterLink>
    </RowGroup>
    <Section v-else-if="rows.length > 0" :label="t(`sandbox.phoneRows.phones`)">
        <div class="@container">
            <div class="grid grid-cols-1 gap-3 @2xl:grid-cols-2 @4xl:grid-cols-3">
                <DeviceTile
                    v-for="row in rows"
                    :key="row.id"
                    :to="row.to"
                    :name="row.id"
                    :icon="row.mark.icon"
                    :tint="row.mark.tint"
                    :tone="row.tone"
                    :glyph="row.glyph"
                    :away="row.away"
                    :said="row.said"
                    :tip="row.tip"
                    data-phone-tile
                >
                    <template v-if="row.wants" #line
                        ><span :class="toneInk(`warning`, `block truncate`)">{{ row.wants }}</span></template
                    >
                    <template v-if="row.battery" #end><BatteryBar :battery="row.battery" :past="row.away" /></template>
                </DeviceTile>
            </div>
        </div>
    </Section>
</template>
