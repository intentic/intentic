<!-- Tonight's agents (sandbox-contract schemas/findings.ts): what was found through the day, a draft each, with a press that
     leaves one out, and when they start. Up next, a row that opens to all of them. -->
<script setup lang="ts">
import type { Findings, FindingsStart } from "@intentic/sandbox-contract/schemas/findings";
import { Button, Fold, Icon, ui } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { formatAge } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { DRAFTS_AT_REST, findingDraft } from "../../../../models/fleet/batches/upcoming";
import { leaveFinding, startFindingsNow, timeFindings } from "../../../../models/fleet/batches/useFindings";
import FindingsTime from "../../../../parts/fleet/FindingsTime.vue";
import type { CardFit } from "../view/boardGrid";
import BatchHead from "./BatchHead.vue";
import { BATCH_PRESS } from "./batchPress";
import DraftList from "./DraftList.vue";
import { useStandingWords } from "./standingWords";

const { findings, fit = `full`, now, alone = false } = defineProps<{ findings: Findings; fit?: CardFit; now: number; alone?: boolean }>();

const t = useT();
const { can } = useAccess();
const sets = computed(() => can(`findings.leave`));
const { goesAt } = useStandingWords();

const whole = computed(() => fit === `full` || fit === `compact`);
// Alone on a page of its own (native/BoardCardScreen.vue) it stands open.
const opened = ref(alone);
const starting = computed(() => findings.waiting.filter(({ left }) => !left).length);
const words = computed(() => {
    if (starting.value === 0) {
        return t(`agents.batches.allLeftOut`);
    }
    return findings.nextAt === undefined ? t(`agents.batches.soon`) : goesAt(findings.nextAt, now);
});

// At rest only what does start: one left out is a line among them once the row is open, where it can be taken back in.
const listed = computed(() => (opened.value ? findings.waiting : findings.waiting.filter(({ left }) => !left).slice(0, DRAFTS_AT_REST)));
const drafts = computed(() => listed.value.map((one) => ({ ...findingDraft(one), out: one.left, end: formatAge(one.since) })));
const unlisted = computed(() => (opened.value ? 0 : findings.waiting.length - listed.value.length));
const lists = computed(() => whole.value && (opened.value || drafts.value.length > 0));

const refused = ref<string | undefined>(undefined);
const press = async (done: Promise<void>): Promise<void> => {
    refused.value = undefined;
    try {
        await done;
    } catch (error) {
        refused.value = messageOr(error, t(`agents.batches.notSet`));
    }
};
const time = (start: FindingsStart): Promise<void> => press(timeFindings(start));
</script>

<template>
    <Fold
        v-model:open="opened"
        class="w-full text-left"
        :folds="whole"
        :head="BATCH_PRESS"
        :body="lists ? `flex min-w-0 flex-col gap-2 pb-2 pl-10 pr-3` : ``"
        :drawn="drafts.length"
        data-fit-unit
        role="group"
        :aria-label="t(`agents.batches.findings`)"
    >
        <template #head>
            <BatchHead icon="moon" :title="t(`agents.batches.findingsCount`, { count: starting }, starting)" :words="words" :row="whole" :fit="fit" />
        </template>
        <template v-if="lists">
            <DraftList :drafts="drafts" :more="unlisted" @more="opened = true">
                <template v-if="sets && opened" #end="{ draft: { id, title, out } }">
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `xs` }, `shrink-0`)"
                        :aria-label="out ? t(`agents.batches.takeBack`, { title }) : t(`agents.batches.leaveOut`, { title })"
                        v-tooltip.top="out ? t(`agents.batches.takeBackShort`) : t(`agents.batches.leaveOutShort`)"
                        @click="press(leaveFinding(id, !out))"
                    >
                        <Icon :name="out ? `undo` : `times`" class="text-2xs" />
                    </button>
                </template>
            </DraftList>
            <p v-if="refused !== undefined" class="select-text text-2xs text-warning" role="alert">{{ refused }}</p>
            <div v-if="sets && opened" class="-ml-1.5 flex flex-wrap items-center justify-between gap-2">
                <FindingsTime :start="findings.start" @set="time" />
                <Button v-if="starting > 0" size="small" tier="boring" thumb @click="press(startFindingsNow())">{{ t(`agents.batches.startNow`) }}</Button>
            </div>
        </template>
    </Fold>
</template>
