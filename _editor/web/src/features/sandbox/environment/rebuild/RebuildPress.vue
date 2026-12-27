<!-- "Rebuild from checkout" as a button, with the rebuild drawn on hover; or, where no computer here holds the checkout,
     the computer it would be and the command to copy. -->
<script setup lang="ts">
import { AnchoredOverlay, Button, Icon, useHoverIntent } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import HostDoor from "../../../../parts/sandbox/door/HostDoor.vue";
import RebuildHint from "./RebuildHint.vue";
import type { PastRebuild } from "./rebuildHistory";
import type { RebuildStep } from "./rebuildSteps";

defineProps<{
    slug: string;
    hostId: string | undefined;
    /** The device list has not answered yet: the button waits, drawn but busy, rather than flickering to a command. */
    reading: boolean;
    recorded: boolean;
    /** The step being asked for, rather than a tool. */
    lit: boolean;
    base: string;
    folder: string;
    command: string;
    steps: readonly RebuildStep[];
    past: PastRebuild | undefined;
}>();
const emit = defineEmits<{ press: [] }>();

const t = useT();

const anchor = ref<HTMLElement>();
// The card opens for a pointer that stays, and waits for one that overshoots; the keyboard opens and closes it at once.
const hover = useHoverIntent({ open: 150, close: 150 });
// The overlay closes itself too (Escape, a press outside), which the clock has to hear.
const open = computed({
    get: () => hover.shown.value,
    set: (shown: boolean) => (shown ? hover.show() : hover.hide()),
});
const onEnter = (event: PointerEvent): void => {
    if (event.pointerType === `mouse`) {
        hover.enter();
    }
};
const onPress = (): void => {
    hover.hide();
    emit(`press`);
};
</script>

<template>
    <template v-if="recorded && hostId !== undefined">
        <HostDoor :slug="slug" :host-id="hostId" :action="t(`sandbox.devRebuild.rebuildCheckout`)" />
        <AnchoredOverlay v-model="open" :anchor="anchor" side="bottom" cross="end">
            <div class="w-96 max-w-[calc(100vw-2rem)] p-4 text-left" @pointerenter="hover.cancel()" @pointerleave="hover.leave()">
                <RebuildHint :steps="steps" :past="past" :folder="folder" :base="base" :command="command" />
            </div>
        </AnchoredOverlay>
        <div ref="anchor" class="inline-flex" @pointerenter="onEnter" @pointerleave="hover.leave()" @focusin="hover.show()" @focusout="hover.hide()">
            <!-- A hammer, not the bolt a swap onto an image that already exists wears: this one builds it first. -->
            <Button :label="t(`sandbox.devRebuild.rebuildCheckout`)" size="small" :tier="lit ? `accent` : `boring`" @click="onPress">
                <template #icon><Icon name="hammer" /></template>
            </Button>
        </div>
    </template>
    <Button v-else-if="reading" :label="t(`sandbox.devRebuild.rebuildCheckout`)" size="small" :tier="lit ? `accent` : `boring`" :loading="true" :disabled="true">
        <template #icon><Icon name="hammer" /></template>
    </Button>
    <HostDoor v-else :slug="slug" :command="command" :action="t(`sandbox.devRebuild.rebuildCheckout`)" :pressing="lit" :unrecorded="!recorded" />
</template>
