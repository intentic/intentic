<script setup lang="ts">
import { Markdown } from "@intentic/ui";
import { useTemplateRef, watch } from "vue";
import type { MessageFile } from "../../../models/messages/rich/messageFiles";
import { messageDecorator } from "../../../models/messages/rich/messageMarkdown";
import MessagePictureViewer from "./files/MessagePictureViewer.vue";
import { useMessageStills, usePictureViewer } from "./files/useMessagePictures";

// A MESSAGE'S WORDS, DRAWN AS MARKDOWN under the rules a contact's words are held to (messageMarkdown.ts): emphasis,
// lists, tables, code and figures in the agent chat's own type (`chat-markdown`); nothing fetched; no link into this app.
// A picture the words name among the message's own files is drawn in its place, asked for once the message nears the
// screen with its room held until then, and a press opens it the way the pictures under a message open (usePictureViewer). A line break typed in a
// paragraph stays one, as chat is written, where a document would run the lines together.

const props = defineProps<{
    /** The message they came with. */
    message: string;
    text: string;
    /** The message's pictures the words name, which are drawn where they are named. */
    pictures: readonly MessageFile[];
}>();
const emit = defineEmits<{ unreadable: [name: string] }>();

const root = useTemplateRef<HTMLElement>(`root`);
const stills = useMessageStills(
    () => props.message,
    () => props.pictures,
    root,
);
watch(stills, (drawn) => drawn.forEach(({ url }, name) => url === undefined && emit(`unreadable`, name)));
const { open, at, show, viewed, drawn, download } = usePictureViewer(
    () => props.message,
    () => props.pictures,
    stills,
);

// Read inside the engine's parse, so the words are drawn again when a picture lands.
const named = (name: string): MessageFile | undefined => props.pictures.find((file) => file.name === name);
const decorate = messageDecorator({
    picture: (name) => (named(name) === undefined ? null : stills.value.get(name)?.url),
    box: (name) => named(name)?.frame,
});

const onClick = (event: MouseEvent): void => {
    const name = event.target instanceof HTMLImageElement ? event.target.dataset[`messagePicture`] : undefined;
    if (name !== undefined && stills.value.has(name)) {
        show(name);
    }
};
// A picture that will not draw is the message's file to download instead.
const onError = (event: Event): void => {
    const name = event.target instanceof HTMLImageElement ? event.target.dataset[`messagePicture`] : undefined;
    if (name !== undefined && stills.value.has(name)) {
        emit(`unreadable`, name);
    }
};
</script>

<template>
    <div ref="root" class="min-w-0 max-w-full" data-message-words @click="onClick" @error.capture="onError">
        <Markdown
            :source="text"
            :decorate="decorate"
            class="chat-markdown break-words [&_img[data-message-picture]]:max-h-96 [&_img[data-message-picture]]:cursor-zoom-in [&_p]:whitespace-pre-wrap"
        />
    </div>
    <MessagePictureViewer v-if="pictures.length > 0" v-model:open="open" v-model:at="at" :pictures="viewed" :drawn="drawn" @download="download" />
</template>
