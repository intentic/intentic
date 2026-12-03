<!-- ONE CARD FOR EVERY ENVELOPE, each on its own surface: two cards side by side are two senders, never one thread. The
     shell is the same whatever the type: who speaks (the face its key or byline is drawn as, the name, the seal; then the
     handle, the key's own name or the publication, and when), who brought it ("reposted"), and its presses. The body is
     the variant its schema.org type picks (variants.ts). A failed signature heads the card in red, inside it: whoever
     reads on is told first, and about this card only. Pressing the card opens the original in a new tab, or the
     envelope when there is no original to open. -->
<script setup lang="ts">
import {
    ActionSheet,
    clipboardOf,
    ContextMenu,
    formatDateTime,
    Icon,
    timeAgo,
    toneFill,
    toneInk,
    ui,
    useDevice,
    useNow,
    type ActionItem,
} from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { t } from "../i18n.js";
import type { Item, Source } from "../wire";
import { present } from "./envelope";
import ProofSeal from "./ProofSeal.vue";
import SenderFace from "./SenderFace.vue";
import { variantOf } from "./variants";

const { item, source, position, size } = defineProps<{
    item: Item;
    source: Source | undefined;
    /** Its place in the feed and the feed's length so far, for a screen reader's "3 of 30". */
    position: number;
    size: number;
}>();
const emit = defineEmits<{ envelope: []; topic: [label: string] }>();
const now = useNow();

const shown = computed(() => present(item, source));
const body = computed(() => variantOf(shown.value));
const titleId = computed(() => `envelope-${item.id.slice(0, 16)}`);

const openOriginal = (): void => {
    if (shown.value.href !== undefined) {
        window.open(shown.value.href, `_blank`, `noopener,noreferrer`);
    }
};
const activate = (): void => {
    if (shown.value.href === undefined) {
        emit(`envelope`);
        return;
    }
    openOriginal();
};
// Reading is not pressing: a click that selected words, or landed on a link or button of its own, does not open.
const press = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target : undefined;
    if (window.getSelection()?.toString() || target?.closest(`a, button, [role="button"]`)) {
        return;
    }
    activate();
};

const actions = computed<ActionItem[]>(() => {
    const { href, discussion } = shown.value;
    return [
        ...(href === undefined ? [] : [{ id: `open`, label: t(`card.open`), icon: `external-link` as const, run: openOriginal }]),
        ...(discussion === undefined
            ? []
            : [
                  {
                      id: `discussion`,
                      label: t(`card.discussion`),
                      icon: `comments` as const,
                      run: () => window.open(discussion, `_blank`, `noopener,noreferrer`),
                  },
              ]),
        ...(href === undefined
            ? []
            : [
                  {
                      id: `copy`,
                      label: t(`card.copyLink`),
                      icon: `link` as const,
                      run: (from: HTMLElement) =>
                          void clipboardOf(from)
                              .writeText(href)
                              // allow(silent-catch): a browser that refuses the clipboard leaves nothing to tell; the link is on the card
                              .catch(() => undefined),
                  },
              ]),
        { id: `envelope`, label: t(`card.envelope`), icon: `envelope` as const, run: () => emit(`envelope`) },
    ];
});

// ONE ⋯ IN THE CORNER, as a social card has: a menu of the presses in words beside a pointer, a sheet of them on a phone.
// Drawn one glyph each they were four bare icons in a row, none of them named until hovered.
const { mobile } = useDevice();
const more = ref<HTMLElement>();
const menu = ref<{ show: (event: Event) => void }>();
const sheetOpen = ref(false);
const menuItems = computed(() =>
    actions.value.map((action) => ({ label: action.label, icon: action.icon, command: () => more.value !== undefined && action.run(more.value) })),
);
const openMenu = (event: MouseEvent): void => {
    if (mobile.value) {
        sheetOpen.value = true;
        return;
    }
    menu.value?.show(event);
};

// An article draws its own site and discussion beside "Read here"; any other card's discussion sits on its foot.
const discussion = computed(() => (shown.value.kind === `article` ? undefined : shown.value.discussion));
</script>

<template>
    <article
        :aria-labelledby="titleId"
        :aria-posinset="position"
        :aria-setsize="size"
        tabindex="-1"
        data-envelope
        class="group/card relative cursor-pointer overflow-hidden rounded-2xl bg-card/50 outline-none transition-colors hover:bg-card focus-visible:ring-2 focus-visible:ring-accent"
        @click="press"
        @keydown.enter.self="activate"
    >
        <p
            v-if="shown.seal === `failed`"
            :class="[toneFill(`danger`, `soft`), toneInk(`danger`)]"
            class="flex items-center gap-2 px-4 py-2 text-xs"
            role="note"
        >
            <Icon name="exclamation-triangle" class="shrink-0" />
            <span>{{ t(`card.failedStrip`, { name: shown.face.name }) }}</span>
        </p>
        <div class="px-4 pt-3 pb-3.5" :class="shown.seal === `failed` ? `opacity-80` : ``">
            <p v-if="shown.repostedBy !== undefined" class="mb-2 flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted">
                <Icon name="repeat" class="shrink-0" />
                <span class="truncate">{{ t(`card.reposted`, { name: shown.repostedBy }) }}</span>
            </p>
            <!-- Who and when, in one line beside the face: the name and its seal, then the handle or publication and the time.
                 On a narrow card the second half wraps under the name, still beside the face. -->
            <header class="flex min-w-0 items-center gap-3">
                <SenderFace :face="shown.face" :size="44" />
                <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 leading-5">
                    <span class="flex min-w-0 items-center gap-1 text-sm">
                        <span :id="titleId" class="truncate font-semibold text-content">{{ shown.face.name }}</span>
                        <ProofSeal
                            v-if="shown.seal !== undefined"
                            :seal="shown.seal"
                            :proof="item.proof"
                            :key-name="shown.face.keyName"
                            @open="emit(`envelope`)"
                        />
                    </span>
                    <span class="flex min-w-0 items-center gap-1 text-xs text-muted">
                        <template v-if="shown.face.secondary">
                            <span class="min-w-0 truncate" :class="shown.face.bound ? `text-content/70` : ``">{{ shown.face.secondary }}</span>
                            <span class="shrink-0" aria-hidden="true">·</span>
                        </template>
                        <a
                            v-if="shown.href !== undefined"
                            :href="shown.href"
                            target="_blank"
                            rel="noopener noreferrer nofollow ugc"
                            class="shrink-0 hover:underline"
                            v-tooltip.bottom="formatDateTime(shown.when)"
                            @click.stop
                            ><time :datetime="new Date(shown.when).toISOString()">{{ timeAgo(shown.when, { now, days: true }) }}</time></a
                        >
                        <time v-else v-tooltip.bottom="formatDateTime(shown.when)" class="shrink-0" :datetime="new Date(shown.when).toISOString()">{{
                            timeAgo(shown.when, { now, days: true })
                        }}</time>
                    </span>
                </div>
                <button
                    ref="more"
                    type="button"
                    :class="ui.iconButton({ size: `lg`, round: true })"
                    class="-mr-1.5"
                    :aria-label="t(`card.more`)"
                    aria-haspopup="menu"
                    :aria-expanded="sheetOpen"
                    v-tooltip.top="t(`card.more`)"
                    @click.stop="openMenu"
                >
                    <Icon name="ellipsis" class="text-base" />
                </button>
            </header>
            <div class="mt-2.5"><component :is="body" :shown="shown" /></div>
            <footer
                v-if="discussion !== undefined || shown.labels.length > 0"
                class="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted"
            >
                <a
                    v-if="discussion !== undefined"
                    :href="discussion"
                    target="_blank"
                    rel="noopener noreferrer nofollow ugc"
                    class="inline-flex items-center gap-1 hover:text-content"
                    @click.stop
                    ><Icon name="comments" />{{ t(`card.discussion`) }}</a
                >
                <button
                    v-for="label in shown.labels.slice(0, 4)"
                    :key="label"
                    type="button"
                    class="hover:text-content hover:underline"
                    @click.stop="emit(`topic`, label)"
                >
                    #{{ label }}
                </button>
            </footer>
        </div>
        <ContextMenu v-if="!mobile" ref="menu" :model="menuItems" :min-width="11" />
        <ActionSheet v-else v-model="sheetOpen" :actions="actions" :header="shown.face.name" :from="more" />
    </article>
</template>
