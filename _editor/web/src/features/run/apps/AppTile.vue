<!-- One program in Get apps, as every catalog draws a thing (CatalogTile): its icon down the edge, its name, one line. The
     line is what it is, or, when it cannot run in the place the tiles answer for, why not (the tile greyed). Beside the
     name, only the exceptions: the OS of a build that is not the place's own (a Windows build on Linux runs in Wine), and
     a half-filled circle for a run that works with issues. -->
<script setup lang="ts">
import type { AppListing, AppOs } from "@intentic/sandbox-contract/schemas/native-apps";
import { Icon, type Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import CatalogTile from "../../../components/catalog/CatalogTile.vue";
import AppMark from "./AppMark.vue";
import { osName, OS_GLYPHS } from "./appWords";
import type { TileAnswer } from "./nativeApps";

const t = useT();

const { listing, answer, placeOs } = defineProps<{
    listing: AppListing;
    answer: TileAnswer;
    /** The OS of the place the tiles answer for, for the words of a build it has none of. */
    placeOs: AppOs;
}>();

const idle = computed(() => answer.kind !== `runs`);
const line = computed(() => {
    if (answer.kind === `none`) {
        return answer.build ? t(`run.apps.notOffered`) : t(`run.apps.noBuild`, { os: osName(placeOs) });
    }
    return answer.kind === `blocked` ? (answer.fit.note ?? t(`run.apps.cantRunHere`)) : listing.summary;
});

// The build's own OS, where it is not the place's: how it runs is its hover.
const foreign = computed(() => (answer.kind === `runs` && answer.foreign ? { icon: OS_GLYPHS[answer.fit.build], tip: answer.fit.how } : undefined));
const issues = computed((): Tip | undefined =>
    answer.kind === `runs` && answer.issues ? { title: t(`run.apps.withIssues`), tone: `warning`, quote: answer.fit.note } : undefined,
);
</script>

<template>
    <CatalogTile :name="listing.name" :description="line" :idle="idle" :data-app-tile="listing.id">
        <template #description><span v-tooltip.top.overflow="line" class="block truncate">{{ line }}</span></template>
        <template #mark>
            <AppMark flush :inset="answer.kind === `runs` && answer.fit.archive !== undefined" class="border-r border-line" :mark="listing.mark" :name="listing.name" :size="44" :idle="idle" />
        </template>
        <template v-if="foreign !== undefined || issues !== undefined" #marks>
            <Icon v-if="foreign !== undefined" v-tooltip.top="foreign.tip" :name="foreign.icon" class="shrink-0 text-2xs text-muted" />
            <Icon v-if="issues !== undefined" v-tooltip.top="issues" name="circle-half" class="shrink-0 text-2xs text-warning" />
        </template>
    </CatalogTile>
</template>
