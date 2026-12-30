<script setup lang="ts">
import { Icon, InfoHint, tonePlate } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { FIGURE_LOOSE } from "../../../components/explainerAtoms";

// The (i) beside a role's "What it may reach": how far that goes, and what can move it. Three spans on one axis: its
// people's reach, its access's, and the role's own, which is where the two overlap (a role never widens what the people
// a turn acts for may reach). Under them the two things it is written in: the card in the workspace, which a
// conversation can edit, so no limit is on it; and the access that lists the card, kept beside people's, where none can.

const t = useT();

// Each span as where it starts and ends on the axis, in percent: the role's is the overlap of the two above it.
const SPANS = computed(
    () =>
        [
            { key: `people`, label: t(`sandbox.roleAccess.explainer.people`), icon: `users`, from: 0, to: 70, good: false },
            { key: `profile`, label: t(`sandbox.roleAccess.explainer.profile`), icon: `shield`, from: 25, to: 100, good: false },
            { key: `role`, label: t(`sandbox.roleAccess.explainer.reaches`), icon: `user`, from: 25, to: 70, good: true },
        ] as const,
);

// Each span's row in the grid, so the guides can run down beside them.
const ROWS = [`row-start-1`, `row-start-2`, `row-start-3`] as const;
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.roleAccess.heldTo`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.roleAccess.explainer.title`) }}</p>

            <figure :class="FIGURE_LOOSE" class="gap-3">
                <div class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
                    <!-- Faint guides where the overlap starts and ends, down all three spans. -->
                    <span class="relative col-start-2 row-span-3 row-start-1 self-stretch" aria-hidden="true">
                        <span class="absolute -inset-y-0.5 start-[25%] border-s border-dashed border-line-strong" />
                        <span class="absolute -inset-y-0.5 start-[70%] border-s border-dashed border-line-strong" />
                    </span>
                    <template v-for="(span, index) in SPANS" :key="span.key">
                        <span
                            class="col-start-1 flex items-center gap-1.5"
                            :class="[ROWS[index], span.good ? `font-medium text-content` : `text-muted`]"
                            ><Icon :name="span.icon" class="text-subtle" />{{ span.label }}</span
                        >
                        <span class="relative col-start-2 h-2.5 rounded-full bg-line-subtle/70" :class="ROWS[index]">
                            <span
                                class="absolute inset-y-0 rounded-full"
                                :class="span.good ? tonePlate(`success`) : `bg-line-strong`"
                                :style="{ insetInlineStart: `${span.from}%`, width: `${span.to - span.from}%` }"
                            />
                        </span>
                    </template>
                </div>
                <!-- What a conversation can move, and what it cannot. -->
                <div class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-t border-line-subtle pt-3 text-muted">
                    <span class="flex items-center gap-1.5"
                        ><Icon name="pencil" class="text-subtle" />{{ t(`sandbox.roleAccess.explainer.card`) }}</span
                    >
                    <span>{{ t(`sandbox.roleAccess.explainer.chatEdits`) }}</span>
                    <span class="flex items-center gap-1.5 text-content"
                        ><Icon name="lock" class="text-subtle" />{{ t(`sandbox.roleAccess.explainer.profile`) }}</span
                    >
                    <span class="text-content">{{ t(`sandbox.roleAccess.explainer.chatCannot`) }}</span>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
