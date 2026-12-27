<!-- The owner's phones on the Devices board: whether the agent can reach each now, and the way to its card. -->
<script setup lang="ts">
import { BrandMark, type IconName, Notice, Row, RowGroup, StatusBadge, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { capabilityRoute, phoneScreenRoute } from "../../../../models/sandbox/devices/deviceLinks";
import { phonesShown } from "../../../../models/sandbox/devices/remote/usePhoneScreen";
import { PHONE_DOOR, usePeerConnect } from "../../../../models/sandbox/devices/usePeerConnect";
import { here, page } from "../../../../lib/routes/links";
import { usePhoneDoors } from "../../../../models/phone-rules/usePhoneRules";
import { type PhoneRow, phoneRowOf, phoneStateWord } from "./phoneRows";

const t = useT();
const { mobile } = useDevice();

// The phone roster: the shared cache entry, read on open and again whenever a phone connects or drops; never polled.
const { peers, rosterNotice } = usePeerConnect(PHONE_DOOR);

const rows = computed(() => peers.value.map(phoneRowOf));
// The phones with rules of their own to open, and how many requests for more time wait on each.
const phones = usePhoneDoors();
const ruled = computed(() => new Map(phones.value.map((phone) => [phone.phone, phone.asks.length])));
// The phones whose card lets people see their screen, which is opened from the phone's own page otherwise.
const shown = phonesShown();
// A finger gets the whole row for one place: the phone's rules, or its connection while it holds none.
const placeOf = (row: PhoneRow): string => (ruled.value.has(row.id) ? here(page.phones(row.id)) : capabilityRoute(row.platform, { edit: row.id }));
// The phone's own OS mark, as a machine's tile wears its own; a platform drawn by nobody keeps the handset.
const markOf = (row: PhoneRow) => ({
    name: row.id,
    icon: row.platform === `android` ? `android` : row.platform === `ios` ? `apple` : `mobile`,
    tint: row.platform === `android` ? `#3DDC84` : row.platform === `ios` ? `#000000` : undefined,
    idle: row.tone === `neutral`,
});
// The states with a glyph of their own; the rest wear their tone's mark.
const STATE_GLYPH: Partial<Record<PhoneRow[`state`], IconName>> = { paused: `pause`, asleep: `moon` };
</script>

<template>
    <Notice v-if="rosterNotice" tone="warning">{{ rosterNotice }}</Notice>
    <RowGroup v-if="rows.length > 0" :label="t(`sandbox.phoneRows.phones`)">
        <template v-if="mobile">
            <RouterLink v-for="row in rows" :key="row.id" :to="placeOf(row)" class="block" data-phone-row>
                <Row interactive chevron :title="row.id">
                    <template #lead="{ mark }"><BrandMark v-bind="markOf(row)" :size="mark" plain /></template>
                    <template #description>
                        <span v-if="row.detail" class="block truncate">{{ row.detail }}</span>
                        <span class="flex flex-wrap items-center gap-x-3">
                            <StatusBadge size="xs" :variant="row.tone" :icon="STATE_GLYPH[row.state]" :label="phoneStateWord(row.state)" />
                            <StatusBadge
                                v-if="(ruled.get(row.id) ?? 0) > 0"
                                size="xs"
                                variant="warning"
                                loud
                                :label="t(`phoneRules.door.asks`, { count: ruled.get(row.id) }, ruled.get(row.id) ?? 0)"
                            />
                        </span>
                    </template>
                </Row>
            </RouterLink>
        </template>
        <Row v-for="row in mobile ? [] : rows" :key="row.id">
            <template #title>
                <span class="flex min-w-0 items-center gap-2">
                    <BrandMark v-bind="markOf(row)" :size="16" :plain="true" />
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
                <RouterLink v-if="shown.has(row.id)" :to="phoneScreenRoute(row.id)" class="text-sm text-link hover:underline" data-phone-screen>
                    {{ t(`sandbox.deviceRemote.screen`) }}
                </RouterLink>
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
