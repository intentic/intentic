<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef } from "vue";
import { useSaveFile } from "../../../../models/messages/rich/messageSaves";
import MessagePictureViewer from "./MessagePictureViewer.vue";
import { useMessageUrls, usePictureViewer } from "./useMessagePictures";

// THE PICTURES AND RECORDINGS A MESSAGE CARRIES, at a size they can be read at where they were sent. One picture is drawn
// large; several stand in rows of one height, each as wide as it is, and past the first few the last says how many more
// there are. A press opens them one at a time over the whole window (MessagePictureViewer). A recording plays where it
// stands. Each holds its place until its bytes have been drawn, so a conversation does not move under its reader; one
// that cannot be read or drawn is handed back (`unreadable`), for the message to offer as a file to download.

const props = defineProps<{
    /** The message they came with. */
    message: string;
    /** Their names, as the message lists its files. */
    pictures: readonly string[];
    videos: readonly string[];
    /** The side its message speaks from, which its rows start at. */
    out: boolean;
}>();
const emit = defineEmits<{ unreadable: [name: string] }>();

const t = useT();
const root = useTemplateRef<HTMLElement>(`root`);
const unreadable = (name: string): void => emit(`unreadable`, name);
const urls = useMessageUrls(
    () => props.message,
    () => [...props.pictures, ...props.videos],
    root,
    unreadable,
);
const { open, at, show, viewed, drawn, download } = usePictureViewer(
    () => props.message,
    () => props.pictures,
    urls,
);

// Tiles shown before the last one says how many more there are.
const TILES = 6;
const alone = computed(() => props.pictures.length === 1);
const tiles = computed(() => props.pictures.slice(0, TILES));
const more = computed(() => props.pictures.length - tiles.value.length);

// Bytes that have become a picture or a first frame: what takes its placeholder's place.
const painted = ref<ReadonlySet<string>>(new Set());
const onPainted = (name: string): void => {
    painted.value = new Set(painted.value).add(name);
};

const { save } = useSaveFile(() => props.message);
</script>

<template>
    <div ref="root" class="flex min-w-0 max-w-full flex-col gap-1.5" :class="out ? `items-end` : `items-start`">
        <ul v-if="pictures.length > 0" class="flex max-w-full flex-wrap gap-1.5" :class="out ? `justify-end` : ``" data-pictures>
            <li v-for="(name, index) in tiles" :key="name" class="flex min-w-0 max-w-full">
                <button
                    type="button"
                    class="relative flex max-w-full cursor-zoom-in overflow-hidden rounded-xl after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-content/10 after:ring-inset"
                    :class="painted.has(name) ? `image-checker` : `bg-overlay`"
                    :aria-label="t(`sandbox.messages.files.open`, { name })"
                    data-picture
                    @click="show(name)"
                >
                    <img
                        v-if="urls.get(name)"
                        :src="urls.get(name)"
                        :alt="name"
                        class="max-w-full"
                        :class="[alone ? `max-h-80 min-h-16 min-w-16 object-scale-down` : `h-44 min-w-24 object-cover @max-md:h-32`, painted.has(name) ? `` : `absolute opacity-0`]"
                        @load="onPainted(name)"
                        @error="unreadable(name)"
                    />
                    <span v-if="!painted.has(name)" class="flex max-w-full items-center justify-center text-subtle" :class="alone ? `h-52 w-80` : `h-44 w-56 @max-md:h-32 @max-md:w-40`"><Icon name="spinner" spin /></span>
                    <span
                        v-if="more > 0 && index === TILES - 1"
                        class="absolute inset-0 flex items-center justify-center bg-black/55 text-lg font-semibold text-white tabular-nums"
                        data-more-pictures
                        >+{{ more }}</span
                    >
                </button>
            </li>
        </ul>
        <div v-for="name in videos" :key="name" class="group/video relative flex max-w-full overflow-hidden rounded-xl bg-black" data-video>
            <video
                v-if="urls.get(name)"
                :src="urls.get(name)"
                :aria-label="name"
                controls
                playsinline
                preload="metadata"
                class="max-h-80 max-w-full"
                :class="painted.has(name) ? `` : `absolute opacity-0`"
                @loadeddata="onPainted(name)"
                @error="unreadable(name)"
            />
            <span v-if="!painted.has(name)" class="flex h-52 w-80 max-w-full items-center justify-center bg-overlay text-subtle"><Icon name="spinner" spin /></span>
            <!-- In the corner the message's own bar (MessageBar) never stands in. -->
            <button
                v-else
                type="button"
                class="absolute top-2 left-2 flex size-8 cursor-pointer items-center justify-center rounded-lg bg-card/85 text-muted opacity-0 shadow-sm transition-[opacity,color] group-hover/video:opacity-100 group-hover/video:backdrop-blur-sm hover:text-content focus-visible:opacity-100 focus-visible:backdrop-blur-sm"
                :aria-label="t(`sandbox.messages.thread.download`, { name })"
                v-tooltip.right="t(`chat.pictureViewer.download`)"
                data-video-download
                @click="save(name)"
            >
                <Icon name="download" class="text-xs" />
            </button>
        </div>
    </div>
    <MessagePictureViewer v-if="pictures.length > 0" v-model:open="open" v-model:at="at" :pictures="viewed" :drawn="drawn" @download="download" />
</template>
