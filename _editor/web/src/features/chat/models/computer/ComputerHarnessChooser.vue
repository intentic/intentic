<script setup lang="ts">
import { Button } from "@intentic/ui";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { useT } from "@intentic/ui/i18n";
import { inject } from "vue";
import { type ComputerHarness, harnessFamily } from "../../../../models/providers/computer/computerHarnesses";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";
import ChatDockLine from "../../dock/ChatDockLine.vue";
import ComputerSandboxPress from "./ComputerSandboxPress.vue";
import { SANDBOX_PITCH } from "./sandboxPitch";

// NOTHING ON THIS COMPUTER CAN RUN A TURN YET (ComputerHarnessStrip.vue): the chat waits on a pick, so its line of the
// dock offers every coding agent this computer could set up or sign in, side by side and none put first, each by its
// brand mark and the model family a reader knows (Claude, Gemini, GPT); the program that runs it (Claude Code, Codex) is
// the press's tooltip and the progress line's title, since beside the family it read "Claude Claude Code". A press picks
// and starts at once; nothing to confirm. The presses wrap in a chat as narrow as a docked column, and a press
// on the composer's Send shakes them, as it shakes the one way on of every other gate (accountNudge.ts).
// (2026-12-13) Each of them is the reader's own subscription. Under them, apart, the way for a reader with none: a
// sandbox, which has nothing to install (ComputerSandboxPress.vue), where the window offers one.

const { options, nudge } = defineProps<{ options: readonly ComputerHarness[]; nudge: number }>();
const emit = defineEmits<{ choose: [provider: AgentProvider] }>();
const t = useT();
const sandboxed = inject(SANDBOX_PITCH, undefined) !== undefined;

// A press's spoken name, both names apart ("GPT Codex"), where its two spans would run together.
const spoken = (option: ComputerHarness): string => [harnessFamily(option.id), option.label].filter((name) => name !== undefined).join(` `);
</script>

<template>
    <ChatDockLine seat="account" about="harness-choice" icon="th-large" tone="quiet" :title="t(`chat.computer.harness.choose`)" prose data-harness-strip data-harness-chooser>
        <div :key="nudge" class="flex flex-wrap gap-2 pt-1" :class="{ 'ui-shake': nudge > 0 }">
            <Button
                v-for="option in options"
                :key="option.id"
                size="small"
                thumb
                tier="boring"
                :aria-label="spoken(option)"
                v-tooltip.top="harnessFamily(option.id) === undefined ? undefined : option.label"
                :data-harness-option="option.id"
                @click="emit(`choose`, option.id)"
            >
                <ProviderLogo :provider="option.id" class="shrink-0" />
                <span>{{ harnessFamily(option.id) ?? option.label }}</span>
            </Button>
        </div>
        <div v-if="sandboxed" class="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line pt-2.5" data-harness-sandbox-way>
            <span class="flex-1 text-muted">{{ t(`chat.computer.sandboxWay.lead`) }}</span>
            <ComputerSandboxPress />
        </div>
    </ChatDockLine>
</template>
