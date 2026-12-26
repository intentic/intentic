<script setup lang="ts">
import { AgentRunButton, type AgentRunChoice, type ButtonTier, type IconName, NEW_CHAT_RUN, type TooltipValue, useAgentRunPick } from "@intentic/ui";
import { type RunPress, runPressOf } from "../../models/fleet/presses/runPress";
import { shellModelPicking } from "../../models/conversations/accounts/shellModelPicking";

// THE PRESS THAT PUTS A NEW AGENT TO WORK AT ONCE, wherever one is offered beside the failures (FixWithAgent): read this
// extension, move these tools to Nix, install this app. It says which model it runs on and lets it be another for this
// run, as every run button does (AgentRunButton). A press that only fills a composer is a plain button: the reader reads
// the model there, before they send.

const {
    job = NEW_CHAT_RUN,
    tier = `boring`,
    icon = `sparkles`,
    size = `small`,
    hint = undefined,
    compact = undefined,
} = defineProps<{
    label: string;
    // The job whose models it runs on; left out, whatever the reader's own next new chat opens on.
    job?: string;
    tier?: ButtonTier;
    icon?: IconName;
    size?: string;
    hint?: TooltipValue;
    loading?: boolean;
    disabled?: boolean;
    compact?: boolean | undefined;
}>();
// What to start it on: `run` for a chat this window opens (startAgent), undefined being the one New agent opens, Auto
// included; `press` for a route that starts the agent itself.
const emit = defineEmits<{ run: [run: AgentRunChoice | undefined, press: RunPress] }>();

const picker = useAgentRunPick(shellModelPicking, job);

const start = (): void => {
    const run = job === NEW_CHAT_RUN && !picker.overridden.value ? undefined : picker.model.value;
    const press = runPressOf(picker);
    picker.clear();
    emit(`run`, run, press);
};
</script>

<template>
    <AgentRunButton
        :label="label"
        :picker="picker"
        :tier="tier"
        :icon="icon"
        :size="size"
        :hint="hint"
        :loading="loading"
        :disabled="disabled"
        :compact="compact"
        data-start-agent
        @run="start"
    />
</template>
