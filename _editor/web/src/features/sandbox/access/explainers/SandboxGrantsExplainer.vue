<script setup lang="ts">
import { Icon, InfoHint, toneInk, toneRim, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { LANE } from "../../../../components/explainerAtoms";

// The (i) beside "Sandbox-wide permissions": when a revoke bites, drawn as two lanes cut by the Revoke pin. Each yes
// still runs in the turn under way; from the next turn a hook set is asked about again, and an extension waits for the
// owner's yes again with its files kept, nothing of it deleted (StandingGrants.vue's header). The pin is the one the
// conversation card draws, so the two read as a pair on one page; that one cuts a single track, this one two lanes.

const t = useT();

const LANES = computed(
    () =>
        [
            {
                key: `hooks`,
                row: `row-start-2`,
                icon: `bolt`,
                label: t(`needs.grants.explainer.hookSet`),
                next: t(`needs.grants.explainer.askedAgain`),
                nextIcon: `question-circle`,
            },
            {
                key: `extension`,
                row: `row-start-3`,
                icon: `extensions`,
                label: t(`needs.grants.explainer.extension`),
                next: t(`needs.grants.explainer.waitsForYes`),
                nextIcon: `clock`,
            },
        ] as const,
);

// The press, as a flag on its pole: shared in look with ConversationGrantsExplainer.vue.
const PIN = toneTint(`danger`, `soft`, `rounded-sm border px-1 py-0.5 text-[0.625rem] leading-none`);
const POLE = toneRim(`danger`, `strong`, `w-0 flex-1 border-s`);
const CELL = `flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-2xs leading-tight`;
const NOW = toneTint(`success`, `strong`, CELL, `border text-content`);
const NEXT = `${CELL} border border-dashed border-line-strong bg-card text-content`;
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`needs.grants.ownerWideTitle`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`needs.grants.explainer.sandboxTitle`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Columns: this turn (each yes by name), the pin, the next turn. The pin's pole is one cell down every row. -->
                <div class="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
                    <span class="col-start-2 row-span-3 row-start-1 flex flex-col items-center self-stretch" aria-hidden="true">
                        <span :class="PIN">{{ t(`ui.action.revoke`) }}</span>
                        <span :class="POLE" />
                    </span>
                    <span class="col-start-1 row-start-1" :class="LANE">{{ t(`needs.grants.explainer.thisTurn`) }}</span>
                    <span class="col-start-3 row-start-1" :class="LANE">{{ t(`needs.grants.explainer.nextTurn`) }}</span>

                    <template v-for="lane in LANES" :key="lane.key">
                        <span class="col-start-1" :class="[NOW, lane.row]"
                            ><Icon :name="lane.icon" class="shrink-0 text-subtle" />{{ lane.label
                            }}<Icon name="check" :class="toneInk(`success`)" class="ms-auto shrink-0"
                        /></span>
                        <span class="col-start-3" :class="[NEXT, lane.row]"
                            ><Icon :name="lane.nextIcon" class="shrink-0 text-subtle" /><span class="min-w-0">{{ lane.next }}</span></span
                        >
                    </template>

                    <!-- What revoking an extension leaves alone, under that lane's next turn. -->
                    <span class="col-start-3 row-start-4 flex min-w-0 items-center gap-1 text-2xs text-muted">
                        <Icon name="folder" class="shrink-0 text-subtle" /><span class="truncate">{{
                            t(`needs.grants.explainer.nothingDeleted`)
                        }}</span>
                        <Icon name="check" :class="toneInk(`success`)" class="shrink-0" />
                    </span>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
