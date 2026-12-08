<script setup lang="ts">
import { AnchoredOverlay, Icon, toneTint, useHoverIntent } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, ref } from "vue";
import { computerAgents } from "../../../../client/sandbox/useDaemonRoutes";
import ComputerSandboxPitch from "./ComputerSandboxPitch.vue";
import { SANDBOX_PITCH } from "./sandboxPitch";

/* "THIS COMPUTER · NOT SANDBOXED", by the composer of a conversation with an agent that runs on this computer itself
   (local/agents/). The chat there is the sandbox's own, row for row, so the one thing that differs has to be said by
   the chat itself, always, not once on a screen the reader has since closed: nothing contains this agent. Its words are
   its own text, never a hover's, in the warning ink a sandbox's chat never wears at rest. Once, under the box the next
   message is written in: until 2026-11-25 it stood in the header too, where it crowded the docked chat's title in a
   column of a chat's width. Draws nothing in a sandbox.
   (2026-12-08) What it means, and the way out of it, open from the chip itself (ComputerSandboxPitch.vue): a pointer that
   stays raises a small card, a press or a tap opens it too, and its gold button makes the reader's first sandbox. It took
   over from the consent screen that used to say this at length before the first turn, which the owner removed as a
   step a new reader bounced on. */

const t = useT();
// The window's way to a sandbox (sandboxPitch.ts); without one the chip is the words alone.
const pitched = inject(SANDBOX_PITCH, undefined) !== undefined;

// Opens for a pointer that stays and waits for one that overshoots onto the card (CardStamps.vue does the same).
const anchor = ref<HTMLElement>();
const hover = useHoverIntent({ open: 250, close: 200, warm: 300 });
const open = computed({
    get: () => hover.shown.value,
    set: (value: boolean) => (value ? hover.show() : hover.hide()),
});
const onEnter = (event: PointerEvent): void => {
    if (event.pointerType === `mouse`) {
        hover.enter();
    }
};
const onLeave = (event: PointerEvent): void => {
    if (event.pointerType === `mouse`) {
        hover.leave();
    }
};
</script>

<template>
    <template v-if="computerAgents">
        <button
            ref="anchor"
            type="button"
            class="ui-chip ui-chip-sm shrink-0 font-medium text-warning"
            :class="toneTint(`warning`, `soft`)"
            :aria-haspopup="pitched ? `dialog` : undefined"
            :aria-expanded="pitched ? open : undefined"
            data-computer-badge
            @pointerenter="onEnter"
            @pointerleave="onLeave"
            @click="open = !open"
        >
            <Icon name="exclamation-triangle" class="text-2xs" />
            <span>{{ t(`chat.computer.badge`) }}</span>
        </button>
        <AnchoredOverlay v-if="pitched" v-model="open" :anchor="anchor" side="top" cross="end" :restore-focus="false">
            <ComputerSandboxPitch @pointerenter="hover.cancel()" @pointerleave="onLeave" @done="open = false" />
        </AnchoredOverlay>
    </template>
</template>
