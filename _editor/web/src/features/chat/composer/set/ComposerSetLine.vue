<!-- WHAT THE NEXT SEND DOES DIFFERENTLY, in one line inside the box and over its presses: a lit chip for each control set to
     something other than its default (composerSet.ts), by name at every width, wrapping rather than shrinking. Nothing
     set, no line. The press changes it in its own picker; the × puts the default back; a lock says it can no longer be
     changed. Said here and nowhere else, so a reader learns one place to look. -->
<script setup lang="ts">
import { FACE_SIZES, Icon, RoleFace, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { type ComponentPublicInstance, shallowReactive } from "vue";
import type { ComposerControl } from "../composerMore";
import type { SetChip } from "./setChip";

const t = useT();

defineProps<{
    chips: readonly SetChip[];
    /** The control something other than its own press just changed, ringed once (composerPopovers.ts). */
    flashed: string | undefined;
}>();

const { mobile } = useDevice();

// Each chip's own element, which its picker opens over. Kept past the chip: composerControls.ts asks for one only while
// its chip stands, and a new chip replaces the element it left.
const held = shallowReactive(new Map<ComposerControl, HTMLElement>());
const hold = (control: ComposerControl, element: Element | ComponentPublicInstance | null): void => {
    if (element instanceof HTMLElement && held.get(control) !== element) {
        held.set(control, element);
    }
};
defineExpose({ anchorOf: (control: ComposerControl): HTMLElement | undefined => held.get(control) });
</script>

<template>
    <ul v-if="chips.length > 0" class="flex flex-wrap gap-1.5 px-3 pb-2" :aria-label="t(`chat.composerSet.label`)" data-composer-set>
        <li
            v-for="chip in chips"
            :key="chip.key"
            :ref="(element) => hold(chip.key, element as Element | null)"
            :class="[
                ui.chip({ on: true, lead: chip.face !== undefined, trail: true, size: mobile ? `lg` : `md` }, `max-w-full min-w-0`),
                { 'composer-steered': chip.steered, 'composer-flash': flashed === chip.key },
            ]"
            :data-set="chip.key"
        >
            <component
                :is="chip.opens === undefined ? `span` : `button`"
                :type="chip.opens === undefined ? undefined : `button`"
                class="touch-target flex min-w-0 items-center gap-1.5"
                :class="{ 'cursor-pointer': chip.opens !== undefined, 'cursor-default': chip.opens === undefined }"
                :aria-expanded="chip.opens?.value"
                v-tooltip.top="chip.opens?.value ? undefined : chip.tip"
                @click="chip.opens !== undefined && (chip.opens.value = !chip.opens.value)"
            >
                <RoleFace v-if="chip.face !== undefined" :role="chip.face" :size="FACE_SIZES.pill" />
                <Icon v-else :name="chip.icon" :spin="chip.spin" class="shrink-0 text-2xs" :class="{ 'text-danger': chip.failed }" />
                <span class="min-w-0 truncate"
                    ><span v-if="chip.lead !== undefined" class="text-muted">{{ chip.lead }}{{ ` ` }}</span
                    ><span class="font-medium">{{ chip.name }}</span
                    ><span v-if="chip.detail !== undefined" class="text-muted">{{ ` · ` }}{{ chip.detail }}</span></span
                >
            </component>
            <button
                v-if="chip.clear !== undefined"
                type="button"
                :class="ui.iconButton({ size: `xs`, round: true })"
                :disabled="chip.clear.disabled"
                :aria-label="chip.clear.label"
                v-tooltip.top="chip.clear.tip ?? chip.clear.label"
                @click="chip.clear.run()"
            >
                <Icon name="times" class="text-3xs" />
            </button>
            <Icon v-else name="lock" class="mx-1 shrink-0 text-3xs" :aria-label="t(`chat.chatPlacementMenu.fixedAria`)" />
        </li>
    </ul>
</template>
