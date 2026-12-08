<script setup lang="ts">
import { computed, inject } from "vue";
import { viewersOfPath } from "../../../workbench/presence/usePresence";
import PresenceAvatars from "../../../workbench/presence/PresenceAvatars.vue";
import { useSideBarSeat } from "../../../workbench/side/sideBar";
import { CHROME_SCOPE, contextTarget, HOISTED_CONTEXT, viewerActionsTarget } from "../files/viewerChrome";
import { useT } from "@intentic/ui/i18n";

// Presence avatars and viewer's own controls teleported into the tab row bar: the Workspace pane's, or, for a file
// opened beside, the side panel's (sideBar.ts).
const t = useT();

const { path } = defineProps<{ path: string }>();

// Which pane's bar this belongs to; the phone provides none and never teleports.
const scope = inject(CHROME_SCOPE, `main`);
const inPane = inject(HOISTED_CONTEXT, false);
const sideSeat = useSideBarSeat();
const hoisted = computed(() => inPane || sideSeat.value !== undefined);
const target = computed(() => sideSeat.value ?? `#${contextTarget(scope)}`);
</script>

<template>
    <Teleport defer :to="target" :disabled="!hoisted">
        <!-- A band of its own is `viewerbar`, the container a viewer's controls size their words against (the tab row they
             ride when hoisted is `tabbar`, EditorPane's or the side panel's). -->
        <div :class="hoisted ? `flex min-w-0 items-center gap-1.5` : `@container/viewerbar flex h-8 shrink-0 items-center gap-1.5 border-b border-line bg-card px-3`">
            <!-- Members looking at the same file as you, live. -->
            <PresenceAvatars :members="viewersOfPath(path)" :label="t(`workspace.fileBreadcrumb.alsoViewingFile`)" />
            <!-- Viewer's own controls, teleported in here. -->
            <div :id="viewerActionsTarget(scope)" class="flex shrink-0 items-center gap-1"></div>
            <slot />
        </div>
    </Teleport>
</template>
