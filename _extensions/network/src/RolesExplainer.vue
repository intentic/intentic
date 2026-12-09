<!-- The (i) beside "Roles for others": the three holder roles drawn as what each takes in, the switch it sits behind on
     this sandbox, and what other authors and readers get from it. A shelter takes the pushes of the authors it admits
     and serves them while they sleep; a registry reads the authors in its scope from any holder and signs a catalog
     with their gaps; a guide reads holders' signed catalogs and answers who holds what, best first (roles/shelter.ts,
     registry.ts, guide.ts). The switches are drawn off because every role starts off (the manifest's defaults); the two
     facts under the figure are the ones it cannot draw. -->
<script setup lang="ts">
import { Icon, type IconName, InfoHint } from "@intentic/extension-ui";
import { computed } from "vue";
import { ARROW, AREA_GOOD, FIGURE, LANE } from "./explainerAtoms";
import { t } from "./i18n.js";

// The three, in the tab's order; each owns a column of the figure.
const ROLES = computed(() => [
    { key: `shelter`, column: `col-start-1`, name: t(`roles.shelter.name`) },
    { key: `registry`, column: `col-start-2`, name: t(`roles.registry.name`) },
    { key: `guide`, column: `col-start-3`, name: t(`roles.guide.name`) },
]);

const HOLDERS: readonly IconName[] = [`server`, `server`, `server`];

// A glyph on a plate, the size a chip's mark is; the editor's role explainer draws accounts the same way.
const GLYPH = `grid size-5 shrink-0 place-items-center rounded-md border border-line-subtle bg-card text-2xs text-muted`;
// What a role takes in: a small picture over its words, no frame of its own.
const INTAKE = `flex min-w-0 flex-col items-center gap-1 px-0.5 text-center text-2xs leading-tight text-muted`;
// What others get from it, tinted as the outcome.
const OUTCOME = `flex min-w-0 flex-col items-center gap-1 rounded-md px-1 py-1.5 text-center text-2xs leading-tight`;
// One stretch of a catalog's count bar.
const BAR = `h-1.5 min-w-0 rounded-full bg-muted/70`;
</script>

<template>
    <InfoHint :label="t(`roles.title`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`roles.explainer.title`) }}</p>

            <!-- One grid, so a role's intake, switch and outcome share a column; the sandbox is the band across row 3–4. -->
            <figure :class="FIGURE">
                <div class="grid grid-cols-3 gap-x-1.5 gap-y-1">
                    <!-- What each takes in. -->
                    <span :class="INTAKE" class="col-start-1 row-start-1">
                        <span class="relative">
                            <span :class="GLYPH"><Icon name="user" /></span>
                            <Icon name="moon-fill" class="absolute -right-1 -top-1 text-3xs text-subtle" />
                        </span>
                        {{ t(`roles.explainer.shelterFrom`) }}
                    </span>
                    <span :class="INTAKE" class="col-start-2 row-start-1">
                        <span class="flex gap-0.5">
                            <span v-for="(glyph, index) in HOLDERS" :key="index" :class="GLYPH"><Icon :name="glyph" /></span>
                        </span>
                        {{ t(`roles.explainer.registryFrom`) }}
                    </span>
                    <span :class="INTAKE" class="col-start-3 row-start-1">
                        <span class="flex gap-0.5">
                            <span :class="GLYPH"><Icon name="list-check" /></span>
                            <span :class="GLYPH"><Icon name="list-check" /></span>
                        </span>
                        {{ t(`roles.explainer.guideFrom`) }}
                    </span>

                    <Icon
                        v-for="role in ROLES"
                        :key="`in-${role.key}`"
                        name="arrow-down"
                        :class="[ARROW, role.column]"
                        class="row-start-2 justify-self-center"
                    />

                    <!-- This sandbox: one band holding the three switches, each drawn off, as every role starts. -->
                    <span
                        class="col-span-3 col-start-1 row-span-2 row-start-3 -mx-1 rounded-lg border border-line bg-card shadow-sm"
                        aria-hidden="true"
                    />
                    <span :class="LANE" class="col-span-3 col-start-1 row-start-3 flex items-center gap-1 px-1 pt-1">
                        <Icon name="server" />{{ t(`roles.explainer.thisSandbox`) }}
                    </span>
                    <span
                        v-for="role in ROLES"
                        :key="`role-${role.key}`"
                        :class="role.column"
                        class="row-start-4 flex min-w-0 flex-col items-center gap-1 px-1 pb-1.5 text-xs font-medium text-content"
                    >
                        <span class="relative inline-block h-3 w-5 shrink-0 rounded-full bg-line-strong">
                            <span class="absolute left-0.5 top-0.5 size-2 rounded-full bg-card" />
                        </span>
                        <span class="max-w-full truncate">{{ role.name }}</span>
                    </span>

                    <Icon
                        v-for="role in ROLES"
                        :key="`out-${role.key}`"
                        name="arrow-down"
                        :class="[ARROW, role.column]"
                        class="row-start-5 justify-self-center"
                    />

                    <!-- What others get. -->
                    <span :class="[OUTCOME, AREA_GOOD]" class="col-start-1 row-start-6">
                        <span class="flex items-center gap-1">
                            <span :class="GLYPH"><Icon name="eye" /></span>
                            <span class="relative">
                                <span :class="GLYPH"><Icon name="user" /></span>
                                <Icon name="moon-fill" class="absolute -right-1 -top-1 text-3xs text-subtle" />
                            </span>
                        </span>
                        {{ t(`roles.explainer.shelterGives`) }}
                    </span>
                    <!-- A catalog's two count bars, the second with the gap a registry names rather than hides. -->
                    <span :class="[OUTCOME, AREA_GOOD]" class="col-start-2 row-start-6">
                        <span class="flex h-5 w-full flex-col justify-center gap-1 px-1">
                            <span :class="BAR" class="w-full" />
                            <span class="flex items-center gap-0.5">
                                <span :class="BAR" class="w-1/3" />
                                <span class="h-1.5 w-1/4 rounded-full border border-dashed border-muted" />
                                <span :class="BAR" class="flex-1" />
                            </span>
                        </span>
                        {{ t(`roles.catalog`) }}
                    </span>
                    <!-- Holders ranked for the one asking, best first. -->
                    <span :class="[OUTCOME, AREA_GOOD]" class="col-start-3 row-start-6">
                        <span class="flex items-center gap-1 text-3xs text-subtle">
                            1<span :class="GLYPH"><Icon name="server" /></span>2<span :class="GLYPH"><Icon name="server" /></span>
                        </span>
                        {{ t(`roles.explainer.guideGives`) }}
                    </span>
                </div>
            </figure>

            <dl class="m-0 grid grid-cols-facts items-baseline gap-x-2 gap-y-1.5">
                <dt><Icon name="sliders-h" class="text-subtle" /></dt>
                <dd class="m-0 text-muted">{{ t(`roles.explainer.switches`) }}</dd>
                <dt><Icon name="sun" class="text-subtle" /></dt>
                <dd class="m-0 text-muted">{{ t(`roles.explainer.awake`) }}</dd>
            </dl>
        </div>
    </InfoHint>
</template>
