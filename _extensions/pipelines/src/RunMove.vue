<script setup lang="ts">
import { AgentRunButton, appLink, Button, fixStanceLook, Icon, Markdown, Notice, noticeOf, Row, useAgentRunPick } from "@intentic/extension-ui";
import { errorMessage } from "@intentic/base/errors";
import { computed, ref } from "vue";
import type { Breakage } from "./attention/attention";
import { moveWords } from "./attention/ciAttention";
import { findingOf, pressFix, pressRerun } from "./attention/inboxSource";
import { host } from "./host";

// What a run owes the reader, over its graph (PipelineRunSide.vue): the Inbox's row on it, read and pressed by the same rule
// (findingOf), with a step its agent left rendered, since the run is where somebody taking it copies from.

const { breakage } = defineProps<{ breakage: Breakage }>();

const api = host();
const finding = computed(() => findingOf(breakage));
const picker = useAgentRunPick(
    () => api.models,
    finding.value.fix?.role ?? `pipeline-fix`,
    () => finding.value.fix?.attempt,
);

const chip = computed(() => {
    const { agent } = finding.value;
    return agent === undefined
        ? undefined
        : { ...fixStanceLook(agent.stance), label: agent.label, hint: agent.hint, link: appLink(api.href(api.links.agent(agent.conversationId)), () => api.chat.openAgent(agent.conversationId)) };
});

// Which press is on its way, and why the last one did not go through.
const busy = ref<`fix` | `rerun`>();
const refusal = ref<string>();
const pressed = async (which: `fix` | `rerun`, press: () => Promise<void>): Promise<void> => {
    busy.value = which;
    refusal.value = undefined;
    try {
        await press();
    } catch (error) {
        refusal.value = errorMessage(error);
    } finally {
        busy.value = undefined;
    }
};
const fix = (): void => {
    const press = { pick: picker.overridden.value ? picker.model.value : undefined, resume: picker.resume.value, booking: picker.booking.value };
    picker.clear();
    void pressed(`fix`, () => pressFix(finding.value.id, press));
};
const rerun = (): void => void pressed(`rerun`, () => pressRerun(finding.value.id));
</script>

<template>
    <Row class="shrink-0 border-b border-line" :title="finding.title" controls="under">
        <template #description><span class="block first-letter:uppercase">{{ moveWords(breakage) }}</span></template>
        <template v-if="chip || finding.done || finding.fix" #control>
            <a v-if="chip" v-bind="chip.link" v-tooltip.bottom="chip.hint || undefined" class="ui-chip shrink-0 font-medium" :class="[chip.ink, chip.chip]">
                <span class="flex items-baseline gap-1"><Icon :name="chip.icon" :spin="chip.spin" class="text-2xs" />{{ chip.label }}</span>
            </a>
            <!-- The way on where no agent can be sent; beside one that can, only for a reader who took the step. -->
            <Button
                v-if="finding.done"
                :label="finding.done.label"
                size="small"
                :tier="finding.fix ? `quiet` : `accent`"
                :loading="busy === `rerun`"
                :disabled="busy !== undefined"
                @click="rerun"
            />
            <AgentRunButton
                v-if="finding.fix"
                :label="finding.fix.label"
                :picker="picker"
                tier="accent"
                size="small"
                :loading="busy === `fix`"
                :disabled="busy !== undefined"
                @run="fix"
            />
        </template>
        <template v-if="finding.outcome?.step || refusal" #below>
            <div class="flex max-w-prose flex-col gap-2">
                <Markdown v-if="finding.outcome?.step && breakage.step" :source="breakage.step" />
                <Notice v-if="refusal" :of="noticeOf(refusal)" size="sm" />
            </div>
        </template>
    </Row>
</template>
