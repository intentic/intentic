<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { osRun, restartOs, shutDownOs } from "../device/intenticOs/system";

// THE TWO WAYS THIS COMPUTER GOES DOWN, at the window's foot whichever section is open: under the index, or under the
// section where the index is folded to its glyphs. Each press asks first, so its button is not at work until the answer;
// what runs then is said in the System section.

const t = useT();
// This computer on its way down, or changing what it runs: neither press would be taken.
const held = computed(() => osRun.value !== undefined);
</script>

<template>
    <div class="flex shrink-0 items-center gap-1 border-t border-line-subtle px-2.5 py-2">
        <Button size="small" tier="quiet" :label="t(`ui.action.restart`)" :disabled="held" @click="() => void restartOs()" />
        <Button size="small" tier="quiet" :label="t(`desktop.os.settings.shutDown`)" :disabled="held" @click="() => void shutDownOs()" />
    </div>
</template>
