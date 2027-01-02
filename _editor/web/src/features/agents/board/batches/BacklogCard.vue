<!-- A list worked through in batches (sandbox-contract schemas/backlogs.ts): how far it is, what it does next, and the pace its
     reader sets. In Active under Working while a batch runs, a card that folds: its bar and counts stay on it either way, and
     the items it is on and its pace settings stand behind its head (a fold the reader keeps). Up next otherwise, a row over
     the next few items as drafts, that opens to the pace and more of them. -->
<script setup lang="ts">
import type { BacklogPace, BacklogSummary } from "@intentic/sandbox-contract/schemas/backlogs";
import { Fold, Picker, SegmentedControl, ui } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { removeStoredValue, settingKeys, storedValue, storeValue } from "@intentic/ui/storage";
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { here, page } from "../../../../lib/routes/links";
import { sandboxNow } from "../../../../models/agent-status/sandboxClock";
import { leftOf, paceOf, standingOf } from "../../../../models/fleet/batches/backlogStanding";
import { DRAFTS_AT_REST, DRAFTS_STEP, itemDraft } from "../../../../models/fleet/batches/upcoming";
import { setBacklogPace, useBacklogNext } from "../../../../models/fleet/batches/useBacklogs";
import { useStandingWords } from "./standingWords";
import type { CardFit } from "../view/boardGrid";
import BacklogEnd from "./BacklogEnd.vue";
import BatchHead from "./BatchHead.vue";
import { BATCH_PRESS } from "./batchPress";
import DraftList from "./DraftList.vue";

const { backlog, row = false, fit = `full`, now, alone = false } = defineProps<{ backlog: BacklogSummary; row?: boolean; fit?: CardFit; now: number; alone?: boolean }>();
const emit = defineEmits<{ open: [conversationId: string] }>();

const t = useT();
const { can } = useAccess();
const sets = computed(() => can(`backlogs.pace`));

const standing = computed(() => standingOf(backlog, sandboxNow(now)));
const { standingWords } = useStandingWords();
// FOLD KEYS BY SANDBOX AND LIST (2027-01-02): a running batch's card starts shut so it never pushes the turns under way down
// the lane, and the one the reader opens stays open on later visits. Up next's rows keep their own at-rest three drafts.
const openKeyOf = settingKeys(`intentic.board.backlogOpen.`);
const foldKey = openKeyOf(`${activeSandboxId.value ?? ``}:${backlog.id}`);
// Alone on a page of its own (native/BoardCardScreen.vue) it stands open.
const opened = ref(row ? alone : storedValue(foldKey) === `open`);
watch(opened, (open) => {
    if (row || alone) {
        return;
    }
    if (open) {
        storeValue(foldKey, `open`);
    } else {
        removeStoredValue(foldKey);
    }
});
const whole = computed(() => fit === `full` || fit === `compact`);
// On a page of its own its chat is another page, so what leads there is a link; on the board the chat opens beside it.
const chat = computed(() => (alone && backlog.conversationId !== undefined ? here(page.agent(backlog.conversationId)) : undefined));

const left = computed(() => leftOf(backlog));

// The most one read of a list answers.
const ITEMS_READ = 500;
// The items it takes next, in the order it takes them. The daemon lists last what the pace does not reach, and `left` leaves
// that out.
const room = ref(DRAFTS_STEP);
const shown = computed(() => (row && whole.value ? Math.min(opened.value ? room.value : DRAFTS_AT_REST, left.value, ITEMS_READ) : 0));
const { next } = useBacklogNext(
    () => backlog.id,
    () => shown.value,
);
const drafts = computed(() => next.value.slice(0, shown.value).map(itemDraft));
const more = (): void => {
    if (opened.value) {
        room.value += DRAFTS_STEP;
    }
    opened.value = true;
};
const batch = computed(() => backlog.batchNow.map((item) => ({ ...itemDraft(item), state: item.state })));
const parts = computed(() =>
    [
        { key: `done`, count: backlog.counts.done, ink: `bg-success`, label: t(`agents.batches.done`, { count: backlog.counts.done }) },
        { key: `ask`, count: backlog.counts.ask, ink: `bg-warning`, label: t(`agents.batches.ask`, { count: backlog.counts.ask }, backlog.counts.ask) },
        { key: `nothing`, count: backlog.counts.nothing, ink: `bg-content/45`, label: t(`agents.batches.nothing`, { count: backlog.counts.nothing }) },
        { key: `left`, count: left.value + backlog.counts.working, ink: `bg-content/15`, label: t(`agents.batches.left`, { count: left.value + backlog.counts.working }) },
    ].filter(({ count }) => count > 0),
);

const EVERY = `*`;
const total = computed(() => backlog.groups.reduce((sum, { waiting }) => sum + waiting, 0));
const sources = computed(() => [
    { value: EVERY, label: t(`agents.batches.everySource`), description: String(total.value) },
    ...backlog.groups.map(({ name, waiting }) => ({ value: name, label: name, description: String(waiting) })),
]);
const paces = computed(() => [
    { value: `off` as const, label: t(`agents.batches.off`) },
    { value: `daily` as const, label: t(`agents.batches.daily`) },
    { value: `going` as const, label: t(`agents.batches.going`) },
]);

const refused = ref<string | undefined>(undefined);
const set = async (pace: BacklogPace, group?: string | null): Promise<void> => {
    refused.value = undefined;
    try {
        await setBacklogPace(backlog.id, pace, group);
    } catch (error) {
        refused.value = messageOr(error, t(`agents.batches.notSet`));
    }
};
const kind = computed({ get: () => backlog.pace.kind, set: (next) => void set(paceOf(next, backlog.pace)) });
const source = computed({ get: () => backlog.group ?? EVERY, set: (next) => void set(backlog.pace, next === EVERY ? null : next) });
</script>

<template>
    <Fold
        v-model:open="opened"
        :data-fold-open="!row && whole ? opened : undefined"
        class="w-full text-left"
        :class="row ? `` : `board-plate sheet-ground ${whole ? `px-4 py-3.5` : `p-2`}`"
        :folds="whole"
        :head="row ? BATCH_PRESS : `gap-2.5 rounded-lg`"
        :body="`flex min-w-0 flex-col ${!row && whole ? `mt-2 gap-2.5` : ``}`"
        :drawn="drafts.length"
        data-fit-unit
        role="group"
        :aria-label="backlog.title"
    >
        <template #head>
            <BatchHead
                icon="list-check"
                :title="backlog.title"
                :words="standingWords(standing, now)"
                :spin="standing.kind === `running`"
                :row="row && whole"
                :fit="fit"
                :links="!whole && backlog.conversationId !== undefined"
                :to="chat"
                @press="backlog.conversationId !== undefined && emit(`open`, backlog.conversationId)"
            />
        </template>
        <!-- A running card's progress stays in sight folded or not; Fold slides the rows it uncovers under it. -->
        <div v-if="!row && whole" class="flex min-w-0 flex-col gap-2.5 pl-7">
            <div class="flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
                <span v-for="part in parts" :key="part.key" class="min-w-1 rounded-full transition-[flex-grow] duration-500 motion-reduce:transition-none" :class="part.ink" :style="{ flex: `${part.count} 1 0` }" />
            </div>
            <p class="flex flex-wrap gap-x-3 gap-y-1 text-2xs tabular-nums text-muted">
                <span v-for="part in parts" :key="part.key" class="flex items-center gap-1.5"><span class="size-1.5 rounded-full" :class="part.ink" aria-hidden="true" />{{ part.label }}</span>
            </p>
            <p v-if="refused ?? backlog.trouble" class="select-text break-words text-2xs text-warning" :role="refused === undefined ? undefined : `alert`">{{ refused ?? backlog.trouble }}</p>
        </div>
        <div v-if="whole && opened" class="flex min-w-0 flex-col gap-2.5" :class="row ? `px-3 pb-3 pt-1 pl-10` : `pl-7`">
            <DraftList v-if="!row && batch.length > 0" :drafts="batch" />
            <template v-if="row">
                <div class="flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
                    <span v-for="part in parts" :key="part.key" class="min-w-1 rounded-full transition-[flex-grow] duration-500 motion-reduce:transition-none" :class="part.ink" :style="{ flex: `${part.count} 1 0` }" />
                </div>
                <p class="flex flex-wrap gap-x-3 gap-y-1 text-2xs tabular-nums text-muted">
                    <span v-for="part in parts" :key="part.key" class="flex items-center gap-1.5"><span class="size-1.5 rounded-full" :class="part.ink" aria-hidden="true" />{{ part.label }}</span>
                </p>
                <p v-if="refused ?? backlog.trouble" class="select-text break-words text-2xs text-warning" :role="refused === undefined ? undefined : `alert`">{{ refused ?? backlog.trouble }}</p>
            </template>
            <div v-if="sets" class="-ml-1 flex flex-wrap items-center gap-x-1.5 gap-y-2">
                <SegmentedControl v-model="kind" :options="paces" size="xs" :aria-label="t(`agents.batches.pace`)" />
                <Picker v-if="backlog.groups.length > 1" v-model="source" :options="sources" variant="ghost" :aria-label="t(`agents.batches.source`)" class="min-w-0 max-w-full" />
                <BacklogEnd v-if="backlog.pace.kind !== `off`" :backlog="backlog" @set="(pace) => set(pace)" />
            </div>
            <RouterLink v-if="row && chat !== undefined" :to="chat" :class="ui.textButton({ size: `xs` })">{{ t(`agents.batches.lastBatch`) }}</RouterLink>
            <button v-else-if="backlog.conversationId !== undefined" type="button" :class="ui.textButton({ size: `xs` })" @click="emit(`open`, backlog.conversationId)">
                {{ t(`agents.batches.lastBatch`) }}
            </button>
        </div>
        <DraftList v-if="row && whole && drafts.length > 0" class="pb-2 pl-10 pr-3" :drafts="drafts" :more="shown < ITEMS_READ ? left - drafts.length : 0" @more="more" />
    </Fold>
</template>
