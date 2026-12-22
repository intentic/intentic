<!-- The owner's phones on the Devices board: whether the agent can reach each now, and the way to its card. -->
<script setup lang="ts">
import { BrandMark, type IconName, Notice, Row, RowGroup, StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { capabilityRoute } from "../../../../models/sandbox/devices/deviceLinks";
import { PHONE_DOOR, usePeerConnect } from "../../../../models/sandbox/devices/usePeerConnect";
import { here, page } from "../../../../lib/routes/links";
import { usePhoneDoors } from "../../../../models/phone-rules/usePhoneRules";
import { type PhoneRow, phoneRowOf, phoneStateWord } from "./phoneRows";

const t = useT();

// The phone roster: the shared cache entry, read on open and again whenever a phone connects or drops; never polled.
const { peers, rosterNotice } = usePeerConnect(PHONE_DOOR);

const rows = computed(() => peers.value.map(phoneRowOf));
// The phones with rules of their own to open, and how many requests for more time wait on each.
const phones = usePhoneDoors();
const ruled = computed(() => new Map(phones.value.map((phone) => [phone.phone, phone.asks.length])));
// The states with a glyph of their own; the rest wear their tone's mark.
const STATE_GLYPH: Partial<Record<PhoneRow[`state`], IconName>> = { paused: `pause`, asleep: `moon` };
</script>

<template>
    <Notice v-if="rosterNotice" tone="warning">{{ rosterNotice }}</Notice>
    <RowGroup v-if="rows.length > 0" :label="t(`sandbox.phoneRows.phones`)">
        <Row v-for="row in rows" :key="row.id">
            <template #title>
                <span class="flex min-w-0 items-center gap-2">
                    <!-- The phone's own OS mark, as a machine's tile wears its own; a platform drawn by nobody keeps the handset. -->
                    <BrandMark
                        :size="16"
                        :name="row.id"
                        :icon="row.platform === `android` ? `android` : row.platform === `ios` ? `apple` : `mobile`"
                        :tint="row.platform === `android` ? `#3DDC84` : row.platform === `ios` ? `#000000` : undefined"
                        :plain="true"
                        :idle="row.tone === `neutral`"
                    />
                    <span class="min-w-0 truncate font-mono">{{ row.id }}</span>
                </span>
            </template>
            <template #description>
                <span class="flex min-w-0 flex-wrap items-center gap-x-3">
                    <span v-if="row.detail" class="min-w-0 truncate">{{ row.detail }}</span>
                    <StatusBadge size="xs" :variant="row.tone" :icon="STATE_GLYPH[row.state]" :label="phoneStateWord(row.state)" />
                </span>
            </template>
            <template #control>
                <RouterLink v-if="ruled.has(row.id)" :to="here(page.phones(row.id))" class="text-sm text-link hover:underline" data-phone-rules>
                    {{ ruled.get(row.id) === 0 ? t(`phoneRules.door.title`) : t(`phoneRules.door.asks`, { count: ruled.get(row.id) }, ruled.get(row.id)!) }}
                </RouterLink>
                <RouterLink :to="capabilityRoute(row.platform, { edit: row.id })" class="text-sm text-link hover:underline">
                    {{ t(`sandbox.phoneRows.manage`) }}
                </RouterLink>
            </template>
        </Row>
    </RowGroup>
</template>
