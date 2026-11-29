<script setup lang="ts">
import type { ViewBadge } from "@intentic/extension-api";
import Icon from "@intentic/ui/icon";
import type { IconName } from "@intentic/ui";
import { computed } from "vue";
import { PLATE_MARK_INK, plateMark } from "@intentic/ui/count-badge";
import { badgeChip, badgeClass, badgeText, badgeToneClass } from "./viewBadge";

/* Count chips are shared by navigation, runtime, mobile, and sandbox surfaces. */

const { badge } = defineProps<{ badge?: ViewBadge | undefined }>();

// The badge only while it has a chip to draw: `v-if` on the value, so the template narrows and the leave
// transition gets a falsy toggle rather than a changed prop.
const shown = computed<ViewBadge | undefined>(() => (badge !== undefined && badgeChip(badge) ? badge : undefined));
// Attention uses the same circular glyph as notices. It supplies its own plate, so don't draw another behind it.
const warningMark = computed(() => [`exclamation-circle`, `exclamation-triangle`, `exclamation`].includes(shown.value?.mark ?? ``));
</script>

<template>
<!-- Motion, and the reduced-motion answer for it, live on `.ui-badge` in the design system's utilities.css. -->
    <Transition name="ui-badge" appear>
<!-- NEVER SELECTABLE: a selection running over the rail (select-all, a drag that strays into it) painted the digit in
     the skin's ::selection ink, Sanctum's near-white, on the light plate, where it vanished. A count is not text to copy. -->
<!-- EVERY MEASURE IS AN `em` OF THE CHIP'S OWN TYPE, so a surface sets one font-size and the whole object follows
     it — box, padding, ring and glyph together. Sized in `rem` they drifted apart under the text-size setting,
     which is how a 16px plate ended up around a 9.6px number on a tile whose box does not scale at all. -->
        <span
            v-if="shown"
            class="ui-badge inline-flex select-none h-[1.6em] min-w-[1.6em] items-center justify-center rounded-full font-semibold leading-none tabular-nums ring-2 ring-[color:var(--ui-tile-ground)]"
            :class="
                warningMark
                    ? [badgeToneClass(shown), `w-[1.6em] bg-[color:var(--ui-tile-ground)]`]
                    : [badgeClass(shown), shown.mark === undefined ? `px-[0.3em]` : `w-[1.6em]`]
            "
        >
<!-- A mark REPLACES the number rather than sitting beside it: the chip is four pixels of glance. On a plate it is the
     symbol alone, the size and weight of the digit it stands in for (countBadge.ts, plateMark): at 1em the arrow is the
     digit's cap height and its 3-unit line the semibold stem. At 1.2em it stood a third taller than the numbers on the
     tiles beside it and its badge read as the bigger one, though every plate is the same box. The chip goes square for
     it, with no side padding, so the symbol sits on the plate's centre; at the rail's 10px both measures are whole
     pixels (16 and 10), so it is centred to the pixel and not anti-aliased half a pixel off. -->
            <Icon
                v-if="shown.mark !== undefined"
                :name="plateMark(shown.mark as IconName)"
                :class="warningMark ? `text-[1.8em]` : [`text-[1em]`, PLATE_MARK_INK]"
            />
            <template v-else>{{ badgeText(shown) }}</template>
        </span>
    </Transition>
</template>
