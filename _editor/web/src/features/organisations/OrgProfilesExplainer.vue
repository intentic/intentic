<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { BOX, FIGURE, LANE } from "../../components/explainerAtoms";

// The (i) beside an organisation's "Access profiles": one profile written here arrives in every sandbox bound to the
// organisation, where people and services can hold it. Drawn as one-to-many: the profile with a pencil on the console,
// a bracket to three bound sandboxes, the same profile in each with a lock, since a sandbox refuses to change an
// organisation's profile (access-profiles.routes.ts refuseOrgProfile), and who holds it there. A sample, said so.

const t = useT();

// Three bound sandboxes, bars for their names; who holds the profile in each.
const SANDBOXES = [
    { key: `a`, name: `w-10`, holders: [`user`, `robot`] },
    { key: `b`, name: `w-7`, holders: [`user`] },
    { key: `c`, name: `w-12`, holders: [] },
] as const;

const profile = computed(() => t(`organisations.accessPolicy.explainer.profiles.sampleName`));
const GLYPH = `grid size-4.5 shrink-0 place-items-center rounded-full bg-card text-[0.625rem] text-muted ring-1 ring-line`;
</script>

<template>
    <InfoHint :label="t(`settings.explainers.about`, { name: t(`organisations.accessPolicy.profiles`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`organisations.accessPolicy.explainer.profiles.title`) }}</p>

            <figure :class="FIGURE">
                <div class="grid grid-cols-[auto_1.25rem_minmax(0,1fr)] items-stretch gap-x-1.5">
                    <!-- The console: the profile as it is written, the one place it changes. -->
                    <div class="flex flex-col justify-center gap-1">
                        <span :class="LANE" class="flex items-center gap-1"
                            ><Icon name="sitemap" />{{ t(`organisations.accessPolicy.explainer.profiles.organisation`) }}</span
                        >
                        <span :class="BOX"><Icon name="shield" class="text-subtle" />{{ profile }}<Icon name="pencil" class="text-accent" /></span>
                    </div>
                    <!-- One to many: a bracket from the profile to each bound sandbox. Stretched to the rows; the stroke keeps its width. -->
                    <svg viewBox="0 0 20 90" preserveAspectRatio="none" class="block h-full w-full text-line-strong" aria-hidden="true">
                        <path
                            d="M0 45 H6 M6 15 V75 M6 15 H20 M6 45 H20 M6 75 H20"
                            fill="none"
                            stroke="currentColor"
                            vector-effect="non-scaling-stroke"
                        />
                    </svg>
                    <!-- Each bound sandbox: its name, the profile as delivered (locked there), and who holds it. -->
                    <div class="grid min-w-0 grid-rows-3 gap-1">
                        <div v-for="sandbox in SANDBOXES" :key="sandbox.key" class="flex min-w-0 items-center gap-1.5">
                            <span class="flex w-16 shrink-0 items-center gap-1 text-subtle"
                                ><Icon name="box" class="text-2xs" /><span class="h-1.5 rounded-full bg-line-strong" :class="sandbox.name"
                            /></span>
                            <span :class="BOX" class="min-w-0"
                                ><Icon name="lock" class="shrink-0 text-subtle" /><span class="truncate">{{ profile }}</span></span
                            >
                            <span class="ms-auto flex shrink-0 items-center -space-x-1">
                                <span v-for="holder in sandbox.holders" :key="holder" :class="GLYPH"><Icon :name="holder" /></span>
                            </span>
                        </div>
                    </div>
                </div>
                <!-- The marks, named once. -->
                <div class="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line-subtle pt-2 text-2xs text-muted">
                    <span class="flex items-center gap-1"
                        ><Icon name="pencil" class="text-accent" />{{ t(`organisations.accessPolicy.explainer.profiles.changedHere`) }}</span
                    >
                    <span class="flex items-center gap-1"
                        ><Icon name="lock" class="text-subtle" />{{ t(`organisations.accessPolicy.explainer.profiles.lockedThere`) }}</span
                    >
                    <span class="flex items-center gap-1"
                        ><span class="flex -space-x-1"
                            ><span :class="GLYPH"><Icon name="user" /></span><span :class="GLYPH"><Icon name="robot" /></span></span
                        >{{ t(`organisations.accessPolicy.explainer.profiles.holders`) }}</span
                    >
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`organisations.accessPolicy.explainer.profiles.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
