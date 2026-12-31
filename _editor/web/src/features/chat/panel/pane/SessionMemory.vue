<!-- HOW FULL A LONG-LIVED CONVERSATION'S MEMORY IS, said to everyone who talks to it (models/conversations/memory/longLivedMemory.ts): a maker and a
     home-only guest alike, since this chat is theirs to keep cheap, unlike the context ring, which is a developer's
     instrument and which this stands in for here. One quiet item of the status strip (ChatPaneStatus); its press
     opens what it means, and where they are the reader's to press the ways to empty it: a new topic, a fresh start, or its
     messages deleted. -->
<script setup lang="ts">
import { Button, ConfirmDialog, formatTokens, Icon, ProgressRing, ResponsiveOverlay, type Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { useMemoryPress } from "../../session/chatPresses";
import { memoryHeld, startsOver, takesTopics, useSessionMemory } from "../../../../models/conversations/memory/longLivedMemory";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { useSandboxSession } from "../../../../client/session/sandboxSession";
import { useAudience } from "../../../../app/useAudience";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";

const t = useT();

// The pane's card, which the strip already reads: one lookup for both.
const { card } = defineProps<{ card: FleetAgent }>();

const { conversation } = usePaneView();
const { presentedEmail } = useSandboxSession();
const { maker } = useAudience();
const { budget, reading } = useSessionMemory(() => card);
// Another person's home a sandbox owner reads shows its figure and what it means, and nothing to press.
const own = computed(() => startsOver(card, presentedEmail.value));
const topics = computed(() => takesTopics(card, presentedEmail.value));
// A person whose assistant somebody else set up starts it fresh, and leaves its history to them (`guided`).
const access = useAccess();
const clears = computed(() => access.refusal(`agents.clearHistory`) === undefined);
const label = computed(() => {
    const now = reading.value;
    switch (now?.kind) {
        case `pending`:
            return t(`chat.sessionMemory.pending`);
        case `fill`:
            return now.soon
                ? `${t(`chat.sessionMemory.fill`, { percent: now.percent })} · ${t(`chat.sessionMemory.soon`)}`
                : t(`chat.sessionMemory.fill`, { percent: now.percent });
        default:
            return t(`chat.sessionMemory.title`);
    }
});
// The figures behind the percentage, for a developer; the panel says what they mean to anyone.
const hint = computed((): Tip => {
    const tokens = card.contextTokens;
    const figures = !maker.value && tokens !== undefined;
    return {
        title: t(`chat.sessionMemory.title`),
        rows: figures
            ? [
                  { label: t(`chat.sessionMemory.used`), value: formatTokens(tokens) },
                  { label: t(`chat.sessionMemory.freshAt`), value: formatTokens(budget) },
              ]
            : undefined,
        note: t(`chat.sessionMemory.tipNote`),
    };
});

const open = ref(false);
const trigger = ref<HTMLElement>();
const { running, refusal, press } = useMemoryPress(() => conversation.value);
const working = computed(() => memoryHeld(card));
const pending = computed(() => (reading.value?.kind === `pending` ? reading.value.why : undefined));

const confirming = ref(false);
const run = async (action: `start` | `topic` | `clear`): Promise<void> => {
    const result = await press(action);
    if (result !== undefined) {
        confirming.value = false;
        open.value = result.state === `failed`;
    }
};
</script>

<template>
    <template v-if="reading !== undefined">
        <button
            ref="trigger"
            type="button"
            class="touch-target inline-flex items-center gap-1 transition-colors hover:text-content"
            :class="{ 'text-link': reading.kind === `pending` }"
            :aria-expanded="open"
            :aria-label="label"
            data-session-memory
            v-tooltip.top="hint"
            @click="open = !open"
        >
            <!-- The ring the context reading draws, filled against the budget instead: what a narrow strip keeps. -->
            <ProgressRing v-if="reading.kind === `fill`" :value="reading.percent" class="text-accent" />
            <Icon v-else :name="reading.kind === `pending` ? `refresh` : `history`" class="text-2xs" />
            <span class="tabular-nums @max-xs:hidden">{{ label }}</span>
        </button>
        <ResponsiveOverlay v-model="open" :anchor="trigger" cross="end" :header="t(`chat.sessionMemory.title`)" panel-class="w-80">
            <div class="flex flex-col gap-2 p-3 text-xs">
                <p class="font-medium text-content">{{ t(`chat.sessionMemory.title`) }}</p>
                <p class="text-subtle">{{ t(`chat.sessionMemory.explain`) }}</p>
                <p v-if="pending === `asked`" class="text-link">{{ t(`chat.sessionMemory.pendingAsked`) }}</p>
                <p v-else-if="pending === `topic`" class="text-link">{{ t(`chat.sessionMemory.pendingTopic`) }}</p>
                <p v-else-if="pending === `cleared`" class="text-link">{{ t(`chat.sessionMemory.pendingCleared`) }}</p>
                <p v-else-if="reading.kind === `fill`" class="text-content">{{ t(`chat.sessionMemory.filled`, { percent: reading.percent }) }}</p>
                <div v-if="own" class="flex flex-wrap gap-1.5">
                    <!-- Each stands in for the other until the message that takes it, so a press made by mistake is taken back. -->
                    <Button
                        v-if="topics"
                        size="small"
                        tier="boring"
                        :label="t(`chat.sessionMemory.newTopic`)"
                        :disabled="working || pending === `topic` || pending === `cleared` || running !== undefined"
                        :loading="running === `topic`"
                        @click="run(`topic`)"
                    />
                    <Button
                        size="small"
                        tier="boring"
                        :label="t(`chat.sessionMemory.startFresh`)"
                        :disabled="working || pending === `asked` || pending === `cleared` || running !== undefined"
                        :loading="running === `start`"
                        @click="run(`start`)"
                    />
                    <Button
                        v-if="clears"
                        size="small"
                        tier="quiet"
                        tone="danger"
                        :label="t(`chat.sessionMemory.clear`)"
                        :loading="running === `clear`"
                        :disabled="working || running !== undefined"
                        @click="confirming = true"
                    />
                </div>
                <p v-if="own && working" class="text-2xs text-subtle">{{ t(`chat.sessionMemory.waitForReply`) }}</p>
                <p v-if="refusal !== undefined" class="text-2xs text-warning">{{ refusal }}</p>
            </div>
        </ResponsiveOverlay>
        <ConfirmDialog
            :open="confirming"
            :header="t(`chat.sessionMemory.confirmHeader`)"
            :description="maker ? t(`chat.sessionMemory.plain.confirmBody`) : t(`chat.sessionMemory.confirmBody`)"
            :confirm-label="t(`chat.sessionMemory.confirmLabel`)"
            confirm-icon="trash"
            :loading="running === `clear`"
            @cancel="confirming = false"
            @confirm="run(`clear`)"
        />
    </template>
</template>
