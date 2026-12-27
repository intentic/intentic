<!-- A phone's screen, live, on the phone's own page (`/phones/<phone>?screen=live`, deviceLinks.ts phoneScreenRoute): the
     same screen a computer has in Devices (DeviceScreen.vue), and from here beside the section or into a window of its
     own. A phone nobody may see is not woken to say so: its card's switch is what this offers instead. -->
<script setup lang="ts">
import { Button, EmptyState, Page, PageHeader } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { capabilityRoute, phoneRoute } from "../../models/sandbox/devices/deviceLinks";
import { useRemoteStatus } from "../../models/sandbox/devices/remote/remoteApi";
import { primaryMonitor } from "../../models/sandbox/devices/remote/remoteOffers";
import { movesFromPage } from "../../models/sandbox/devices/remote/screenPlaces";
import DeviceScreen from "../../parts/device-screen/DeviceScreen.vue";

const { phone } = defineProps<{ phone: string }>();

const t = useT();
const router = useRouter();
const status = useRemoteStatus(() => phone);
const monitors = computed(() => status.data.value?.monitors ?? []);
const known = computed(() => status.data.value !== undefined || status.error.value !== null);
const off = computed(() => status.data.value?.allow.view === false);

const moves = movesFromPage(
    () => ({ machine: phone, device: phone, name: phone, form: `phone` }),
    () => primaryMonitor(monitors.value),
    () => void router.push(phoneRoute(phone)),
);
</script>

<template>
    <Page v-if="off">
        <PageHeader :title="phone" />
        <EmptyState size="page" icon="screen" :title="t(`phoneRules.screen.off`)">
            <template #actions>
                <Button
                    :as="RouterLink"
                    :to="capabilityRoute(`android`, { edit: phone })"
                    size="small"
                    tier="accent"
                    :label="t(`phoneRules.screen.allow`)"
                />
            </template>
        </EmptyState>
    </Page>
    <DeviceScreen
        v-else-if="known"
        place="page"
        form="phone"
        :device="phone"
        :name="phone"
        :monitors="monitors"
        :back="phoneRoute(phone)"
        :moves="moves"
    />
</template>
