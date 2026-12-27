<!-- What a thing is known by where it is offered, and again where it is about to stand (split/BrowserStage.vue): an app by its
     own mark, everything else as the strip has it. A site whose icon is not known goes by its first letter, as on a new tab. -->
<script setup lang="ts">
import AppMark from "../../../features/run/apps/AppMark.vue";
import TabMark from "../../../features/browsers/strip/TabMark.vue";
import type { OpenFace } from "./openThings";

defineProps<{ face: OpenFace }>();
</script>

<template>
    <AppMark v-if="face.app !== undefined" :mark="face.app" :name="face.label" :size="24" />
    <span
        v-else-if="face.icon === `globe`"
        class="flex size-6 shrink-0 items-center justify-center rounded-full bg-content/6 text-2xs text-muted uppercase"
        aria-hidden="true"
    >
        <img v-if="face.favicon !== undefined" :src="face.favicon" alt="" draggable="false" class="size-4 object-contain" />
        <template v-else>{{ face.label.slice(0, 1) }}</template>
    </span>
    <TabMark v-else :tab="face" large />
</template>
