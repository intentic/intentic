<!-- Attention's "Bring in your passwords": what the browsers here hold that Passwords lacks, each a press away, the rest of the import below, and a way to hide the offer until a browser holds more. -->
<script setup lang="ts">
import { ui } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "../../i18n.js";
import ImportPanel from "../ImportPanel.vue";
import type { PasswordsPort, PasswordStore } from "../port.js";
import { foundLine } from "./stores.js";

const { port, stores } = defineProps<{ port: PasswordsPort; stores: readonly PasswordStore[] }>();
const emit = defineEmits<{ changed: []; hide: [] }>();

const found = computed(() => foundLine(stores));
</script>

<template>
    <section class="ui-softscroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-10 pr-1" :aria-label="t(`app.bringIn.title`)">
        <header class="flex items-baseline gap-3">
            <h2 class="min-w-0 flex-1 text-lg font-semibold text-content">{{ found ?? t(`app.bringIn.title`) }}</h2>
            <button type="button" :class="ui.textButton({ size: `xs`, tone: `quiet` })" @click="emit(`hide`)">{{ t(`app.bringIn.hide`) }}</button>
        </header>
        <ImportPanel class="max-w-xl" :port="port" :stores="stores" @imported="emit(`changed`)" />
    </section>
</template>
