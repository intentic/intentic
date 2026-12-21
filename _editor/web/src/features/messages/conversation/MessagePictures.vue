<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { useTemplateRef } from "vue";
import ChatImageThumb from "../../chat/transcript/attachments/ChatImageThumb.vue";
import MessagePictureViewer from "./MessagePictureViewer.vue";
import { useMessagePictures } from "./useMessagePictures";

// THE PICTURES A MESSAGE CARRIES, drawn as the agent chat draws a prompt's: a thumbnail each, which floats large beside
// the conversation while the pointer is on it (ChatImageThumb), and a press opens them one at a time over the whole
// window, each to download from there (MessagePictureViewer). Their bytes are read once the message comes near the
// screen (useMessagePictures); a picture that cannot be read or drawn is handed back (`unreadable`), for the message to
// offer as a file to download instead.

// The list is the component's own box; the viewer beside it floats over the window.
defineOptions({ inheritAttrs: false });

const props = defineProps<{
    /** The message they came with. */
    message: string;
    /** The pictures' names, as the message lists its files. */
    pictures: readonly string[];
}>();
const emit = defineEmits<{ unreadable: [name: string] }>();

const t = useT();
const root = useTemplateRef<HTMLElement>(`root`);
const { urls, open, at, show, viewed, drawn, download } = useMessagePictures(
    () => props.message,
    () => props.pictures,
    root,
    (name) => emit(`unreadable`, name),
);
</script>

<template>
    <ul ref="root" v-bind="$attrs" class="flex flex-wrap gap-1.5" data-pictures>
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
    <MessagePictureViewer v-model:open="open" v-model:at="at" :pictures="viewed" :drawn="drawn" @download="download" />
</template>
