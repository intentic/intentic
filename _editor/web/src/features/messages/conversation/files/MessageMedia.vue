<script setup lang="ts">
import { formatDuration } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef, watch } from "vue";
import type { MessageFile } from "../../../../models/messages/rich/messageFiles";
import { useSaveFile } from "../../../../models/messages/rich/messageSaves";
import MessagePictureViewer from "./MessagePictureViewer.vue";
import MessageStill from "./MessageStill.vue";
import { useMessagePlayer, useMessageStills, usePictureViewer } from "./useMessagePictures";

// THE PICTURES AND RECORDINGS A MESSAGE CARRIES, at a size they can be read at where they were sent. One picture is drawn
// large; several stand in rows of one height, each as wide as it is, and past the first few the last says how many more
// there are. A press opens them one at a time over the whole window (MessagePictureViewer). A recording is a frame of it
// until it is pressed, and then plays where it stands, as it arrives. Each holds its place from the start (MessageStill), so a
// conversation does not move under its reader; one that cannot be read or drawn is handed back (`unreadable`), for the
// message to offer as a file to download.

const props = defineProps<{
    /** The message they came with. */
    message: string;
    pictures: readonly MessageFile[];
    videos: readonly MessageFile[];
    /** The side its message speaks from, which its rows start at. */
    out: boolean;
}>();
const emit = defineEmits<{ unreadable: [name: string] }>();

const t = useT();
const root = useTemplateRef<HTMLElement>(`root`);
const unreadable = (name: string): void => emit(`unreadable`, name);

// Tiles shown before the last one says how many more there are.
const TILES = 6;
const alone = computed(() => props.pictures.length === 1);
const tiles = computed(() => props.pictures.slice(0, TILES));
const more = computed(() => props.pictures.length - tiles.value.length);

const stills = useMessageStills(
    () => props.message,
    () => [...props.pictures, ...props.videos],
    root,
);
const { playing, asked, play, stop } = useMessagePlayer(() => props.message, unreadable);
// A recording there is no frame of is its player from the start, which shows its own first one.
const frameless = computed(() => new Set(props.videos.map(({ name }) => name).filter((name) => stills.value.has(name) && stills.value.get(name)?.url === undefined)));
watch(
    stills,
    (drawn) => {
        props.pictures.filter(({ name }) => drawn.has(name) && drawn.get(name)?.url === undefined).forEach(({ name }) => unreadable(name));
        frameless.value.forEach((name) => void play(name));
    },
    { immediate: true },
);
const { open, at, show, viewed, drawn, download } = usePictureViewer(
    () => props.message,
    () => props.pictures,
    stills,
);

// The recordings whose player has something to show, which it is hidden until.
const started = ref<ReadonlySet<string>>(new Set());
const onStarted = (name: string, event: Event): void => {
    started.value = new Set(started.value).add(name);
    // The button that was pressed goes: a keyboard still on it is on the player instead.
    if (event.target instanceof HTMLVideoElement && document.activeElement?.closest(`[data-video]`)?.contains(event.target) === true) {
        event.target.focus({ preventScroll: true });
    }
};
// One that stops once under way (its pass ran out, the sandbox restarted) is a frame to press again; one that never began
// is no recording this window plays.
const onFailed = (name: string): void => {
    if (!started.value.has(name) || frameless.value.has(name)) {
        unreadable(name);
        return;
    }
    started.value = new Set([...started.value].filter((each) => each !== name));
    stop(name);
};

const { save } = useSaveFile(() => props.message);
</script>

<template>
    <div ref="root" class="flex min-w-0 max-w-full flex-col gap-1.5" :class="out ? `items-end` : `items-start`">
        <ul v-if="pictures.length > 0" class="flex max-w-full flex-wrap gap-1.5" :class="out ? `justify-end` : ``" data-pictures>
            <li v-for="(file, index) in tiles" :key="file.name" class="flex min-w-0 max-w-full">
                <button
                    type="button"
                    class="relative flex max-w-full cursor-zoom-in overflow-hidden rounded-xl bg-overlay after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-content/10 after:ring-inset"
                    :aria-label="t(`sandbox.messages.files.open`, { name: file.name })"
                    data-picture
                    @click="show(file.name)"
                >
                    <MessageStill :file="file" :still="stills.get(file.name)" :alone="alone" @unreadable="unreadable(file.name)" />
                    <span
                        v-if="more > 0 && index === TILES - 1"
                        class="absolute inset-0 flex items-center justify-center bg-black/55 text-lg font-semibold text-white tabular-nums"
                        data-more-pictures
                        >+{{ more }}</span
                    >
                </button>
            </li>
        </ul>
        <div v-for="file in videos" :key="file.name" class="group/video relative flex max-w-full overflow-hidden rounded-xl bg-black" data-video>
            <MessageStill v-if="!frameless.has(file.name) || !started.has(file.name)" :file="file" :still="stills.get(file.name)" alone @unreadable="unreadable(file.name)" />
            <video
                v-if="playing.get(file.name)"
                :src="playing.get(file.name)"
                :aria-label="file.name"
                controls
                playsinline
                tabindex="0"
                preload="metadata"
                :autoplay="!frameless.has(file.name)"
                class="outline-none"
                :class="[frameless.has(file.name) && started.has(file.name) ? `max-h-80 max-w-full` : `absolute inset-0 size-full`, started.has(file.name) ? `` : `opacity-0`]"
                @loadeddata="onStarted(file.name, $event)"
                @error="onFailed(file.name)"
            />
            <button
                v-if="!started.has(file.name) && stills.get(file.name)?.url"
                type="button"
                class="group/play absolute inset-0 flex cursor-pointer items-center justify-center"
                :aria-label="t(`chat.chatAudioChip.play`, { name: file.name })"
                data-video-play
                @click="play(file.name)"
            >
                <span class="flex size-12 items-center justify-center rounded-full bg-black/60 text-white transition-[background-color] group-hover/play:bg-black/75">
                    <Icon :name="asked.has(file.name) ? `spinner` : `play`" :spin="asked.has(file.name)" :class="asked.has(file.name) ? `` : `translate-x-px`" />
                </span>
                <span v-if="file.frame?.seconds" class="absolute right-2 bottom-2 rounded-full bg-black/60 px-1.5 py-0.5 text-2xs font-medium text-white tabular-nums">{{ formatDuration(file.frame.seconds) }}</span>
            </button>
            <!-- In the corner the message's own bar (MessageBar) never stands in; always in sight where nothing hovers. -->
            <button
                type="button"
                class="absolute top-2 left-2 flex size-8 cursor-pointer items-center justify-center rounded-lg bg-card/85 text-muted opacity-0 shadow-sm transition-[opacity,color] pointer-coarse:opacity-100 group-hover/video:opacity-100 group-hover/video:backdrop-blur-sm hover:text-content focus-visible:opacity-100 focus-visible:backdrop-blur-sm"
                :aria-label="t(`sandbox.messages.thread.download`, { name: file.name })"
                v-tooltip.right="t(`chat.pictureViewer.download`)"
                data-video-download
                @click="save(file.name)"
            >
                <Icon name="download" class="text-xs" />
            </button>
        </div>
    </div>
    <MessagePictureViewer v-if="pictures.length > 0" v-model:open="open" v-model:at="at" :pictures="viewed" :drawn="drawn" @download="download" />
</template>
