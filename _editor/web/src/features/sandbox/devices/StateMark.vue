<!-- A computer, a phone or a sandbox as a list or a tile draws it: its own mark, with where it stands on the corner as a
     dot, green, amber or grey, or as the state's own glyph where it has one (a sleeping phone's moon). It carries no word:
     the words are on the hover, and in the line beside it only when they are news. -->
<script setup lang="ts">
import { Icon, type IconName, type StatusVariant, toneDot, toneInk } from "@intentic/ui";

const {
    tone,
    glyph,
    size = `sm`,
    pulsing = false,
} = defineProps<{
    tone: StatusVariant;
    /** Drawn instead of the dot, for a state a colour alone would leave unsaid. */
    glyph?: IconName | undefined;
    /** `sm` on a row's mark, `md` on a tile's. */
    size?: `sm` | `md`;
    /** On its way back: a dropped connection being dialled again. */
    pulsing?: boolean;
}>();
</script>

<template>
    <span class="relative shrink-0">
        <slot />
        <!-- The card's own colour round it cuts the badge out of the mark, as an avatar's presence dot is. -->
        <span
            v-if="glyph"
            class="absolute -bottom-1 -right-1 flex items-center justify-center rounded-full bg-card ring-1 ring-card"
            :class="[size === `md` ? `size-4.5 text-sm` : `size-4 text-xs`, tone === `neutral` ? `text-muted` : toneInk(tone)]"
            aria-hidden="true"
            ><Icon :name="glyph"
        /></span>
        <span
            v-else
            :class="
                toneDot(
                    tone,
                    `absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-card`,
                    size === `md` ? `size-3` : `size-2.5`,
                    pulsing ? `motion-safe:animate-pulse` : ``,
                )
            "
            aria-hidden="true"
        />
    </span>
</template>
