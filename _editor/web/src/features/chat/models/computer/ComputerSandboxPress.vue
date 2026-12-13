<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { inject } from "vue";
import { SANDBOX_PITCH } from "./sandboxPitch";

/* A SANDBOX AS THE WAY ON WHEN NO CODING AGENT RUNS ON THIS COMPUTER (2026-12-13). A new reader's first chat on This
   computer waits on Claude Code, Gemini CLI or Codex, each installed here and signed in with the reader's own
   subscription; one with neither, or with no program this computer can set up at all, had no way on but to leave. A
   sandbox runs agents with nothing installed and nothing to subscribe to (its free trial), so the chat's own gates offer
   it beside the agents (ComputerHarnessChooser.vue, ComputerHarnessStrip.vue). The press is the chip's (ComputerSandboxPitch.vue):
   the rail's own Add sandbox, handed in by the window (sandboxPitch.ts), the sign-in first while nobody is signed in, and
   gold, as every press that makes a sandbox is. Nothing where no window hands it in (a sandbox's own chat, a test). */

const t = useT();
const host = inject(SANDBOX_PITCH, undefined);
</script>

<template>
    <Button
        v-if="host !== undefined"
        size="small"
        tier="loud"
        gilded
        :label="host.hasSandboxes.value ? t(`chat.computer.home.createAnother`) : t(`chat.computer.sandboxWay.press`)"
        data-computer-sandbox-press
        @click="host.add()"
    >
        <template #icon><Icon name="box-plus" aria-hidden="true" /></template>
    </Button>
</template>
