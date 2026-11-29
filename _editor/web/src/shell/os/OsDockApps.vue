<!-- THE DOCK'S APPS (OsDock.vue): the reader's own sandbox's apps (personalApps.ts), read in that sandbox's scope so they
     are here whichever sandbox is open. A press opens the app in that sandbox's Space, as its Super+N would open the
     sandbox: this window's apps run for the sandbox open in it, so the app is reached by going there. Mounted per
     personal sandbox (keyed by its id), so its scope is that one sandbox's for the component's life. -->
<script setup lang="ts">
import type { TooltipValue } from "@intentic/ui";
import { computed } from "vue";
import { sandboxScopeOf } from "../../client/sandbox/scope/useSandboxScope";
import { useSandbox } from "../../client/sandbox/useSandbox";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";
import RailIcon from "../rail/RailIcon.vue";
import { openSandboxApp } from "./osShell";
import { type DockApp, usePersonalApps } from "./personalApps";

const { sandboxId, sandboxName } = defineProps<{ sandboxId: string; sandboxName: string }>();

const sandbox = useSandbox();
const apps = usePersonalApps(sandboxScopeOf(sandboxId));
const here = computed(() => sandbox.activeSandboxId.value === sandboxId);
const tipOf = (app: DockApp): TooltipValue => (here.value ? app.label : { title: app.label, note: sandboxName });
</script>

<template>
    <button
        v-for="app in apps"
        :key="app.key"
        type="button"
        class="icon-rail-tile relative flex shrink-0 items-center justify-center rounded-xl text-muted transition-colors hover:bg-overlay hover:text-content"
        :aria-label="here ? app.label : `${app.label} · ${sandboxName}`"
        v-tooltip.top="tipOf(app)"
        @click="openSandboxApp(sandboxId, app.app, app.view)"
    >
        <RailIcon :section="app.app" :fallback="app.icon" :label="app.label" :monogram="app.monogram" class="icon-rail-glyph" />
        <ViewBadgeChip :badge="app.badge" class="icon-rail-mark pointer-events-none absolute right-0.5 top-0.5" aria-hidden="true" />
    </button>
</template>
