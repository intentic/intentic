<!-- Environment before its code and reads have come: the environment card and the agent engines as their own waits draw
     them. Moving the sandbox out and in follows below the first screen. Drawn by the wait for the page's code
     (SandboxHub.vue). -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import EnginesOutline from "./EnginesOutline.vue";
import EnvironmentOverlayOutline from "./EnvironmentOverlayOutline.vue";

const t = useT();
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`sandbox.sandboxEnvironment.readingSandboxsEnvironment`)" class="flex flex-col gap-6">
        <EnvironmentOverlayOutline />
        <EnginesOutline />
    </div>
</template>
