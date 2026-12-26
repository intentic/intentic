<!-- THE MARKS THEMSELVES, one per line beside what each says: the pictures and titles the tab really wears
     (workbench/browser-tab/), so the card cannot fall behind them. In the desktop app, whose icon has no title, the icon alone. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { FIGURE } from "../../../components/explainerAtoms";
import HintCard from "../../../components/hint/HintCard.vue";
import { countPlate, iconSvg, svgUrl } from "../../../workbench/browser-tab/tabIcon";
import { type TabMark, tabTitle } from "../../../workbench/browser-tab/tabSignal";

defineProps<{ app: boolean }>();

const t = useT();
const plate = countPlate();
const ASKS = 2;

const marks = computed(() => {
    const said: readonly { readonly mark: TabMark; readonly says: string }[] = [
        { mark: { kind: `asks`, count: ASKS, ...(plate === undefined ? {} : { plate }) }, says: t(`settings.hint.status.asks`, { n: ASKS }) },
        { mark: { kind: `done` }, says: t(`settings.hint.status.done`) },
        { mark: { kind: `working` }, says: t(`settings.hint.status.working`) },
    ];
    return said.map(({ mark, says }) => ({ kind: mark.kind, src: svgUrl(iconSvg(mark)), title: tabTitle(t(`shared.agents`), mark, ``), says }));
});
</script>

<template>
    <HintCard :title="app ? t(`settings.hint.status.icon`) : t(`settings.hint.status.tab`)">
        <figure :class="FIGURE">
            <div class="grid items-center gap-x-3 gap-y-2" :class="app ? `grid-cols-[auto_1fr]` : `grid-cols-[auto_minmax(0,1fr)]`">
                <template v-for="{ kind, src, title, says } in marks" :key="kind">
                    <span v-if="app" class="inline-flex rounded-md border border-line bg-card p-1"><img :src class="size-5" alt="" /></span>
                    <span v-else class="flex min-w-0 items-center gap-1.5 rounded-t-md border border-b-0 border-line bg-card px-2 py-1 text-2xs text-content">
                        <img :src class="size-4 shrink-0" alt="" />
                        <span class="truncate">{{ title }}</span>
                    </span>
                    <span class="text-2xs text-muted">{{ says }}</span>
                </template>
            </div>
        </figure>
    </HintCard>
</template>
