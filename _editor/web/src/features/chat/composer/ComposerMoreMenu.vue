<!-- The composer's settings, all of them: what is set to something other than its default first, in the order the button
     names them, then the rest (composerMore.ts). Every row hands off to the picker that owns the choice, or, for a yes or
     no, is the press itself; none is a setting of its own. -->
<script setup lang="ts">
import { computed } from "vue";
import { type ComposerControl, type ComposerMoreRow, WORKFLOW_LEAVES } from "./composerMore";
import MoreRow from "./set/MoreRow.vue";
import type { SetControl } from "./set/setControl";

const { set, steered } = defineProps<{
    set: readonly SetControl[];
    rows: readonly ComposerMoreRow[];
    /** A workflow is picked, which decides most of these instead of the chat. */
    steered: boolean;
}>();
const emit = defineEmits<{ pick: [control: ComposerControl]; press: [control: SetControl]; clear: [control: SetControl] }>();

const seat = computed(() => set.some(({ clear, press }) => clear !== undefined && press !== `turnBack`));
</script>

<template>
    <div class="flex flex-col p-1">
        <MoreRow
            v-for="control in set"
            :key="control.key"
            :row="control.row"
            :set="control"
            :off="control.steered === true"
            :seat="seat"
            @press="emit(`press`, control)"
            @clear="emit(`clear`, control)"
        />
        <MoreRow v-for="row in rows" :key="row.key" :row="row" :off="steered && !WORKFLOW_LEAVES.has(row.key)" :seat="seat" @press="emit(`pick`, row.key)" />
    </div>
</template>
