<script setup lang="ts">
import Markdown from "@intentic/ui/markdown-view";
import { computed } from "vue";
import { useBlobUrls } from "../blobUrl";
import { resolveRef } from "../frame/rewrite";

// A Markdown file through the kit's one prose engine (marked, then DOMPurify: nothing of the file's own HTML runs or
// reaches the page unsanitised). In a folder, its pictures come from the set and a link to another file of the set
// opens that file here; a link out opens a tab.

const { bytes, path, pictures, inSet } = defineProps<{
    bytes: Uint8Array;
    path: string;
    // The set's pictures this file draws, already opened: path to bytes and type.
    pictures: ReadonlyMap<string, { readonly bytes: Uint8Array; readonly type: string }>;
    inSet: (path: string) => boolean;
}>();
const emit = defineEmits<{ navigate: [path: string] }>();

const source = computed(() => new TextDecoder().decode(bytes));
const blobUrl = useBlobUrls();
const urls = new Map([...pictures].map(([picture, file]) => [picture, blobUrl(file.bytes, file.type)]));

// A picture the set lacks loses its address and shows its alt text: a relative one would be fetched from the share
// host, and the page's CSP refuses any other site's. A link to a file the set lacks stops being a link.
const decorate = (fragment: DocumentFragment): void => {
    for (const image of fragment.querySelectorAll(`img[src]`)) {
        const src = image.getAttribute(`src`) ?? ``;
        const hit = resolveRef(path, src);
        const url = hit === undefined ? undefined : urls.get(hit.path);
        if (url !== undefined) {
            image.setAttribute(`src`, url);
        } else if (!src.startsWith(`data:`)) {
            image.removeAttribute(`src`);
        }
    }
    for (const link of fragment.querySelectorAll(`a[href]`)) {
        const hit = resolveRef(path, link.getAttribute(`href`) ?? ``);
        if (hit !== undefined && inSet(hit.path)) {
            link.setAttribute(`data-share-path`, hit.path);
            continue;
        }
        if (hit !== undefined) {
            link.removeAttribute(`href`);
            continue;
        }
        if (/^https?:/iu.test(link.getAttribute(`href`) ?? ``)) {
            link.setAttribute(`target`, `_blank`);
            link.setAttribute(`rel`, `noopener noreferrer`);
        }
    }
};

const onClick = (event: MouseEvent): void => {
    const link = event.target instanceof Element ? event.target.closest(`a[data-share-path]`) : null;
    const target = link?.getAttribute(`data-share-path`);
    if (target !== undefined && target !== null) {
        event.preventDefault();
        emit(`navigate`, target);
    }
};
</script>

<template>
    <article class="mx-auto w-full max-w-read px-5 py-6 sm:px-8 sm:py-10" @click="onClick">
        <Markdown :source="source" :decorate="decorate" class="[--prose-size:1rem]" />
    </article>
</template>
