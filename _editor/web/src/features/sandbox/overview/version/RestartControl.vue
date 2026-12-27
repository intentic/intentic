<!-- The quick restart's press, at its row's edge: the button where a computer here holds the checkout, that computer and the
     command to copy where none does, and how the last one ended. -->
<script setup lang="ts">
import { Button, CopyButton, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import HostDoor from "../../../../parts/sandbox/door/HostDoor.vue";
import type { DevRestart } from "./devRestart";

const { restart, lit = true } = defineProps<{
    restart: DevRestart;
    /** The step being asked for; false over a rebuild that is, whose row names the computer. */
    lit?: boolean;
}>();

const t = useT();
const { slug, hostId, command, reading, busy, done, failed, tip } = restart;
const reload = (): void => window.location.reload();
</script>

<template>
    <!-- Picked up by the sandbox, and this page still runs the code it opened with. -->
    <span v-if="done" class="flex flex-wrap items-center gap-2" data-restarted>
        <span class="flex items-center gap-1.5 text-2xs text-success"><Icon name="check-circle" aria-hidden="true" />{{ t(`sandbox.sandboxBehindCard.restarted`) }}</span>
        <Button tier="boring" size="small" :label="t(`sandbox.sandboxBehindCard.reloadPage`)" @click="reload"><template #icon><Icon name="refresh" /></template></Button>
    </span>
    <template v-else-if="hostId !== undefined || reading">
        <!-- A refusal has just proved the button cannot do this here, so the command is offered beside it. -->
        <CopyButton v-if="failed" v-tooltip.top="{ title: t(`sandbox.hostDoor.runThere`), quote: command }" :text="command" :label="t(`sandbox.hostDoor.copyCommand`)" />
        <HostDoor v-if="hostId !== undefined && lit" :slug="slug" :host-id="hostId" :action="t(`sandbox.sandboxBehindCard.restartSandbox`)" />
        <Button
            :tier="lit ? `accent` : `boring`"
            :label="busy ? t(`sandbox.sandboxBehindCard.restarting`) : t(`sandbox.sandboxBehindCard.restartSandbox`)"
            size="small"
            v-tooltip.top="tip"
            :loading="busy || reading"
            :disabled="reading"
            @click="void restart.start()"
        >
            <template #icon><Icon name="refresh" /></template>
        </Button>
    </template>
    <HostDoor v-else :slug="slug" :command="command" :action="t(`sandbox.sandboxBehindCard.restartSandbox`)" :pressing="lit" />
</template>
