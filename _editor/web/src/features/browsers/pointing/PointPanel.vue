<!-- What Point mode says over the live picture (usePointing.ts): at the top, that pointing is on, how it works and how to
     leave; at the bottom, once something is picked, the picks numbered as their boxes are, a note for each and one for
     the set, and the press that puts them into the chat's composer (chatHandoff.ts). -->
<script setup lang="ts">
import { Button, Icon, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import { deliverToChat, type ChatTarget } from "./chatHandoff";
import type { Pointing, PointPick } from "./usePointing";

const props = defineProps<{
    pointing: Pointing;
    // Where the picks go: the conversation whose agent opened this window, or the chat in focus. None, none to send to.
    target: ChatTarget | undefined;
}>();

const t = useT();
const { coarse } = useDevice();

// The row's name for a pick: an element's role or tag and its name, an area by its size in the page's pixels.
const labelOf = (pick: PointPick): string => {
    const { facts } = pick;
    if (facts.kind === `region`) {
        return t(`browsers.point.area`, { width: Math.round(facts.rect.width), height: Math.round(facts.rect.height) });
    }
    const what = facts.element.role ?? `<${facts.element.tag}>`;
    return facts.element.name === undefined ? what : `${what} “${facts.element.name}”`;
};

// Its own latch: Enter in the note and the button may both press while the stills are still being marked.
const sending = ref(false);
const send = async (): Promise<void> => {
    const target = props.target;
    if (target === undefined || sending.value || props.pointing.picks.value.length === 0) {
        return;
    }
    sending.value = true;
    try {
        deliverToChat(target, await props.pointing.take());
        props.pointing.stop();
    } finally {
        sending.value = false;
    }
};
</script>

<template>
    <div class="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-between gap-2 p-3">
        <div class="pointer-events-auto flex items-center gap-2.5 rounded-full border border-line bg-card py-1 pl-3.5 pr-1 shadow-lg">
            <Icon name="pointer" class="shrink-0 text-2xs text-link" />
            <span class="text-xs font-medium text-content">{{ t(`browsers.point.on`) }}</span>
            <span v-if="pointing.picking.value" class="flex items-center gap-1.5 text-xs text-muted">
                <Icon name="spinner" spin class="text-3xs" />{{ t(`browsers.point.reading`) }}
            </span>
            <span v-else-if="pointing.missed.value" class="text-xs text-warning">{{ t(`browsers.point.missed`) }}</span>
            <span v-else class="text-xs text-muted">{{ coarse ? t(`browsers.point.hintTouch`) : t(`browsers.point.hint`) }}</span>
            <button type="button" :class="ui.chip({}, `shrink-0 font-medium text-content`)" @click="pointing.stop">
                {{ t(`browsers.point.done`) }}
            </button>
        </div>

        <div
            v-if="pointing.picks.value.length > 0"
            data-point-tray
            class="pointer-events-auto flex w-full max-w-2xl flex-col gap-2 rounded-lg border border-line bg-card p-3 shadow-lg"
        >
            <ol class="flex max-h-48 flex-col gap-1.5 overflow-y-auto overflow-x-hidden">
                <li v-for="(pick, index) in pointing.picks.value" :key="pick.id" class="flex items-center gap-2 max-sm:flex-wrap">
                    <span class="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary-500 text-3xs font-semibold text-white">{{
                        index + 1
                    }}</span>
                    <img v-if="pick.thumb" :src="pick.thumb" alt="" class="h-8 w-12 shrink-0 rounded-sm object-cover" />
                    <span
                        class="min-w-0 flex-1 truncate text-xs text-content"
                        :title="pick.facts.kind === 'element' ? pick.facts.element.selector : undefined"
                        >{{ labelOf(pick) }}</span
                    >
                    <!-- allow(inputs): a one-line note per row, the same plain field the help card's note is; on a phone a line of its own -->
                    <input
                        v-model="pick.note"
                        type="text"
                        :placeholder="t(`browsers.point.pickNote`)"
                        class="ui-field-box ui-field-sm min-w-0 flex-[2] max-sm:order-last max-sm:basis-full"
                    />
                    <button
                        type="button"
                        :class="ui.iconButton()"
                        :aria-label="t(`browsers.point.remove`)"
                        v-tooltip.top="t(`browsers.point.remove`)"
                        @click="pointing.remove(pick.id)"
                    >
                        <Icon name="times" class="text-3xs" />
                    </button>
                </li>
            </ol>
            <div class="flex flex-wrap items-center gap-2">
                <!-- allow(inputs): the note for the whole set, beside its send, as the help card's note is -->
                <input
                    v-model="pointing.note.value"
                    type="text"
                    :placeholder="t(`browsers.point.setNote`)"
                    class="ui-field-box ui-field-sm min-w-40 flex-1"
                    @keydown.enter="send"
                />
                <Button size="small" tier="quiet" class="shrink-0" :disabled="sending" @click="pointing.reset">
                    {{ t(`browsers.point.clear`) }}
                </Button>
                <Button
                    size="small"
                    tier="accent"
                    class="shrink-0"
                    :loading="sending"
                    :disabled="target === undefined"
                    v-tooltip.top="
                        target === undefined
                            ? t(`browsers.point.noChat`)
                            : { title: t(`browsers.point.goesTo`), note: target.title ?? t(`browsers.point.thisChat`) }
                    "
                    @click="send"
                >
                    {{ t(`browsers.point.send`) }}
                </Button>
            </div>
        </div>
    </div>
</template>
