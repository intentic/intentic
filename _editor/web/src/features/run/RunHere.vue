<!-- What a computer's lane offers beside its name: any app that carries a build to a computer, started on this one
     whichever computer its file names; on one that refuses runs, the way to its card, where that is changed. Nothing on a
     computer that is asleep. -->
<script setup lang="ts">
import { Icon, Picker, type PickerGroup, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../lib/routes/links";
import { RUN_ACTIONS } from "./runActions";
import type { RunLane } from "./runLanes";

const t = useT();

const { lane, showRepo } = defineProps<{
    lane: RunLane;
    /** Every repository is shown: the choices are headed by theirs. */
    showRepo: boolean;
}>();

const actions = inject(RUN_ACTIONS)!;

const SEP = `\n`;
const runnable = computed<PickerGroup[]>(() => {
    const repos = [...new Set(lane.runnable.map((target) => target.repo))];
    return repos.map((repo): PickerGroup => {
        const options = lane.runnable
            .filter((target) => target.repo === repo)
            .map((target) => ({ value: `${repo}${SEP}${target.row.name}`, label: target.row.name, description: target.row.description, mono: true }));
        return showRepo ? { label: repo, options } : { options };
    });
});
const runPicked = (value: string | undefined): void => {
    const [repo, target] = value?.split(SEP) ?? [];
    if (repo !== undefined && target !== undefined) {
        actions.run(repo, target, lane.place);
    }
};
</script>

<template>
    <Picker
        v-if="lane.block === undefined && lane.runnable.length > 0"
        :model-value="undefined"
        :options="runnable"
        variant="ghost"
        :placeholder="t(`run.view.runHere`)"
        :aria-label="t(`run.view.runHereLabel`, { device: lane.place })"
        :header="t(`run.view.runHereLabel`, { device: lane.place })"
        @update:model-value="runPicked"
    >
        <template #icon><Icon name="play" class="text-2xs" /></template>
    </Picker>
    <RouterLink v-else-if="lane.block !== undefined && lane.block !== `offline`" :to="here(page.capabilities(lane.place))" :class="ui.textButton()">
        {{ t(`run.view.openCard`) }}
    </RouterLink>
</template>
