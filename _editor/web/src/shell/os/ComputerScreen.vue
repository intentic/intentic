<!-- INTENTIC OS'S SCREEN GONE INTO THIS COMPUTER: This computer's own shell (local/LocalShell.vue) under the bar of the
     screen, Intentic Browser's strip (ComputerStrip.vue), which has the sandboxes and the account that shell draws elsewhere. -->
<script setup lang="ts">
import { provide } from "vue";
import { localHost } from "../../app/environments/localHost";
import { SYSTEM_END } from "../../local/browser/strip/systemEnd";
import LocalShell from "../../local/LocalShell.vue";
import ComputerStrip from "./ComputerStrip.vue";
import OsBarEnd from "./OsBarEnd.vue";

provide(SYSTEM_END, OsBarEnd);
const { browser } = localHost();
</script>

<template>
    <LocalShell>
        <template #bar><ComputerStrip v-if="browser" :host="browser" /></template>
    </LocalShell>
</template>
