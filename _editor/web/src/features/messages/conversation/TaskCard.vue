<script setup lang="ts">
import type { S2sContactTask } from "@intentic/sandbox-contract/schemas/s2s";
import { Button, Notice, StatusBadge, type StatusVariant, toneRim } from "@intentic/ui";
import { formatClock } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { taskName } from "../../../models/messages/messagesView";
import { useTaskDecision } from "../../../models/messages/useTaskDecision";

// A TASK THE CONTACT HANDED THIS SANDBOX, standing in its conversation at the moment it was asked: what it is called,
// how it stands, and the conversation it opened here. One waiting for the owner shows its words as the asker wrote them
// (plain text, cut by the daemon), since that is what Allow lets run, and asks right here: Allow starts it now, Decline
// ends it with nothing of it run. Both are a maintainer's, as the daemon floors them; anyone else reads who answers it.

const props = defineProps<{ task: S2sContactTask; manages: boolean }>();

const t = useT();
const { deciding, notice, decide } = useTaskDecision(() => props.task);
const held = computed(() => props.task.state === `held`);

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
    <article
        class="mr-auto flex w-full max-w-[85%] flex-col gap-2 rounded-xl border bg-card px-3.5 py-3"
        :class="held ? toneRim(`warning`) : `border-line-subtle`"
        :data-contact-task="task.requestId"
    >
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span class="text-2xs font-medium text-muted">{{ t(`sandbox.messages.chat.taskForUs`) }}</span>
            <StatusBadge
                :variant="STATES[task.state].variant"
                :icon="task.state === `running` ? `spinner` : undefined"
                :spin="task.state === `running`"
                :loud="held && manages"
                :label="STATES[task.state].label()"
                size="xs"
            />
            <span class="ml-auto text-2xs tabular-nums text-subtle">{{ formatClock(task.askedAt) }}</span>
        </div>
        <p class="text-sm font-semibold text-content">{{ taskName(task) ?? t(`sandbox.messages.tasks.aTask`) }}</p>
        <blockquote v-if="held && task.task" class="whitespace-pre-wrap break-words border-l-2 border-line-strong pl-3 text-sm text-content">{{ task.task }}</blockquote>
        <div v-if="held && manages" class="flex flex-wrap items-center justify-end gap-2">
            <Button :label="t(`sandbox.messages.tasks.decline`)" size="small" tier="quiet" tone="danger" :disabled="deciding" data-decline @click="decide(false)" />
            <Button tier="accent" size="small" :label="t(`sandbox.messages.tasks.allow`)" :loading="deciding" :disabled="deciding" data-allow @click="decide(true)">
                <template #icon><Icon name="check" /></template>
            </Button>
        </div>
        <p v-else-if="held" class="text-xs text-subtle">{{ t(`sandbox.messages.tasks.maintainerAnswers`) }}</p>
        <div v-else-if="task.state !== `declined`" class="flex justify-end">
            <Button size="small" tier="quiet" :as="RouterLink" :to="here(page.agent(task.conversationId))" data-task-conversation>
                {{ t(`sandbox.messages.chat.openTask`) }}
                <Icon name="arrow-up-right" class="text-2xs" />
            </Button>
        </div>
        <Notice v-if="notice" :of="notice" />
    </article>
</template>
