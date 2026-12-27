<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { askToSleep, power } from "../device/intenticOs/power";
import { osRun, restartOs, shutDownOs } from "../device/intenticOs/system";

// THE WAYS THIS COMPUTER STOPS (asleep, restarting, off), at the window's foot whichever section is open: under the index,
// or under the section where the index is folded to its glyphs. Each press asks first, so its button is not at work until
// the answer; what runs then is said in the System section. In a language of longer words they take two lines.

const t = useT();
// This computer on its way down, or changing what it runs: no press would be taken.
const held = computed(() => osRun.value !== undefined);
</script>

<template>
    <div class="flex shrink-0 flex-wrap items-center border-t border-line-subtle px-2.5 py-2">
        <Button
            v-if="power?.canSleep"
            class="shrink-0"
            size="small"
            tier="quiet"
            :label="t(`desktop.os.power.sleep`)"
            :disabled="held"
            @click="() => void askToSleep()"
        />
        <Button class="shrink-0" size="small" tier="quiet" :label="t(`ui.action.restart`)" :disabled="held" @click="() => void restartOs()" />
        <Button
            class="shrink-0"
            size="small"
            tier="quiet"
            :label="t(`desktop.os.settings.shutDown`)"
            :disabled="held"
            @click="() => void shutDownOs()"
        />
    </div>
</template>
