<!-- A person, in a circle: one avatar for every face in the app (roster, member list, account control, profile, pipeline author). -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { basePx } from "../../composables/useTextSize.js";
import { initialsOf } from "../../lib/format.js";
import Icon from "../primitives/Icon.vue";

const {
    size,
    name,
    src,
    hue,
    idle = false,
    ring = 0,
} = defineProps<{
    size: number;
    /** Supplies the initials tier and the accessible label; omit for the neutral picture-or-glyph avatar. */
    name?: string;
    // Nullable and optional: `null` (platform record) or `undefined` (daemon roster) both just mean no picture.
    src?: string | null;
    /** HSL hue for the identity fill. Omitted ⇒ neutral surface + border, the account/author look. */
    hue?: number;
    /** All the member's tabs are hidden: desaturated, while the initials remain readable. */
    idle?: boolean;
    /** Hairline against the surface behind, for avatars that overlap in a stack; 0 = none. */
    ring?: number;
}>();

// Shared with <BrandMark>: same monogram rule whether drawing a person or a product.
const initials = computed<string | undefined>(() => initialsOf(name ?? ``));

// Tracked reactively rather than mutating style.display on the DOM element, so changing `src` to a working URL shows it again.
const broken = ref(false);
watch(
    () => src,
    () => {
        broken.value = false;
    },
);
</script>

<template>
    <span
        class="relative flex shrink-0 items-center justify-center overflow-hidden rounded-full"
        :class="[idle ? `grayscale` : ``, hue === undefined ? `border border-line bg-content/5 text-muted` : `text-white`]"
        :style="{
            width: basePx(size),
            height: basePx(size),
            fontSize: basePx(Math.max(7, size * 0.375)),
            ...(hue === undefined ? {} : { backgroundColor: `hsl(${hue} 55% 28%)` }),
            ...(ring > 0 ? { boxShadow: `0 0 0 ${ring}px var(--color-card)` } : {}),
        }"
        :aria-label="name"
        :role="name === undefined ? undefined : `img`"
        :aria-hidden="name === undefined ? true : undefined"
    >
        <span v-if="initials !== undefined" aria-hidden="true" class="font-semibold leading-none">{{ initials }}</span>
        <Icon v-else name="user" />
        <!-- Layered over the fallback tier, so a failed load reveals it rather than leaving a hole. -->
        <img
            v-if="src !== undefined && src !== null && src !== `` && !broken"
            :src="src"
            alt=""
            referrerpolicy="no-referrer"
            class="absolute inset-0 h-full w-full object-cover"
            @error="broken = true"
        />
    </span>
</template>
