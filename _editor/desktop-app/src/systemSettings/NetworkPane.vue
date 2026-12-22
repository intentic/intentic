<script setup lang="ts">
import { Row, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { onlineOf } from "../device/intenticOs/networkCard";
import { network } from "../device/intenticOs/settings";
import WifiNetworks from "../device/intenticOs/WifiNetworks.vue";

// THE NETWORK: a cable in use, or that there is no way online; on Wi-Fi the list below says it, the one in use first and
// marked. Then the Wi-Fi, the list the bar's network panel draws too, with room for more of it.

const t = useT();
const online = computed(() => (network.value === undefined ? undefined : onlineOf(network.value).kind));
</script>

<template>
    <RowGroup>
        <Row v-if="online === `wired`" icon="plug" tone="info" :title="t(`desktop.os.network.wired`)" />
        <Row v-else-if="online === `offline`" icon="wifi" tone="warning" :title="t(`desktop.os.network.offline`)" />
        <RowNote variant="block"><WifiNetworks roomy /></RowNote>
    </RowGroup>
</template>
