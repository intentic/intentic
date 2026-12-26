<!-- "Leave without saving?", for a form holding what is kept nowhere (a password, a key, a token): drawn inside the form, silent
     until somebody is about to leave it with something in it, by any way out (composables/leaveAsk.ts says which). -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { takeStepBack, useLeaveHolder } from "../../composables/leaveAsk.js";
import { overlayBackSettled, useBackDismiss } from "../../composables/useBackDismiss.js";
import { useDevice } from "../../composables/useDevice.js";
import { useT } from "../../i18n/index.js";
import ConfirmDialog from "./ConfirmDialog.vue";

const { when } = defineProps<{
    /** Whether the form holds something typed that is saved nowhere. */
    when: boolean;
}>();
/** They leave: what was typed is theirs to throw away, so the form empties itself. */
const emit = defineEmits<{ leave: [] }>();

const t = useT();
const { mobile } = useDevice();

// Answered with yes: not asked again for the same words, where the form stands on after it (the app closed the page over it).
const waived = ref(false);
watch(
    () => when,
    (holds) => {
        if (!holds) {
            waived.value = false;
        }
    },
    { flush: `sync` },
);
const holds = computed(() => when && !waived.value);

const open = ref(false);
let asked: { readonly said: Promise<boolean>; readonly say: (leaving: boolean) => void } | undefined;
const ask = (): Promise<boolean> => {
    if (asked === undefined) {
        const { promise, resolve } = Promise.withResolvers<boolean>();
        asked = { said: promise, say: resolve };
        open.value = true;
    }
    return asked.said;
};
const drop = (): void => {
    waived.value = true;
    emit(`leave`);
};
const settled = async (): Promise<void> => {
    await nextTick();
    await overlayBackSettled();
};
const answer = async (leaving: boolean): Promise<void> => {
    if (!open.value) {
        return;
    }
    open.value = false;
    // One entry of history given back at a time: the question's own, then the form's, then whatever the answer was for.
    await settled();
    if (leaving) {
        // allow(view-lifetime): it writes nothing, only empties the form, and a form gone by now took its words with it
        drop();
        await settled();
    }
    asked?.say(leaving);
    asked = undefined;
};
// Gone with its form: nothing left to lose, and nobody to wait for.
onBeforeUnmount(() => asked?.say(true));

const inPage = useLeaveHolder({ holds: () => holds.value, ask, asking: () => open.value, drop });

// On a phone Back asks too: in the page itself, since a dialog or a sheet holds the entry for what stands in it.
const held = computed({
    get: () => inPage && mobile.value && holds.value,
    set: (up) => {
        if (!up) {
            void ask().then((leaving) => {
                if (leaving) {
                    takeStepBack();
                }
            });
        }
    },
});
useBackDismiss(held, () => holds.value);
</script>

<template>
    <ConfirmDialog
        :open="open"
        :header="t(`ui.leaveAsk.title`)"
        :description="t(`ui.leaveAsk.lost`)"
        :confirm-label="t(`ui.leaveAsk.leave`)"
        @confirm="answer(true)"
        @cancel="answer(false)"
    />
</template>
