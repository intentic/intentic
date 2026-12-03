<!-- ONE CARD FOR EVERY ENVELOPE, each on its own surface: two cards side by side are two senders, never one thread. The
     shell is the same whatever the type: who speaks (the face its key or byline is drawn as, the name, the seal; then the
     handle, the key's own name or the publication, and when), who brought it ("reposted"), and its presses. The body is
     the variant its schema.org type picks (variants.ts). A failed signature heads the card in red, inside it: whoever
     reads on is told first, and about this card only. Pressing the card opens the original in a new tab, or the
     envelope when there is no original to open. -->
<script setup lang="ts">
import { clipboardOf, formatDateTime, Icon, OverflowActions, timeAgo, toneFill, toneInk, useNow, type ActionItem } from "@intentic/extension-ui";
import { computed } from "vue";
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
        ...(discussion === undefined ? [] : [{ id: `discussion`, label: t(`card.discussion`), icon: `comments` as const, run: () => window.open(discussion, `_blank`, `noopener,noreferrer`) }]),
        ...(href === undefined
            ? []
            : [
                  {
                      id: `copy`,
                      label: t(`card.copyLink`),
                      icon: `link` as const,
                      // allow(silent-catch): a browser that refuses the clipboard leaves nothing to tell; the link is on the card
                      run: (from: HTMLElement) => void clipboardOf(from).writeText(href).catch(() => undefined),
                  },
              ]),
        { id: `envelope`, label: t(`card.envelope`), icon: `envelope` as const, run: () => emit(`envelope`) },
    ];
});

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
        class="group/card relative cursor-pointer overflow-hidden rounded-xl border border-line bg-card shadow-sm outline-none transition-colors hover:border-line-strong focus-visible:ring-2 focus-visible:ring-accent"
        @click="press"
        @keydown.enter.self="activate"
    >
        <p v-if="shown.seal === `failed`" :class="[toneFill(`danger`, `soft`), toneInk(`danger`)]" class="flex items-center gap-2 px-4 py-2 text-xs" role="note">
            <Icon name="exclamation-triangle" class="shrink-0" />
            <span>{{ t(`card.failedStrip`, { name: shown.face.name }) }}</span>
        </p>
        <div class="px-4 py-3">
            <p v-if="shown.repostedBy !== undefined" class="mb-1.5 flex items-center gap-3 text-xs font-medium text-muted">
                <span class="flex w-10 shrink-0 justify-end"><Icon name="repeat" /></span>
                <span class="truncate">{{ t(`card.reposted`, { name: shown.repostedBy }) }}</span>
            </p>
            <div class="flex gap-3">
                <SenderFace :face="shown.face" />
                <div class="min-w-0 flex-1" :class="shown.seal === `failed` ? `opacity-80` : ``">
                    <header class="flex min-w-0 items-start gap-2">
                        <div class="min-w-0 flex-1">
                            <p class="flex min-w-0 items-center gap-1 text-sm leading-5">
                                <span :id="titleId" class="truncate font-semibold text-content">{{ shown.face.name }}</span>
                                <ProofSeal v-if="shown.seal !== undefined" :seal="shown.seal" :proof="item.proof" :key-name="shown.face.keyName" @open="emit(`envelope`)" />
                            </p>
                            <p class="flex min-w-0 items-center gap-1 text-xs leading-5 text-muted">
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
                            </p>
                        </div>
                        <div class="-my-1 shrink-0">
                            <OverflowActions
                                :actions="actions"
                                :header="shown.face.name"
                                button-class="md:opacity-0 md:group-hover/card:opacity-100 md:group-focus-within:opacity-100"
                            />
                        </div>
                    </header>
                    <div class="mt-1.5"><component :is="body" :shown="shown" /></div>
                    <footer v-if="discussion !== undefined || shown.labels.length > 0" class="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                        <a v-if="discussion !== undefined" :href="discussion" target="_blank" rel="noopener noreferrer nofollow ugc" class="inline-flex items-center gap-1 hover:text-content" @click.stop
                            ><Icon name="comments" />{{ t(`card.discussion`) }}</a
                        >
                        <button v-for="label in shown.labels.slice(0, 4)" :key="label" type="button" class="hover:text-content hover:underline" @click.stop="emit(`topic`, label)">#{{ label }}</button>
                    </footer>
                </div>
            </div>
        </div>
    </article>
</template>
