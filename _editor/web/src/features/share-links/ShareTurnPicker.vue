<!-- Which turns of a conversation a share carries: every turn by its prompt's first words, all ticked to begin with, the
     all-box ruled off above them (BringBackReview's list). Shift-press ticks or unticks every turn between two presses.
     This dialog is the only place a conversation is cut: the chat itself never shows a box (2026-12-15, the owner: the
     picking is for the one who goes to share, not something to show at all times). A conversation of one turn, or a
     sandbox that cannot list them, draws nothing, and the share carries the whole conversation as it always did. -->
<script setup lang="ts">
import type { ShareTurnList } from "@intentic/sandbox-contract/schemas/share";
import { formatClock, formatDayMonthTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import Checkbox from "primevue/checkbox";
import { computed, ref } from "vue";
import { useSandboxScope } from "../../client/sandbox/scope/useSandboxScope";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { pickedSet, tick, tickAll } from "../../models/share-links/shareTurns";

const t = useT();
const scope = useSandboxScope();

const { conversationId, invalid = false } = defineProps<{
    conversationId: string;
    /** Pressed with none ticked. */
    invalid?: boolean;
}>();
/** The turns ticked, by the row each opens with; undefined while every one is. */
const picked = defineModel<readonly string[] | undefined>({ required: true });

// Read when the dialog opens, never kept: the conversation may have moved on since it was last shared.
const { query } = useSandboxQuery<ShareTurnList>({
    queryKey: scope.key(`share.turns`, { id: conversationId }),
    queryFn: () => scope.rpc.share.turns({ id: conversationId }),
    staleTime: 0,
    retry: false,
});
const turns = computed(() => query.data.value?.turns ?? []);
const offered = computed(() => turns.value.length > 1);
const ticked = computed(() => pickedSet(turns.value, picked.value));
const all = computed(() => picked.value === undefined);

// The box pressed last, which a Shift press runs from; read off the press before the box reports its new value.
const last = ref<number>();
const shift = ref(false);
const press = (index: number, on: boolean): void => {
    picked.value = tick(turns.value, picked.value, index, on, shift.value ? last.value : undefined);
    last.value = index;
};
const pressAll = (on: boolean): void => {
    picked.value = tickAll(turns.value, on);
    last.value = undefined;
};

// A turn of today by its clock, an older one with its day.
const today = new Date().toDateString();
const when = (at: number | undefined): string =>
    at === undefined ? `` : new Date(at).toDateString() === today ? formatClock(at) : formatDayMonthTime(at);
</script>

<template>
    <div v-if="query.isPending.value" class="flex flex-col gap-1.5" aria-hidden="true">
        <span v-for="row in 3" :key="row" class="skeleton block h-5 rounded" />
    </div>
    <div v-else-if="offered" class="flex flex-col">
        <label class="flex items-center gap-2 border-b border-line pb-1.5 text-xs text-muted">
            <Checkbox
                :model-value="all"
                :indeterminate="!all && ticked.size > 0"
                binary
                size="small"
                :invalid="invalid"
                @update:model-value="pressAll($event === true)"
            />
            <span v-if="all">{{ t(`shareLinks.shareLinkForm.allTurns`, { count: turns.length }, turns.length) }}</span>
            <span v-else>{{ t(`shareLinks.shareLinkForm.someTurns`, { n: ticked.size, count: turns.length }) }}</span>
        </label>
        <ul class="max-h-56 overflow-auto py-1">
            <li v-for="(turn, index) in turns" :key="turn.id">
                <!-- Shift is read as the press begins: the click a label hands its box on to says nothing of the keys held. -->
                <label
                    class="flex min-w-0 items-center gap-2 py-0.5 select-none"
                    @pointerdown.capture="shift = $event.shiftKey"
                    @keydown.capture="shift = $event.shiftKey"
                >
                    <Checkbox
                        class="ui-checkbox-quiet"
                        :model-value="ticked.has(turn.id)"
                        binary
                        size="small"
                        @update:model-value="press(index, $event === true)"
                    />
                    <span class="min-w-0 flex-1 truncate text-xs" :class="ticked.has(turn.id) ? `text-content` : `text-subtle`" :title="turn.text">{{
                        turn.text || t(`shareLinks.shareLinkForm.picturesOnly`)
                    }}</span>
                    <span class="shrink-0 text-2xs text-subtle tabular-nums">{{ when(turn.at) }}</span>
                </label>
            </li>
        </ul>
        <span v-if="invalid" class="ui-field-error">{{ t(`shareLinks.shareLinkForm.pickATurn`) }}</span>
    </div>
</template>
