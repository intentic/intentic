<script setup lang="ts">
import { PLATFORM_SITE_ORIGIN } from "@intentic/constants";
import { ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import AppBrand from "@intentic/ui/src/components/brand/AppBrand.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, useTemplateRef, watch } from "vue";
import ShareProvenance from "../components/ShareProvenance.vue";
import type { Sender } from "../session";
import { CONTENTS_FROM } from "./save/article";

/* THE CONVERSATION'S DESKTOP MARGINS: replaces the full-width top bar once the viewport has comfortable room on both
   sides of the reading column (66rem container width). Identity and live scroll-synced contents sit in the left margin;
   actions, the steps switch and the quiet report link sit in the right. No borders, no boxes: everything shares the
   conversation's own surface, aligned on one top datum with the first message. */

const {
    sender,
    title = ``,
    facts = ``,
    held = ``,
    asked = [],
    active = 1,
    hasSteps = false,
    canReport = false,
    ready = false,
    copied = false,
    making = false,
    taking = false,
} = defineProps<{
    sender?: Sender | undefined;
    title?: string;
    facts?: string;
    held?: string;
    asked?: readonly string[];
    active?: number;
    hasSteps?: boolean;
    canReport?: boolean;
    // False while the conversation is still decrypting: identity and report are already stable so nothing shifts on open.
    ready?: boolean;
    copied?: boolean;
    making?: boolean;
    taking?: boolean;
}>();
const emit = defineEmits<{
    go: [place: number];
    copy: [event: MouseEvent];
    download: [anchor: HTMLElement];
    report: [];
}>();
const steps = defineModel<boolean>("steps", { default: false });

const t = useT();
const stepsId = useId();
const nav = useTemplateRef<HTMLElement>(`nav`);
const list = useTemplateRef<HTMLElement>(`list`);
const showContents = computed(() => asked.length >= CONTENTS_FROM);

// One ember mark travels along the outline track to frame the turn currently being read.
const thumb = ref<{ top: number; height: number }>();
const measureThumb = (): void => {
    const ol = list.value;
    if (ol === null || !showContents.value) {
        thumb.value = undefined;
        return;
    }
    const target = ol.querySelectorAll<HTMLButtonElement>(`button`)[active - 1];
    if (target === undefined) {
        thumb.value = undefined;
        return;
    }
    const pad = 5;
    const height = Math.max(12, target.offsetHeight - pad * 2);
    thumb.value = { top: target.offsetTop + pad, height };
    const box = nav.value;
    if (box !== null) {
        const bottom = target.offsetTop + target.offsetHeight;
        if (target.offsetTop < box.scrollTop) {
            box.scrollTop = target.offsetTop;
        } else if (bottom > box.scrollTop + box.clientHeight) {
            box.scrollTop = bottom - box.clientHeight;
        }
    }
};

watch(
    () => [active, asked.length, showContents.value] as const,
    () => void nextTick(measureThumb),
    { immediate: true },
);

let observer: ResizeObserver | undefined;
onMounted(() => {
    observer = new ResizeObserver(measureThumb);
    watch(
        list,
        (next, prev) => {
            if (prev != null) {
                observer?.unobserve(prev);
            }
            if (next != null) {
                observer?.observe(next);
            }
            measureThumb();
        },
        { immediate: true },
    );
});
onBeforeUnmount(() => observer?.disconnect());

const thumbStyle = computed(() =>
    thumb.value === undefined
        ? { opacity: `0` }
        : { transform: `translateY(${thumb.value.top}px)`, height: `${thumb.value.height}px`, opacity: `1` },
);
</script>

<template>
    <div class="share-margins pointer-events-none absolute inset-0 z-10 hidden @min-[66rem]:block">
        <!-- Left margin: identity, provenance, facts, and live outline. -->
        <header class="share-rail-left pointer-events-none absolute inset-y-0 flex flex-col pt-10 pb-5">
            <div class="pointer-events-auto flex shrink-0 flex-col gap-2.5">
                <a
                    :href="PLATFORM_SITE_ORIGIN"
                    target="_blank"
                    rel="noopener"
                    class="flex w-fit items-center rounded-md text-xl"
                    aria-label="Intentic"
                >
                    <AppBrand shape="mark" class="!text-lotus" />
                </a>
                <h1
                    v-if="title"
                    v-tooltip.right.overflow="title"
                    class="line-clamp-4 text-sm leading-snug font-semibold tracking-tight break-words text-content"
                >
                    {{ title }}
                </h1>
                <p class="text-xs leading-snug text-subtle">
                    <ShareProvenance :sender="sender" strong />
                </p>
                <p v-if="facts" class="text-2xs leading-relaxed text-subtle tabular-nums">
                    <span class="block">{{ facts }}</span>
                    <span v-if="held" class="block">{{ held }}</span>
                </p>
            </div>

            <template v-if="showContents">
                <p class="pointer-events-auto mt-6 mb-2 shrink-0 text-2xs font-medium text-subtle">{{ t(`viewer.save.contents`) }}</p>
                <nav
                    ref="nav"
                    :aria-label="t(`viewer.save.contents`)"
                    class="pointer-events-auto min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1"
                >
                    <ol ref="list" class="relative flex flex-col border-l border-line-subtle">
                        <span
                            aria-hidden="true"
                            class="share-rail-thumb pointer-events-none absolute top-0 -left-px w-0.5 rounded-full bg-lotus"
                            :style="thumbStyle"
                        />
                        <li v-for="(line, index) in asked" :key="index">
                            <button
                                type="button"
                                class="flex w-full cursor-pointer items-baseline gap-2 rounded-r-md py-1 pr-2 pl-3 text-left text-xs leading-snug transition-colors hover:bg-overlay hover:text-content"
                                :class="index + 1 === active ? `text-content` : `text-muted`"
                                :aria-current="index + 1 === active ? `location` : undefined"
                                @click="emit(`go`, index + 1)"
                            >
                                <span class="w-4 shrink-0 text-right text-2xs text-subtle tabular-nums">{{ index + 1 }}</span>
                                <span class="line-clamp-2 min-w-0 flex-1 break-words">{{ line }}</span>
                            </button>
                        </li>
                    </ol>
                </nav>
            </template>
        </header>

        <!-- Right margin: primary reader actions at top, steps toggle below them, report quietly at the foot. -->
        <aside class="share-rail-right pointer-events-none absolute inset-y-0 flex flex-col pt-10 pb-5">
            <div v-if="ready" class="pointer-events-auto flex flex-col gap-0.5">
                <button
                    type="button"
                    :class="ui.menuRow({ size: `md`, tone: `muted` })"
                    :aria-label="copied ? t(`ui.action.copied`) : t(`viewer.save.copy`)"
                    @click="emit(`copy`, $event)"
                >
                    <Icon :name="copied ? `check` : `copy`" class="shrink-0 text-xs" :class="copied && `text-success`" />
                    <span class="min-w-0 flex-1 leading-snug break-words">{{ copied ? t(`ui.action.copied`) : t(`viewer.save.copy`) }}</span>
                </button>
                <button
                    type="button"
                    :class="ui.menuRow({ size: `md`, tone: `muted` })"
                    :aria-label="t(`viewer.bar.download`)"
                    :aria-busy="making"
                    :disabled="making"
                    aria-haspopup="menu"
                    :aria-expanded="taking"
                    @click="emit(`download`, $event.currentTarget as HTMLElement)"
                >
                    <Icon :name="making ? `spinner` : `download`" :spin="making" class="shrink-0 text-xs" />
                    <span class="min-w-0 flex-1 leading-snug break-words">{{ t(`viewer.bar.download`) }}</span>
                </button>
                <label
                    v-if="hasSteps"
                    :for="stepsId"
                    class="mt-3 flex cursor-pointer items-center justify-between gap-2.5 rounded-md px-2 py-1.5 text-xs text-muted transition-colors hover:bg-overlay hover:text-content"
                >
                    <span class="min-w-0 leading-snug">{{ t(`viewer.conversation.showSteps`) }}</span>
                    <ToggleSwitch v-model="steps" :input-id="stepsId" class="ui-switch-sm shrink-0" />
                </label>
            </div>

            <div v-if="canReport" class="pointer-events-auto mt-auto pt-4">
                <button
                    type="button"
                    :class="ui.menuRow({ size: `md`, tone: `muted` }, `text-subtle`)"
                    :aria-label="t(`viewer.bar.report`)"
                    @click="emit(`report`)"
                >
                    <Icon name="exclamation-circle" class="shrink-0 text-xs" />
                    <span class="min-w-0 flex-1 leading-snug">{{ t(`viewer.bar.report`) }}</span>
                </button>
            </div>
        </aside>
    </div>
</template>

<style scoped>
/* Match the center reading column measures in chat.css so both rails hug it cleanly at every desktop width and UI scale. */
.share-margins {
    --turns-w: calc(36rem + 4.5rem);
    --rail-edge: clamp(0.75rem, 1.8vw, 1.5rem);
    --rail-gap: clamp(0.75rem, 1.8vw, 2rem);
    --rail-room: calc((100% - var(--turns-w)) / 2 - var(--chat-scrollbar, 10px) - var(--rail-edge) - var(--rail-gap));
}
@container (min-width: 91rem) {
    .share-margins {
        --turns-w: calc(42rem + 4.5rem);
    }
}
@container (min-width: 100rem) {
    .share-margins {
        --turns-w: calc(48rem + 4.5rem);
    }
}
.share-rail-left {
    right: calc(50% + var(--turns-w) / 2 + var(--rail-gap));
    width: min(15.5rem, var(--rail-room));
}
.share-rail-right {
    left: calc(50% + var(--turns-w) / 2 + var(--rail-gap));
    width: min(12rem, var(--rail-room));
}
.share-rail-thumb {
    transition:
        transform 180ms var(--ease-smooth),
        height 180ms var(--ease-smooth),
        opacity 120ms ease-out;
}
:root[data-motion="reduced"] .share-rail-thumb {
    transition: none;
}
@media (prefers-reduced-motion: reduce) {
    .share-rail-thumb {
        transition: none;
    }
}
</style>
