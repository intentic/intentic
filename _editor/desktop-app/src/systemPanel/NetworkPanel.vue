<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { onlineSentenceOf } from "../device/intenticOs/networkCard";
import { network, wifi } from "../device/intenticOs/settings";
import WifiNetworks from "../device/intenticOs/WifiNetworks.vue";
import PanelHead from "./PanelHead.vue";

// THE NETWORK, under its sign: how this computer is online, over the Wi-Fi System settings draws too (WifiNetworks.vue), which
// a computer without any is not told about here.

const t = useT();

const sentence = computed(() => onlineSentenceOf(network.value));
const summary = computed(() => {
    const said = sentence.value;
    const strength = said.strength === undefined ? undefined : t(`desktop.os.network.strength.${said.strength}`);
    const head = said.name === undefined ? t(`desktop.os.network.${said.kind}`) : t(`desktop.os.network.wifiTo`, { name: said.name });
    return strength === undefined ? head : `${head} · ${strength}`;
});
</script>

<template>
    <div class="flex flex-col gap-2">
        <PanelHead :title="t(`desktop.os.network.title`)" :note="summary" />
        <WifiNetworks v-if="wifi?.adapter !== false" />
    </div>
</template>
