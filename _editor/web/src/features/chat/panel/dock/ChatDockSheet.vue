<!-- A dock line opened out into everything it stands for: the line's own tile, as wide as the message box and joined to it, grown up over the chat. -->
<script setup lang="ts">
import { ui, useBackDismiss, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, useId, useTemplateRef } from "vue";

// IT STANDS WHERE ITS LINE STOOD (chat.css `.chat-dock-sheet`), so the line is not said twice and nothing in the chat moves.
// Until 2026-12-27 it was a panel hung off the count: 26rem wide whatever the pane, hanging out over the page beside a
// narrow one and short of the message box in a wide one, with the line it came from repeated under it.
//
// The message box under it stays the reader's, and what they type there is about what is open here: a press in it leaves
// this open, and so does scrolling up to read. Any other press puts it away, as it does every panel.

defineProps<{ header: string }>();
const emit = defineEmits<{ close: [] }>();

const t = useT();
const title = useId();
const root = useTemplateRef<HTMLElement>(`root`);
const { mobile } = useDevice();
useBackDismiss(computed({ get: () => mobile.value, set: () => emit(`close`) }));

const outside = (target: EventTarget | null): target is Element => target instanceof Element && root.value?.contains(target) === false;
const onPointerDown = ({ target }: Event): void => {
    if (outside(target) && target.closest(`.chat-footer`)?.contains(root.value ?? null) !== true) {
        emit(`close`);
    }
};
// Escape in a message box with words in it is the box's, which may have a list of its own open over them.
const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== `Escape` || (outside(event.target) && event.target instanceof HTMLTextAreaElement && event.target.value !== ``)) {
        return;
    }
    event.stopPropagation();
    event.preventDefault();
    emit(`close`);
};
// The document it is drawn in, which a popped-out chat's is not this one. Captured, so a surface that keeps its own presses
// to itself still puts this away.
let armed: Document | undefined;
onMounted(() => {
    armed = root.value?.ownerDocument;
    armed?.addEventListener(`pointerdown`, onPointerDown, true);
    armed?.addEventListener(`keydown`, onKeydown, true);
    root.value?.focus({ preventScroll: true });
});
onBeforeUnmount(() => {
    armed?.removeEventListener(`pointerdown`, onPointerDown, true);
    armed?.removeEventListener(`keydown`, onKeydown, true);
});
</script>

<template>
    <div
        ref="root"
        class="chat-dock-sheet @container flex flex-col text-2xs outline-none"
        role="dialog"
        :aria-labelledby="title"
        tabindex="-1"
        data-dock-sheet
    >
        <div class="flex shrink-0 items-center justify-between py-2 pr-2 pl-(--chat-card-inset)">
            <p :id="title" class="min-w-0 truncate font-medium text-subtle">{{ header }}</p>
            <button
                type="button"
                :class="ui.iconButton({ size: `sm`, tone: `subtle` }, `-my-1`)"
                aria-expanded="true"
                :aria-label="t(`ui.action.close`)"
                v-tooltip.top="t(`ui.action.close`)"
                data-dock-sheet-close
                @click="emit(`close`)"
            >
                <Icon name="chevron-down" class="text-2xs" />
            </button>
        </div>
        <slot />
    </div>
</template>
