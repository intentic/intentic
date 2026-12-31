<!-- What a list's agent asks its reader, all of it on one card in Attention while the next batches go on: each question with a
     yes and a no of its own, or one press for them all. A yes goes first in the next batch, whatever the pace. -->
<script setup lang="ts">
import type { BacklogSummary } from "@intentic/sandbox-contract/schemas/backlogs";
import { Button, Fold, Icon, ui } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { here, page } from "../../../../lib/routes/links";
import { answerBacklog, useBacklogAsks } from "../../../../models/fleet/batches/useBacklogs";
import type { CardFit } from "../view/boardGrid";
import BatchHead from "./BatchHead.vue";

const { backlog, fit = `full`, alone = false } = defineProps<{ backlog: BacklogSummary; fit?: CardFit; alone?: boolean }>();
const emit = defineEmits<{ open: [conversationId: string] }>();

const t = useT();
const { can } = useAccess();
const answers = computed(() => can(`backlogs.answer`));
const { asks } = useBacklogAsks(() => backlog.id);
const whole = computed(() => fit === `full` || fit === `compact`);
// On a page of its own its chat is another page, so what leads there is a link; on the board the chat opens beside it.
const chat = computed(() => (alone && backlog.conversationId !== undefined ? here(page.agent(backlog.conversationId)) : undefined));

// A few at rest: the card is read among others that ask something too.
const AT_REST = 3;
const all = ref(alone);
const shown = computed(() => (all.value ? asks.value : asks.value.slice(0, AT_REST)));

const answering = ref(false);
const refused = ref<string | undefined>(undefined);
const answer = async (items: readonly string[], go: boolean): Promise<void> => {
    answering.value = true;
    refused.value = undefined;
    try {
        await answerBacklog(backlog.id, items, go);
    } catch (error) {
        refused.value = messageOr(error, t(`agents.batches.notAnswered`));
    } finally {
        answering.value = false;
    }
};
const everything = (go: boolean): Promise<void> => answer(asks.value.map(({ id }) => id), go);
</script>

<template>
    <div class="session-card session-card-attention flex w-full cursor-default flex-col rounded-2xl border text-left" :class="whole ? `gap-3 px-4 py-3.5` : `p-2`" data-fit-unit role="group" :aria-label="t(`agents.batches.asks`, { title: backlog.title })">
        <BatchHead
            icon="question-circle"
            :title="backlog.title"
            :words="t(`agents.batches.ask`, { count: backlog.counts.ask }, backlog.counts.ask)"
            asks
            :fit="fit"
            :links="backlog.conversationId !== undefined"
            :to="chat"
            @press="backlog.conversationId !== undefined && emit(`open`, backlog.conversationId)"
        />
        <template v-if="whole">
            <Fold v-slot="{ press }" v-model:open="all" :drawn="shown.length" body="flex min-w-0 flex-col gap-3">
                <ul class="flex flex-col gap-3 pl-7" data-fold-rows>
                    <li v-for="item in shown" :key="item.id" class="flex min-w-0 items-start gap-2">
                        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                            <a v-if="item.url !== undefined" :href="item.url" target="_blank" rel="noreferrer" :class="ui.textButton({ tone: `content`, size: `sm`, inline: true }, `line-clamp-2 break-words`)">{{ item.title }}</a>
                            <span v-else class="line-clamp-2 break-words text-xs text-content">{{ item.title }}</span>
                            <!-- At rest a question keeps three lines. -->
                            <Fold v-if="item.note !== undefined" v-slot="{ open, press: read }">
                                <button v-bind="read" class="whitespace-pre-line break-words text-left text-2xs leading-4 text-muted" :class="open ? `` : `line-clamp-3`">{{ item.note }}</button>
                            </Fold>
                        </div>
                        <span v-if="answers && asks.length > 1" class="flex shrink-0 items-center">
                            <button type="button" :class="ui.iconButton({ size: `xs` })" :disabled="answering" :aria-label="t(`agents.batches.leaveOne`, { title: item.title })" v-tooltip.top="t(`ui.action.leave`)" @click="answer([item.id], false)"><Icon name="times" class="text-2xs" /></button>
                            <button type="button" :class="ui.iconButton({ size: `xs` }, `text-link`)" :disabled="answering" :aria-label="t(`agents.batches.doOne`, { title: item.title })" v-tooltip.top="t(`agents.batches.doIt`)" @click="answer([item.id], true)"><Icon name="check" class="text-2xs" /></button>
                        </span>
                    </li>
                </ul>
                <button v-if="asks.length > AT_REST" v-bind="press" :class="ui.textButton({ size: `xs` }, `ml-7`)">
                    {{ all ? t(`ui.action.showFewer`) : t(`agents.batches.showAll`, { count: asks.length }) }}
                </button>
            </Fold>
            <p v-if="refused !== undefined" class="select-text pl-7 text-2xs text-warning" role="alert">{{ refused }}</p>
            <div v-if="answers && asks.length > 0" class="flex justify-end gap-2">
                <Button size="small" tier="quiet" thumb :disabled="answering" @click="everything(false)">{{ asks.length === 1 ? t(`ui.action.leave`) : t(`agents.batches.leaveAll`) }}</Button>
                <Button size="small" tier="accent" thumb :disabled="answering" @click="everything(true)">{{ asks.length === 1 ? t(`agents.batches.doIt`) : t(`agents.batches.doAll`) }}</Button>
            </div>
        </template>
    </div>
</template>
