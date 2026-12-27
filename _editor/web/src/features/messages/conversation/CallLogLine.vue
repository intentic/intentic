<!-- A call the two had, or one nobody took, as a line of their conversation: on its caller's side, with the way to call again where nobody talked. -->
<script setup lang="ts">
import { Icon, tonePlate, ui } from "@intentic/ui";
import { formatClock, formatDateTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { mayCall, startCall, useCalls } from "../../../models/calls/useCalls";
import { callLogWords } from "../../../models/messages/callLog";
import type { ChatPartner, TimelineEntry } from "../../../models/messages/conversations";

const { entry, partner } = defineProps<{ entry: Extract<TimelineEntry, { kind: `call` }>; partner: ChatPartner }>();
const t = useT();
const { served, current } = useCalls();
const told = computed(() => callLogWords(entry.log, entry.direction, t));
const callable = computed(() => told.value.again && served.value && current.value === undefined && mayCall(partner.contact));
</script>

<template>
    <div class="flex min-h-7 items-center gap-3 text-xs" :class="entry.direction === `out` ? `flex-row-reverse` : ``" :data-call-log="entry.log.outcome">
        <span class="flex size-7 shrink-0 items-center justify-center rounded-full" :class="told.missed ? tonePlate(`danger`) : `bg-content/6 text-muted`">
            <Icon :name="entry.log.video ? `video` : `phone`" class="text-xs" />
        </span>
        <p class="flex min-w-0 items-baseline gap-2">
            <span class="truncate font-medium" :class="told.missed ? `text-danger` : `text-content`">{{ told.words }}</span>
            <span v-if="told.lasted !== undefined" class="shrink-0 text-muted tabular-nums">{{ told.lasted }}</span>
            <time class="shrink-0 text-2xs text-subtle tabular-nums" :title="formatDateTime(entry.at)">{{ formatClock(entry.at) }}</time>
        </p>
        <button v-if="callable" type="button" :class="ui.textButton({ size: `xs` })" data-call-again @click="startCall([partner.id], entry.log.video)">
            {{ entry.direction === `in` ? t(`calls.back`) : t(`calls.again`) }}
        </button>
    </div>
</template>
