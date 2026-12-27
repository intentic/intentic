<!-- Environment before its code and reads have come: the environment card and the agent engines as their own waits draw
     them. The way to the copy page between them is the row itself, which waits for nothing. Moving the sandbox out follows
     below the first screen. Drawn by the wait for the page's code (SandboxHub.vue). -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { storedDetail } from "../../../parts/sandbox/detailLevel";
import CopyDoor from "../../../parts/copies/CopyDoor.vue";
import EnginesOutline from "./EnginesOutline.vue";
import EnvironmentOverlayOutline from "./EnvironmentOverlayOutline.vue";

const t = useT();
const { level } = storedDetail(`page:environment`);
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`sandbox.sandboxEnvironment.readingSandboxsEnvironment`)" class="flex flex-col gap-6">
        <EnvironmentOverlayOutline />
        <CopyDoor :advanced="level === `advanced`" />
        <EnginesOutline />
    </div>
</template>
