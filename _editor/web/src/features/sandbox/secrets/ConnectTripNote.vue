<script setup lang="ts">
import { StatusBadge, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { ConnectTripNote } from "./connectFlowNotes";

// The signs a sign-in's provider page will show (connectFlowNotes.ts), as tags after "You'll see": the words as the
// page shows them, recognisable there at a glance, then what they mean here. A warning the provider puts up wears the
// warning tone and its mark, so the reader knows it is the one they will meet; its way to another provider follows it.
// A labelled section with a sentence per sign read as a notice to skip.

const t = useT();

const { note } = defineProps<{ note: ConnectTripNote }>();
const emit = defineEmits<{ elsewhere: [] }>();
</script>

<template>
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
        <span class="text-muted">{{ t(`sandbox.connectFlow.whatYoullSee`) }}</span>
        <!-- Wrapped rather than cut where a sign is wider than a narrow pane. -->
        <StatusBadge v-for="sign in note.signs" :key="sign.shows" :variant="sign.warning ? `warning` : `neutral`" class="whitespace-normal">
            <span class="font-medium">{{ sign.shows }}</span> <span class="opacity-75">· {{ sign.means }}</span>
        </StatusBadge>
        <button v-if="note.offerElsewhere" type="button" :class="ui.textButton({ tone: `subtle`, size: `xs` })" @click="emit(`elsewhere`)">
            {{ t(`sandbox.connectFlow.useAnotherProvider`) }}
        </button>
    </div>
</template>
