<script setup lang="ts">
import { Icon, toneDot, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX, BOX_FADED, LANE } from "../../../../components/explainerAtoms";
import { deviceSwitchGlyph } from "../../../../models/sandbox/devices/deviceSwitches";
import { hostPresets } from "../../model/previews";

// What the (i) beside each of a computer's three access answers draws, inside its FieldHint, one shape per answer:
// - agents: the two postures and Custom as rows of the same eight switch glyphs, lit where the posture turns the switch
//   on (previews.ts hostPresets), so "sets every switch at once" is a full or near-empty row and Custom a mix;
// - room: what may be heard or seen, opened only while an agent listens or looks, and the two traces each session leaves,
//   the computer's own notice and a line in the audit log;
// - people: who may reach in, a person in the editor with the three things they may do, and an agent with none.

const t = useT();
const { group } = defineProps<{ group: `agents` | `room` | `people` }>();

// The switches a posture sets, in the card's order, each by the glyph its Advanced row wears.
const POSTURES = computed(() => {
    const presets = hostPresets();
    const keys = Object.keys(presets[0]?.grants ?? {});
    // A hand-made mix for Custom: a sample, as the caption says.
    const custom = new Set([`shell`, `write`, `screen`, `programs`]);
    return {
        keys,
        rows: [
            ...presets.map((preset) => ({
                key: preset.key,
                label: preset.label,
                on: new Set(Object.entries(preset.grants).flatMap(([key, answer]) => (answer === `on` ? [key] : []))),
            })),
            { key: `custom`, label: t(`capabilities.hostAccess.custom`), on: custom },
        ],
    };
});

const ROOM = [`hearOutput`, `hearMic`, `seeCamera`] as const;
const PEOPLE = [`remoteView`, `remoteControl`, `remoteTerminal`] as const;
const people = (key: (typeof PEOPLE)[number]): string => t(`capabilities.hostAccess.short.${key}`);

// A switch glyph on its plate, lit or dim.
const GLYPH = `grid size-5 shrink-0 place-items-center rounded-md border text-2xs`;
const LIT = toneTint(`primary`, `strong`, `text-primary`);
const DIM = `border-dashed border-line text-subtle`;
</script>

<template>
    <div class="flex flex-col gap-3 text-xs">
        <p class="m-0 font-medium text-content">{{ t(`capabilities.hostAccess.explainer.${group}`) }}</p>

        <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
            <!-- Agents: each posture as the row of switches it sets. -->
            <template v-if="group === `agents`">
                <div class="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
                    <template v-for="row in POSTURES.rows" :key="row.key">
                        <span class="truncate text-2xs" :class="row.key === `custom` ? `text-muted` : `text-content`">{{ row.label }}</span>
                        <span class="flex min-w-0 gap-1 overflow-hidden">
                            <span v-for="key in POSTURES.keys" :key="key" :class="[GLYPH, row.on.has(key) ? LIT : DIM]">
                                <Icon :name="deviceSwitchGlyph(key)" />
                            </span>
                        </span>
                    </template>
                </div>
                <span class="flex items-center gap-1 text-2xs text-muted"
                    ><Icon name="sliders-h" class="text-subtle" />{{ t(`capabilities.hostAccess.customNote`) }}</span
                >
                <figcaption class="text-2xs text-subtle">{{ t(`capabilities.hostAccess.explainer.agentsCaption`) }}</figcaption>
            </template>

            <!-- Room: opened only while an agent listens or looks, and what that leaves behind. -->
            <template v-else-if="group === `room`">
                <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span class="flex shrink-0 gap-1">
                        <span v-for="key in ROOM" :key="key" :class="[GLYPH, LIT]"><Icon :name="deviceSwitchGlyph(key)" /></span>
                    </span>
                    <Icon name="arrow-right" :class="ARROW" />
                    <span :class="BOX"><Icon name="robot" class="text-subtle" />{{ t(`capabilities.hostAccess.explainer.whileAgent`) }}</span>
                </div>
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`capabilities.hostAccess.explainer.eachSession`) }}</span>
                    <div class="grid grid-cols-2 gap-1.5">
                        <span class="flex min-w-0 items-center gap-1.5 rounded-md border border-line bg-card px-1.5 py-1 text-2xs text-content">
                            <Icon name="desktop" class="shrink-0 text-subtle" />
                            <span :class="toneDot(`danger`)" class="size-1.5 shrink-0 rounded-full" />
                            <span class="leading-tight">{{ t(`capabilities.hostAccess.explainer.computerShows`) }}</span>
                        </span>
                        <span class="flex min-w-0 items-center gap-1.5 rounded-md border border-line bg-card px-1.5 py-1 text-2xs text-content">
                            <Icon name="list-check" class="shrink-0 text-subtle" />
                            <span class="leading-tight">{{ t(`capabilities.hostAccess.explainer.auditLog`) }}</span>
                        </span>
                    </div>
                </div>
            </template>

            <!-- People: a person in the editor reaches in; an agent never does. -->
            <div v-else class="grid grid-cols-[minmax(0,auto)_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-2">
                <span :class="BOX"><Icon name="user" class="text-subtle" />{{ t(`capabilities.hostAccess.explainer.person`) }}</span>
                <Icon name="arrow-right" :class="ARROW" />
                <span class="flex min-w-0 flex-col gap-1">
                    <span v-for="key in PEOPLE" :key="key" class="flex min-w-0 items-center gap-1.5 text-2xs text-content">
                        <span :class="[GLYPH, LIT]" class="size-4"><Icon :name="deviceSwitchGlyph(key)" /></span>
                        <span class="leading-tight">{{ people(key) }}</span>
                    </span>
                </span>
                <span :class="BOX_FADED"><Icon name="robot" />{{ t(`capabilities.hostAccess.explainer.agent`) }}</span>
                <Icon name="times" :class="ARROW" />
                <span class="truncate text-2xs text-subtle">{{ t(`capabilities.hostAccess.explainer.never`) }}</span>
            </div>
        </figure>
    </div>
</template>
