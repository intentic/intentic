<!-- Where the Share panel stands. Hanging off the press that asked for it (a popover on a desktop, a sheet on a phone), so
     the link is made beside the file it is for and nothing else on screen is dimmed; centred, as a dialog, when nothing on
     screen is left to point at (a menu that has closed, an extension, a link changed from the Shared links list). What it
     holds and its answers are the same in both. -->
<script setup lang="ts">
import { Modal, ResponsiveOverlay } from "@intentic/ui";
import { onMounted, ref, useTemplateRef, type VNode, watch } from "vue";

const { anchor, header } = defineProps<{
    /** The press it hangs off; none centres it. */
    anchor: HTMLElement | undefined;
    /** What is being shared ("Share file"), as the dialog's and the phone sheet's title. A popover has none: its button says it. */
    header: string;
}>();
const emit = defineEmits<{ close: [] }>();
// The buttons are a popover's small ones, or a dialog's footer's own size.
defineSlots<{ default(): VNode[]; actions(props: { readonly small: boolean }): VNode[] }>();

// Opened once it is mounted, as a popover places itself only on the change to open; put away, the host unmounts it.
const open = ref(false);
onMounted(() => {
    open.value = true;
});
watch(open, (now, was) => {
    if (was && !now) {
        emit(`close`);
    }
});

// The keyboard follows the press in, onto the panel's step, so Enter straight after Share makes the link; and onto the next
// step when the one it was on goes (Create link turning into Done, in a popover or a dialog alike), since the press that
// held it leaves the keyboard on the page's body. A dialog opens where the Modal puts the keyboard, so only a popover's
// step is taken on opening.
const actions = useTemplateRef<HTMLElement>(`actions`);
const footer = useTemplateRef<HTMLElement>(`footer`);
const focusStep = (): void => {
    [...((actions.value ?? footer.value)?.querySelectorAll<HTMLButtonElement>(`button`) ?? [])].at(-1)?.focus({ preventScroll: true });
};
watch(actions, focusStep, { flush: `post` });
defineExpose({
    /** Puts the keyboard on the panel's step, when what held it has gone. */
    refocus: (): void => {
        const doc = (actions.value ?? footer.value)?.ownerDocument;
        if (doc !== undefined && (doc.activeElement === null || doc.activeElement === doc.body)) {
            focusStep();
        }
    },
});
</script>

<template>
    <ResponsiveOverlay v-if="anchor" v-model="open" :anchor="anchor" :header="header" side="bottom" cross="end" panel-class="w-pop" padded>
        <div class="flex flex-col gap-4">
            <slot />
            <div ref="actions" class="flex items-center justify-end gap-2 border-t border-line-subtle pt-3">
                <slot name="actions" :small="true" />
            </div>
        </div>
    </ResponsiveOverlay>
    <Modal v-else v-model:open="open" size="sm" :header="header">
        <slot />
        <template #footer>
            <div ref="footer" class="contents">
                <slot name="actions" :small="false" />
            </div>
        </template>
    </Modal>
</template>
