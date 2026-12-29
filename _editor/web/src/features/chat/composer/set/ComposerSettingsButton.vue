<!-- THE COMPOSER'S SETTINGS, AND WHAT THEY ARE SET TO: one button beside Send that opens the menu of them all
     (ComposerMoreMenu), a bare glyph while everything is at its default. Set to anything else, it says so by name, the way
     the model's pill says its model: the one that matters most to this send, then how many more. Where the message goes and
     what sending it does are in full ink; what only matters later is as quiet as the presses beside it. -->
<script setup lang="ts">
import { Icon, type Tip } from "@intentic/ui";
import { computed, ref } from "vue";
import { CHANGES_SEND } from "../composerMore";
import type { SetControl } from "./setControl";

const { said, label, yields } = defineProps<{
    /** What it names: the set controls this send takes, most telling first (composerSet.ts). */
    said: readonly SetControl[];
    label: string;
    hint: Tip;
    expanded: boolean;
    /** One of them was just changed by something other than its own press: ringed once (composerPopovers.ts). */
    flashed: boolean;
    /** What the next message starts from stands beside it (ComposerNextPill): a narrow row has room for one of the two in
     *  words, and that one is what Send does. */
    yields: boolean;
}>();

const first = computed(() => said[0]);
const loud = computed(() => first.value !== undefined && CHANGES_SEND.has(first.value.key));
const aria = computed(() => [label, ...said.map(({ name }) => name)].join(`, `));

// The element the menu and every picker it hands off to open over.
const el = ref<HTMLButtonElement>();
defineExpose({ el });
</script>

<template>
    <button
        ref="el"
        type="button"
        class="composer-ghost h-8 max-md:h-11"
        :class="[first === undefined ? `w-8 shrink-0 max-md:w-10` : `min-w-0 gap-1.5 px-2 text-2xs font-medium`, { 'composer-flash': flashed }]"
        :aria-expanded="expanded"
        :aria-label="aria"
        v-tooltip.top="hint"
        data-composer-settings
    >
        <Icon
            :name="first?.spin || first?.failed ? first.row.icon : `sliders-h`"
            :spin="first?.spin"
            class="shrink-0 text-xs max-md:text-base"
            :class="{ 'text-danger': first?.failed, 'text-link': loud && !first?.failed }"
        />
        <template v-if="first !== undefined">
            <span class="max-w-44 min-w-0 truncate" :class="{ 'text-content': loud, '@max-sm:hidden': yields }">{{ first.name }}</span>
            <!-- A phone's width goes to the name: the menu holds the rest. -->
            <span v-if="said.length > 1" class="shrink-0 text-subtle tabular-nums @max-sm:hidden">+{{ said.length - 1 }}</span>
        </template>
    </button>
</template>
