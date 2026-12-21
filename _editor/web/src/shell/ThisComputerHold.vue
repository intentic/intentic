<!-- WHAT STANDS BESIDE THE RAIL WHILE THE READER IS ON THEIR WAY TO THIS COMPUTER (models/home/thisComputerAway.ts): the
     page and the chat column covered from the press, so This computer lit on the rail never stands beside a sandbox's
     view. It says This computer is on its way only while this page is still the one on screen, and only after a moment,
     so a swap that comes at once shows no words. Once This computer has been drawn in this page's place it is bare, since
     a page back on screen is on its way to whatever brought it back. A press on it is the reader staying here (the
     model's `back`), and takes it away. Placed in the shell's grid (ShellDesktop.vue): every column after the rail's, in
     the last row. -->
<script setup lang="ts">
import { EmptyState, REVEAL_DELAY_MS } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { leavingForThisComputer } from "../models/home/thisComputerAway";

const t = useT();
const wordsAfter = { animationDelay: `${REVEAL_DELAY_MS}ms` };
</script>

<template>
    <div
        class="relative z-30 flex min-h-0 min-w-0 bg-canvas [grid-column:2/-1] [grid-row:-2/-1] motion-safe:animate-[ui-fade-in_120ms_ease-out_both]"
        data-this-computer-hold
    >
        <EmptyState
            v-if="leavingForThisComputer"
            size="page"
            icon="spinner"
            spin
            :title="t(`home.openingThisComputer`)"
            role="status"
            class="flex-1 motion-safe:animate-[ui-fade-in_200ms_ease-out_both]"
            :style="wordsAfter"
        />
    </div>
</template>
