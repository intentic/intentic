<!-- HOW A HOME CONVERSATION'S FINISHED WORK ARRIVES, on the composer's row beside the Send it follows (ChatPane): it lands
     and commits what it merged when a turn ends, or waits on its branch for a maintainer. Nobody's to answer, so it is said
     and never pressed; without it the row said nothing at all about where a home's work goes, so its person could not tell
     that it reached history. An ordinary chat's own answer is said by the settings button (composerSet.ts). -->
<script setup lang="ts">
import { Icon, type Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { HomeLanding } from "./composerLanding";

const t = useT();

const { home, plain } = defineProps<{
    home: HomeLanding;
    // Plain words: a maker's or a guest's, with no land and commit in them.
    plain: boolean;
}>();

const label = computed(() => {
    if (home === `asks`) {
        return t(`chat.composerLandPill.asksMaintainer`);
    }
    return plain ? t(`chat.composerLandPill.plain.savesItself`) : t(`chat.composerLandPill.landsCommits`);
});
// What happens at the end of a turn, as facts rather than a sentence in a hover box.
const hint = computed((): Tip => {
    const when = {
        label: t(`chat.composerLandPill.when`),
        value: plain ? t(`chat.composerLandPill.plain.replyEnds`) : t(`chat.composerLandPill.turnEnds`),
    };
    if (home === `asks`) {
        return {
            title: label.value,
            rows: [
                when,
                {
                    label: t(`chat.composerLandPill.work`),
                    value: plain ? t(`chat.composerLandPill.plain.waitsInDraft`) : t(`chat.composerLandPill.waitsOnBranch`),
                },
            ],
            note: plain ? t(`chat.composerLandPill.plain.maintainerAccepts`) : t(`chat.composerLandPill.maintainerLands`),
        };
    }
    return {
        title: label.value,
        rows: [
            when,
            plain
                ? { label: t(`chat.composerLandPill.plain.version`), value: t(`chat.composerLandPill.plain.namedFromWork`) }
                : { label: t(`chat.composerLandPill.commit`), value: t(`chat.composerLandPill.draftedSubject`) },
        ],
        note: plain ? t(`chat.composerLandPill.plain.nothingToAccept`) : t(`chat.composerLandPill.nobodyPressesLand`),
    };
});
</script>

<template>
    <!-- A pill's shape without its press (no wash, no pointer), focusable so a keyboard reaches its card. Not
         composer-ghost, whose hover is chat.css's and outranks a utility. -->
    <span
        tabindex="0"
        class="composer-glyph inline-flex h-8 shrink-0 cursor-default items-center justify-center gap-1.5 rounded-lg px-2.5 text-2xs font-medium text-muted max-md:h-11"
        :aria-label="label"
        data-home-landing
        v-tooltip.top="hint"
    >
        <Icon :name="home === `lands` ? `download` : `pause`" class="text-2xs text-link" />
        <span class="@max-md:hidden">{{ label }}</span>
    </span>
</template>
