<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { onlineSentenceOf } from "./networkCard";
import { network } from "./settings";
import WifiNetworks from "./WifiNetworks.vue";

// THE NETWORK, in the system bar's panel under its sign (osPanel/OsPanel.vue): how this computer is online, over the Wi-Fi
// System settings draws too (WifiNetworks.vue).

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
    <section class="flex flex-col gap-3">
        <header class="flex items-start gap-2.5 text-sm">
            <Icon
                :name="sentence.kind === `wired` ? `plug` : `wifi`"
                class="shrink-0"
                :class="sentence.kind === `offline` ? `text-subtle` : `text-link`"
            />
            <div class="min-w-0 flex-1">
                <h2 class="text-sm leading-tight font-semibold">{{ t(`desktop.os.network.title`) }}</h2>
                <p class="mt-1 text-xs text-muted">{{ summary }}</p>
            </div>
        </header>
        <WifiNetworks />
    </section>
</template>
