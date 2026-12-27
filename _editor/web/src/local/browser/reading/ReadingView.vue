<!-- A PAGE READ AS A DOCUMENT (the app's browser/reading.rs): its words, lists and pictures in this window's own type and
     colours, with no code of its site's behind it. The app hands over what the page said; what is made of it here is parts
     this window knows (readDoc.ts), and one there is nothing to read in is its page's again. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { formatDateLong } from "@intentic/ui/format";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import type { LocalBrowserHost, LocalBrowserTab } from "../../../app/environments/localHost";
import { readDoc } from "./readDoc";
import ReadingBlocks from "./ReadingBlocks.vue";
import type { ReadingDoc } from "./readingDoc";
import { provideReading } from "./readingSeam";
import { placeAt, readTo } from "./readTo";
import { useReadingFind } from "./useReadingFind";

const { host, tab } = defineProps<{
    host: Pick<LocalBrowserHost, `act` | `readingSource` | `readingPicture`>;
    /** The tab in front. Once it is no longer read, what it was read as stays until its page is on screen. */
    tab: LocalBrowserTab;
}>();
const emit = defineEmits<{ openTab: [url: string] }>();

const act = (asked: Parameters<LocalBrowserHost[`act`]>[0]): void =>
    void host.act(asked).catch((error: unknown) => console.warn(`browser: ${asked.do} failed`, error));

const scroller = useTemplateRef<HTMLElement>(`scroller`);
const parts = useTemplateRef<HTMLElement>(`parts`);
const shown = shallowRef<{ readonly id: number; readonly url: string; readonly doc: ReadingDoc }>();
const pageOf = (url: string): string => url.replace(/#.*$/u, ``);

/* HOW FAR IT WAS READ, held where it was while pictures come in above and move it, until its reader does. */
let held: number | undefined;
const toHeld = (): void => {
    if (held !== undefined && scroller.value !== null && parts.value !== null) {
        scroller.value.scrollTop = held === 0 ? 0 : placeAt(parts.value.children, scroller.value, held);
    }
};
const release = (): void => {
    held = undefined;
};
const article = useTemplateRef<HTMLElement>(`article`);
useReadingFind({
    scroller: () => scroller.value,
    article: () => article.value,
    find: () => (tab.reading === undefined ? undefined : tab.find),
    found: (count, at) => act({ do: `found`, id: tab.id, count, at }),
    release,
});
const SAY_AFTER_MS = 400;
let saying: ReturnType<typeof setTimeout> | undefined;
const say = (): void => {
    if (shown.value !== undefined && scroller.value !== null && parts.value !== null) {
        const { id, url } = shown.value;
        act({ do: `readTo`, id, url, at: held ?? readTo(parts.value.children, scroller.value) });
    }
};
const moved = (): void => {
    clearTimeout(saying);
    if (held === undefined) {
        saying = setTimeout(say, SAY_AFTER_MS);
    }
};
let grown: ResizeObserver | undefined;
onMounted(() => {
    grown = new ResizeObserver(toHeld);
});
onBeforeUnmount(() => {
    grown?.disconnect();
    clearTimeout(saying);
});

const named = (hash: string): string => {
    try {
        return decodeURIComponent(hash.slice(1));
    } catch {
        return hash.slice(1);
    }
};
const toPart = (hash: string): boolean => {
    const id = named(hash);
    const part = id === `` ? undefined : parts.value?.querySelector(`[data-ids~="${CSS.escape(id)}"]`);
    part?.scrollIntoView({ block: `start` });
    return part != null;
};

const docOf = async (id: number): Promise<ReadingDoc | undefined> => {
    const source = await host.readingSource(id);
    return source === undefined ? undefined : readDoc(source);
};

let drawn = ``;
watch(
    () => [tab.id, tab.url, tab.reading?.here] as const,
    async ([id, url, here], _before, onCleanup) => {
        const page = `${id} ${pageOf(url)}`;
        if (here !== true || drawn === page) {
            // Asked for again, it is another to be drawn.
            drawn = here === false ? `` : drawn;
            return;
        }
        let isOver = false;
        onCleanup(() => (isOver = true));
        // Whatever goes wrong with it, its page is there to be seen: never a window with nothing in it.
        const doc = await docOf(id).catch((error: unknown) => {
            console.warn(`browser: no document could be made of this page`, error);
            return undefined;
        });
        if (isOver) {
            return;
        }
        if (doc === undefined) {
            act({ do: `read`, id, on: false });
            return;
        }
        drawn = page;
        const at = tab.reading?.at ?? 0;
        shown.value = { id, url, doc };
        act({ do: `readTo`, id, url, at, title: doc.title });
        await nextTick();
        held = at;
        toHeld();
        if (at === 0 && toPart(new URL(url).hash)) {
            release();
        }
        grown?.disconnect();
        if (parts.value !== null) {
            grown?.observe(parts.value);
        }
        // Read with the keys too, unless somebody writes in the address bar.
        if (!(document.activeElement instanceof HTMLInputElement)) {
            scroller.value?.focus({ preventScroll: true });
        }
    },
    { immediate: true },
);

const LATE_MS = 250;
const isLate = ref(false);
watch(
    () => tab.reading?.here === false,
    (waits, _before, onCleanup) => {
        isLate.value = false;
        if (waits) {
            const late = setTimeout(() => (isLate.value = true), LATE_MS);
            onCleanup(() => clearTimeout(late));
        }
    },
    { immediate: true },
);

provideReading({
    picture: (url) => (shown.value === undefined ? Promise.resolve(undefined) : host.readingPicture(shown.value.id, url)),
    follow: (url, event) => {
        if (event.type === `auxclick` && event.button !== 1) {
            return;
        }
        if (event.ctrlKey || event.metaKey || event.button === 1) {
            emit(`openTab`, url);
        } else if (shown.value !== undefined && pageOf(url) === pageOf(shown.value.url) && toPart(new URL(url).hash)) {
            release();
        } else {
            act({ do: `readLink`, id: tab.id, url });
        }
    },
});

const about = computed(() => {
    const { doc } = shown.value ?? {};
    const published = doc?.published === undefined ? undefined : formatDateLong(doc.published);
    return [doc?.byline, doc?.site, published].filter((said) => said !== undefined).join(` · `);
});
</script>

<template>
    <div
        ref="scroller"
        data-reading
        tabindex="-1"
        class="absolute inset-0 overflow-y-auto overscroll-contain bg-card outline-none"
        @scroll.passive="moved"
        @wheel.passive="release"
        @pointerdown="release"
        @keydown="release"
    >
        <article
            v-if="shown"
            ref="article"
            :key="`${shown.id} ${shown.url}`"
            :lang="shown.doc.lang"
            :dir="shown.doc.dir"
            class="mx-auto max-w-2xl px-6 pt-14 pb-24 text-[1.0625rem] leading-[1.7] text-content"
        >
            <h1 class="text-3xl leading-tight font-semibold text-balance">{{ shown.doc.title }}</h1>
            <p v-if="about" class="mt-3 text-sm leading-normal text-muted">{{ about }}</p>
            <div ref="parts" class="mt-9 flex flex-col gap-5"><ReadingBlocks :blocks="shown.doc.blocks" /></div>
        </article>
        <Icon v-if="isLate" name="spinner" spin class="fixed inset-0 m-auto text-lg text-subtle" aria-hidden="true" />
    </div>
</template>
