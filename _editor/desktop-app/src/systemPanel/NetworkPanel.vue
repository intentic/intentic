<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { onlineOf } from "../device/intenticOs/networkCard";
import { network, wifi } from "../device/intenticOs/settings";
import WifiNetworks from "../device/intenticOs/WifiNetworks.vue";
import PanelHead from "./PanelHead.vue";

// THE NETWORK, behind the system's panel: the Wi-Fi System settings draws too (WifiNetworks.vue), its switch beside the name,
// and over the list how this computer is online where the list does not say it: by a cable, or not at all. A computer without
// Wi-Fi is told only that.

const t = useT();

const elsewise = computed(() => {
    const kind = network.value === undefined ? `offline` : onlineOf(network.value).kind;
    return kind === `wifi` ? undefined : t(`desktop.os.network.${kind}`);
});
</script>

<template>
    <WifiNetworks v-if="wifi?.adapter !== false">
        <template #title><PanelHead back class="min-w-0 flex-1" :title="t(`desktop.os.network.wifiLabel`)" :note="elsewise" /></template>
    </WifiNetworks>
    <PanelHead v-else back :title="t(`desktop.os.network.title`)" :note="elsewise" />
</template>
