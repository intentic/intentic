<script setup lang="ts">
import { Icon, InfoHint, RoleFace, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { LANE } from "../../../components/explainerAtoms";

// The (i) beside a role's "What it may reach": where its limits live, and how far they go. Two sides of a wall: the role
// card in the workspace, which a conversation can edit, so no limit is written on it; and the access profile that lists
// it, kept beside people's access where no conversation writes. Then what a turn wearing it reaches, drawn as three
// spans on one axis: its people's reach, its profile's, and the role's own, which is where the two overlap and never
// past its people (docs/architecture/access.md: a role never widens what the people a turn acts for may reach).
// The same sample role the Roles explainer draws, and the caption says it is one.

const t = useT();

const sample = computed(() => ({ id: `writer`, label: t(`sandbox.sandboxRoles.explainer.sampleName`) }));

// Each span as where it starts and ends on the axis, in percent: the role's is the overlap of the two above it.
const SPANS = computed(
    () =>
        [
            { key: `people`, label: t(`sandbox.roleAccess.explainer.people`), icon: `users`, from: 0, to: 70, good: false },
            { key: `profile`, label: t(`sandbox.roleAccess.explainer.profile`), icon: `sliders-h`, from: 25, to: 100, good: false },
            { key: `role`, label: t(`sandbox.roleAccess.explainer.reaches`), icon: `user`, from: 25, to: 70, good: true },
        ] as const,
);

// Each span's row in the grid, so the guides can run down beside them.
const ROWS = [`row-start-1`, `row-start-2`, `row-start-3`] as const;

const SIDE = `flex min-w-0 flex-col items-start gap-1.5`;
const SIDE_HEAD = `flex items-center gap-1 text-2xs font-medium text-subtle`;
const NOTE = `flex items-center gap-1 text-[0.625rem] leading-none text-muted`;
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.roleAccess.heldTo`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.roleAccess.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Two sides of one wall: the card where a conversation writes, the profile where none does. -->
                <div class="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-stretch gap-2">
                    <div :class="SIDE">
                        <span :class="SIDE_HEAD"><Icon name="folder-open" />{{ t(`sandbox.roleAccess.explainer.workspace`) }}</span>
                        <span class="flex items-center gap-1.5 rounded-md border border-line bg-card px-1.5 py-1 text-2xs text-content">
                            <RoleFace :role="sample" :size="18" />{{ sample.label }}
                        </span>
                        <span :class="NOTE"><Icon name="pencil" />{{ t(`sandbox.roleAccess.explainer.chatEdits`) }}</span>
                    </div>
                    <div class="flex flex-col items-center justify-center gap-1 text-[0.625rem] leading-none text-subtle">
                        <span class="h-px w-6 bg-line-strong" />
                        <span>{{ t(`sandbox.roleAccess.explainer.heldBy`) }}</span>
                        <Icon name="arrow-right" class="text-2xs" />
                    </div>
                    <div :class="SIDE">
                        <span :class="SIDE_HEAD"><Icon name="shield" />{{ t(`sandbox.roleAccess.explainer.access`) }}</span>
                        <span class="flex flex-col gap-1 rounded-md border border-line bg-card px-1.5 py-1 text-2xs text-content">
                            <span class="flex items-center gap-1"
                                ><Icon name="sliders-h" class="text-subtle" />{{ t(`sandbox.roleBounds.readOnly`) }}</span
                            >
                            <span class="flex items-center gap-1 text-[0.625rem] leading-none text-muted"
                                ><RoleFace :role="sample" :size="12" /><Icon name="users" class="ms-0.5" />{{
                                    t(`sandbox.roleAccess.explainer.besidePeople`)
                                }}</span
                            >
                        </span>
                        <span :class="NOTE"><Icon name="lock" />{{ t(`sandbox.roleAccess.explainer.chatCannot`) }}</span>
                    </div>
                </div>

                <!-- How far a turn wearing it reaches: three spans on one axis, the role's where the two above overlap. -->
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`sandbox.roleAccess.explainer.howFar`) }}</span>
                    <div class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1">
                        <!-- Faint guides where the overlap starts and ends, down all three spans. -->
                        <span class="relative col-start-2 row-span-3 row-start-1 self-stretch" aria-hidden="true">
                            <span class="absolute -inset-y-0.5 start-[25%] border-s border-dashed border-line-strong" />
                            <span class="absolute -inset-y-0.5 start-[70%] border-s border-dashed border-line-strong" />
                        </span>
                        <template v-for="(span, index) in SPANS" :key="span.key">
                            <span
                                class="col-start-1 flex items-center gap-1 text-2xs"
                                :class="[ROWS[index], span.good ? `font-medium text-content` : `text-muted`]"
                                ><Icon :name="span.icon" class="text-subtle" />{{ span.label }}</span
                            >
                            <span class="relative col-start-2 h-2.5 rounded-full bg-line-subtle/70" :class="ROWS[index]">
                                <span
                                    class="absolute inset-y-0 rounded-full"
                                    :class="span.good ? toneTint(`success`, `strong`, `border`) : `bg-line-strong`"
                                    :style="{ insetInlineStart: `${span.from}%`, width: `${span.to - span.from}%` }"
                                />
                            </span>
                        </template>
                    </div>
                    <!-- Where the people's reach ends: the role's span stops there too, whatever the profile allows. -->
                    <span class="flex items-center gap-1 self-end text-2xs text-muted">
                        <Icon name="users" class="text-subtle" />{{ t(`sandbox.roleAccess.explainer.neverPast`) }}
                        <Icon name="check" :class="toneInk(`success`)" />
                    </span>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.sandboxRoles.explainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
