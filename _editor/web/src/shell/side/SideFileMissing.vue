<script setup lang="ts">
import FileMissing from "../../features/workspace/health/FileMissing.vue";
import { FILE_SIDE_VIEW, fileSideInput, noteArrival } from "../../workbench/side/sideFileInput";
import { lookBeside } from "../../workbench/side/sideViews";

// A file tab with no file behind it, said in place rather than by closing the tab under the click that opened it.

const { reference, agent, gone, nearby, line } = defineProps<{
    // The reference as written, or the path that went.
    reference: string;
    agent?: string;
    gone?: boolean;
    // What the opener already learned it may have meant.
    nearby?: readonly string[];
    // Where the reference pointed, carried to whichever file is picked instead.
    line?: number;
}>();

// Shows the picked file in this tab's place, remembering what was asked so its own card can say how it got there.
const pick = (path: string): void => {
    const input = fileSideInput(path, agent);
    noteArrival(input, undefined);
    lookBeside(FILE_SIDE_VIEW, input, line === undefined ? {} : { line });
};
</script>

<template>
    <FileMissing :reference="reference" :agent="agent" :gone="gone" :nearby="nearby" @pick="pick" />
</template>
