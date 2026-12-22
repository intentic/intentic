<script setup lang="ts">
import { extensionOf } from "@intentic/ui/file-format";
import { computed, ref, useTemplateRef } from "vue";
import { lookOf, type MessageFile, readsAsText, showsLeads } from "../../../../models/messages/rich/messageFiles";
import { useSaveFile } from "../../../../models/messages/rich/messageSaves";
import { renderViewerForExtension } from "../../../../workbench/views/viewerRegistry";
import ChatAudioChip from "../../../chat/transcript/attachments/ChatAudioChip.vue";
import FileCard from "./FileCard.vue";
import MessageFileViewer, { type ViewedFile } from "./MessageFileViewer.vue";
import MessageMedia from "./MessageMedia.vue";
import MessagePage from "./MessagePage.vue";
import { useMessageUrls } from "./useMessagePictures";

// WHAT A MESSAGE CARRIES, under its words: pictures and recordings first, drawn and played in place (MessageMedia), then
// sounds, a web page to open where it stands (MessagePage), and its other files, each a card or a line that opens it
// whole (FileCard, MessageFileViewer). How each file is drawn is messageFiles.ts's to say. A file that will not draw or play
// after all takes its place among the ones to download.

const props = defineProps<{
    message: string;
    files: readonly MessageFile[];
    /** The pictures the words draw where they name them, which are not drawn twice. */
    inWords: readonly string[];
    /** Files that would not draw, here or in the words. */
    unreadable: ReadonlySet<string>;
    /** The reader may open what is parsed or run: it was sent from here, or by a contact this sandbox accepted. */
    opens: boolean;
    out: boolean;
    contactName: string;
}>();
const emit = defineEmits<{ unreadable: [name: string] }>();

const looked = computed((): ViewedFile[] =>
    props.files
        .filter((file) => !props.inWords.includes(file.name))
        .map((file) => ({
            name: file.name,
            size: file.size,
            look: props.unreadable.has(file.name) ? `bytes` : lookOf(file, { opens: props.opens, viewed: renderViewerForExtension(extensionOf(file.name)) !== undefined }),
        })),
);
const named = (look: ViewedFile[`look`]): string[] => looked.value.filter((file) => file.look === look).map((file) => file.name);
const pictures = computed(() => named(`picture`));
const videos = computed(() => named(`video`));
const sounds = computed(() => named(`sound`));
// A page is a line among the files until it is opened, and then stands over them, running.
const openPages = ref<ReadonlySet<string>>(new Set());
const turnPage = (name: string, open: boolean): void => {
    const next = new Set(openPages.value);
    if (open) {
        next.add(name);
    } else {
        next.delete(name);
    }
    openPages.value = next;
};
const pages = computed(() => looked.value.filter((file) => file.look === `page` && openPages.value.has(file.name)));
const cards = computed(() => looked.value.filter((file) => file.look !== `picture` && file.look !== `video` && file.look !== `sound` && !pages.value.includes(file)));
// The files of text, few enough to show their first lines, stand side by side; the rest gather under them, a line each.
const texts = computed(() => cards.value.filter((file) => readsAsText(file.look)));
const leading = computed(() => (showsLeads(texts.value) ? texts.value : []));
const lines = computed(() => cards.value.filter((file) => !leading.value.includes(file)));
// Every file's name: what a page may name beside itself.
const names = computed(() => props.files.map((file) => file.name));

const root = useTemplateRef<HTMLElement>(`root`);
const playable = useMessageUrls(
    () => props.message,
    () => sounds.value,
    root,
    (name) => emit(`unreadable`, name),
);

const openable = computed(() => cards.value.filter((file) => readsAsText(file.look) || file.look === `document`));
const viewing = ref(false);
const at = ref<string>();
const show = (file: ViewedFile): void => {
    if (file.look === `page`) {
        turnPage(file.name, true);
    } else {
        at.value = file.name;
        viewing.value = true;
    }
};

const { save, saving } = useSaveFile(() => props.message);
</script>

<template>
    <div ref="root" class="flex w-full min-w-0 flex-col gap-1.5" :class="out ? `items-end` : `items-start`" data-message-files>
        <MessageMedia v-if="pictures.length > 0 || videos.length > 0" :message="message" :pictures="pictures" :videos="videos" :out="out" @unreadable="emit(`unreadable`, $event)" />
        <div v-for="name in sounds" :key="name" class="rounded-xl border border-line-subtle bg-card px-3 py-2">
            <ChatAudioChip :name="name" :path="`${message}/${name}`" :src="playable.get(name)" />
        </div>
        <MessagePage
            v-for="page in pages"
            :key="page.name"
            :message="message"
            :name="page.name"
            :beside="names"
            :from="out ? undefined : contactName"
            :busy="saving(page.name)"
            @download="save(page.name)"
            @close="turnPage(page.name, false)"
        />
        <ul v-for="(group, index) in [leading, lines].filter((files) => files.length > 0)" :key="index" class="flex w-full flex-wrap items-start gap-1.5" :class="out ? `justify-end` : ``">
            <li v-for="file in group" :key="file.name" class="flex max-w-full min-w-0" :class="leading.includes(file) ? `flex-1 basis-72 @md:max-w-md` : ``">
                <FileCard :message="message" :file="file" :look="file.look" :leads="leading.includes(file)" :saving="saving(file.name)" @open="show(file)" @save="save(file.name)" />
            </li>
        </ul>
        <MessageFileViewer v-if="openable.length > 0" v-model:open="viewing" v-model:at="at" :message="message" :files="openable" />
    </div>
</template>
