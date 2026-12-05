<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from "vue";
import { useMessagesApi } from "../../../models/messages/messagesApi";
import { pictureType } from "../../../models/messages/messagePictures";
import { stopWaiting, whenNear } from "../../../models/workspace/home/nearViewport";
import ChatImageThumb from "../../chat/transcript/attachments/ChatImageThumb.vue";
import PictureViewer, { type ViewerPicture } from "../../chat/transcript/attachments/PictureViewer.vue";

// THE PICTURES A MESSAGE CARRIES, drawn as the agent chat draws a prompt's: a thumbnail each, which floats large beside
// the conversation while the pointer is on it (ChatImageThumb), and a press opens them one at a time over the whole
// window, each to download from there (PictureViewer, the frame the agent chat's pictures open in). The bytes are read
// from the daemon once the message comes near the screen rather than as the conversation opens, and let go when it
// closes, so a long conversation of screenshots costs what is in sight. A picture that cannot be read or drawn is handed
// back (`unreadable`), for the message to offer as a file to download instead.

const props = defineProps<{
    /** The message they came with. */
    message: string;
    /** The pictures' names, as the message lists its files. */
    pictures: readonly string[];
}>();
const emit = defineEmits<{ unreadable: [name: string] }>();

const t = useT();
const api = useMessagesApi();

// Each picture's bytes as a URL an <img> draws, typed by its name (the daemon answers every file as plain bytes).
const urls = shallowRef<ReadonlyMap<string, string>>(new Map());
let closed = false;
const read = async (name: string): Promise<void> => {
    try {
        const blob = await api.file(props.message, name);
        if (closed) {
            return;
        }
        urls.value = new Map(urls.value).set(name, URL.createObjectURL(new Blob([blob], { type: pictureType(name) })));
    } catch {
        // allow(silent-catch): a picture whose bytes cannot be had is offered as the file it is, whose download says why.
        emit(`unreadable`, name);
    }
};

const root = useTemplateRef<HTMLElement>(`root`);
onMounted(() => {
    if (root.value !== null) {
        whenNear(root.value, () => props.pictures.forEach((name) => void read(name)));
    }
});
onBeforeUnmount(() => {
    closed = true;
    if (root.value !== null) {
        stopWaiting(root.value);
    }
    urls.value.forEach((url) => URL.revokeObjectURL(url));
});

// The viewer: where it stands by name, what its filmstrip holds, and the picture on its stage once its bytes are here.
const open = ref(false);
const at = ref<string>();
const show = (name: string): void => {
    at.value = name;
    open.value = true;
};
const viewed = computed((): ViewerPicture[] => props.pictures.map((name) => ({ key: name, name, tile: urls.value.get(name), group: props.message })));
const current = computed(() => (at.value !== undefined && props.pictures.includes(at.value) ? at.value : props.pictures[0]));
const drawn = computed(() => {
    const url = current.value === undefined ? undefined : urls.value.get(current.value);
    return url === undefined ? undefined : { url };
});
// Saved under its own name from the bytes already here.
const download = (): void => {
    const url = current.value === undefined ? undefined : urls.value.get(current.value);
    if (url === undefined || current.value === undefined) {
        return;
    }
    const anchor = document.createElement(`a`);
    anchor.href = url;
    anchor.download = current.value;
    anchor.click();
};
</script>

<template>
    <ul ref="root" class="flex flex-wrap gap-1.5" data-pictures>
        <li v-for="name in pictures" :key="name" class="flex">
            <button type="button" class="rounded-md" :aria-label="t(`sandbox.messages.thread.openPicture`, { name })" data-picture @click="show(name)">
                <ChatImageThumb v-if="urls.get(name)" :src="urls.get(name)!" :alt="name" size="h-14 w-14" @error="emit(`unreadable`, name)" />
                <!-- Its place, kept while the bytes come, so the conversation does not jump when they land. -->
                <span v-else class="flex h-14 w-14 items-center justify-center rounded-md border border-line bg-overlay text-subtle">
                    <Icon name="image" class="text-sm" />
                </span>
            </button>
        </li>
    </ul>
    <PictureViewer v-model:open="open" v-model:at="at" :pictures="viewed" :drawn="drawn" :filmstrip="t(`sandbox.messages.thread.pictures`)">
        <template #actions>
            <button
                v-if="drawn"
                type="button"
                :class="ui.iconButton()"
                :aria-label="t(`chat.pictureViewer.download`)"
                v-tooltip.bottom="t(`chat.pictureViewer.download`)"
                data-picture-download
                @click="download"
            >
                <Icon name="download" class="text-xs" />
            </button>
        </template>
    </PictureViewer>
</template>
