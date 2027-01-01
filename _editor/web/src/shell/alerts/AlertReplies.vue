<!-- The words that can go out, as the reply they will be: each keeps its place in the list, the picked one is the field it
     is edited in, and the face it goes out as stands beside it. A press on another opens that one where it stands. The
     order never changes, since what happens when time runs out may be said of "the first reply". An alert that came with
     no words to pick from has the one field, empty. -->
<script setup lang="ts">
import { Avatar, growTextarea, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { canAnimate, lessMotion, slideFrom } from "@intentic/ui/motion";
import type { Alert } from "@intentic/sandbox-contract/schemas/alerts";
import { computed, nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from "vue";
import { alertChoice, alertFocusAsked, alertWords, pickAlertChoice } from "../../models/alerts/alertDrafts";
import { ALERT_FILL, ALERT_GRID } from "./alertGrid";

const { alert, face } = defineProps<{
    alert: Alert;
    /** Who the words go out as. */
    face: { readonly name: string; readonly src: string | undefined };
}>();
const emit = defineEmits<{ key: [event: KeyboardEvent] }>();
/** The words in the field. */
const text = defineModel<string>({ required: true });

const t = useT();
const choices = computed(() =>
    (alert.choices.length === 0 ? [alertChoice(alert)] : alert.choices.map(({ id }) => id)).map((id) => ({ id, text: alertWords(alert, id) })),
);
const picked = computed(() => choices.value.findIndex(({ id }) => id === alertChoice(alert)));
const threaded = computed(() => alert.source?.author !== undefined);

// In a `v-for` both are lists, of the one row that has them.
const boxes = useTemplateRef<HTMLTextAreaElement[]>(`box`);
const faces = useTemplateRef<HTMLElement[]>(`face`);
const caretToEnd = async (): Promise<void> => {
    await nextTick();
    const box = boxes.value?.[0];
    box?.focus();
    box?.setSelectionRange(text.value.length, text.value.length);
};
const fit = (): void => growTextarea(boxes.value?.[0]);
// A tick later: a field just opened holds no words yet while the render that opened it is being finished.
watch([picked, text], async () => {
    await nextTick();
    fit();
});
// And whenever the card is narrower or wider than it was (a phone turned on its side): its words wrap anew.
const list = useTemplateRef<HTMLElement>(`list`);
let observer: ResizeObserver | undefined;
let width = 0;
onMounted(() => {
    fit();
    // A component test's DOM has none: nothing there is laid out to measure either.
    if (list.value === null || !(`ResizeObserver` in globalThis)) {
        return;
    }
    observer = new ResizeObserver(([entry]) => {
        const next = entry?.contentRect.width ?? width;
        if (next !== width) {
            width = next;
            fit();
        }
    });
    observer.observe(list.value);
});
onBeforeUnmount(() => observer?.disconnect());
watch(alertFocusAsked, caretToEnd);

// The face walks to the reply it now speaks for, so the press is seen to have moved something.
const pick = async (choice: string): Promise<void> => {
    const from = faces.value?.[0]?.getBoundingClientRect().top;
    pickAlertChoice(alert, choice);
    await caretToEnd();
    const mark = faces.value?.[0];
    if (from !== undefined && canAnimate(mark) && !lessMotion()) {
        slideFrom(mark, from - mark.getBoundingClientRect().top);
    }
};
</script>

<template>
    <div ref="list" role="group" :aria-label="t(`alerts.card.words`)">
        <component
            :is="index === picked ? `div` : `button`"
            v-for="(choice, index) in choices"
            :key="choice.id"
            :type="index === picked ? undefined : `button`"
            class="w-full"
            :class="[ALERT_GRID, index !== picked && `group/reply cursor-pointer text-left`]"
            @click="index !== picked && pick(choice.id)"
        >
            <span class="relative flex justify-center" aria-hidden="true">
                <span v-if="threaded && index < picked" class="absolute inset-y-0 w-0.5 bg-line-strong" />
                <span v-if="index === picked" ref="face" class="relative mt-1 h-fit rounded-full" :class="ALERT_FILL">
                    <Avatar :size="28" :name="face.name" :src="face.src" />
                </span>
                <span
                    v-else
                    :class="ALERT_FILL"
                    class="relative mt-2.5 size-2.5 rounded-full border-2 border-content/30 transition-colors group-hover/reply:border-primary-600 group-focus-visible/reply:border-primary-600"
                />
            </span>
            <textarea
                v-if="index === picked"
                ref="box"
                v-model="text"
                rows="1"
                :placeholder="alert.choices.length === 0 ? t(`alerts.card.write`) : undefined"
                :aria-label="t(`alerts.card.words`)"
                :class="ui.input({}, `my-0.5 block max-h-40 w-full resize-none overflow-y-auto`)"
                @keydown="emit(`key`, $event)"
            />
            <span
                v-else
                class="line-clamp-4 rounded-md border border-transparent px-3 py-1 text-sm wrap-break-word whitespace-pre-line text-muted transition-colors group-hover/reply:bg-overlay group-hover/reply:text-content"
                >{{ choice.text }}</span
            >
        </component>
    </div>
</template>
