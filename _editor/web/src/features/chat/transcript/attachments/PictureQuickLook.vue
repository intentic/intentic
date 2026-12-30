<script setup lang="ts">
import type { QuickLookBox } from "./pictureQuickLook";

// The bigger version of a hovered picture, drawn in the region quickLookBox chose. Teleports out of the chat scroller's
// clipping, and never takes the pointer, so it can't eat the hover that summons it. On the tooltips' tier: the picture it
// looks at may itself lie in a popover (1000) or a dialog, and the look belongs over whatever that is.

defineProps<{ src: string | undefined; alt: string; box: QuickLookBox | undefined }>();

const FLEX = { start: `flex-start`, center: `center`, end: `flex-end` } as const;
</script>

<template>
    <Teleport to="body">
        <div
            v-if="box && src"
            class="pointer-events-none fixed z-[1200] flex"
            :style="{
                left: `${box.left}px`,
                right: `${box.right}px`,
                top: `${box.top}px`,
                bottom: `${box.bottom}px`,
                justifyContent: FLEX[box.justify],
                alignItems: FLEX[box.align],
            }"
        >
            <!-- allow(drawn-roles): a picture held up over the page, not a panel -->
            <img :src="src" :alt="alt" class="max-h-full min-h-0 max-w-full min-w-0 rounded-lg border border-line-strong bg-card object-contain shadow-2xl" />
        </div>
    </Teleport>
</template>
