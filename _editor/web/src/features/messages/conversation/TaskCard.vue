<script setup lang="ts">
import type { S2sContactTask } from "@intentic/sandbox-contract/schemas/s2s";
import { Button, Notice, StatusBadge, type StatusVariant, toneRim, useDevice } from "@intentic/ui";
import { formatClock, formatDateTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { taskName } from "../../../models/messages/messagesView";
import { useTaskDecision } from "../../../models/messages/useTaskDecision";

// A TASK THE CONTACT HANDED THIS SANDBOX, standing in its conversation at the moment it was asked. One waiting for the
// owner is a card: what it is called and its words as the asker wrote them (plain text, cut by the daemon), since that is
// what Allow lets run, and it asks right here: Allow starts it now, Decline ends it with nothing of it run. Both are a
// maintainer's, as the daemon floors them; anyone else reads who answers it. Once answered it is one line, what it is
// called and how it stands, and the line opens the conversation it runs in here.

const props = defineProps<{ task: S2sContactTask; manages: boolean }>();

const t = useT();
const { mobile } = useDevice();
// Answered under a thumb on a phone, so at a form's size there.
const size = computed(() => (mobile.value ? undefined : `small`));
const { deciding, notice, decide } = useTaskDecision(() => props.task);
const held = computed(() => props.task.state === `held`);
// The conversation it opened here; a task declined never had one.
const opens = computed(() => !held.value && props.task.state !== `declined`);

const STATES = {
    held: { variant: `warning`, label: () => t(`sandbox.messages.tasks.state.held`) },
    running: { variant: `info`, label: () => t(`sandbox.messages.tasks.state.running`) },
    finished: { variant: `success`, label: () => t(`sandbox.messages.tasks.state.finished`) },
    failed: { variant: `danger`, label: () => t(`sandbox.messages.tasks.state.failed`) },
    declined: { variant: `neutral`, label: () => t(`sandbox.messages.tasks.state.declined`) },
    stopped: { variant: `neutral`, label: () => t(`sandbox.messages.tasks.state.stopped`) },
} as const satisfies Record<S2sContactTask[`state`], { readonly variant: StatusVariant; readonly label: () => string }>;
</script>

<template>
    <component
        :is="opens ? RouterLink : `article`"
        :to="opens ? here(page.agent(task.conversationId)) : undefined"
        class="block rounded-xl border bg-card text-xs"
        :class="[held ? toneRim(`warning`) : `border-line-subtle`, opens ? `transition-colors hover:border-line-strong` : ``]"
        :data-contact-task="task.requestId"
        :data-task-conversation="opens ? `` : undefined"
    >
        <!-- In a narrow conversation its name has a line of its own, under what it is and how it stands. -->
        <div class="flex min-h-10 items-center gap-x-3 gap-y-1 px-4 py-2.5 @max-md:flex-wrap">
            <span class="shrink-0 text-2xs text-subtle">{{ t(`sandbox.messages.kinds.task`) }}</span>
            <span class="-ml-1 min-w-0 flex-1 text-content @max-md:order-last @max-md:ml-0 @max-md:basis-full" :class="held ? `font-semibold` : `truncate font-medium`">{{ taskName(task) ?? t(`sandbox.messages.tasks.aTask`) }}</span>
            <StatusBadge
                class="shrink-0 @max-md:ml-auto"
                :variant="STATES[task.state].variant"
                :icon="task.state === `running` ? `spinner` : undefined"
                :spin="task.state === `running`"
                :loud="held && manages"
                :label="STATES[task.state].label()"
                size="xs"
            />
            <time class="shrink-0 text-2xs text-subtle tabular-nums" :title="formatDateTime(task.askedAt)">{{ formatClock(task.askedAt) }}</time>
        </div>
        <div v-if="held" class="flex flex-col gap-3 px-4 pb-3">
            <p v-if="task.task" class="leading-relaxed break-words whitespace-pre-wrap text-content">{{ task.task }}</p>
            <div v-if="manages" class="flex flex-wrap items-center justify-end gap-2">
                <Button :label="t(`sandbox.messages.tasks.decline`)" :size="size" tier="quiet" tone="danger" :disabled="deciding" data-decline @click="decide(false)" />
                <Button tier="accent" :size="size" :label="t(`sandbox.messages.tasks.allow`)" :loading="deciding" :disabled="deciding" data-allow @click="decide(true)">
                    <template #icon><Icon name="check" /></template>
                </Button>
            </div>
            <p v-else class="text-2xs text-subtle">{{ t(`sandbox.messages.tasks.maintainerAnswers`) }}</p>
        </div>
        <Notice v-if="notice" :of="notice" class="mx-4 mb-3" />
    </component>
</template>
