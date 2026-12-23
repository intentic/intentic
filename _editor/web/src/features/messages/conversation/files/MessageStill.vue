<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { sizedPlaceholder } from "../../../../lib/markdown/pictureSizes";
import type { MessageFile } from "../../../../models/messages/rich/messageFiles";
import type { MessageStill } from "../../../../models/messages/rich/messageStills";

// ONE PICTURE OF A MESSAGE, or a frame of its recording, in the box the thread lists for it: held from the first moment by an
// empty picture of the same size, laid out as the real one will be, over a few pixels of it out of focus. One whose
// box is not known yet stands in a box of its own until it has been drawn.

const props = defineProps<{
    file: MessageFile;
    /** Undefined while it is on its way. */
    still: MessageStill | undefined;
    /** It stands by itself, as large as it is read at, rather than in a row of one height. */
    alone: boolean;
}>();
const emit = defineEmits<{ unreadable: [] }>();

const url = computed(() => props.still?.url);
const src = computed(() => url.value ?? (props.file.frame === undefined ? undefined : sizedPlaceholder(props.file.frame)));
const blur = computed(() => (props.file.frame?.blur === undefined ? undefined : `data:image/webp;base64,${props.file.frame.blur}`));

const shown = ref(false);
watch(url, () => (shown.value = false));
const onLoad = (event: Event): void => {
    // The one that holds the place loads too.
    if (event.target instanceof HTMLImageElement && event.target.getAttribute(`src`) === url.value) {
        shown.value = true;
    }
};
</script>

<template>
    <!-- Wider than the box all round, which clips it: a blur fades out towards its own edge. -->
    <img v-if="!shown && blur" :src="blur" alt="" aria-hidden="true" class="absolute -inset-8 size-[calc(100%+4rem)] max-w-none object-cover blur-lg" data-blur />
    <img
        v-if="src"
        :src="src"
        :alt="file.name"
        class="relative max-w-full"
        :class="[
            alone ? `max-h-80 min-h-16 min-w-16 object-scale-down` : `h-44 min-w-24 object-cover @max-md:h-32`,
            shown ? `image-checker` : file.frame ? `` : `absolute opacity-0`,
        ]"
        @load="onLoad"
        @error="emit(`unreadable`)"
    />
    <span v-if="!shown && !file.frame" class="flex max-w-full items-center justify-center text-subtle" :class="alone ? `h-52 w-80` : `h-44 w-56 @max-md:h-32 @max-md:w-40`"><Icon name="spinner" spin /></span>
</template>
