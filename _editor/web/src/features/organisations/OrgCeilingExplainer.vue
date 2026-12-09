<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { BOX, FIGURE, LANE } from "../../components/explainerAtoms";

// The (i) beside an organisation's "Ceiling": a line no turn in a bound sandbox rises above, whoever starts it, the
// owner included (access/principal-chain.ts orgLimit, held over every turn). Drawn as three turns' bars against the
// line: what each would reach, the part above the line cut away, the owner's first. Beside it, what the line caps
// (the ceiling's tool shelves and AI accounts, OrgCeilingSchema), under the names the rows below use.

const t = useT();

// Heights as a share of the chart; the line sits at CEILING. Sketches, not settings.
const CEILING = 55;
const TURNS = computed(
    () =>
        [
            { key: `owner`, icon: `key`, label: t(`organisations.accessPolicy.explainer.ceiling.owner`), wants: 95 },
            { key: `member`, icon: `user`, label: t(`organisations.accessPolicy.explainer.ceiling.member`), wants: 75 },
            { key: `service`, icon: `robot`, label: t(`organisations.accessPolicy.explainer.ceiling.service`), wants: 35 },
        ] as const,
);
const CAPS = computed(
    () =>
        [
            { key: `files`, icon: `folder`, label: t(`organisations.accessPolicy.files`) },
            { key: `shell`, icon: `terminal`, label: t(`organisations.accessPolicy.shell`) },
            { key: `web`, icon: `globe`, label: t(`organisations.accessPolicy.web`) },
            { key: `accounts`, icon: `sparkles`, label: t(`organisations.accessPolicy.aiAccounts`) },
        ] as const,
);
</script>

<template>
    <InfoHint :label="t(`settings.explainers.about`, { name: t(`organisations.accessPolicy.ceiling`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`organisations.accessPolicy.explainer.ceiling.title`) }}</p>

            <figure :class="FIGURE">
                <div class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4">
                    <span :class="LANE" class="mb-1">{{ t(`organisations.accessPolicy.explainer.ceiling.turns`) }}</span>
                    <span :class="LANE" class="mb-1">{{ t(`organisations.accessPolicy.explainer.ceiling.caps`) }}</span>

                    <div class="flex min-w-0 flex-col gap-1">
                        <!-- The chart: each turn a bar standing on the floor, the line across them all. -->
                        <div class="relative flex h-24 items-end gap-2 border-b border-line-strong px-1.5">
                            <div v-for="turn in TURNS" :key="turn.key" class="flex h-full min-w-0 flex-1 flex-col justify-end">
                                <!-- What it would have reached past the line: an outline, cut away. -->
                                <span
                                    v-if="turn.wants > CEILING"
                                    class="rounded-t-sm border border-b-0 border-dashed border-line-strong"
                                    :style="{ height: `${turn.wants - CEILING}%` }"
                                />
                                <span
                                    class="bg-muted/50"
                                    :class="turn.wants > CEILING ? `` : `rounded-t-sm`"
                                    :style="{ height: `${Math.min(turn.wants, CEILING)}%` }"
                                />
                            </div>
                            <!-- The ceiling, over every bar. -->
                            <span class="pointer-events-none absolute inset-x-0 border-t-2 border-primary-fill" :style="{ bottom: `${CEILING}%` }">
                                <span
                                    class="absolute -top-4 end-0 flex items-center gap-1 rounded-sm bg-canvas px-1 text-[0.625rem] leading-none text-accent"
                                    ><Icon name="lock" />{{ t(`organisations.accessPolicy.ceiling`) }}</span
                                >
                            </span>
                        </div>
                        <!-- Who started each: the owner's is held like anyone's. -->
                        <div class="flex gap-2 px-1.5">
                            <span
                                v-for="turn in TURNS"
                                :key="turn.key"
                                class="flex min-w-0 flex-1 flex-col items-center gap-0.5 text-[0.625rem] leading-none"
                                :class="turn.key === `owner` ? `font-medium text-content` : `text-subtle`"
                            >
                                <Icon :name="turn.icon" class="shrink-0" /><span class="max-w-full truncate">{{ turn.label }}</span>
                            </span>
                        </div>
                    </div>

                    <!-- What the line caps, under the rows' own names. -->
                    <div class="flex flex-col gap-1">
                        <span v-for="cap in CAPS" :key="cap.key" :class="BOX"><Icon :name="cap.icon" class="text-subtle" />{{ cap.label }}</span>
                    </div>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
