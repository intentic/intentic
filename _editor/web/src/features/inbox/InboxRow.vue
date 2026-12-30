<!-- One finding, the same way whichever source found it: its source's glyph in its severity's ink, its title as its author
     wrote it, one line of where, its handle, the reader's move and since when, then the agent on it and the press that puts
     one on it, or that takes the finding away. Under it, for one still here after an agent was on it, what that agent came
     to: the step it left, whole, since the press beside it has an agent take that step, and why. The row opens the source's own view on it, where its detail and every other
     press live. -->
<script setup lang="ts">
import type { InboxFinding } from "@intentic/extension-api";
import { AgentRunButton, Button, Icon, Row, timeAgo, useAgentRunPick, fixStanceLook } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../lib/routes/links";
import { shellModelPicking } from "../../models/conversations/accounts/shellModelPicking";
import { useOperations } from "../../workbench/operations/operations";
import { FACET_ICONS } from "./inboxFacets";
import { INBOX_FIXES, type InboxRow } from "./inboxSources";

const t = useT();

const { row, now, bright = false } = defineProps<{
    row: InboxRow;
    now: number;
    // The page's one bright press (InboxView.vue): the topmost loud one.
    bright?: boolean;
}>();

const finding = computed<InboxFinding>(() => row.finding);

const tone = computed(() => (finding.value.severity === `info` ? `default` : finding.value.severity));

const description = computed(() =>
    [
        finding.value.where,
        finding.value.ref,
        // Said whole under the row.
        finding.value.outcome?.step === undefined ? finding.value.owes : undefined,
        finding.value.since === undefined ? undefined : timeAgo(finding.value.since, { now, days: true }),
    ]
        .filter((part) => part !== undefined && part !== ``)
        .join(` · `),
);

const chip = computed(() => {
    const agent = finding.value.agent;
    return agent === undefined ? undefined : { ...fixStanceLook(agent.stance), to: here(page.agent(agent.conversationId)), label: agent.label, hint: agent.hint };
});

// The source's own job rides the run button, so its caret re-points the model as the source's board did.
const picker = useAgentRunPick(shellModelPicking, row.finding.fix?.role ?? ``, () => row.finding.fix?.attempt);
// The press outlives the row (the operations ledger): the list moves under it as sources poll, and the Inbox's strip says
// a refusal (InboxView.vue), the source's own words under the app's.
const fixes = useOperations(INBOX_FIXES);
const pressing = computed(() => fixes.at(row.key)?.state === `running`);
const press = (what: string, failed: string, task: () => Promise<void>): void => {
    // A started agent says itself (the row moves under "An agent is on it", the source opens its chat), and a finding taken
    // away is gone from the list; a refusal that ends with nobody watching still raises a receipt.
    void fixes.run(row.key, { tag: row.key, what, failed, quietWhen: () => true, task });
};
const fix = (): void => {
    const start = row.source.fix;
    if (start === undefined || pressing.value) {
        return;
    }
    const id = finding.value.id;
    // A source with no model job takes no pick: its backend chooses, and the press carries nothing for it.
    const picked = finding.value.fix?.role === undefined ? {} : { pick: picker.overridden.value ? picker.model.value : undefined, resume: picker.resume.value, booking: picker.booking.value };
    picker.clear();
    press(finding.value.fix?.label ?? finding.value.title, t(`inbox.row.pressFailed`), () => start(id, picked));
};
const done = computed(() => (row.source.done === undefined ? undefined : finding.value.done));
const finish = (): void => {
    const end = row.source.done;
    if (end === undefined || done.value === undefined || pressing.value) {
        return;
    }
    const id = finding.value.id;
    press(done.value.label, t(`inbox.row.doneFailed`), () => end(id));
};

const open = (): void => row.source.open(finding.value.id);
</script>

<template>
    <Row
        :icon="FACET_ICONS[finding.facet]"
        :tone="tone"
        :title="finding.title"
        :description="description"
        interactive
        indent
        header-button
        chevron
        controls="under"
        @header-click="open"
        @click="open"
    >
        <template v-if="chip || done || (finding.fix !== undefined && row.source.fix !== undefined)" #control>
            <RouterLink
                v-if="chip"
                v-tooltip.bottom="chip.hint || undefined"
                :to="chip.to"
                class="ui-chip shrink-0 font-medium"
                :class="[chip.ink, chip.chip]"
            >
                <span class="flex items-baseline gap-1"><Icon :name="chip.icon" :spin="chip.spin" class="text-2xs" />{{ chip.label }}</span>
            </RouterLink>
            <Button v-if="done" :label="done.label" tier="quiet" size="small" :loading="pressing" @click="finish" />
            <template v-if="finding.fix !== undefined && row.source.fix !== undefined">
                <AgentRunButton
                    v-if="finding.fix.role !== undefined"
                    :label="finding.fix.label"
                    :picker="picker"
                    :tier="bright ? `accent` : `quiet`"
                    size="small"
                    :loading="pressing"
                    @run="fix"
                />
                <Button v-else :label="finding.fix.label" :tier="bright ? `accent` : `quiet`" size="small" :loading="pressing" @click="fix" />
            </template>
        </template>
        <!-- Text, never markup: an agent wrote it after reading what others did. -->
        <template v-if="finding.outcome" #below>
            <div class="flex max-w-prose flex-col gap-1 text-sm break-words">
                <p v-if="finding.outcome.step" class="text-content">{{ finding.outcome.step }}</p>
                <p v-if="finding.outcome.why" v-tooltip.overflow="finding.outcome.why" class="line-clamp-2 text-muted">{{ finding.outcome.why }}</p>
            </div>
        </template>
    </Row>
</template>
