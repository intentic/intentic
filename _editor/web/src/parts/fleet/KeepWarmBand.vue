<script setup lang="ts">
import { ui } from "@intentic/ui";
import { computed } from "vue";
import type { CacheClock } from "@intentic/sandbox-contract/schemas/keep-warm";
import { warmBandAt, type WarmChoice, warmRefreshTimes } from "../../models/fleet/promptCache";

// How long the cache stays warm, drawn: the lit stretch runs to the sun, the night after it to the moon, and every ember
// on it is one refresh, so the embers under a choice are its price. Each choice's end stands over the middle of its own
// button, which is why a press anywhere above a button is a press on it. It repeats what the panel's line and its
// buttons say, so it is hidden from a screen reader.

const props = defineProps<{
    choices: readonly WarmChoice[];
    cache: CacheClock;
    now: number;
    /** When it goes cold as things stand: the hold's end, or the cache's own expiry where nothing holds it. */
    until: number;
    /** Whether a hold is keeping it. Without one there is only what is left of the cache, and no refresh ahead. */
    held: boolean;
    /** The choice under the pointer or the keyboard, drawn as if it were pressed. */
    aimed: WarmChoice | undefined;
}>();
const emit = defineEmits<{ aim: [choice: WarmChoice]; pick: [choice: WarmChoice] }>();

const percent = (at: number): string => `${(warmBandAt(props.choices, props.now, at) * 100).toFixed(2)}%`;
// The sun is 24px wide: held clear of the band's start, and of the moon at its end.
const place = (at: number): string => `clamp(0.75rem, ${percent(at)}, 100% - 2.25rem)`;

const end = computed(() => props.aimed?.until ?? props.until);
const lit = computed(() => props.held || props.aimed !== undefined);
// Every refresh the band can reach, lit up to where the sun stands, so moving it lights and dims them in place.
const embers = computed(() =>
    warmRefreshTimes(props.cache, Math.max(props.until, props.choices.at(-1)?.until ?? 0)).map((at) => ({
        left: percent(at),
        lit: lit.value && at < end.value,
    })),
);
</script>

<template>
    <div class="relative h-6 rounded-full bg-content/8" aria-hidden="true" data-warm-band>
        <!-- Where the hold ends now, left standing while another choice is looked at. -->
        <span
            v-if="held && aimed !== undefined"
            class="absolute inset-y-0 left-0 rounded-full bg-primary-500/15"
            :style="{ width: `calc(${place(until)} + 0.75rem)` }"
        />
        <span
            class="absolute inset-y-0 left-0 rounded-full bg-linear-to-r from-primary-500/10 transition-[width] duration-300 ease-out"
            :class="lit ? 'to-primary-500/60' : 'to-primary-500/25'"
            :style="{ width: `calc(${place(end)} + 0.75rem)` }"
        />
        <span
            v-for="(ember, index) in embers"
            :key="index"
            :class="ui.dot({ size: `xs`, tone: ember.lit ? `primary` : `neutral` }, `absolute top-1/2 -translate-1/2 transition-colors duration-300`)"
            :style="{ left: ember.left }"
            :data-ember="ember.lit ? `lit` : `dim`"
        />
        <Icon name="moon" class="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-subtle" />
        <span
            class="absolute top-0 flex size-6 -translate-x-1/2 items-center justify-center rounded-full text-sm transition-[left,background-color,color] duration-300 ease-out"
            :class="lit ? 'bg-primary-500 text-fill-content shadow-[0_0_14px_2px] shadow-primary-500/45' : 'bg-overlay text-link'"
            :style="{ left: place(end) }"
        >
            <Icon name="sun" />
        </span>
        <span class="absolute inset-0 flex">
            <span
                v-for="choice in choices"
                :key="choice.hours"
                class="flex-1 cursor-pointer"
                @pointerenter="emit(`aim`, choice)"
                @click="emit(`pick`, choice)"
            />
        </span>
    </div>
</template>
