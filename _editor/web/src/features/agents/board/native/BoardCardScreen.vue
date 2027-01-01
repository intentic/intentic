<!-- One card of the board that is no agent's, opened on a screen of its own (`/cards/<card>`): where the Android app's board leads
     from a card it draws (nativeCards.ts names them), which holds its rest and these its whole: a list's pace, all of tonight's
     findings, a post's words. The web opens the same cards where they stand. A row that is another view's leads on to it. -->
<script setup lang="ts">
import { EmptyState, Page, PageHeader, SurfaceGround, useNow } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { z } from "zod";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import { AHEAD, SETTLED } from "../../../asks/answeredAsks";
import AskCard from "../../../asks/AskCard.vue";
import { useBoardAsks } from "../../../asks/useBoardAsks";
import GettingStartedList from "../../../gettingStarted/GettingStartedList.vue";
import { useGettingStarted } from "../../../gettingStarted/useGettingStarted";
import { useBoardFindings } from "../../../inbox/useOwedFindings";
import AheadCard from "../batches/AheadCard.vue";
import BacklogAskCard from "../batches/BacklogAskCard.vue";
import BacklogCard from "../batches/BacklogCard.vue";
import FindingsCard from "../batches/FindingsCard.vue";
import ScheduledCard from "../batches/ScheduledCard.vue";
import SettledRows from "../batches/SettledRows.vue";
import HeldWakeCard from "../cards/HeldWakeCard.vue";
import { useBoardBatches } from "../view/boardBatches";
import { CAN_WAIT, GETTING_STARTED, OWED, SCHEDULED, TONIGHT } from "./nativeCards";

const t = useT();
const route = useRoute();
const router = useRouter();
const words = useVocabulary();
const now = useNow(true, 30_000);
const agents = useAgents();
const whole = { archive: () => false, filter: { active: ref(false), needle: ref(``), matchCase: ref(false) } };
const { asks, owed, wait, asking, running, waiting, findings, scheduled, ahead, settled: done } = useBoardBatches(ref(false), useBoardAsks(whole), useBoardFindings(whole));

// A repeated or missing id names nothing.
const word = z.string().catch(``);
const card = computed(() => word.parse(route.params[`card`]));
const row = computed(() => word.parse(route.query[`row`]));
const under = (kind: string): string | undefined => (card.value.startsWith(`${kind}:`) ? card.value.slice(kind.length + 1) : undefined);

const held = computed(() => agents.heldWakes.value.find(({ id }) => id === under(`held`)));
const ask = computed(() => asks.value.find(({ key }) => key === under(`ask`)));
const list = computed(() => [...running.value, ...waiting.value].find(({ id }) => id === under(`list`)));
const listAsks = computed(() => asking.value.find(({ id }) => id === under(`list-asks`)));
const release = async (verb: `approve` | `reject`): Promise<void> => {
    if (held.value !== undefined) {
        await agents.releaseHeld(held.value.id, verb).catch(() => agents.refresh());
        router.back();
    }
};

// A finding is read on its source's own board. This page is then only the way there, so coming back to it goes on back.
const finding = computed(() => (card.value === OWED || card.value === CAN_WAIT ? [...owed.value, ...wait.value].find(({ key }) => key === row.value) : undefined));
const LED_ON = `ledOn`;
const ledOn = z.object({ [LED_ON]: z.literal(true) }).safeParse(globalThis.history?.state).success;
if (ledOn) {
    router.back();
}
watch(
    finding,
    (found) => {
        if (found !== undefined && !ledOn) {
            globalThis.history?.replaceState({ ...globalThis.history.state, [LED_ON]: true }, ``);
            found.source.open(found.finding.id);
        }
    },
    { immediate: true },
);

const tour = useGettingStarted();
const toured = computed(() => card.value === GETTING_STARTED && tour.visible.value);

// What came of a person's yes: every one of its kind, with the row it was opened by open.
const answered = computed(() => (card.value === AHEAD ? ahead.value : card.value === SETTLED ? done.value : []));

const drawn = computed(
    () =>
        held.value ??
        ask.value ??
        list.value ??
        listAsks.value ??
        finding.value ??
        (card.value === TONIGHT ? findings.value : undefined) ??
        (card.value === SCHEDULED ? scheduled.value[0] : undefined) ??
        answered.value[0],
);
// What a list reads or an extension says is on its way for a moment after the page opens: nothing is gone until then.
const SETTLE_MS = 4_000;
const settled = ref(false);
setTimeout(() => (settled.value = true), SETTLE_MS);
</script>

<template>
    <Page>
        <PageHeader :title="card === GETTING_STARTED ? t(`gettingStarted.panel.title`) : words.agents" />
        <div v-if="toured" class="ui-card overflow-hidden p-0">
            <SurfaceGround><GettingStartedList fill /></SurfaceGround>
        </div>
        <HeldWakeCard v-else-if="held" :entry="held" @approve="release(`approve`)" @reject="release(`reject`)" />
        <AskCard v-else-if="ask" :ask="ask" :now="now" alone />
        <BacklogAskCard v-else-if="listAsks" :backlog="listAsks" alone />
        <BacklogCard v-else-if="list" :backlog="list" row :now="now" alone class="board-plate" />
        <FindingsCard v-else-if="card === TONIGHT && findings" :findings="findings" :now="now" alone class="board-plate" />
        <ScheduledCard v-else-if="card === SCHEDULED && scheduled.length > 0" :runs="scheduled" :now="now" alone class="board-plate" />
        <AheadCard v-else-if="card === AHEAD && answered.length > 0" :rows="answered" :now="now" :row="row" alone class="board-plate" />
        <div v-else-if="card === SETTLED && answered.length > 0" class="board-plate"><SettledRows :rows="answered" :now="now" :row="row" /></div>
        <EmptyState v-else-if="settled && drawn === undefined && !toured" size="page" icon="check-circle" :title="t(`needs.card.gone`)" />
    </Page>
</template>
