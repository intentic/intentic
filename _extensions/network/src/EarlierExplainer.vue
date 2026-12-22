<!-- The (i) beside each earlier log under Published, one component for the three: the protocol's versions on a line,
     this log or author lit where it sits and v4 lit as where new posts go now, then what is still possible on it and
     what is not. All three are kept and listed here and none takes a new post; only the v1 log is still served at its
     doors, verifiable by anyone, and lets an entry be withdrawn (earlier/earlier-v2.ts, earlier-v3.ts: no door serves
     those). -->
<script setup lang="ts">
import { Icon, type IconName, InfoHint, toneInk } from "@intentic/extension-ui";
import { computed } from "vue";
import { ARROW, BOX, BOX_GOOD, FIGURE, LANE } from "./explainerAtoms";
import { t } from "./i18n.js";

const { version } = defineProps<{ version: 1 | 2 | 3 }>();

const CURRENT = 4;
const VERSIONS = [1, 2, 3, CURRENT] as const;

interface Ability {
    readonly key: string;
    readonly icon: IconName;
    readonly label: string;
    readonly still: boolean;
}

// What a reader can still do with it, and what not: the v1 log keeps its doors and its withdrawal, the later two only
// their place in this list.
const abilities = computed((): readonly Ability[] => {
    const served = version === 1;
    return [
        { key: `listed`, icon: `eye`, label: t(`published.earlier.explainer.listed`), still: true },
        {
            key: `served`,
            icon: `globe`,
            label: served ? t(`published.earlier.explainer.servedVerifiable`) : t(`published.earlier.explainer.served`),
            still: served,
        },
        { key: `withdraw`, icon: `undo`, label: t(`published.earlier.explainer.withdraw`), still: served },
        { key: `write`, icon: `pencil`, label: t(`published.earlier.explainer.write`), still: false },
    ];
});
const still = computed(() => abilities.value.filter((ability) => ability.still));
const gone = computed(() => abilities.value.filter((ability) => !ability.still));

// Each stop on the line stands in a row as tall as a box, so the joins meet every stop at its middle.
const STOP = `flex h-6 items-center`;
const NOTE = `text-3xs leading-none text-subtle`;
// An ability as a chip, kept or struck; its words wrap rather than clip, since some languages run long.
const CHIP = `inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs leading-tight`;
const KEPT = `${CHIP} border-line bg-card text-content`;
const STRUCK = `${CHIP} border-dashed border-line text-subtle`;
</script>

<template>
    <InfoHint :label="t(`published.earlier.v${version}.title`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`published.earlier.v${version}.title`) }}</p>

            <figure :class="FIGURE">
                <!-- The versions in order: this one lit as kept, the current one as live, the rest as stops on the way. -->
                <div class="flex items-start">
                    <template v-for="(each, index) in VERSIONS" :key="each">
                        <span v-if="index > 0" :class="STOP" class="min-w-2 flex-1">
                            <span class="h-px flex-1 bg-line-strong" />
                            <Icon v-if="each === CURRENT" name="arrow-right" :class="ARROW" class="-ml-1" />
                        </span>
                        <span class="flex shrink-0 flex-col items-center gap-1">
                            <span :class="STOP">
                                <span v-if="each === version" :class="BOX" class="font-medium"
                                    ><Icon name="history" class="text-subtle" />v{{ each }}</span
                                >
                                <span v-else-if="each === CURRENT" :class="BOX_GOOD" class="font-medium"
                                    ><Icon name="circle-fill" :class="toneInk(`success`, `text-3xs`)" />v{{ each }}</span
                                >
                                <span v-else class="px-1 text-2xs text-subtle">v{{ each }}</span>
                            </span>
                            <span v-if="each === version" :class="NOTE">{{
                                version === 3 ? t(`published.earlier.explainer.thisAuthor`) : t(`published.earlier.explainer.thisLog`)
                            }}</span>
                            <span v-else-if="each === CURRENT" :class="NOTE">{{ t(`published.earlier.explainer.now`) }}</span>
                        </span>
                    </template>
                </div>

                <!-- What it still does, and what it no longer does, side by side. -->
                <div class="mt-1 grid grid-cols-2 gap-2 border-t border-line-subtle pt-2">
                    <div class="flex min-w-0 flex-col items-start gap-1">
                        <span :class="LANE" class="flex items-center gap-1"
                            ><Icon name="check" :class="toneInk(`success`)" />{{ t(`published.earlier.explainer.still`) }}</span
                        >
                        <span v-for="ability in still" :key="ability.key" :class="KEPT"
                            ><Icon :name="ability.icon" class="shrink-0 text-subtle" /><span class="min-w-0 break-words">{{
                                ability.label
                            }}</span></span
                        >
                    </div>
                    <div class="flex min-w-0 flex-col items-start gap-1">
                        <span :class="LANE" class="flex items-center gap-1"
                            ><Icon name="times" />{{ t(`published.earlier.explainer.noLonger`) }}</span
                        >
                        <span v-for="ability in gone" :key="ability.key" :class="STRUCK"
                            ><Icon :name="ability.icon" class="shrink-0" /><span class="min-w-0 break-words line-through">{{
                                ability.label
                            }}</span></span
                        >
                    </div>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
