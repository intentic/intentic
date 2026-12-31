<script setup lang="ts">
import { ActionSheet, type ActionItem, Avatar, clipboardOf, formatClock, formatDateTime, Icon, Markdown, ui, useDevice } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { t } from "../i18n.js";
import { REACTIONS } from "../limits";
import { type DrawnMessage, lineOf } from "./standing";
import VisitorFiles from "./VisitorFiles.vue";

// ONE MESSAGE OF A VISITOR'S CHAT: theirs under their face on the left, what went back in a bubble on the right, as a
// contact's are drawn. What can be done with one floats over its top edge under the pointer, and is a sheet under a finger
// that stays. A visitor's words are shown as they typed them; only what was written here is read as Markdown.

const props = defineProps<{ chat: string; name: string; message: DrawnMessage; answered: DrawnMessage | undefined }>();
const emit = defineEmits<{ react: [emoji: string, on: boolean]; reply: []; edit: []; find: [seq: number] }>();

const { mobile } = useDevice();
const isOut = computed(() => props.message.from !== `visitor`);
const who = ({ from, by }: Pick<DrawnMessage, `from` | `by`>): string => (from === `visitor` ? props.name : from === `agent` ? t(`visitors.agent`) : (by ?? t(`visitors.team`)));

// A line break typed in a paragraph stays one.
const keepLines = (prose: DocumentFragment): void => prose.querySelectorAll(`p`).forEach((paragraph) => paragraph.classList.add(`whitespace-pre-wrap`));

const ours = computed(() => new Set(props.message.reactions?.team));
const theirs = computed(() => new Set(props.message.reactions?.visitor));
const chips = computed(() => [...new Set([...theirs.value, ...ours.value])]);
const react = (emoji: string): void => emit(`react`, emoji, !ours.value.has(emoji));
const markedBy = (emoji: string): string => [...(theirs.value.has(emoji) ? [props.name] : []), ...(ours.value.has(emoji) ? [t(`visitors.team`)] : [])].join(`, `);

const QUICK = 3;
const wide = ref(false);
const root = ref<HTMLElement>();
const actions = computed((): ActionItem[] => [
    { id: `reply`, icon: `reply`, label: t(`visitors.act.reply`), run: () => emit(`reply`) },
    ...(props.message.text === `` ? [] : [{ id: `copy`, icon: `copy`, label: t(`visitors.act.copy`), run: () => void clipboardOf(root.value).writeText(props.message.text) } as const]),
    ...(props.message.from === `person` && props.message.text !== `` ? [{ id: `edit`, icon: `pencil`, label: t(`visitors.act.edit`), run: () => emit(`edit`) } as const] : []),
]);

// A finger that stays opens the sheet; one that moves is scrolling.
const HOLD_MS = 450;
const sheet = ref(false);
let holding: { readonly timer: number; readonly x: number; readonly y: number } | undefined;
const letGo = (): void => {
    window.clearTimeout(holding?.timer);
    holding = undefined;
};
const onDown = (event: PointerEvent): void => {
    if (mobile.value && event.pointerType !== `mouse`) {
        letGo();
        const held = (): void => {
            sheet.value = true;
            letGo();
        };
        holding = { x: event.clientX, y: event.clientY, timer: window.setTimeout(held, HOLD_MS) };
    }
};
const onMove = (event: PointerEvent): void => {
    if (holding !== undefined && Math.hypot(event.clientX - holding.x, event.clientY - holding.y) > 10) {
        letGo();
    }
};
</script>

<template>
    <article
        ref="root"
        class="group/item relative flex min-w-0"
        :class="[isOut ? `flex-col items-end gap-1 pl-10` : `gap-x-3`, message.opens ? `mt-5` : isOut ? `mt-1` : `mt-2`, mobile ? `select-none` : ``]"
        :data-from="message.from"
        :data-seq="message.seq"
        @pointerdown="onDown"
        @pointermove="onMove"
        @pointerup="letGo"
        @pointercancel="letGo"
        @pointerleave="wide = false"
        @contextmenu="mobile && $event.preventDefault()"
    >
        <div v-if="!isOut" class="w-7 shrink-0"><Avatar v-if="message.opens" :size="28" :name="name" aria-hidden="true" /></div>
        <div class="flex max-w-full min-w-0 flex-col gap-1.5" :class="isOut ? `items-end` : `flex-1 items-start`">
            <p v-if="message.opens" class="flex max-w-full min-w-0 items-baseline gap-2 text-2xs text-subtle" :class="isOut ? `px-1` : ``">
                <span class="truncate" :class="isOut ? `` : `text-xs font-semibold text-content`">{{ who(message) }}</span>
                <time class="shrink-0 tabular-nums" :title="formatDateTime(message.at)">{{ formatClock(message.at) }}</time>
            </p>
            <button v-if="answered" type="button" class="flex max-w-full min-w-0 cursor-pointer items-baseline gap-1.5 text-2xs text-muted" :class="isOut ? `px-1` : ``" data-quote @click="emit(`find`, answered.seq)">
                <Icon name="reply" class="shrink-0 text-subtle" />
                <span class="shrink-0 font-medium">{{ who(answered) }}</span>
                <span class="min-w-0 truncate text-subtle">{{ lineOf(answered) }}</span>
            </button>
            <div v-if="message.text !== ``" class="max-w-full min-w-0 text-xs leading-relaxed text-content" :class="isOut ? `chat-surface px-4 py-2.5` : ``" data-words>
                <Markdown v-if="isOut" :source="message.text" :decorate="keepLines" class="chat-markdown break-words" />
                <p v-else class="break-words whitespace-pre-wrap">{{ message.text }}</p>
                <span v-if="message.edited" class="text-3xs text-subtle" :title="formatDateTime(message.edited)" data-edited>{{ t(`visitors.edited`) }}</span>
            </div>
            <VisitorFiles v-if="message.files && message.files.length > 0" :chat="chat" :files="message.files" :out="isOut" />
            <div v-if="chips.length > 0" class="flex max-w-full flex-wrap gap-1" data-reactions>
                <button
                    v-for="emoji in chips"
                    :key="emoji"
                    type="button"
                    :class="ui.chip({ on: ours.has(emoji), size: `sm` })"
                    :aria-pressed="ours.has(emoji)"
                    :aria-label="`${emoji} ${markedBy(emoji)}`"
                    v-tooltip.top="markedBy(emoji)"
                    :data-reaction="emoji"
                    @click="react(emoji)"
                >
                    <span aria-hidden="true">{{ emoji }}</span>
                    <span v-if="ours.has(emoji) && theirs.has(emoji)" class="tabular-nums">2</span>
                </button>
            </div>
        </div>
        <div
            v-if="!mobile"
            role="toolbar"
            :aria-label="t(`visitors.act.what`)"
            class="ui-glass absolute -top-5 right-0 z-10 flex items-center gap-0.5 rounded-lg p-0.5 opacity-0 transition-opacity group-hover/item:opacity-100 focus-within:opacity-100"
            data-bar
        >
            <button
                v-for="emoji in wide ? REACTIONS : REACTIONS.slice(0, QUICK)"
                :key="emoji"
                type="button"
                :class="ui.iconButton({ size: `md`, on: ours.has(emoji) }, `text-sm`)"
                :aria-label="t(`visitors.act.react`, { emoji })"
                :aria-pressed="ours.has(emoji)"
                :data-react="emoji"
                @click="react(emoji)"
            >
                <span aria-hidden="true">{{ emoji }}</span>
            </button>
            <button v-if="!wide" type="button" :class="ui.iconButton({ size: `md` })" :aria-label="t(`visitors.act.more`)" v-tooltip.top="t(`visitors.act.more`)" @click="wide = true"><Icon name="face-smile" class="text-sm" /></button>
            <span aria-hidden="true" class="mx-0.5 h-4 w-px bg-line" />
            <button v-for="action in actions" :key="action.id" type="button" :class="ui.iconButton({ size: `md` })" :aria-label="action.label" v-tooltip.top="action.label" :data-act="action.id" @click="action.run($event.currentTarget as HTMLElement)">
                <Icon :name="action.icon" class="text-sm" />
            </button>
        </div>
        <ActionSheet v-else v-slot="{ choose }" v-model="sheet" :header="formatDateTime(message.at)" :actions="actions" :from="root">
            <div class="flex items-center justify-between gap-1 px-1 pb-2">
                <button
                    v-for="emoji in REACTIONS"
                    :key="emoji"
                    type="button"
                    role="menuitem"
                    :class="ui.iconButton({ size: `lg`, round: true, on: ours.has(emoji) }, `text-xl`)"
                    :aria-label="t(`visitors.act.react`, { emoji })"
                    @click="choose({ id: emoji, icon: `face-smile`, label: emoji, run: () => react(emoji) })"
                >
                    <span aria-hidden="true">{{ emoji }}</span>
                </button>
            </div>
        </ActionSheet>
    </article>
</template>
