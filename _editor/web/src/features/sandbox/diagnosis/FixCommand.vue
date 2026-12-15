<script setup lang="ts">
import { type CommandOs, osOptions, SegmentedControl, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { phoneBrowser } from "../../../client/endpoint/endpoint";
import { fixCommand, useFixCode } from "./fixCommand";
import RunCommand from "../../../components/RunCommand.vue";

// THE ONE COMMAND, as the recovery panel prints it: where to run it, in one line, and the command in the shell the panel
// shows every command in (`os`, one choice for all of them). The desktop app's own press for it is the panel's, not this.
// On a phone, which can run it nowhere, it folds away for whoever will type it at the machine.

const { machine, lead, toggle = false } = defineProps<{
    // The machine the sandbox runs on, as it names itself; undefined when it never reported.
    readonly machine: string | undefined;
    // `run`: the command is the way back. `terminal`: the app's press is, and this is the same fix typed instead.
    readonly lead: `run` | `terminal`;
    // This command carries the panel's one shell choice.
    readonly toggle?: boolean;
}>();
const os = defineModel<CommandOs>("os", { required: true });

const t = useT();
const { active } = useSandbox();

// Minted only while this is on screen and only for the owner of a sandbox on their own machine: the code lets that
// machine's run report back here.
const wanted = computed(() => active.value?.tier === `owner` && active.value.hosted === null);
const code = useFixCode(
    computed(() => active.value?.id),
    wanted,
);

const { mobile } = useDevice();
const remote = computed(() => mobile.value || phoneBrowser(navigator.userAgent));
const where = computed(() => {
    if (lead === `terminal`) {
        return machine === undefined ? t(`sandbox.diagnosis.terminalUnknown`) : t(`sandbox.diagnosis.terminalOn`, { machine });
    }
    return machine === undefined ? t(`sandbox.diagnosis.runUnknown`) : t(`sandbox.diagnosis.runOn`, { machine });
});
</script>

<template>
    <component :is="remote ? `details` : `div`" class="flex min-w-0 flex-col gap-2">
        <summary v-if="remote" class="cursor-pointer text-xs text-link">{{ t(`sandbox.diagnosis.showCommand`) }}</summary>
        <div class="flex min-w-0 flex-wrap items-center justify-between gap-2" :class="{ 'mt-2': remote }">
            <p class="text-xs text-muted">{{ where }}</p>
            <SegmentedControl v-if="toggle" v-model="os" size="xs" :options="osOptions()" />
        </div>
        <!-- The line above names it, so the block carries no label row of its own. -->
        <RunCommand :command="fixCommand(code, os)" :os="os" label="" />
    </component>
</template>
