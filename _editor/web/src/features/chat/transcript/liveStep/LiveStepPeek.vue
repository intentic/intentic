<!-- The step a live turn is on, whole: what the status line under the transcript cuts to one row (useLiveStepPeek says when it shows). -->
<script setup lang="ts">
import { CopyButton, ResponsiveOverlay } from "@intentic/ui";
import ChatCommandLines from "../../tools/shell/ChatCommandLines.vue";
import type { LiveStepPeek } from "./useLiveStepPeek";

const { peek } = defineProps<{ peek: LiveStepPeek }>();
const { open, anchor, held } = peek;
</script>

<template>
    <ResponsiveOverlay v-model="open" :anchor="anchor" :header="held?.tool" panel-class="w-max max-w-[min(40rem,calc(100vw-2rem))]">
        <div
            v-if="held"
            data-live-step
            class="flex min-h-0 items-start gap-1 text-left"
            @pointerenter="peek.enterCard"
            @pointerleave="peek.leaveCard"
        >
            <div class="max-h-80 min-w-0 flex-1 overflow-y-auto overscroll-contain py-2.5 pl-3" @pointerdown="peek.keep">
                <ChatCommandLines v-if="held.shell" :cwd="held.shell.cwd" :rows="held.shell.rows" />
                <p v-else class="font-mono text-2xs leading-relaxed break-all whitespace-pre-wrap text-muted">{{ held.target }}</p>
            </div>
            <CopyButton :text="held.target" class="m-1 shrink-0" />
        </div>
    </ResponsiveOverlay>
</template>
