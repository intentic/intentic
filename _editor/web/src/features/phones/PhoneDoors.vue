<!-- The ways from a phone's card in Connections to its own page: its screen while people may see it, and its rules, how many it holds and what waits for an answer. -->
<script setup lang="ts">
import { Row, RowGroup, StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { here, page } from "../../lib/routes/links";
import { usePhoneDoors } from "../../models/phone-rules/usePhoneRules";
import { phoneScreenRoute } from "../../models/sandbox/devices/deviceLinks";
import { phonesShown } from "../../models/sandbox/devices/remote/usePhoneScreen";

const t = useT();
const { editing } = defineProps<{ editing: { readonly id: string } }>();

const phones = usePhoneDoors();
const phone = computed(() => phones.value.find((each) => each.phone === editing.id));
const count = computed(() => (phone.value === undefined ? 0 : phone.value.config.rules.length + phone.value.organisation.length));
const shown = phonesShown();
const screen = computed(() => shown.value.has(editing.id));
</script>

<template>
    <RowGroup v-if="phone !== undefined || screen" data-phone-doors>
        <RouterLink v-if="screen" :to="phoneScreenRoute(editing.id)" class="block" data-phone-screen>
            <Row interactive chevron icon="screen" :title="t(`sandbox.deviceRemote.screen`)" />
        </RouterLink>
        <RouterLink v-if="phone !== undefined" :to="here(page.phones(phone.phone))" class="block" data-phone-rules>
            <Row
                interactive
                chevron
                icon="lock"
                :title="t(`phoneRules.door.title`)"
                :description="count === 0 ? t(`phoneRules.list.empty`) : t(`phoneRules.door.rules`, { count }, count)"
            >
                <template v-if="phone.asks.length > 0" #meta>
                    <StatusBadge
                        size="xs"
                        variant="warning"
                        loud
                        :label="t(`phoneRules.door.asks`, { count: phone.asks.length }, phone.asks.length)"
                    />
                </template>
            </Row>
        </RouterLink>
    </RowGroup>
</template>
