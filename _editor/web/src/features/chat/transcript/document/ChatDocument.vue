<!-- A DOCUMENT AN AGENT SHOWED (`show_document`), drawn by this app's own controls: no frame, no script and nothing to load
     but its parts. Where they cannot be had, or one is newer than this app, its plain copy is shown as a page. One that is an
     app (app/useDocumentApp.ts) is drawn by its module once that runs, by the same controls. -->
<script setup lang="ts">
import type { Page } from "@intentic/sandbox-contract/events/requests";
import { leavesOf, type TypedDocument } from "@intentic/sandbox-contract/text/typed-document";
import { Button, Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, watch } from "vue";
import { useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import PictureViewer from "../attachments/PictureViewer.vue";
import ChatPageFrame from "../pages/ChatPageFrame.vue";
import { heldDocument, readPageParts } from "../pages/pageDocument";
import AppPermissions from "./app/AppPermissions.vue";
import { useDocumentApp } from "./app/useDocumentApp";
import DocumentParts from "./DocumentParts.vue";
import { provideDocument } from "./documentSeam";

const {
    page,
    message,
    fill = false,
} = defineProps<{
    page: Page;
    /** Takes a reply the document offers into the composer. */
    message?: (text: string) => void;
    /** Alone on a screen: the plain copy, where that is what is shown, has all of it. */
    fill?: boolean;
}>();

const t = useT();
const surface = useChatSurface();
const { parts: appParts, needs, offered, isAsking, allow, fault, start, decorate, controls } = useDocumentApp(() => page);
const askFix = (): void => {
    message?.(t(`chat.chatPages.fixRequest`, { title: page.title, id: page.id, errors: `- ${fault.value ?? ``}` }));
};
const document = shallowRef<TypedDocument>();
const isPlain = ref(false);
watch(
    () => page.path,
    async (path, _before, onCleanup) => {
        let isOver = false;
        onCleanup(() => (isOver = true));
        isPlain.value = false;
        // The drawing before it stays until this one is there: a redraw changes what it says, not where it stands.
        document.value = heldDocument(path) ?? document.value;
        const read = await readPageParts(path).catch(() => undefined);
        if (!isOver) {
            document.value = read;
            isPlain.value = read === undefined;
        }
    },
    { immediate: true },
);

const parts = computed(() => appParts.value ?? document.value?.parts);
const pictures = computed(() =>
    (parts.value === undefined ? [] : leavesOf({ parts: parts.value })).flatMap((part, index) =>
        part.kind === `picture` && part.src !== `` ? [{ key: String(index), name: part.alt, tile: part.src, group: 0 }] : [],
    ),
);
const isLooking = ref(false);
const at = ref<string>();
const drawn = computed(() => {
    const url = (pictures.value.find(({ key }) => key === at.value) ?? pictures.value[0])?.tile;
    return url === undefined ? undefined : { url };
});
provideDocument({
    says: message === undefined ? undefined : (text) => message(text),
    look: (src) => {
        at.value = pictures.value.find(({ tile }) => tile === src)?.key;
        isLooking.value = true;
    },
    get decorate() {
        return appParts.value === undefined ? surface.decorate : decorate.value;
    },
    controls,
});
</script>

<template>
    <ChatPageFrame v-if="isPlain" :page="page" :message="message" :fill="fill" />
    <article v-else :aria-label="page.title" :aria-busy="parts === undefined" class="flex min-h-24 min-w-0 flex-col gap-5" :data-document="page.id">
        <DocumentParts v-if="parts !== undefined" :parts="parts" />
        <Notice v-if="fault !== undefined" :of="{ tone: `danger`, title: t(`chat.documents.app.stopped`), detail: fault }">
            <template #actions>
                <Button tier="boring" size="small" :label="t(`chat.documents.app.again`)" @click="start" />
                <Button v-if="message !== undefined" tier="boring" size="small" :label="t(`chat.chatPages.askFix`)" @click="askFix" />
            </template>
        </Notice>
        <AppPermissions v-if="isAsking" :key="page.path" :needs="needs" :offered="offered" @allow="allow" />
        <button v-else-if="needs.length > 0" type="button" :class="ui.textButton({ size: `xs` }, `self-start`)" @click="isAsking = true">
            {{ t(`chat.documents.app.permissions`) }}
        </button>
        <PictureViewer
            v-if="isLooking"
            v-model:open="isLooking"
            v-model:at="at"
            :pictures="pictures"
            :drawn="drawn"
            :caption="page.title"
            :filmstrip="t(`chat.chatPages.pictures`)"
        />
    </article>
</template>
