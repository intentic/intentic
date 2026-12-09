<script setup lang="ts">
import { toneFill } from "@intentic/extension-ui";
import { t } from "../i18n.js";

// Why nothing in the code failed (useRunVerdict), in full at the top of a run row's drawer: an open failure arrives open,
// so this is read before any press. A tinted strip on the surface, not a box.
defineProps<{ reasons: readonly string[] }>();
</script>

<template>
    <div :class="toneFill(`warning`, `soft`, `rounded-lg px-4 py-2.5 text-xs`)">
        <p class="font-medium text-warning">{{ t(`pipelineRunRow.notCodeStrip`) }}</p>
        <ul class="mt-1 list-disc pl-4 text-muted">
            <li v-for="reason in reasons" :key="reason">{{ reason }}</li>
        </ul>
    </div>
</template>
