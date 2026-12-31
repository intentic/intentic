<!-- THE SANDBOX'S SETTINGS, last of the rail's tools and over the account, so it never moves: its logo opened them until
     2026-12-31 and is its assistant now (features/sandbox/gates/SandboxSwitcher.vue). It wears what the sandbox is doing to
     itself, with the words on its hover: a dot for a rebuild that waits on the owner to restart it, whose press goes to the
     button that ends the wait (switcherDuties.ts `sandboxSettingsDoor`); the rail's turning mark, in the corner every tile
     turns it in, for one that still runs, or for a sandbox too busy to answer, which is the one sign of it for its first
     minute and a half (shell/notifications/sandboxOutage.ts BUSY_CARD_AFTER_MS). -->
<script setup lang="ts">
import type { Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { isOwnSandbox } from "../../../app/environments/presence/ownSandbox";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import TileMark from "../../../components/TileMark.vue";
import { useSandboxAvailability } from "../../../features/sandbox/overview/useSandboxAvailability";
import { sandboxSettingsDoor } from "../../../features/sandbox/gates/switching/switcherDuties";
import { useDiagnosisNotice, useVisibleOutage } from "../../../features/sandbox/gates/useVisibleOutage";
import TourMark from "../../../features/tour/TourMark.vue";
import { isPage } from "../../../lib/routes/links";
import { restartRunning, restartWaiting } from "../../../models/sandbox/live/sandboxRestart";
import { useWorkspaceTree } from "../../../models/workspace/tree/useWorkspaceTree";
import { RUNNING_MARK_CLASS } from "../../../workbench/views/viewBadge";
import ToolTile from "./ToolTile.vue";

const t = useT();
const route = useRoute();
const { active, activeSandboxId } = useSandbox();
const waiting = computed(() => restartWaiting(activeSandboxId.value));
const restarting = computed(() => restartRunning(activeSandboxId.value));
const { hasSnapshot } = useWorkspaceTree();
const availability = useSandboxAvailability(hasSnapshot);
const diagnosis = useDiagnosisNotice(useVisibleOutage());
const busy = computed(() => (availability.value === `busy` ? diagnosis.value : undefined));

// Never beside the dot: a mark still turning says nothing is asked of the owner.
const running = computed(() => waiting.value === undefined && (restarting.value !== undefined || busy.value !== undefined));
const tip = computed<Tip | string>(() => {
    if (waiting.value !== undefined) {
        return { title: t(`sandbox.restartWatch.builtWaiting`), note: t(`sandbox.restartWatch.builtWaitingDetail`), tone: `info` };
    }
    if (busy.value !== undefined) {
        return { title: busy.value.title, note: busy.value.body, tone: `info` };
    }
    return restarting.value === undefined ? t(`shared.settings`) : { title: t(`shared.settings`), note: restarting.value };
});
const label = computed(() =>
    [t(`sandbox.sandboxSwitcher.settingsOf`, { name: active.value?.name ?? `` }), waiting.value, restarting.value, busy.value?.title]
        .filter((part) => part !== undefined)
        .join(` · `),
);
</script>

<template>
    <ToolTile
        v-if="active !== undefined"
        section="settings"
        icon="cog"
        :aria="label"
        :tip="tip"
        :to="sandboxSettingsDoor(active, route)"
        :active="isPage(route, `sandboxSettings`)"
        :dot="waiting === undefined ? undefined : `warning`"
        rail-key="tool:settings"
        rail-into="sections"
    >
        <!-- Getting started's way to connecting a model: the sandbox's own settings start here, and its hint leads to them. Not
             in the one this PC came with, whose person came for apps and files: there the chat alone asks for a plan. -->
        <TourMark v-if="!isOwnSandbox(active.id)" step="models" place="rail" still side="right" class="absolute left-0.5 top-0.5" />
        <TileMark v-if="running" name="spinner" spin :class="[RUNNING_MARK_CLASS, `icon-rail-mark absolute bottom-0.5 right-0.5`]" />
    </ToolTile>
</template>
